import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JournalRead, type SessionLayer, Surfaces, admittedMode, recordMode, replaySession, resumeFactsOf } from "../src/index.js";
import { MemoryAnchorSink, testAnchoring, testJournalKey } from "./anchoring.js";
import { openTestLayer } from "./layer.js";

/**
 * Director ruling D-462: the layer's one answer to "which records are JUNO's own loop's" (`ownLoopRecords`): every
 * admitted record whose admission did not record mode `hook` or `gateway`; a record whose admission records no mode is
 * the own loop's (restrictive; older runner admissions name none, D-317). The same after the service restarts.
 */

let dir: string;
const anchoring = testAnchoring({ sink: new MemoryAnchorSink(), journalKey: testJournalKey() });
const open = (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [join(dir, "work")], anchoring });
const LIMITS = { rejection_limit: 3, ttl: 86_400_000, budget: { tokens: 0, currency: 0, wall_clock_ms: 86_400_000, turns: 10 }, metered: ["turns", "wall_clock_ms"] as const, clock: "from_admission" as const };
const admit = (layer: SessionLayer, id: string, payload: Record<string, unknown>): void => {
  layer.admit(id, { ...LIMITS, metered: [...LIMITS.metered] }, { dataClass: { sensitivity: "internal", integrity: "operator" }, actor: "juno.test", payload });
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-own-loop-records-"));
  mkdirSync(join(dir, "work"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("D-462: the own loop's records", () => {
  // proves D-462 item 2: a recorded `hook` or `gateway` mode is not the own loop's; a recorded `own_loop`, no mode at
  // all, or any other value is (restrictive)
  it("reads an admission's recorded mode by one rule", () => {
    expect(admittedMode({ mode: "hook" })).toBe("hook");
    expect(admittedMode({ mode: "gateway" })).toBe("gateway");
    for (const admission of [{ mode: "own_loop" }, {}, { mode: null }, { mode: "Hook" }, { mode: ["hook"] }, null, undefined, "hook"]) expect(admittedMode(admission), JSON.stringify(admission)).toBe("own_loop");
    // The plan of a record reads the mode by the same rule (D-413).
    const entries = (mode: unknown) => [{ entry: { kind: "note", seq: 0 }, payload: { type: "admission", outcome: "admitted", admitted_at: "2026-12-01T00:00:00Z", ...(mode === undefined ? {} : { mode }) } }];
    for (const mode of ["hook", "gateway", "own_loop", undefined, "console"]) expect(resumeFactsOf(entries(mode), true, 0).mode, String(mode)).toBe(admittedMode(mode === undefined ? {} : { mode }));
  });

  // proves D-462 items 2 and 4: the layer's answer names exactly the admitted records whose admission records no hook or
  // gateway mode, in the run that admitted them and after a restart on the same journal; a refused admission is none
  it("names the own loop's admitted records, the same across a restart", async () => {
    const first = await open();
    admit(first, "cc-1", { mode: "hook" });
    admit(first, "gw-1", { mode: "gateway" });
    admit(first, "task-1", {});
    admit(first, "task-2", { mode: "own_loop" });
    first.refuse("task-x", { reason: "refused" }, "juno.test");
    expect(first.admittedRecords()).toEqual(["cc-1", "gw-1", "task-1", "task-2"]);
    expect(first.ownLoopRecords()).toEqual(["task-1", "task-2"]);
    await first.close();
    const again = await open();
    try {
      expect(again.ownLoopRecords()).toEqual(["task-1", "task-2"]);
      admit(again, "cc-2", { mode: "hook" });
      admit(again, "task-3", {});
      expect(again.ownLoopRecords()).toEqual(["task-1", "task-2", "task-3"]);
      expect(again.admittedRecords()).toEqual(["cc-1", "cc-2", "gw-1", "task-1", "task-2", "task-3"]);
    } finally {
      await again.close();
    }
  });

  // proves D-463 (review round 1 of PR #94; D-413, D-315, D-462): over every admission shape (admitted, refused, none)
  // and every recorded mode (none, own_loop, hook, gateway, another word, null, a number), each reader of a record's
  // mode gives the one answer, after a restart: the console's task view names it, a trajectory read joins the record's
  // entries at their journalled class exactly when it is the own loop's (else at untrusted), the layer's own-loop answer
  // holds it exactly then, and the plan of an admitted record reads the same mode. The expected answer is written here
  // from the ruling's words, not from `recordMode`
  it("gives one answer for a record's mode in every reader, over every admission and recorded mode", async () => {
    const OPERATOR = { sensitivity: "internal", integrity: "operator" } as const;
    const MODES: readonly unknown[] = [undefined, "own_loop", "hook", "gateway", "console", null, 7];
    const KINDS = ["admitted", "refused", "none"] as const;
    const cases: { readonly id: string; readonly kind: (typeof KINDS)[number]; readonly mode: unknown }[] = [];
    const first = await open();
    KINDS.forEach((kind, k) =>
      MODES.forEach((mode, m) => {
        const id = `rec-${String(k)}-${String(m)}`;
        const named = mode === undefined ? {} : { mode };
        if (kind === "admitted") first.append(id, "note", OPERATOR, { type: "admission", outcome: "admitted", admitted_at: "2026-12-01T00:00:00.000Z", ...named }, { actor: "juno.test" });
        else if (kind === "refused") first.refuse(id, { ...named, reason: "refused" }, "juno.test");
        else first.append(id, "note", OPERATOR, { type: "other", ...named }, { actor: "juno.test" });
        first.append(id, "note", OPERATOR, { type: "checkpoint" }, { actor: "juno.test" });
        cases.push({ id, kind, mode });
      }),
    );
    await first.close();
    const layer = await open();
    try {
      const surfaces = new Surfaces(layer);
      const read = new JournalRead(layer, surfaces);
      const views = new Map(read.tasks(surfaces.open("console", "operator", { journal_read: true }).id).tasks.map((task) => [task.record, task]));
      const ownLoop = new Set(layer.ownLoopRecords());
      for (const { id, kind, mode } of cases) {
        const label = `${kind} ${JSON.stringify(mode) ?? "no mode"}`;
        const expected = kind === "admitted" ? (mode === "hook" || mode === "gateway" ? mode : "own_loop") : kind === "refused" && (mode === "hook" || mode === "gateway") ? mode : null;
        const entries = layer.verifiedRecord(id);
        if (entries === null) throw new Error(`${id} does not verify`);
        expect(recordMode(replaySession(entries)), label).toBe(expected);
        expect(views.get(id)?.mode, label).toBe(expected);
        expect(ownLoop.has(id), label).toBe(expected === "own_loop");
        const shown = read.trajectory(surfaces.open("console", "operator", { journal_read: true }).id, id);
        expect(shown.surface.integrity_floor, label).toBe(kind === "refused" ? "untrusted" : expected === "own_loop" ? "operator" : "untrusted");
        if (kind === "admitted") expect(resumeFactsOf(entries, true, 0).mode, label).toBe(expected);
      }
    } finally {
      await layer.close();
    }
  });
});
