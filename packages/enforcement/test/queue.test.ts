import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SideEffect } from "../../contracts/src/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { DecisionQueue, type Presentation, type SessionLayer, SurfaceError, Surfaces, queueRecordId } from "../src/index.js";
import { openTestLayer } from "./layer.js";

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
  return new DecisionQueue(layer, { notifier: { send: (p) => { sent.push(p); } }, sideEffect: (id) => EFFECTS[id] ?? null, utcOffsetMinutes: 0, ...options });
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
  });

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

  // proves §6.4, D-311: an item leaves the queue when its TTL expires, journalled; a task that ends takes its item out
  it("removes an item at its TTL and when its task ends, and for nothing else", () => {
    const a = park(admit("task-a", "own_loop", 3 * HOUR), "fs.file.write");
    const b = park(admit("task-b", "own_loop"), "fs.file.write");
    const q = queue();
    q.tick(now);
    expect(q.items().map((i) => i.id)).toEqual([a, b]);
    now += 3 * HOUR;
    q.tick(now);
    expect(q.items().map((i) => i.id)).toEqual([b]);
    // D-390: shown as ended, with the plan's reason (D-389).
    const endedA = { reason: "ttl_expired", why: expect.stringContaining("TTL has expired") };
    expect(queueNotes(q)).toContainEqual({ type: "queue_removed", item: a, why: "ttl_expired", ended: endedA, ended_item: { id: a, record: "task-a", park_seq: expect.any(Number), park_reason: "awaiting_grant", ended: endedA } });
    end("task-b");
    q.tick(now);
    expect(q.items()).toEqual([]);
    const endedB = { reason: "failed", why: expect.stringContaining("the task has ended (failed)") };
    expect(queueNotes(q)).toContainEqual({ type: "queue_removed", item: b, why: "task_or_session_ended", ended: endedB, ended_item: { id: b, record: "task-b", park_seq: expect.any(Number), park_reason: "awaiting_grant", ended: endedB } });
    // D-390: both are shown as ended, with their reason and no remedy.
    expect(q.ended().map((e) => [e.id, e.ended.reason])).toEqual([[a, "ttl_expired"], [b, "failed"]]);
    expect(JSON.stringify(q.ended())).not.toMatch(/remedy|fails on its next resume/);
  });

  // proves §6.4: a task parked past its TTL is failed by the shared layer (its TTL has expired, so no call of it may
  // start), and the queue removes its item at the TTL, journalled
  it("fails a task parked past its TTL and removes its item", () => {
    const ttl = 2 * HOUR;
    const session = layer.admit("session-ttl", { rejection_limit: 3, ttl, budget: { tokens: 0, currency: 0, wall_clock_ms: ttl, turns: 10 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" }, { dataClass: { sensitivity: "internal", integrity: "operator" }, actor: "juno.test", now: () => now, payload: { mode: "hook", admitted_at: new Date(now).toISOString(), task: { ttl, budget: { turns: 10 } } } });
    const parked = session.park("awaiting_grant", true, CLS, "juno.test", { capability: "cc.read" });
    const q = queue();
    q.tick(now);
    expect(q.items().map((i) => i.id)).toEqual([`session-ttl#${String(parked.seq)}`]);
    now += ttl;
    expect(session.expired()).toBe(true);
    q.tick(now);
    expect(q.items()).toEqual([]);
    const ended = { reason: "ttl_expired", why: expect.stringContaining("TTL has expired") };
    expect(queueNotes(q)).toContainEqual({ type: "queue_removed", item: `session-ttl#${String(parked.seq)}`, why: "ttl_expired", ended, ended_item: { id: `session-ttl#${String(parked.seq)}`, record: "session-ttl", park_seq: parked.seq, park_reason: "awaiting_grant", ended } });
  });

  // proves D-390 (operator ruling, superseding D-318's "its item stays" for a record that stops verifying): a task whose
  // record stops verifying can only fail (D-389's plan), so its park no longer needs a decision: it leaves the queue,
  // journalled, and is shown as ended, with the reason and no remedy
  it("shows as ended an item whose record stops verifying", () => {
    const a = park(admit("task-a", "own_loop"), "fs.file.write");
    const q = queue();
    q.tick(now);
    expect(q.items().map((i) => i.id)).toEqual([a]);
    appendFileSync(join(layer.root, "tasks", createHash("sha256").update("task-a", "utf8").digest("hex"), "entries.jsonl"), "not a journal entry\n");
    q.tick(now + MIN);
    expect(q.items()).toEqual([]);
    const ended = { reason: "journal_unverifiable", why: expect.stringContaining("does not verify") };
    const endedItem = { id: a, record: "task-a", park_seq: expect.any(Number), park_reason: "awaiting_grant", ended };
    expect(queueNotes(q).filter((n) => n["type"] === "queue_removed")).toEqual([{ type: "queue_removed", item: a, why: "task_or_session_ended", ended, ended_item: endedItem }]);
    expect(q.ended()).toEqual([endedItem]);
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

  // proves D-319: a park that identifies its call by call_seq takes that call's effect, and one that identifies none is
  // irreversible (JUNO cannot tell its effect)
  it("takes a park's effect only from its own call", () => {
    const id = admit("task-a", "own_loop");
    const unnamed = `${id}#${String(layer.append(id, "park", CLS, { reason: "integrity_floor" }, NOTE))}`;
    const q = queue();
    q.tick(now);
    expect(q.items().find((i) => i.id === unnamed)).toMatchObject({ irreversible: true });
  });

  // proves §6.4, D-320, D-390: an item whose record stops verifying leaves at once (it can only fail), never waiting for
  // its TTL; and an item whose record is intact still leaves at its TTL, journalled
  it("removes a broken record's item at once, and an intact one at its TTL", () => {
    park(admit("task-a", "own_loop", 3 * HOUR), "fs.file.write");
    const b = park(admit("task-b", "own_loop", 3 * HOUR), "fs.file.write");
    const q = queue();
    q.tick(now);
    appendFileSync(join(layer.root, "tasks", createHash("sha256").update("task-a", "utf8").digest("hex"), "entries.jsonl"), "not a journal entry\n");
    q.tick(now + HOUR);
    expect(q.items().map((i) => i.id)).toEqual([b]);
    q.tick(now + 3 * HOUR);
    expect(q.items()).toEqual([]);
    const ended = { reason: "ttl_expired", why: expect.stringContaining("TTL has expired") };
    expect(queueNotes(q)).toContainEqual({ type: "queue_removed", item: b, why: "ttl_expired", ended, ended_item: { id: b, record: "task-b", park_seq: expect.any(Number), park_reason: "awaiting_grant", ended } });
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
  });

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

describe("D-390, D-394: the parks shown as ended are the queue's own record's, across a restart", () => {
  // proves D-390, D-394 (round 9 of PR #80, F1): a park first seen with its task's plan already "fail" (here its TTL ran
  // out before the queue read it) is shown as ended, with its reason, not only skipped; and a restarted service shows
  // exactly the ended parks the first one showed, both kinds, rebuilt from the queue's own record
  it("lists a park first seen already ended, and keeps every ended park across a restart", () => {
    const late = park(admit("task-late", "own_loop", 2 * HOUR), "fs.file.write", "scope_violation");
    const early = park(admit("task-early", "own_loop", 6 * HOUR), "fs.file.write");
    now += 3 * HOUR;
    const first = queue();
    first.tick(now);
    expect(first.items().map((i) => i.id)).toEqual([early]);
    expect(first.ended()).toEqual([{ id: late, record: "task-late", park_seq: expect.any(Number), park_reason: "scope_violation", ended: { reason: "ttl_expired", why: expect.stringContaining("TTL has expired") } }]);
    expect(queueNotes(first)).toContainEqual(expect.objectContaining({ type: "queue_skipped", item: late, why: "ended" }));
    now += 4 * HOUR;
    first.tick(now);
    expect(first.items()).toEqual([]);
    expect(first.ended().map((e) => [e.id, e.ended.reason])).toEqual([[late, "ttl_expired"], [early, "ttl_expired"]]);
    // A restarted service: the same ended parks, in the same order, before and after its first step.
    const second = queue();
    expect(second.ended()).toEqual(first.ended());
    second.tick(now + MIN);
    expect(second.ended()).toEqual(first.ended());
    expect(second.items()).toEqual([]);
  });
});

describe("§6.4, D-320, D-394: every item is planned, whatever the queue holds of its record", () => {
  const recordDir = (id: string): string => join(layer.root, "tasks", createHash("sha256").update(id, "utf8").digest("hex"));
  const reopen = async (): Promise<void> => {
    layer.releaseLock();
    layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [join(dir, "work")], clock: () => new Date(now) });
  };

  // proves §6.4, D-320, D-394 (round 10 of PR #80): after a restart, an item whose task's record is gone (its directory
  // removed while the service was down) no longer waits: the record no longer verifies, so the task can only fail, and the
  // item is shown as ended at once, with that reason; in ten days it is never presented, and it is gone at its TTL
  it("shows as ended, at once, an item whose record is gone after a restart, and never presents it", async () => {
    const a = park(admit("task-a", "own_loop", 3 * HOUR), "fs.file.write");
    const b = park(admit("task-b", "own_loop", 3 * HOUR), "fs.file.write");
    queue().tick(now);
    await reopen();
    rmSync(recordDir("task-a"), { recursive: true, force: true });
    const q = queue();
    expect(q.items().map((i) => i.id)).toEqual([a, b]);
    sent.length = 0;
    q.tick(now + MIN);
    expect(q.items().map((i) => i.id)).toEqual([b]);
    expect(q.ended()).toEqual([{ id: a, record: "task-a", park_seq: expect.any(Number), park_reason: "awaiting_grant", ended: { reason: "journal_unverifiable", why: expect.stringContaining("does not verify") } }]);
    now += MIN;
    run(q, 10 * DAY, HOUR);
    expect(q.items()).toEqual([]);
    expect(sent.flatMap((p) => p.items.map((i) => i.id))).not.toContain(a);
    expect(q.ended().map((e) => [e.id, e.ended.reason])).toEqual([[a, "journal_unverifiable"], [b, "ttl_expired"]]);
  });

  // proves §6.4, D-320, D-394: across a restart, with the clock past the TTL, an intact record's item leaves at its TTL on
  // the first step, by the plan, as before the restart
  it("removes at its TTL, on the first step after a restart, an intact record's item", async () => {
    const a = park(admit("task-a", "own_loop", 3 * HOUR), "fs.file.write");
    queue().tick(now);
    await reopen();
    now += 3 * HOUR;
    const q = queue();
    q.tick(now);
    expect(q.items()).toEqual([]);
    expect(q.ended().map((e) => [e.id, e.ended.reason])).toEqual([[a, "ttl_expired"]]);
  });

  // proves D-320, D-394 (the class closed): the queue's settling plans every item it holds and skips none, and the plan
  // of an item whose record's admission the queue has not read is made from the facts the item carries, so no check on
  // what the queue holds of a record can stand ahead of an item's time limit
  it("settles every item by its plan, and plans an item without its record from the item's own facts", () => {
    const source = readFileSync(new URL("../src/queue.ts", import.meta.url), "utf8");
    const settle = source.slice(source.indexOf("  #settle(now: number): void {"), source.indexOf("\n  }\n", source.indexOf("  #settle(now: number): void {")));
    expect(settle).toContain("for (const item of [...this.#items.values()]) {");
    expect(settle).toContain("const plan = this.#plan(item, now);");
    expect(settle).not.toMatch(/continue|return;|#records/);
    const plan = source.slice(source.indexOf("  #plan(item: QueueItem, now: number): ResumePlan {"), source.indexOf("\n  }\n", source.indexOf("  #plan(item: QueueItem, now: number): ResumePlan {")));
    expect(plan).toMatch(/state\.fold\.admission !== undefined \? state\.fold : admittedFold\(/);
    expect(plan).not.toMatch(/return (?!this\.#planFold)/);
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
  });

  // proves D-322, D-394 (round 9 of PR #80, F2): the queue keeps, of a record's entries, only the plan's fold of them
  // (D-389): no list of entries or payloads, so one more entry costs the same, and a step's plan of each item reads its
  // fold alone, however long the journal is
  it("keeps no entry of a record: the plan's facts are a fold of them", () => {
    const source = readFileSync(new URL("../src/queue.ts", import.meta.url), "utf8");
    const recordState = source.slice(source.indexOf("type RecordState = {"), source.indexOf("};", source.indexOf("type RecordState = {")));
    expect(recordState).toMatch(/fold: ResumeFold;/);
    expect(recordState).not.toMatch(/\[\]|readonly unknown|payload/);
    expect(source).toMatch(/foldResumeEntry\(state\.fold, entry, payload\)/);
    expect(source).toMatch(/return planResume\(resumeFactsOfFold\(fold, verifies, now\)\);/);
    expect(source).toMatch(/this\.#planFold\(state\.fold, state\.verifies, this\.#now\)/);
    expect(source).not.toMatch(/resumeFactsOf\(|\.entries\.push\(/);
  });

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
