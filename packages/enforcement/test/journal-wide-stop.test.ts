import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type TrajectoryEntry } from "../../contracts/src/index.js";
import { type Anchor, AnchorReadBackError, readPayload, readTrajectory, taskDigest } from "../../journal/src/index.js";
import { entriesFile } from "../../journal/src/layout.js";
import { LAYER_ACTOR, type SessionLayer, type SessionLimits, journalWideOf, journalWideStop, ownRecordEntry, recoveredRecord, stopOf } from "../src/index.js";
import { MemoryAnchorSink, manualInterval, testAnchoring } from "./anchoring.js";
import { openTestLayer } from "./layer.js";

/**
 * Operator ruling D-373 (from D-371): a stop for good of every session reaches every session the journal holds, in
 * memory or not. It is journalled first in the journal's own record (a journal-wide entry), then in each session's own
 * record, in the order of their ids; and a session's stop is its own, or the first journal-wide one made after it was
 * named, by the one rule a start, `juno journal report` and the own loop's replay share.
 */

const LIMITS: SessionLimits = { rejection_limit: 3, ttl: 3_600_000, budget: { tokens: 1, currency: 1, wall_clock_ms: 3_600_000, turns: 10 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" };
const CLASS = { sensitivity: "internal" as const, integrity: "operator" as const };

/** A destination whose read-back can be made to fail (D-213). */
class ReadBackSink extends MemoryAnchorSink {
  failing = false;
  override append(anchor: Anchor): Promise<void> {
    if (this.failing) return Promise.reject(new AnchorReadBackError("the anchor could not be read back from the pinned repository"));
    return super.append(anchor);
  }
}

let dir: string;
let sink: ReadBackSink;
const anchoring = (): ReturnType<typeof testAnchoring> => testAnchoring({ sink });
let key: ReturnType<typeof testAnchoring>["journalKey"];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-journal-wide-"));
  sink = new ReadBackSink();
  key = testAnchoring().journalKey;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const open = (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], anchoring: { ...anchoring(), journalKey: key } });
const admit = (layer: SessionLayer, id: string): void => {
  layer.admit(id, LIMITS, { dataClass: CLASS, actor: "test", payload: { admitted_at: new Date().toISOString(), task: { grants: ["g"] } } });
};
const payloads = (layer: SessionLayer, id: string): Record<string, unknown>[] =>
  readTrajectory(layer.root, id).map((entry) => {
    const blob = readPayload(layer.root, entry.payload_ref);
    if (blob.status !== "present") throw new Error(`payload ${blob.status}`);
    return JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>;
  });

describe("D-373: a stop for good of every session reaches every session the journal holds", () => {
  // proves D-203, D-213, D-373: after a restart, with one session reopened and one not, a read-back failure stops both:
  // the journal's own record holds the journal-wide stop, and each session's record its own stop, in memory or not; a
  // session reopened later is stopped
  it("stops sessions in memory and not, and journals the stop journal-wide first", async () => {
    const first = await open();
    admit(first, "session-a");
    admit(first, "session-b");
    expect(await first.close()).toEqual([]);
    const second = await open();
    // Only session-a is reopened; session-b is held by nobody.
    expect(second.resume("session-a", LIMITS)).not.toBeNull();
    expect(second.session("session-b")).toBeUndefined();
    admit(second, "session-c");
    sink.failing = true;
    expect((await second.anchorPending()).length).toBeGreaterThan(0);
    sink.failing = false;
    const own = payloads(second, second.journalRecord).filter((payload) => payload["type"] === "journal_stopped");
    expect(own).toEqual([{ type: "journal_stopped", reason: "anchor_unavailable" }]);
    for (const id of ["session-a", "session-b", "session-c"]) {
      expect(payloads(second, id).filter((payload) => payload["type"] === "stopped"), id).toEqual([{ type: "stopped", reason: "anchor_unavailable" }]);
    }
    // The one held by nobody is stopped when it is reopened, in this run and the next.
    expect(second.resume("session-b", LIMITS)?.session.stopped).toBe("anchor_unavailable");
    await second.close();
    const third = await open();
    for (const id of ["session-a", "session-b", "session-c"]) expect(third.resume(id, LIMITS)?.session.stopped, id).toBe("anchor_unavailable");
    await third.close();
  });

  // proves D-373: a journal-wide stop reaches a record named before it and none named after it, by the one reading of
  // the journal's own record; a record whose own stop was never written (a stop cut short) is stopped all the same
  it("applies a journal-wide stop to the records named before it, even with no stop in their own record", () => {
    const note = (seq: number, payload: Record<string, unknown>): { entry: TrajectoryEntry; payload: unknown } => ({ entry: { seq, kind: "note", actor: LAYER_ACTOR } as TrajectoryEntry, payload });
    const own = [note(0, { type: "record", task: "session-a" }), note(1, { type: "journal_stopped", reason: "anchor_unavailable" }), note(2, { type: "record", task: "session-b" })];
    expect(own.map(({ entry, payload }) => ownRecordEntry(entry, payload)?.kind)).toEqual(["record", "journal_stop", "record"]);
    const wide = journalWideOf(own);
    expect(journalWideStop(wide, "session-a")).toBe("anchor_unavailable");
    expect(journalWideStop(wide, "session-b")).toBeNull();
    expect(journalWideStop(wide, "never-named")).toBeNull();
    // A record with no stop of its own takes the journal-wide one, by THE rule (`stopOf`). D-419: a start's replay holds
    // the record's own stop only, and the rule combines it with the journal-wide stops once, when it is asked.
    expect(recoveredRecord("session-a", []).replay.stop).toBeNull();
    expect(stopOf(recoveredRecord("session-a", []).replay.stop, wide, "session-a")).toBe("anchor_unavailable");
    expect(stopOf(recoveredRecord("session-b", []).replay.stop, wide, "session-b")).toBeNull();
    // Its own stop, when it has one, comes first.
    expect(stopOf("own_reason", wide, "session-a")).toBe("own_reason");
    // A journal whose own record does not verify stops every record (§3.4.5).
    expect(stopOf(null, null, "session-b")).toBe("journal_record_unverifiable");
  });
});

/** A destination that cannot be reached for one record only (D-423). */
class OneRecordSink extends MemoryAnchorSink {
  failFor: string | null = null;
  override append(anchor: Anchor): Promise<void> {
    if (this.failFor !== null && anchor.task === taskDigest(this.failFor)) return Promise.reject(new Error("the destination cannot be reached for this record"));
    return super.append(anchor);
  }
}

describe("D-423: a session already stopped is never stopped again", () => {
  // proves D-373, D-413, D-423 (round 13 of PR #79, the reviewer's reproduction): while anchoring keeps failing for one
  // session's record alone, the session stops once: its record holds one stop, whether the session is held in memory
  // or only in the journal (after a restart), and no other session is stopped
  it("journals one stop for a session whose own anchoring keeps failing, held or not", async () => {
    const one = new OneRecordSink();
    const openOne = (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], anchoring: { ...testAnchoring({ sink: one }), journalKey: key } });
    const stops = (layer: SessionLayer, id: string): Record<string, unknown>[] => payloads(layer, id).filter((payload) => payload["type"] === "stopped");
    const first = await openOne();
    admit(first, "session-a");
    admit(first, "session-b");
    one.failFor = "session-a";
    for (let round = 0; round < 3; round += 1) await first.anchorPending();
    expect(stops(first, "session-a")).toEqual([{ type: "stopped", reason: "anchor_unavailable" }]);
    expect(stops(first, "session-b")).toEqual([]);
    expect(first.session("session-a")?.stopped).toBe("anchor_unavailable");
    one.failFor = null;
    await first.close();
    // After a restart, the session is held by nobody: its record is read again, and anchoring fails again three times.
    const second = await openOne();
    second.append("session-a", "note", CLASS, { type: "test_entry" }, { actor: "test" });
    one.failFor = "session-a";
    for (let round = 0; round < 3; round += 1) await second.anchorPending();
    expect(stops(second, "session-a")).toEqual([{ type: "stopped", reason: "anchor_unavailable" }]);
    expect(stops(second, "session-b")).toEqual([]);
    one.failFor = null;
    await second.close();
  });
});

describe("D-425: a journal's own record that does not verify never stops the service", () => {
  // proves D-418, D-425 (round 15 of PR #79, the reviewer's reproduction): when the journal's own record is damaged while
  // the service runs, the anchoring interval and the service's close run on: they write nothing into that record, raise
  // nothing, and THE rule stops every session (`journal_record_unverifiable`), so a later call is still denied and journalled
  it("anchors on at each interval and at close, writing nothing into the damaged record", async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onRejection);
    try {
      const interval = manualInterval();
      const layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], anchoring: { ...testAnchoring({ sink, intervalMs: 20, every: interval.every }), journalKey: key } });
      admit(layer, "session-a");
      expect(await layer.anchorPending()).toEqual([]);
      const own = entriesFile(layer.root, layer.journalRecord);
      appendFileSync(own, '{"forged":true}\n');
      const damaged = readFileSync(own, "utf8");
      // What one interval does, awaited: the damaged record is reported, and nothing raises.
      expect(await layer.anchorPending()).toEqual([layer.journalRecord]);
      layer.startAnchoring();
      // D-465: ten intervals, each one's anchoring awaited (the event), never a span of time.
      for (let tick = 0; tick < 10; tick += 1) await interval.tick();
      await new Promise((done) => setImmediate(done));
      expect(rejections).toEqual([]);
      expect(readFileSync(own, "utf8")).toBe(damaged);
      expect(layer.stopFor("session-a", null)).toBe("journal_record_unverifiable");
      expect(layer.session("session-a")?.stopped).toBe("journal_record_unverifiable");
      // The session's own record takes the denial a mode journals (D-418).
      layer.append("session-a", "note", CLASS, { type: "state", to: "failed", reason: "journal_record_unverifiable" }, { actor: "test" });
      expect(payloads(layer, "session-a").at(-1)).toEqual({ type: "state", to: "failed", reason: "journal_record_unverifiable" });
      expect(await layer.close()).toEqual([layer.journalRecord]);
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });
});

describe("D-426: no stop is ever written into a record that does not verify", () => {
  // proves D-413, D-426 (round 16 of PR #79, the reviewer's reproduction, and the class D-425 began): when one session's
  // own record is damaged while the service runs, held in memory or only in the journal (after a restart), the anchoring
  // interval and the service's close run on: nothing is written into that record, nothing raises, and no other session
  // is stopped by it
  for (const held of [true, false]) {
    it(`anchors on with a session's record damaged, ${held ? "held in memory" : "held only in the journal"}`, async () => {
      const rejections: unknown[] = [];
      const onRejection = (reason: unknown): void => {
        rejections.push(reason);
      };
      process.on("unhandledRejection", onRejection);
      const interval = manualInterval();
      const openFast = (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], anchoring: { ...testAnchoring({ sink, intervalMs: 20, every: interval.every }), journalKey: key } });
      try {
        let layer = await openFast();
        admit(layer, "session-a");
        admit(layer, "session-b");
        if (!held) {
          await layer.close();
          layer = await openFast();
        }
        expect(layer.session("session-a") !== undefined).toBe(held);
        const record = entriesFile(layer.root, "session-a");
        appendFileSync(record, '{"forged":true}\n');
        const damaged = readFileSync(record, "utf8");
        expect(await layer.anchorPending()).toEqual(["session-a"]);
        layer.startAnchoring();
        // D-465: ten intervals, each one's anchoring awaited (the event), never a span of time.
        for (let tick = 0; tick < 10; tick += 1) await interval.tick();
        await new Promise((done) => setImmediate(done));
        expect(rejections).toEqual([]);
        expect(readFileSync(record, "utf8")).toBe(damaged);
        // No other session is stopped by it, and the journal's own record holds no journal-wide stop.
        expect(payloads(layer, "session-b").filter((payload) => payload["type"] === "stopped")).toEqual([]);
        expect(layer.stopFor("session-b", null)).toBeNull();
        expect(payloads(layer, layer.journalRecord).filter((payload) => payload["type"] === "journal_stopped")).toEqual([]);
        expect(await layer.close()).toEqual(["session-a"]);
        expect(rejections).toEqual([]);
      } finally {
        process.off("unhandledRejection", onRejection);
      }
    });
  }
});

describe("D-428: when the runner's own record cannot keep an observation, the service serves nothing", () => {
  // proves D-428 (operator ruling on D-427, its addition; fail closed): the runner's own record of the journal, which
  // keeps the observations of damaged records, is itself found damaged while the service runs; its bytes are then put
  // back. For the rest of the run every session is stopped by THE rule (`runner_record_unverifiable`), one admitted
  // later included, and nothing is written into the damaged record
  it("stops every session for the rest of the run, whatever happens to the file after", async () => {
    const layer = await open();
    admit(layer, "session-a");
    const observations = layer.journalRecords().find((id) => id.startsWith("juno.runner."));
    expect(observations).toBeDefined();
    const target = entriesFile(layer.root, observations ?? "");
    const original = readFileSync(target, "utf8");
    appendFileSync(target, '{"forged":true}\n');
    const damaged = readFileSync(target, "utf8");
    expect(await layer.anchorPending()).toContain(observations);
    expect(readFileSync(target, "utf8")).toBe(damaged);
    writeFileSync(target, original);
    expect(layer.stopFor("session-a", null)).toBe("runner_record_unverifiable");
    expect(layer.session("session-a")?.stopped).toBe("runner_record_unverifiable");
    admit(layer, "session-later");
    expect(layer.session("session-later")?.stopped).toBe("runner_record_unverifiable");
    expect(await layer.close()).toEqual([]);
  });
});

describe("D-433: a fresh journal's own record, not created yet, is no damage", () => {
  // proves D-428, D-433 (round 19 of PR #79): on a fresh journal, THE rule asked before anything is written finds the
  // journal's own record not created yet, not damaged: a session admitted afterwards is not stopped. Once the record
  // exists, moving it away is still found damaged (D-432)
  it("stops nothing for a journal's own record not created yet, and still finds one moved away", async () => {
    const layer = await open();
    expect(layer.stopFor("session-a", null)).toBeNull();
    admit(layer, "session-a");
    expect(layer.session("session-a")?.stopped).toBeNull();
    const own = entriesFile(layer.root, layer.journalRecord);
    const moved = `${own}.moved`;
    const { renameSync } = await import("node:fs");
    renameSync(own, moved);
    expect(layer.stopFor("session-a", null)).toBe("journal_record_unverifiable");
    renameSync(moved, own);
    expect(layer.stopFor("session-a", null)).toBe("journal_record_unverifiable");
    await layer.close();
  });
});
