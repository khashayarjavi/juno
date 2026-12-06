import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readTrajectory } from "../../journal/src/index.js";
import { DecisionQueue, JournalRead, type Presentation, STATUS_UNKNOWN, type SessionLayer, type ShownStatus, Surfaces, planResume, resumeFactsOf } from "../src/index.js";
import { openTestLayer } from "./layer.js";

/**
 * Operator rulings D-397 to D-399 (from D-396): the decision queue keeps no model of a task's state. Whatever it shows or
 * sends of a task (the console's list, the digest, every message) is the task's plan (D-389), asked at the moment of
 * showing; a plan that cannot be read is "status unknown, check the console", never sent as needing a decision.
 *
 * This differential test drives journals through every kind of event a task's record meets (admission, park, resume,
 * failure, stop for good, time passing past a TTL), round 11's two cases (a record named with no entries, later admitted
 * again; a stored admission that cannot be read) and a crash (the service and its layer started afresh) at every point,
 * and checks after every event: what the console's list says of each item, and what every message the queue sent says of
 * each item it lists, equals what the plan says of that task at that moment.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-01T09:00:00Z");
const NOTE = { actor: "juno.test" };
const CLS = { sensitivity: "internal", integrity: "derived" } as const;
const EFFECTS: Readonly<Record<string, "write" | "irreversible">> = { "fs.file.write": "write", "x.send": "irreversible" };

type Task = "t1" | "t2" | "h1";
type Event =
  | { readonly k: "admit"; readonly t: Task; readonly ttlH: number }
  | { readonly k: "park"; readonly t: Task; readonly irreversible: boolean }
  | { readonly k: "resume" | "fail" | "stop"; readonly t: Task }
  | { readonly k: "time"; readonly h: number }
  | { readonly k: "tick" }
  | { readonly k: "crash" }
  /** Round 11 F1: a crash leaves the record named in the journal's own record with no entries (D-202). */
  | { readonly k: "empty"; readonly t: Task }
  /** Round 11 F2: the record's stored admission can no longer be read. */
  | { readonly k: "lose_admission"; readonly t: Task };

let dir: string;
let now: number;
let layer: SessionLayer;
let queue: DecisionQueue;
let sent: Presentation[];
/** A payload was made unreadable, so a start may be refused (D-204). */
let lostPayload: boolean;

const recordDir = (id: string): string => join(layer.root, "tasks", createHash("sha256").update(id, "utf8").digest("hex"));
const open = async (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [join(dir, "work")], clock: () => new Date(now) });
const newQueue = (): DecisionQueue => new DecisionQueue(layer, { notifier: { send: (p) => void sent.push(p) }, sideEffect: (id) => EFFECTS[id] ?? null, utcOffsetMinutes: 0 });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-queue-plan-"));
  mkdirSync(join(dir, "work"));
  now = T0;
  sent = [];
  lostPayload = false;
  layer = await open();
  queue = newQueue();
});
afterEach(() => {
  layer.releaseLock();
  rmSync(dir, { recursive: true, force: true });
});

/**
 * What the plan says of a task at this moment, as a screen of the queue must show it (D-398). The plan is read from the
 * task's record as the journal holds it now; it cannot be read when the journal does not name the record, a stored
 * payload of it cannot be read, or it holds no admission.
 */
function planNow(record: string): ReturnType<typeof planResume> | null {
  if (!layer.journalRecords().includes(record)) return null;
  const entries = layer.verifiedRecord(record);
  if (entries === null) return planResume(resumeFactsOf([], false, now));
  if (entries.some(({ payload }) => payload === undefined)) return null;
  const admitted = entries.some(({ entry, payload }) => entry.kind === "note" && (payload as Record<string, unknown>)["type"] === "admission" && (payload as Record<string, unknown>)["outcome"] === "admitted");
  return admitted ? planResume(resumeFactsOf(entries, true, now)) : null;
}
function expected(record: string, informational: boolean): ShownStatus {
  const plan = planNow(record);
  if (plan === null) return { kind: "unknown", why: STATUS_UNKNOWN };
  if (plan.kind === "fail" || plan.kind === "ended") return { kind: "ended", reason: plan.reason, why: plan.why };
  if (plan.kind === "running") return { kind: "running", why: plan.why };
  return informational ? { kind: "informational" } : { kind: "needs_decision" };
}

const recordOf = (item: string): string => item.slice(0, item.lastIndexOf("#"));

/** Every screen and message of the queue, now, says of each task what its plan says now. */
function checkScreens(): void {
  for (const item of queue.view(now)) expect(item.status, `console list: ${item.id}`).toEqual(expected(item.record, item.informational));
}
function checkMessages(messages: readonly Presentation[], removed: readonly Record<string, unknown>[]): void {
  for (const message of messages) {
    for (const listed of message.items) {
      const status = expected(recordOf(listed.id), listed.informational);
      expect(listed.status, `${message.kind}: ${listed.id}`).toEqual(status);
      // Never an ended task's item; an interruption of its own only for a decision the plan shows pending.
      expect(listed.status.kind).not.toBe("ended");
      if (message.kind === "individual" || message.kind === "escalation") expect(listed.status.kind).toBe("needs_decision");
    }
  }
  // An item the queue dropped at a showing was dropped because the plan said its task had ended, with its reason.
  for (const note of removed) {
    if (note["why"] === "decided") continue;
    const status = expected(recordOf(String(note["item"])), false);
    expect(status.kind, `dropped: ${String(note["item"])}`).toBe("ended");
    if (status.kind === "ended") expect(note["ended"]).toEqual({ reason: status.reason, why: status.why });
  }
}

function queueNotes(): Record<string, unknown>[] {
  return readTrajectory(layer.root, queue.record).map((entry) => {
    const blob = layer.verifiedRecord(queue.record)?.find((recovered) => recovered.entry.seq === entry.seq)?.payload;
    return (blob ?? {}) as Record<string, unknown>;
  });
}

/** A crash: the service and its layer are started afresh. Answers false when the start is refused (D-204). */
async function crash(): Promise<boolean> {
  layer.releaseLock();
  try {
    layer = await open();
  } catch (error: unknown) {
    // Only a journal one of whose payloads was made unreadable may be refused at start; nothing is then shown at all.
    if (!lostPayload) throw error;
    layer = await openTestLayer("hook", { journal: join(dir, "journal-fresh"), workspaces: [join(dir, "work")], clock: () => new Date(now) });
    return false;
  }
  queue = newQueue();
  return true;
}

/** Applies one event and checks every screen and message after it. Answers false when the service could not start. */
async function apply(event: Event): Promise<boolean> {
  switch (event.k) {
    case "admit":
      layer.append(event.t, "note", { sensitivity: "internal", integrity: "operator" }, { type: "admission", outcome: "admitted", ...(event.t === "h1" ? { mode: "hook" } : {}), admitted_at: new Date(now).toISOString(), task: { id: event.t, ttl: event.ttlH * HOUR, budget: { turns: 10 } } }, NOTE);
      break;
    case "park":
      layer.append(event.t, "park", CLS, { reason: "awaiting_grant", capability: event.irreversible ? "x.send" : "fs.file.write", overridable: true, task: event.t, at: now }, NOTE);
      break;
    case "resume":
      layer.append(event.t, "resume", CLS, { changed: [], task: event.t, at: now }, NOTE);
      break;
    case "fail":
      layer.append(event.t, "note", CLS, { type: "state", to: "failed", reason: "failed in the test", task: event.t, at: now }, NOTE);
      break;
    case "stop":
      layer.append(event.t, "note", CLS, { type: "stopped", reason: "anchor_unavailable", task: event.t, at: now }, NOTE);
      break;
    case "time":
      now += event.h * HOUR;
      break;
    case "tick": {
      const before = sent.length;
      const removedBefore = queueNotes().filter((n) => n["type"] === "queue_removed").length;
      queue.tick(now);
      checkMessages(sent.slice(before), queueNotes().filter((n) => n["type"] === "queue_removed").slice(removedBefore));
      break;
    }
    case "crash":
      if (!(await crash())) return false;
      break;
    case "empty":
      if (!(await crash())) return false;
      rmSync(recordDir(event.t), { recursive: true, force: true });
      if (!(await crash())) return false;
      break;
    case "lose_admission": {
      const admission = layer.verifiedRecord(event.t)?.find(({ entry, payload }) => entry.kind === "note" && (payload as Record<string, unknown> | undefined)?.["type"] === "admission");
      if (admission === undefined) break;
      const hex = admission.entry.payload_ref.slice("sha256:".length);
      rmSync(join(layer.root, "blobs", "sha256", hex.slice(0, 2), hex.slice(2)), { force: true });
      lostPayload = true;
      break;
    }
  }
  checkScreens();
  return true;
}

/** Runs a scenario with a crash after event `crashAfter` (none when it is -1), checking after every event. */
async function scenario(events: readonly Event[], crashAfter: number): Promise<void> {
  for (const [index, event] of events.entries()) {
    if (!(await apply(event))) return;
    if (index === crashAfter && !(await apply({ k: "crash" }))) return;
  }
}

/** Round 11 F1: a record named with no entries (a crash before its first entry), later admitted again, then parked. */
const F1: readonly Event[] = [{ k: "admit", t: "t1", ttlH: 30 }, { k: "tick" }, { k: "empty", t: "t1" }, { k: "tick" }, { k: "admit", t: "t1", ttlH: 30 }, { k: "park", t: "t1", irreversible: true }, { k: "tick" }, { k: "time", h: 10 }, { k: "tick" }, { k: "time", h: 25 }, { k: "tick" }];
/** Round 11 F2: a task parks, fails while no queue runs, and its stored admission can no longer be read. */
const F2: readonly Event[] = [{ k: "admit", t: "t1", ttlH: 48 }, { k: "park", t: "t1", irreversible: true }, { k: "admit", t: "h1", ttlH: 48 }, { k: "park", t: "h1", irreversible: true }, { k: "tick" }, { k: "fail", t: "t1" }, { k: "crash" }, { k: "lose_admission", t: "t1" }, { k: "tick" }, { k: "time", h: 10 }, { k: "tick" }, { k: "lose_admission", t: "h1" }, { k: "time", h: 30 }, { k: "tick" }];
/** Every other kind of event, and a TTL passing. */
const MIXED: readonly Event[] = [
  { k: "admit", t: "t1", ttlH: 6 },
  { k: "admit", t: "t2", ttlH: 40 },
  { k: "admit", t: "h1", ttlH: 20 },
  { k: "park", t: "t1", irreversible: false },
  { k: "park", t: "t2", irreversible: true },
  { k: "park", t: "h1", irreversible: false },
  { k: "tick" },
  { k: "resume", t: "t2" },
  { k: "tick" },
  { k: "park", t: "t2", irreversible: false },
  { k: "time", h: 6 },
  { k: "tick" },
  { k: "stop", t: "h1" },
  { k: "time", h: 9 },
  { k: "tick" },
  { k: "fail", t: "t2" },
  { k: "tick" },
  { k: "time", h: 24 },
  { k: "tick" },
];

describe("D-397 to D-399: what any screen or message of the queue says of a task is what its plan says at that moment", () => {
  // proves D-398, D-399 (round 11 F1): a record named with no entries is not lost: its plan cannot be read until it is
  // admitted again, and a park after that is enqueued, shown and sent as its plan says
  it("enqueues and shows a park of a record named with no entries, later admitted again", async () => {
    await scenario(F1.slice(0, 7), -1);
    const [item] = queue.view(now);
    expect(item).toMatchObject({ record: "t1", status: { kind: "needs_decision" } });
    expect(sent.filter((p) => p.kind === "individual").flatMap((p) => p.items.map((i) => i.id))).toEqual([item?.id]);
    // Past its TTL, the next showing drops it, with the plan's reason.
    await scenario(F1.slice(7), -1);
    expect(queue.items()).toEqual([]);
    expect(queueNotes()).toContainEqual({ type: "queue_removed", item: item?.id, why: "ttl_expired", ended: { reason: "ttl_expired", why: expect.stringContaining("TTL has expired") } });
  });

  // proves D-398, D-399 (round 11 F2): a task whose stored admission cannot be read is shown "status unknown, check the
  // console", with no remedy, on the queue's list and the console's screen, and never sent as needing a decision
  it("shows a task whose admission cannot be read as status unknown, and never sends it as a decision", async () => {
    await scenario(F2.slice(0, 8), -1);
    const before = sent.length;
    await scenario(F2.slice(8, 11), -1);
    const [item] = queue.view(now).filter((i) => i.record === "t1");
    expect(item?.status).toEqual({ kind: "unknown", why: STATUS_UNKNOWN });
    const surfaces = new Surfaces(layer);
    const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
    const shown = new JournalRead(layer, surfaces).present(consoleId, "t1", item?.park_seq ?? -1, { applies: false, why: "held elsewhere", remedy: "elsewhere" }, () => "irreversible").presentation.override;
    if (shown.offered) throw new Error("an Override was offered for a task whose plan cannot be read");
    expect(shown.why).toBe(STATUS_UNKNOWN);
    expect(shown.remedy).toBe("none");
    // Sent before its admission was lost, as a decision then; never since.
    for (const message of sent.slice(before)) for (const listed of message.items) if (listed.id === item?.id) expect(listed.status).toEqual({ kind: "unknown", why: STATUS_UNKNOWN });
    expect(sent.slice(before).filter((p) => p.kind !== "digest")).toEqual([]);
  });

  // proves D-398, D-399: with a crash at every point of each scenario (round 11's two cases among them), every screen and
  // every message says of each task what its plan says at that moment
  for (const [name, events] of [["F1", F1], ["F2", F2], ["mixed", MIXED]] as const) {
    it(`says what the plan says, with a crash at every point (${name})`, async () => {
      for (let crashAfter = -1; crashAfter < events.length; crashAfter += 1) {
        layer.releaseLock();
        rmSync(dir, { recursive: true, force: true });
        dir = mkdtempSync(join(tmpdir(), "juno-queue-plan-"));
        mkdirSync(join(dir, "work"));
        now = T0;
        sent = [];
        lostPayload = false;
        layer = await open();
        queue = newQueue();
        await scenario(events, crashAfter);
      }
    }, 120_000);
  }

  // proves D-398, D-399: for generated journals of every kind of event, with crashes anywhere, every screen and message
  // says of each task what its plan says at that moment
  it("says what the plan says for generated journals with crashes anywhere", async () => {
    const task = fc.constantFrom<Task>("t1", "t2", "h1");
    const event: fc.Arbitrary<Event> = fc.oneof(
      fc.record({ k: fc.constant("admit" as const), t: task, ttlH: fc.integer({ min: 1, max: 48 }) }),
      fc.record({ k: fc.constant("park" as const), t: task, irreversible: fc.boolean() }),
      fc.record({ k: fc.constantFrom("resume" as const, "fail" as const, "stop" as const), t: task }),
      fc.record({ k: fc.constant("time" as const), h: fc.integer({ min: 1, max: 20 }) }),
      fc.constant({ k: "tick" as const }),
      fc.constant({ k: "tick" as const }),
      fc.constant({ k: "crash" as const }),
      fc.record({ k: fc.constant("empty" as const), t: task }),
      fc.record({ k: fc.constant("lose_admission" as const), t: task }),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(event, { minLength: 4, maxLength: 24 }), async (events) => {
        layer.releaseLock();
        rmSync(dir, { recursive: true, force: true });
        dir = mkdtempSync(join(tmpdir(), "juno-queue-plan-"));
        mkdirSync(join(dir, "work"));
        now = T0;
        sent = [];
        lostPayload = false;
        layer = await open();
        queue = newQueue();
        await scenario([...events, { k: "tick" }], -1);
      }),
      { numRuns: 60 },
    );
  }, 300_000);
});
