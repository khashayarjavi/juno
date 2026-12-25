import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SideEffect } from "../../contracts/src/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { DecisionQueue, type Presentation, type SessionLayer, SurfaceError, Surfaces, queueRecordId } from "../src/index.js";
import { openTestLayer } from "./layer.js";
import { ENFORCEMENT_PARAMETERS } from "../src/index.js";
import type { EffectiveParameters } from "../../config/src/index.js";
import { parametersWith } from "../../config/test/index.js";

/** D-485: the queue's budget and batch size, set at the operator layer as the operator sets them. */
function queueParameters(options: { budget?: number; maxBatch?: number }): EffectiveParameters {
  return parametersWith(ENFORCEMENT_PARAMETERS, { operator: { ...(options.budget === undefined ? {} : { "supervision.interruption_budget": options.budget }), ...(options.maxBatch === undefined ? {} : { "supervision.digest.max_batch": options.maxBatch }) } });
}

/**
 * Slice 2 Increment 2: the decision queue and the interruption budget (spec §12; D-280, D-281, D-295, D-297, D-302,
 * D-306, D-308, D-309, D-311, D-316), on a real journal and a fake clock, so a day passes in milliseconds.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** 2026-12-01 09:00 UTC; the digest is at 18:00 UTC here (offset 0). */
const T0 = Date.parse("2026-12-01T09:00:00Z");
const NOTE = { actor: "juno.test" };
const CLS = { sensitivity: "internal", integrity: "derived" } as const;

const EFFECTS: Readonly<Record<string, SideEffect>> = { "fs.file.write": "write", "cc.read": "read", "x.send": "irreversible" };

let dir: string;
let now: number;
let layer: SessionLayer;
let sent: Presentation[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-queue-"));
  mkdirSync(join(dir, "work"));
  now = T0;
  sent = [];
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [join(dir, "work")], clock: () => new Date(now) });
});

afterEach(() => {
  layer.releaseLock();
  rmSync(dir, { recursive: true, force: true });
});

function queue(options: { budget?: number; maxBatch?: number } = {}): DecisionQueue {
  return new DecisionQueue(layer, { notifier: { send: (p) => { sent.push(p); } }, sideEffect: (id) => EFFECTS[id] ?? null, utcOffsetMinutes: 0, parameters: queueParameters(options) });
}

/**
 * Admits a record with a TTL; answers its id. An own-loop record has the shape the runner writes: its admission names no
 * mode (runner.ts); a hook or gateway admission names its mode.
 */
function admit(id: string, mode: "own_loop" | "hook" | "gateway", ttl = 7 * DAY): string {
  layer.append(id, "note", { sensitivity: "internal", integrity: "operator" }, { type: "admission", outcome: "admitted", ...(mode === "own_loop" ? {} : { mode }), admitted_at: new Date(now).toISOString(), task: { ttl, budget: { turns: 100 } } }, NOTE);
  return id;
}

function park(id: string, capability: string, reason = "awaiting_grant"): string {
  const seq = layer.append(id, "park", CLS, { reason, capability, overridable: true }, NOTE);
  return `${id}#${String(seq)}`;
}

function end(id: string): void {
  layer.append(id, "note", CLS, { type: "state", to: "failed", reason: "ttl_expired" }, NOTE);
}

/** Ticks the queue every `step` from now for `span`. */
function run(q: DecisionQueue, span: number, step = 10 * MIN): void {
  for (const stop = now + span; now <= stop; now += step) q.tick(now);
}

/** The most messages in any 24 hours, every window ending at a message. */
function maxInAnyDay(messages: readonly Presentation[]): number {
  return Math.max(0, ...messages.map((last) => messages.filter((m) => m.at > last.at - DAY && m.at <= last.at).length));
}

function queueNotes(q: DecisionQueue): Record<string, unknown>[] {
  return readTrajectory(layer.root, q.record).map((entry) => {
    const blob = readPayload(layer.root, entry.payload_ref);
    return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
  });
}

describe("§12, D9, D-280, D-295: the interruption ceiling", () => {
  // proves §12, D9: a day of 40 parks reaches the operator as at most the budget's messages; the digest holds at most 10
  // items, never an irreversible one, and names how many wait; no park is lost
  it("sends at most 5 messages for a day of 40 parks", () => {
    const parks: string[] = [];
    for (let i = 0; i < 30; i += 1) parks.push(park(admit(`task-w${String(i)}`, "own_loop"), "fs.file.write"));
    for (let i = 0; i < 3; i += 1) parks.push(park(admit(`task-x${String(i)}`, "own_loop"), "x.send"));
    for (let i = 0; i < 7; i += 1) parks.push(park(admit(`session-h${String(i)}`, "hook"), "cc.read", "scope_violation"));
    const q = queue();
    run(q, DAY);
    expect(sent.length).toBe(5);
    expect(maxInAnyDay(sent)).toBeLessThanOrEqual(5);
    const individual = sent.filter((p) => p.kind === "individual");
    expect(individual).toHaveLength(3);
    const digests = sent.filter((p) => p.kind === "digest");
    expect(digests.length).toBeGreaterThanOrEqual(1);
    for (const piece of digests) {
      expect(piece.items.length).toBeLessThanOrEqual(10);
      expect(piece.items.some((item) => item.id.startsWith("task-x"))).toBe(false);
      expect(piece.irreversible_count).toBe(3);
    }
    expect(digests[0]?.slot).toBe("reserved");
    expect(digests[0]?.waiting).toBe(40 - 10);
    // No park is lost: each is still in the queue (D-311: being presented removes nothing).
    expect(q.items().map((item) => item.id).sort()).toEqual([...parks].sort());
    // The hang guard is the measured work, not a machine's speed (D-471, D-654): 695 file flushes, counted with strace; at
    // 300 writes a second (the operator's disk shape, D-469) that is about 2.3 s, and three times that is 7 s.
  }, 10_000);

  // proves §12: a batch larger than the maximum is split; the pieces are counted; a piece the budget cannot hold waits
  it("splits a batch above the maximum and sends only the pieces the budget holds", () => {
    for (let i = 0; i < 7; i += 1) park(admit(`task-${String(i)}`, "own_loop"), "fs.file.write");
    const q = queue({ budget: 2, maxBatch: 3 });
    now = Date.parse("2026-12-01T18:00:00Z");
    q.tick(now);
    expect(sent.map((p) => [p.kind, p.slot, p.items.length])).toEqual([["digest", "reserved", 3], ["digest", "normal", 3]]);
    expect(sent[1]?.waiting).toBe(1);
    expect(q.items()).toHaveLength(7);
  });

  // proves §12, D-302: an empty queue sends nothing, at any time of day
  it("sends nothing for an empty queue", () => {
    const q = queue();
    run(q, 3 * DAY);
    expect(sent).toEqual([]);
  });
});

describe("§12, D-295, D-306, D-308, D-309: irreversible and informational items", () => {
  // proves §12: an irreversible item is never batched; two irreversible own-loop parks are two presentations
  it("presents each irreversible item with a decision pending on its own", () => {
    const a = park(admit("task-a", "own_loop"), "x.send");
    const b = park(admit("task-b", "own_loop"), "x.send");
    const q = queue();
    q.tick(now);
    expect(sent.map((p) => [p.kind, p.items.map((i) => i.id)])).toEqual([["individual", [a]], ["individual", [b]]]);
  });

  // proves D-306, D-308, D-309: a hook park is informational: never presented on its own, never escalated, only in a
  // digest piece after every decision item, and an irreversible one only as a count; it stays in the queue (D-311)
  it("puts a hook park only in a digest, after decision items, and never escalates it", () => {
    const decision = park(admit("task-a", "own_loop"), "fs.file.write");
    const info = park(admit("session-h", "hook", 2 * HOUR), "cc.read", "scope_violation");
    const irreversibleInfo = park(admit("session-i", "hook", 2 * HOUR), "shell.run", "integrity_floor");
    const q = queue();
    run(q, 100 * MIN, MIN);
    // Past the last 10% of the hook sessions' TTL: no escalation, no individual message.
    expect(sent).toEqual([]);
    now = Date.parse("2026-12-01T18:00:00Z");
    // The hook sessions' TTL has passed by now, so add fresh ones.
    const info2 = park(admit("session-h2", "hook"), "cc.read", "scope_violation");
    const irr2 = park(admit("session-i2", "hook"), "shell.run", "integrity_floor");
    q.tick(now);
    expect(sent).toHaveLength(1);
    const digest = sent[0];
    expect(digest?.kind).toBe("digest");
    expect(digest?.items.map((i) => i.id)).toEqual([decision, info2]);
    expect(digest?.irreversible_count).toBe(1);
    expect(q.items().map((i) => i.id)).toEqual(expect.arrayContaining([decision, info2, irr2]));
    expect(q.items().map((i) => i.id)).not.toContain(info);
    expect(q.items().map((i) => i.id)).not.toContain(irreversibleInfo);
  });

  // proves D-306, D-316: a gateway park is informational too, never presented on its own
  it("treats a gateway park as informational", () => {
    const info = park(admit("gateway-g", "gateway"), "cc.read", "scope_violation");
    const q = queue();
    run(q, 8 * HOUR, 30 * MIN);
    expect(sent).toEqual([]);
    expect(q.items()).toEqual([expect.objectContaining({ id: info, informational: true })]);
    now = Date.parse("2026-12-01T18:00:00Z");
    q.tick(now);
    expect(sent).toEqual([expect.objectContaining({ kind: "digest", items: [expect.objectContaining({ id: info, informational: true })] })]);
  });

  // proves §12, D-316: an own-loop park (its admission names no mode) has a decision pending: an irreversible one is
  // presented on its own, never only counted
  it("treats a park in a record with no mode as a decision, presented on its own when irreversible", () => {
    const a = park(admit("task-a", "own_loop"), "x.send");
    const q = queue();
    q.tick(now);
    expect(q.items()).toEqual([expect.objectContaining({ id: a, informational: false, irreversible: true })]);
    expect(sent).toEqual([expect.objectContaining({ kind: "individual", items: [expect.objectContaining({ id: a })] })]);
  });

  // proves D-309: an informational item in the last 10% of its TTL, still queued, is never escalated
  it("never escalates an informational item inside its last 10%", () => {
    const start = now;
    const info = park(admit("session-h", "hook", 2 * HOUR), "cc.read", "scope_violation");
    const q = queue();
    now = start + 110 * MIN;
    q.tick(now);
    expect(q.items().map((i) => i.id)).toEqual([info]);
    now = start + 119 * MIN;
    q.tick(now);
    expect(q.items().map((i) => i.id)).toEqual([info]);
    expect(sent).toEqual([]);
  });

  // proves D-295: a queue holding only irreversible items gets a digest that holds their count only
  it("sends a count-only digest for a queue of irreversible informational items", () => {
    park(admit("session-a", "hook"), "shell.run", "integrity_floor");
    park(admit("session-b", "hook"), "shell.run", "integrity_floor");
    const q = queue();
    q.tick(Date.parse("2026-12-01T17:00:00Z"));
    now = Date.parse("2026-12-01T18:05:00Z");
    q.tick(now);
    expect(sent).toEqual([expect.objectContaining({ kind: "digest", items: [], irreversible_count: 2, waiting: 2 })]);
  });
});

describe("§12, D-311: what enqueues and when an item leaves", () => {
  // proves §12: only a park enqueues; a task that is not parked creates no item and notifies nothing
  it("enqueues only parks", () => {
    const id = admit("task-a", "own_loop");
    layer.append(id, "note", CLS, { type: "rejection", reason: "x" }, NOTE);
    const q = queue();
    run(q, DAY);
    expect(q.items()).toEqual([]);
    expect(sent).toEqual([]);
  });

  // proves §6.4, D-311, D-398 (operator ruling, superseding D-390's removal at a step for its own check): the queue keeps no
  // model of a task's state; at every showing it asks the task's plan. An item whose TTL has expired is dropped when a
  // showing asks (here an escalation was due), journalled with the plan's reason, spending no interruption; an item whose
  // task ends is shown ended on the console at once, with the reason and no remedy, and is dropped at the next showing
  // (the day's digest), which then sends nothing for it. Nothing else takes an item out.
  it("drops an item at a showing once its TTL passes or its task ends, and shows it ended meanwhile", () => {
    const a = park(admit("task-a", "own_loop", 3 * HOUR), "fs.file.write");
    const b = park(admit("task-b", "own_loop"), "fs.file.write");
    const q = queue();
    q.tick(now);
    expect(q.items().map((i) => i.id)).toEqual([a, b]);
    expect(q.view(now).map((i) => [i.id, i.status.kind])).toEqual([[a, "needs_decision"], [b, "needs_decision"]]);
    now += 3 * HOUR;
    q.tick(now);
    expect(q.items().map((i) => i.id)).toEqual([b]);
    expect(queueNotes(q)).toContainEqual({ type: "queue_removed", item: a, why: "ttl_expired", ended: { reason: "ttl_expired", why: expect.stringContaining("TTL has expired") } });
    expect(sent).toEqual([]);
    end("task-b");
    const shown = q.view(now);
    expect(shown.map((i) => [i.id, i.status])).toEqual([[b, { kind: "ended", reason: "failed", why: expect.stringContaining("the task has ended (failed)") }]]);
    expect(JSON.stringify(shown)).not.toMatch(/remedy|fails on its next resume/);
    run(q, DAY);
    expect(q.items()).toEqual([]);
    expect(queueNotes(q)).toContainEqual({ type: "queue_removed", item: b, why: "task_or_session_ended", ended: { reason: "failed", why: expect.stringContaining("the task has ended (failed)") } });
    expect(sent).toEqual([]);
  });

  // proves §6.4, D-398: a hook session parked past its TTL is failed by the shared layer (no call of it may start); the
  // console shows its item ended at once, and the next showing (the digest) drops it, journalled, sending nothing for it
  it("fails a task parked past its TTL and drops its item at the next showing", () => {
    const ttl = 2 * HOUR;
    const session = layer.admit("session-ttl", { rejection_limit: 3, ttl, budget: { tokens: 0, currency: 0, wall_clock_ms: ttl, turns: 10 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" }, { dataClass: { sensitivity: "internal", integrity: "operator" }, actor: "juno.test", now: () => now, payload: { mode: "hook", admitted_at: new Date(now).toISOString(), task: { ttl, budget: { turns: 10 } } } });
    const parked = session.park("awaiting_grant", true, CLS, "juno.test", { capability: "cc.read" });
    const id = `session-ttl#${String(parked.seq)}`;
    const q = queue();
    q.tick(now);
    expect(q.view(now).map((i) => [i.id, i.status.kind])).toEqual([[id, "informational"]]);
    now += ttl;
    expect(session.expired()).toBe(true);
    q.tick(now);
    expect(q.view(now).map((i) => [i.id, i.status])).toEqual([[id, { kind: "ended", reason: "ttl_expired", why: expect.stringContaining("TTL has expired") }]]);
    run(q, DAY);
    expect(q.items()).toEqual([]);
    expect(queueNotes(q)).toContainEqual({ type: "queue_removed", item: id, why: "ttl_expired", ended: { reason: "ttl_expired", why: expect.stringContaining("TTL has expired") } });
    expect(sent).toEqual([]);
  });

  // proves D-390, D-398: a task whose record stops verifying can only fail (D-389's plan): the console shows its item
  // ended at once, with the reason and no remedy, and the next showing drops it, journalled, never sending it
  it("shows as ended an item whose record stops verifying, and drops it at the next showing", () => {
    const a = park(admit("task-a", "own_loop"), "fs.file.write");
    const q = queue();
    q.tick(now);
    expect(q.items().map((i) => i.id)).toEqual([a]);
    appendFileSync(join(layer.root, "tasks", createHash("sha256").update("task-a", "utf8").digest("hex"), "entries.jsonl"), "not a journal entry\n");
    q.tick(now + MIN);
    expect(q.view(now + MIN).map((i) => [i.id, i.status])).toEqual([[a, { kind: "ended", reason: "journal_unverifiable", why: expect.stringContaining("does not verify") }]]);
    run(q, DAY);
    expect(q.items()).toEqual([]);
    expect(queueNotes(q).filter((n) => n["type"] === "queue_removed")).toEqual([{ type: "queue_removed", item: a, why: "task_or_session_ended", ended: { reason: "journal_unverifiable", why: expect.stringContaining("does not verify") } }]);
    expect(sent).toEqual([]);
  });

  // proves §6.4, D-319: a park of a record never admitted, or admitted with no TTL, is seen and not enqueued, so no item
  // can wait for ever; thirty days pass with no digest for them
  it("enqueues no park of a refused admission or of one with no TTL", () => {
    layer.append("session-refused", "note", CLS, { type: "admission", outcome: "rejected", mode: "hook" }, NOTE);
    const refused = park("session-refused", "shell.run", "integrity_floor");
    layer.append("task-nottl", "note", { sensitivity: "internal", integrity: "operator" }, { type: "admission", outcome: "admitted", admitted_at: new Date(now).toISOString(), task: { budget: { turns: 5 } } }, NOTE);
    const nottl = park("task-nottl", "x.send");
    const q = queue();
    run(q, 30 * DAY, HOUR);
    expect(q.items()).toEqual([]);
    expect(sent).toEqual([]);
    const skipped = queueNotes(q).filter((n) => n["type"] === "queue_skipped");
    expect(skipped).toEqual(expect.arrayContaining([{ type: "queue_skipped", item: refused, why: "never_admitted" }, { type: "queue_skipped", item: nottl, why: "no_ttl" }]));
  });

  // proves §6.4, D-319, D-403: a park whose record cannot give its TTL (a stored payload of it cannot be read) is seen,
  // said, and not enqueued, so every item has a TTL and leaves by it at the latest
  it("enqueues no park whose record cannot give its TTL", () => {
    admit("task-a", "own_loop");
    const ref = readTrajectory(layer.root, "task-a")[0]?.payload_ref ?? "";
    const hex = ref.slice("sha256:".length);
    rmSync(join(layer.root, "blobs", "sha256", hex.slice(0, 2), hex.slice(2)));
    const a = park("task-a", "x.send");
    const q = queue();
    run(q, 2 * DAY, HOUR);
    expect(q.items()).toEqual([]);
    expect(sent).toEqual([]);
    expect(queueNotes(q)).toContainEqual({ type: "queue_skipped", item: a, why: "unreadable" });
  });

  // proves D-319: a park that identifies its call by call_seq takes that call's effect, and one that identifies none is
  // irreversible (JUNO cannot tell its effect)
  it("takes a park's effect only from its own call", () => {
    const id = admit("task-a", "own_loop");
    const unnamed = `${id}#${String(layer.append(id, "park", CLS, { reason: "integrity_floor" }, NOTE))}`;
    const q = queue();
    q.tick(now);
    expect(q.items().find((i) => i.id === unnamed)).toMatchObject({ irreversible: true });
  });

  // proves §6.4, D-320, D-398: at every showing, an item whose record stops verifying is shown ended (it can only fail),
  // never waiting for its TTL; an item whose record is intact is shown as needing a decision until its TTL, then ended;
  // the next showing drops both, journalled
  it("shows a broken record's item ended at once, and an intact one at its TTL", () => {
    const a = park(admit("task-a", "own_loop", 3 * HOUR), "fs.file.write");
    const b = park(admit("task-b", "own_loop", 3 * HOUR), "fs.file.write");
    const q = queue();
    q.tick(now);
    appendFileSync(join(layer.root, "tasks", createHash("sha256").update("task-a", "utf8").digest("hex"), "entries.jsonl"), "not a journal entry\n");
    q.tick(now + HOUR);
    expect(q.view(now + HOUR).map((i) => [i.id, i.status.kind])).toEqual([[a, "ended"], [b, "needs_decision"]]);
    expect(q.view(now + 3 * HOUR).map((i) => [i.id, i.status.kind === "ended" ? i.status.reason : i.status.kind])).toEqual([[a, "journal_unverifiable"], [b, "ttl_expired"]]);
    now += 3 * HOUR;
    run(q, DAY);
    expect(q.items()).toEqual([]);
    expect(queueNotes(q)).toContainEqual({ type: "queue_removed", item: b, why: "ttl_expired", ended: { reason: "ttl_expired", why: expect.stringContaining("TTL has expired") } });
  });

  // proves D-311: a resume does not take an item out; only a decision at the console, an end or the TTL does
  it("keeps an item after its task is resumed", () => {
    const a = park(admit("task-a", "own_loop"), "fs.file.write");
    layer.append("task-a", "resume", CLS, { changed: [] }, NOTE);
    const q = queue();
    q.tick(now);
    expect(q.items().map((i) => i.id)).toEqual([a]);
  });

  // proves D-311: being sent in a digest removes nothing; only a decision at the console does
  it("keeps an item after it is presented, and removes it when the console decides it", () => {
    const a = park(admit("task-a", "own_loop"), "fs.file.write");
    const q = queue();
    now = Date.parse("2026-12-01T18:00:00Z");
    q.tick(now);
    expect(sent).toHaveLength(1);
    expect(q.items().map((i) => i.id)).toEqual([a]);
    const surfaces = new Surfaces(layer);
    const console = surfaces.open("console", "operator", { journal_read: true });
    expect(q.clear(surfaces, console.id, [a])).toEqual([a]);
    expect(q.items()).toEqual([]);
    expect(queueNotes(q)).toContainEqual({ type: "queue_removed", item: a, why: "decided" });
  });
});

describe("§12, D-281: escalation", () => {
  // proves D-281: an item escalates once its task is in the last 10% of its TTL, never sooner, within the budget
  it("escalates in the last 10% of the TTL, never sooner", () => {
    const start = now;
    const a = park(admit("task-a", "own_loop", 100 * MIN), "fs.file.write");
    const q = queue();
    now = start + 89 * MIN;
    q.tick(now);
    expect(sent).toEqual([]);
    now = start + 90 * MIN;
    q.tick(now);
    expect(sent).toEqual([expect.objectContaining({ kind: "escalation", items: [expect.objectContaining({ id: a })] })]);
    q.tick(now + MIN);
    expect(sent).toHaveLength(1);
  });

  // proves D-280, D-281: an escalation is a message like any other; when the budget is spent it is not sent
  it("sends no escalation once the budget is spent", () => {
    const start = now;
    for (let i = 0; i < 4; i += 1) park(admit(`task-x${String(i)}`, "own_loop"), "x.send");
    park(admit("task-a", "own_loop", 100 * MIN), "fs.file.write");
    const q = queue();
    q.tick(now);
    expect(sent).toHaveLength(4);
    now = start + 95 * MIN;
    q.tick(now);
    expect(sent.filter((p) => p.kind === "escalation")).toEqual([]);
  });
});

describe("D-297, D-302: the rolling day and the digest's moment", () => {
  // proves D-297: no 24 hours, including those across midnight, hold more than the budget's messages
  it("holds the budget in every rolling 24 hours", () => {
    const q = queue();
    for (let hour = 0; hour < 72; hour += 1) {
      park(admit(`task-${String(hour)}`, "own_loop"), "x.send");
      park(admit(`task-w${String(hour)}`, "own_loop"), "fs.file.write");
      run(q, HOUR - MIN, 15 * MIN);
    }
    expect(sent.length).toBeGreaterThan(5);
    expect(maxInAnyDay(sent)).toBeLessThanOrEqual(5);
    // The hang guard is the measured work, not a machine's speed (D-471, D-654): 144 parks over three days are 2,557 file
    // flushes, counted with strace. Each is at least one write on the disk; at 300 writes a second (the operator's disk
    // shape, D-469) that is about 8.5 s, more than vitest's 5 s default, and three times that is 26 s.
  }, 30_000);

  // proves D-280, D-302, D-317: a day's digest due less than 24 hours after the last one waits until the 24 hours have
  // passed, the same day, and is never dropped
  it("sends a day's digest once the 24 hours allow, never dropping the day", () => {
    park(admit("task-a", "own_loop"), "fs.file.write");
    const q = queue();
    q.tick(Date.parse("2026-12-01T17:00:00Z"));
    now = Date.parse("2026-12-01T22:00:00Z");
    q.tick(now);
    expect(sent.map((p) => p.kind)).toEqual(["digest"]);
    now = Date.parse("2026-12-02T17:00:00Z");
    run(q, 7 * HOUR - MIN, MIN);
    expect(sent.map((p) => [p.kind, new Date(p.at).toISOString()])).toEqual([["digest", "2026-12-01T22:00:00.000Z"], ["digest", "2026-12-02T22:00:00.000Z"]]);
    expect(maxInAnyDay(sent)).toBeLessThanOrEqual(5);
  });

  // proves D-280, D-320: a day's digest held back past midnight by the 24 hours still goes, after midnight, for its day
  it("sends a day's digest after midnight when the 24 hours hold it back that long", () => {
    park(admit("task-a", "own_loop"), "fs.file.write");
    const q = queue();
    q.tick(Date.parse("2026-12-01T17:00:00Z"));
    now = Date.parse("2026-12-01T23:59:50Z");
    q.tick(now);
    expect(sent.map((p) => p.kind)).toEqual(["digest"]);
    now = Date.parse("2026-12-02T17:00:30Z");
    run(q, 8 * HOUR, MIN);
    expect(sent.map((p) => new Date(p.at).toISOString())).toEqual(["2026-12-01T23:59:50.000Z", "2026-12-03T00:00:30.000Z"]);
    expect(queueNotes(q).filter((n) => n["type"] === "digest_moment").map((n) => n["day"])).toEqual(["2026-12-01", "2026-12-02"]);
  });

  // proves D-302, D-280: the digest is sent at 18:00, at most once in any 24 hours, and not when the queue is empty
  it("sends the digest at its time, once a day, never for an empty queue", () => {
    const q = queue();
    now = Date.parse("2026-12-01T18:00:00Z");
    q.tick(now);
    expect(sent).toEqual([]);
    now = Date.parse("2026-12-01T19:00:00Z");
    park(admit("task-a", "own_loop"), "fs.file.write");
    q.tick(now);
    expect(sent).toEqual([]);
    now = Date.parse("2026-12-02T17:59:00Z");
    q.tick(now);
    expect(sent).toEqual([]);
    now = Date.parse("2026-12-02T18:00:00Z");
    q.tick(now);
    q.tick(now + 30 * MIN);
    expect(sent.map((p) => p.kind)).toEqual(["digest"]);
  });
});

describe("§12, D-277, D-316: queue.clear is the principal's", () => {
  // proves §12 Authority: clearing without the principal's console is refused and journalled
  it("refuses a clearance from the phone, a closed surface or no surface", () => {
    const a = park(admit("task-a", "own_loop"), "fs.file.write");
    const q = queue();
    q.tick(now);
    const surfaces = new Surfaces(layer);
    const phone = surfaces.open("phone", "operator", { journal_read: false });
    const closed = surfaces.open("console", "operator", { journal_read: true });
    surfaces.close(closed.id, "closed");
    for (const surface of [phone.id, closed.id, "surface-nobody"]) expect(() => q.clear(surfaces, surface, [a])).toThrow(SurfaceError);
    expect(q.items().map((i) => i.id)).toEqual([a]);
    expect(queueNotes(q).filter((n) => n["type"] === "queue_clear_refused")).toHaveLength(3);
  });
});

describe("D-316: the queue rebuilds from its own record", () => {
  // proves D-316: a restarted service keeps its items and the messages already sent, so its budget holds across a restart
  it("keeps its items and the day's messages across a restart", () => {
    for (let i = 0; i < 4; i += 1) park(admit(`task-x${String(i)}`, "own_loop"), "x.send");
    const first = queue();
    first.tick(now);
    expect(sent).toHaveLength(4);
    const second = queue();
    expect(second.items()).toHaveLength(4);
    expect(second.sent()).toHaveLength(4);
    park(admit("task-y", "own_loop"), "x.send");
    second.tick(now + MIN);
    expect(sent).toHaveLength(4);
    expect(queueRecordId(layer)).toBe(first.record);
  });
});

describe("D-322: a step reads only what was appended since the last one", () => {
  // Journals on a memory file system when the host has one, so a journal 100 times larger is built within the test's
  // limit; the queue's reading is the same on any file system.
  const base = (): string => (existsSync("/dev/shm") ? "/dev/shm" : tmpdir());

  /** A journal of `records` admitted records of `perRecord` entries each, with no park. */
  async function journalOf(records: number, perRecord: number): Promise<{ layer: SessionLayer; dir: string; entries: number }> {
    const at = mkdtempSync(join(base(), "juno-feed-"));
    mkdirSync(join(at, "work"));
    const big = await openTestLayer("hook", { journal: join(at, "journal"), workspaces: [join(at, "work")], clock: () => new Date(now) });
    for (let r = 0; r < records; r += 1) {
      const id = `task-${String(r)}`;
      big.append(id, "note", { sensitivity: "internal", integrity: "operator" }, { type: "admission", outcome: "admitted", admitted_at: new Date(now).toISOString(), task: { ttl: 7 * DAY, budget: { turns: 100 } } }, NOTE);
      for (let e = 1; e < perRecord; e += 1) big.append(id, "note", CLS, { type: "context", n: e }, NOTE);
    }
    return { layer: big, dir: at, entries: records * perRecord };
  }

  /** The feed's work for a step after `fresh` new entries: one new parked record and one entry in an old record. */
  function workPerNewEntry(on: SessionLayer): { entries: number; records: number; millis: number } {
    const q = new DecisionQueue(on, { notifier: { send: () => undefined }, sideEffect: () => "write", utcOffsetMinutes: 0 });
    q.tick(now);
    on.append("task-new", "note", { sensitivity: "internal", integrity: "operator" }, { type: "admission", outcome: "admitted", admitted_at: new Date(now).toISOString(), task: { ttl: 7 * DAY, budget: { turns: 100 } } }, NOTE);
    on.append("task-new", "park", CLS, { reason: "awaiting_grant", capability: "fs.file.write" }, NOTE);
    on.append("task-0", "note", CLS, { type: "context", n: -1 }, NOTE);
    const started = performance.now();
    q.tick(now + MIN);
    const millis = performance.now() - started;
    expect(q.items().map((item) => item.record)).toEqual(["task-new"]);
    return { ...q.feedStats, millis };
  }

  // proves D-322 (operator ruling): a step's work grows with the entries appended since the last step, never with the
  // journal's length: on a journal 100 times larger, a step after the same 3 new entries reads the same 3 entries from
  // the same 2 records
  it("does the same work per new entry on a journal 100 times larger", async () => {
    const small = await journalOf(3, 10);
    const large = await journalOf(30, 100);
    try {
      expect(large.entries).toBeGreaterThanOrEqual(100 * small.entries);
      const onSmall = workPerNewEntry(small.layer);
      const onLarge = workPerNewEntry(large.layer);
      expect(onSmall).toMatchObject({ entries: 3, records: 2 });
      expect(onLarge).toMatchObject({ entries: 3, records: 2 });
    } finally {
      for (const j of [small, large]) {
        j.layer.releaseLock();
        rmSync(j.dir, { recursive: true, force: true });
      }
    }
    // The hang guard is the measured work (D-471, D-687): writing and flushing the journal of 3,000 entries took 12.7 s
    // on GitHub's macOS machine (run 51316130306), the slowest it has run on; three times that is 38 s, and it gets the
    // 46 s of its neighbours.
  }, 46_000);

  // proves D-322, D-403 (round 12 of PR #80, F3: the class D-322 closed): a step asks a task's plan (a read of its whole
  // record) only when something could have changed what it would send: never again for an item it found running or of
  // unknown status until that task's record grows or the item's TTL passes, and never when no interruption can be spent;
  // so on a record of 3,000 entries, fifty quiet steps read no record at all
  it("reads no task record in quiet steps, however long the record, and none when the budget is spent", async () => {
    const j = await journalOf(1, 3000);
    try {
      const own = (id: string): void => void j.layer.append(id, "note", { sensitivity: "internal", integrity: "operator" }, { type: "admission", outcome: "admitted", admitted_at: new Date(now).toISOString(), task: { ttl: 7 * DAY, budget: { turns: 100 } } }, NOTE);
      // A running task's irreversible park (it was resumed), on the long record: never sent, so asked once.
      j.layer.append("task-0", "park", CLS, { reason: "awaiting_grant", capability: "x.send" }, NOTE);
      j.layer.append("task-0", "resume", CLS, { changed: [] }, NOTE);
      const q = new DecisionQueue(j.layer, { notifier: { send: () => undefined }, sideEffect: (id) => EFFECTS[id] ?? null, utcOffsetMinutes: 0, parameters: queueParameters({ budget: 2 }) });
      q.tick(now);
      expect(q.view(now).map((item) => item.status.kind)).toEqual(["running"]);
      for (let step = 1; step <= 50; step += 1) {
        q.tick(now + step * MIN);
        expect(q.planStats.plans, `quiet step ${String(step)}`).toBe(0);
      }
      // The record grows by an entry the plan does not read: nothing is asked (D-404).
      j.layer.append("task-0", "note", CLS, { type: "context", n: -1 }, NOTE);
      q.tick(now + 51 * MIN);
      expect(q.planStats.plans).toBe(0);
      // By an entry the plan reads (a state note; the task still runs): asked afresh, once.
      j.layer.append("task-0", "note", CLS, { type: "state", from: "running", to: "running", reason: "checkpoint" }, NOTE);
      q.tick(now + 51.5 * MIN);
      expect(q.planStats.plans).toBe(1);
      expect(q.view(now + 51.5 * MIN).map((item) => item.status.kind)).toEqual(["running"]);
      // The budget is spent (one normal message a day with a budget of 2): further decisions are not weighed at all.
      own("task-a");
      j.layer.append("task-a", "park", CLS, { reason: "awaiting_grant", capability: "x.send" }, NOTE);
      own("task-b");
      j.layer.append("task-b", "park", CLS, { reason: "awaiting_grant", capability: "x.send" }, NOTE);
      q.tick(now + 52 * MIN);
      expect(q.sent().filter((p) => p.kind === "individual")).toHaveLength(1);
      for (let step = 53; step <= 80; step += 1) {
        q.tick(now + step * MIN);
        expect(q.planStats.plans, `spent budget, step ${String(step)}`).toBe(0);
      }
    } finally {
      j.layer.releaseLock();
      rmSync(j.dir, { recursive: true, force: true });
    }
    // The hang guard is the measured work (D-471, D-654, D-687): 2.0 s of computing at half of one CPU with the journal
    // in memory (verify-slow); on Windows, which has no such folder, the 3,000 entries are written to a disk: 15.2 s on
    // GitHub's Windows 11 ARM64 machine, the slowest supported one for this. Three times that is 46 s.
  }, 46_000);

  // proves D-322, D-404 (round 13 of PR #80: round 12's F3 closed): a running task's record grows every step, and the
  // queue weighs its irreversible item every step; yet it asks the task's plan only when an entry the plan reads is
  // appended, so its per-step plan work is the same, none, on a record of 30 entries and on one of 3,000; an entry the
  // plan reads (the task fails) is asked once, and the item is dropped
  it("asks no plan for a running task's ordinary entries, the same on a record 100 times longer", async () => {
    const work = async (entries: number): Promise<number[]> => {
      const j = await journalOf(1, entries);
      try {
        j.layer.append("task-0", "park", CLS, { reason: "awaiting_grant", capability: "x.send" }, NOTE);
        j.layer.append("task-0", "resume", CLS, { changed: [] }, NOTE);
        const q = new DecisionQueue(j.layer, { notifier: { send: () => undefined }, sideEffect: (id) => EFFECTS[id] ?? null, utcOffsetMinutes: 0 });
        q.tick(now);
        expect(q.view(now).map((item) => item.status.kind)).toEqual(["running"]);
        const plans: number[] = [];
        for (let step = 1; step <= 30; step += 1) {
          j.layer.append("task-0", "note", CLS, { type: "context", n: step }, NOTE);
          j.layer.append("task-0", "note", CLS, { type: "turn", n: step }, NOTE);
          q.tick(now + step * MIN);
          plans.push(q.planStats.plans);
        }
        j.layer.append("task-0", "note", CLS, { type: "state", to: "failed", reason: "failed in the test" }, NOTE);
        q.tick(now + 31 * MIN);
        plans.push(q.planStats.plans);
        expect(q.items()).toEqual([]);
        return plans;
      } finally {
        j.layer.releaseLock();
        rmSync(j.dir, { recursive: true, force: true });
      }
    };
    const expected = [...Array.from({ length: 30 }, () => 0), 1];
    expect(await work(30)).toEqual(expected);
    expect(await work(3000)).toEqual(expected);
    // The hang guard is the measured work (D-471, D-654, D-687): 2.0 s of computing at half of one CPU with the journal
    // in memory (verify-slow); on Windows, which has no such folder, the 3,000 entries are written to a disk: 15.2 s on
    // GitHub's Windows 11 ARM64 machine, the slowest supported one for this. Three times that is 46 s.
  }, 46_000);

  // proves D-322: a restarted queue reads the verified journal once, then only what is new
  it("rebuilds once from the journal after a restart, then reads only what is new", async () => {
    const j = await journalOf(4, 5);
    try {
      new DecisionQueue(j.layer, { notifier: { send: () => undefined }, sideEffect: () => "write", utcOffsetMinutes: 0 }).tick(now);
      const restarted = new DecisionQueue(j.layer, { notifier: { send: () => undefined }, sideEffect: () => "write", utcOffsetMinutes: 0 });
      restarted.tick(now);
      expect(restarted.feedStats.entries).toBeGreaterThan(0);
      j.layer.append("task-1", "note", CLS, { type: "context", n: 99 }, NOTE);
      restarted.tick(now + MIN);
      expect(restarted.feedStats).toEqual({ entries: 1, records: 1 });
    } finally {
      j.layer.releaseLock();
      rmSync(j.dir, { recursive: true, force: true });
    }
  });
});

describe("§8.4, D-282, D-327: the override rate has a response", () => {
  function override(task: string, check: string, at: number, justification: string): void {
    now = at;
    layer.append(task, "override", CLS, { overridden_check: check, acknowledged_at: new Date(at).toISOString(), justification }, NOTE);
  }

  // proves §8.4, D-282: 3 overrides of one check in 7 days produce one policy-review artifact naming the check, the tasks
  // and the justifications; 2 produce none
  it("journals one policy review at 3 overrides of one check in 7 days, none at 2", () => {
    const start = now;
    for (const id of ["task-a", "task-b", "task-c"]) admit(id, "own_loop");
    override("task-a", "budget_exceeded", start, "first");
    override("task-b", "budget_exceeded", start + DAY, "second");
    const q = queue();
    q.tick(now);
    expect(q.reviews()).toEqual([]);
    override("task-c", "budget_exceeded", start + 6 * DAY, "third");
    override("task-c", "budget_exceeded", start + 6 * DAY + HOUR, "fourth");
    q.tick(now);
    expect(q.reviews()).toEqual([expect.objectContaining({ check: "budget_exceeded", tasks: ["task-a", "task-b", "task-c"], justifications: ["first", "second", "third"], addressed: false })]);
    expect(queueNotes(q).filter((n) => n["type"] === "policy_review")).toHaveLength(1);
  });

  // proves §8.4, D-330: the count goes by the Overrides' times, whatever order their records are read in
  it("counts by time, not by the order records are read", () => {
    const start = now;
    for (const id of ["task-a", "task-b", "task-c"]) admit(id, "own_loop");
    // Records are read in id order (task-a first); the Overrides happened task-b, task-c, then task-a.
    override("task-b", "budget_exceeded", start, "b");
    override("task-c", "budget_exceeded", start + DAY, "c");
    override("task-a", "budget_exceeded", start + 2 * DAY, "a");
    const q = queue();
    q.tick(now);
    expect(q.reviews()).toEqual([expect.objectContaining({ check: "budget_exceeded", justifications: ["b", "c", "a"] })]);
  });

  // proves §8.4: 3 overrides spread over more than 7 days produce no review
  it("produces none for 3 overrides spread over more than 7 days", () => {
    const start = now;
    admit("task-a", "own_loop");
    for (const day of [0, 4, 8]) override("task-a", "rejection_limit", start + day * DAY, `day ${String(day)}`);
    const q = queue();
    q.tick(now);
    expect(q.reviews()).toEqual([]);
  });

  // proves §8.4, D-280, D-297: a review due while the day's budget is spent waits, visible in the queue's reviews, and is
  // presented once a message's room frees, counted like any message
  it("holds a due review while the budget is spent, then presents it within the budget", () => {
    const start = now;
    admit("task-a", "own_loop");
    for (const hour of [0, 1, 2]) override("task-a", "routing_unavailable", start + hour * HOUR, "x");
    const q = queue({ budget: 2 });
    q.tick(now);
    // The one normal message of the day goes to an irreversible item, just before the review falls due.
    now = start + 14 * DAY + 2 * HOUR;
    park(admit("task-x", "own_loop"), "x.send");
    q.tick(now);
    expect(sent.filter((p) => p.slot === "normal").map((p) => p.kind)).toEqual(["individual"]);
    expect(q.reviews()).toEqual([expect.objectContaining({ check: "routing_unavailable", addressed: false })]);
    now += DAY;
    q.tick(now);
    expect(sent.filter((p) => p.slot === "normal").map((p) => p.kind)).toEqual(["individual", "policy_review"]);
    expect(maxInAnyDay(sent.filter((p) => p.slot === "normal"))).toBeLessThanOrEqual(1);
  });

  // proves §8.4, D-327, D-338 (review round 6 of PR #78): a queue rebuilt after a restart marks presented only the review
  // it presented, so a later review of the same check is still presented on its own, once
  it("still presents a later review of the same check after a restart", () => {
    const start = now;
    admit("task-a", "own_loop");
    for (const hour of [0, 1, 2]) override("task-a", "budget_exceeded", start + hour * HOUR, "first run");
    for (const hour of [0, 1, 2]) override("task-a", "budget_exceeded", start + 10 * DAY + hour * HOUR, "second run");
    const q = queue();
    q.tick(start + 10 * DAY + 3 * HOUR);
    expect(q.reviews()).toHaveLength(2);
    now = start + 15 * DAY;
    q.tick(now);
    expect(sent.filter((p) => p.kind === "policy_review")).toHaveLength(1);
    // The queue restarts: a new one rebuilds from its record.
    const again = queue();
    for (now = start + 15 * DAY; now <= start + 30 * DAY; now += 6 * HOUR) again.tick(now);
    const reviews = sent.filter((p) => p.kind === "policy_review");
    expect(reviews).toHaveLength(2);
    expect(reviews.map((p) => p.review_at)).toEqual([start + 2 * HOUR, start + 10 * DAY + 2 * HOUR]);
  });

  // proves §8.4, D-280: a review left unaddressed two windows is presented on its own, within the budget; one addressed
  // at the console is not; addressing it from the phone is refused
  it("presents an unaddressed review after two windows, and none once the console addressed it", () => {
    const start = now;
    admit("task-a", "own_loop");
    for (const hour of [0, 1, 2]) override("task-a", "sensitivity_ceiling", start + hour * HOUR, "x");
    const q = queue();
    q.tick(now);
    now = start + 14 * DAY - HOUR;
    q.tick(now);
    expect(sent.filter((p) => p.kind === "policy_review")).toEqual([]);
    now = start + 14 * DAY + 2 * HOUR;
    q.tick(now);
    expect(sent.filter((p) => p.kind === "policy_review")).toEqual([expect.objectContaining({ slot: "normal", review: "sensitivity_ceiling" })]);
    const surfaces = new Surfaces(layer);
    const phone = surfaces.open("phone", "operator", { journal_read: false });
    expect(() => q.addressReview(surfaces, phone.id, "sensitivity_ceiling")).toThrow(SurfaceError);
    const console = surfaces.open("console", "operator", { journal_read: true });
    expect(q.addressReview(surfaces, console.id, "sensitivity_ceiling")).toBe(1);
    expect(q.reviews()).toEqual([expect.objectContaining({ addressed: true })]);
  });
});
