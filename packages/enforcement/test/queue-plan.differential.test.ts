import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readTrajectory } from "../../journal/src/index.js";
import { renderAnswer } from "../../mediated/src/console-cli.js";
import { DecisionQueue, JournalRead, type Presentation, STATUS_UNKNOWN, type SessionLayer, type ShownStatus, Surfaces, statusWords } from "../src/index.js";
import { openTestLayer } from "./layer.js";

/**
 * Operator rulings D-397 to D-399 (from D-396), D-403 (round 12 of PR #80): the decision queue keeps no model of a task's
 * state. Whatever it shows or sends of a task (the console's list, the screen the operator reads, the digest, every
 * message) is the task's plan (D-389), asked at the moment of showing; a plan that cannot be read is "status unknown,
 * check the console", never sent as needing a decision; and no item outlives its own TTL (D-319, D-320).
 *
 * This differential test drives journals through every kind of event a task's record meets (admission, park, resume,
 * failure, stop for good, time passing past a TTL), round 11's two cases (a record named with no entries, later admitted
 * again; a stored admission that cannot be read) and a crash (the service and its layer started afresh) at every point.
 * After every event it checks what the console's list says of each item, the line the operator's console prints for it,
 * and what every message the queue sent says of each item it lists, against a model of each task kept by this test from
 * the events alone (`Model`, `oracle`): the rule D-389's plan states, written out here independently of the code.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-01T09:00:00Z");
const NOTE = { actor: "juno.test" };
const CLS = { sensitivity: "internal", integrity: "derived" } as const;
const EFFECTS: Readonly<Record<string, "write" | "irreversible">> = { "fs.file.write": "write", "x.send": "irreversible" };

type Task = "t1" | "t2" | "h1";
const TASKS: readonly Task[] = ["t1", "t2", "h1"];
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

/** What this test knows of one task's record, from the events alone. */
type Model = {
  named: boolean;
  /** Its first admission since its entries were last emptied: when, and its TTL. */
  admission: { readonly at: number; readonly ttl: number } | null;
  lost: boolean;
  /** Its own-loop state by its last state note, park or resume (an admission sets it only when it has none). */
  state: "admitted" | "parked" | "running" | "failed" | null;
  /** A failure or a stop for good was journalled (a session's end). */
  ended: boolean;
  stopped: boolean;
};
const fresh = (): Model => ({ named: false, admission: null, lost: false, state: null, ended: false, stopped: false });

let dir: string;
let now: number;
let layer: SessionLayer;
let queue: DecisionQueue;
let sent: Presentation[];
let model: Record<Task, Model>;
/** A payload was made unreadable, so a start may be refused (D-204). */
let lostPayload: boolean;

const recordDir = (id: string): string => join(layer.root, "tasks", createHash("sha256").update(id, "utf8").digest("hex"));
const open = async (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [join(dir, "work")], clock: () => new Date(now) });
const newQueue = (): DecisionQueue => new DecisionQueue(layer, { notifier: { send: (p) => void sent.push(p) }, sideEffect: (id) => EFFECTS[id] ?? null, utcOffsetMinutes: 0 });

async function reset(): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "juno-queue-plan-"));
  mkdirSync(join(dir, "work"));
  now = T0;
  sent = [];
  lostPayload = false;
  model = { t1: fresh(), t2: fresh(), h1: fresh() };
  layer = await open();
  queue = newQueue();
}
beforeEach(reset);
afterEach(() => {
  layer.releaseLock();
  rmSync(dir, { recursive: true, force: true });
});
async function restart(): Promise<void> {
  layer.releaseLock();
  rmSync(dir, { recursive: true, force: true });
  await reset();
}

/**
 * The oracle: what D-389's plan says of a task now, as D-398 has a screen show it, from the model alone. A plan cannot be
 * read when the record is not named, a stored payload of it is lost, or it holds no admission. A hook session's plan:
 * a stop for good, then its end, then its TTL, else it runs (informational). An own-loop task's: an ended state, then a
 * stop for good, then its TTL, then running, else parked (a decision pending).
 */
function oracle(task: Task, informational: boolean): { readonly kind: ShownStatus["kind"]; readonly reason?: string } {
  const m = model[task];
  if (!m.named || m.lost || m.admission === null) return { kind: "unknown" };
  const expired = now - m.admission.at >= m.admission.ttl;
  if (task === "h1") {
    if (m.stopped) return { kind: "ended", reason: "anchor_unavailable" };
    if (m.ended) return { kind: "ended", reason: "session_ended" };
    if (expired) return { kind: "ended", reason: "ttl_expired" };
    return { kind: informational ? "informational" : "needs_decision" };
  }
  if (m.state === "failed") return { kind: "ended", reason: "failed" };
  if (m.stopped) return { kind: "ended", reason: "anchor_unavailable" };
  if (expired) return { kind: "ended", reason: "ttl_expired" };
  if (m.state === "running") return { kind: "running" };
  return { kind: informational ? "informational" : "needs_decision" };
}
const matches = (status: ShownStatus, expected: ReturnType<typeof oracle>): void => {
  expect(status.kind).toBe(expected.kind);
  if (status.kind === "ended") expect(status.reason).toBe(expected.reason);
  if (status.kind === "unknown") expect(status.why).toBe(STATUS_UNKNOWN);
};
const taskOf = (item: string): Task => item.slice(0, item.lastIndexOf("#")) as Task;

/** The console's list and the screen the operator reads: each item as the oracle says its task is, now. */
function checkScreens(): void {
  const view = queue.view(now);
  for (const item of view) matches(item.status, oracle(taskOf(item.id), item.informational));
  const screen = renderAnswer({ queue: view, presentations: [] }).split("\n");
  for (const item of view) {
    const line = screen.find((text) => text.includes(item.id)) ?? "";
    expect(line, `screen: ${item.id}`).toContain(statusWords(item.status).slice(0, 40));
    if (item.status.kind !== "needs_decision") expect(line).not.toContain("decision pending");
    if (item.status.kind !== "informational") expect(line).not.toContain("its remedy is a grant");
  }
}

/** Every message of a step, and every item a step took out, as the oracle says of its task at that moment. */
function checkStep(messages: readonly Presentation[], removed: readonly Record<string, unknown>[], items: ReadonlyMap<string, { readonly informational: boolean; readonly ttl_end: number | null }>): void {
  for (const message of messages) {
    for (const listed of message.items) {
      matches(listed.status, oracle(taskOf(listed.id), listed.informational));
      expect(listed.status.kind).not.toBe("ended");
      if (message.kind === "individual" || message.kind === "escalation") expect(listed.status.kind).toBe("needs_decision");
    }
  }
  for (const note of removed) {
    const id = String(note["item"]);
    const before = items.get(id);
    const expected = oracle(taskOf(id), before?.informational ?? false);
    if (note["status"] !== undefined) {
      // Taken out at its own TTL (D-403): its TTL had passed, and the plan's answer is recorded as given.
      expect(note["why"]).toBe("ttl_expired");
      expect(before?.ttl_end !== null && before !== undefined && now >= (before.ttl_end ?? Infinity)).toBe(true);
      matches(note["status"] as ShownStatus, expected);
    } else {
      // Dropped because the plan said the task had ended, with its reason.
      expect(expected.kind, `dropped: ${id}`).toBe("ended");
      expect((note["ended"] as { reason: string }).reason).toBe(expected.reason);
    }
  }
}

function queueNotes(): Record<string, unknown>[] {
  const own = layer.verifiedRecord(queue.record) ?? [];
  return readTrajectory(layer.root, queue.record).map((entry) => (own.find((recovered) => recovered.entry.seq === entry.seq)?.payload ?? {}) as Record<string, unknown>);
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

const note = (t: Task, payload: Record<string, unknown>): void => {
  layer.append(t, "note", CLS, { ...payload, task: t, at: now }, NOTE);
  model[t].named = true;
};

/** Applies one event, to the journal and to the model, and checks every screen and message after it. */
async function apply(event: Event): Promise<boolean> {
  switch (event.k) {
    case "admit": {
      layer.append(event.t, "note", { sensitivity: "internal", integrity: "operator" }, { type: "admission", outcome: "admitted", ...(event.t === "h1" ? { mode: "hook" } : {}), admitted_at: new Date(now).toISOString(), task: { id: event.t, ttl: event.ttlH * HOUR, budget: { turns: 10 } } }, NOTE);
      const m = model[event.t];
      m.named = true;
      // D-473: payloads are stored by their hash, so an admission identical to the one whose payload was lost (same task,
      // same time, same TTL) writes that very payload back, and the first admission is readable again.
      if (m.lost && m.admission !== null && m.admission.at === now && m.admission.ttl === event.ttlH * HOUR) m.lost = false;
      m.admission ??= { at: now, ttl: event.ttlH * HOUR };
      m.state ??= "admitted";
      break;
    }
    case "park":
      layer.append(event.t, "park", CLS, { reason: "awaiting_grant", capability: event.irreversible ? "x.send" : "fs.file.write", overridable: true, task: event.t, at: now }, NOTE);
      model[event.t].named = true;
      model[event.t].state = "parked";
      break;
    case "resume":
      layer.append(event.t, "resume", CLS, { changed: [], task: event.t, at: now }, NOTE);
      model[event.t].named = true;
      model[event.t].state = "running";
      break;
    case "fail":
      note(event.t, { type: "state", to: "failed", reason: "failed in the test" });
      model[event.t].state = "failed";
      model[event.t].ended = true;
      break;
    case "stop":
      note(event.t, { type: "stopped", reason: "anchor_unavailable" });
      model[event.t].stopped = true;
      model[event.t].ended = true;
      break;
    case "time":
      now += event.h * HOUR;
      break;
    case "tick": {
      const items = new Map(queue.items().map((item) => [item.id, item] as const));
      const before = sent.length;
      const removedBefore = queueNotes().filter((n) => n["type"] === "queue_removed").length;
      queue.tick(now);
      checkStep(sent.slice(before), queueNotes().filter((n) => n["type"] === "queue_removed").slice(removedBefore), items);
      // D-319, D-403: no item is held past its own TTL once a step has shown it.
      for (const item of queue.items()) expect(item.ttl_end).not.toBeNull();
      break;
    }
    case "crash":
      if (!(await crash())) return false;
      break;
    case "empty":
      if (!(await crash())) return false;
      rmSync(recordDir(event.t), { recursive: true, force: true });
      if (model[event.t].named) model[event.t] = { ...fresh(), named: true };
      if (!(await crash())) return false;
      break;
    case "lose_admission": {
      const admission = layer.verifiedRecord(event.t)?.find(({ entry, payload }) => entry.kind === "note" && (payload as Record<string, unknown> | undefined)?.["type"] === "admission");
      if (admission === undefined) break;
      const hex = admission.entry.payload_ref.slice("sha256:".length);
      rmSync(join(layer.root, "blobs", "sha256", hex.slice(0, 2), hex.slice(2)), { force: true });
      lostPayload = true;
      model[event.t].lost = true;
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
const F2: readonly Event[] = [{ k: "admit", t: "t1", ttlH: 48 }, { k: "park", t: "t1", irreversible: true }, { k: "admit", t: "h1", ttlH: 48 }, { k: "park", t: "h1", irreversible: true }, { k: "tick" }, { k: "fail", t: "t1" }, { k: "crash" }, { k: "lose_admission", t: "t1" }, { k: "tick" }, { k: "time", h: 10 }, { k: "tick" }, { k: "lose_admission", t: "h1" }, { k: "time", h: 30 }, { k: "tick" }, { k: "time", h: 30 }, { k: "tick" }];
/** Round 12 F2: a parked task's record is gone after a restart (its plan cannot be read); it leaves by its TTL. */
const GONE: readonly Event[] = [{ k: "admit", t: "t1", ttlH: 3 }, { k: "park", t: "t1", irreversible: false }, { k: "admit", t: "t2", ttlH: 3 }, { k: "park", t: "t2", irreversible: true }, { k: "tick" }, { k: "empty", t: "t1" }, { k: "empty", t: "t2" }, { k: "tick" }, { k: "time", h: 2 }, { k: "tick" }, { k: "time", h: 1 }, { k: "tick" }, { k: "time", h: 20 }, { k: "tick" }];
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

describe("D-397 to D-399, D-403: what any screen or message of the queue says of a task is what its plan says at that moment", () => {
  // proves D-398, D-399 (round 11 F1): a record named with no entries is not lost: its plan cannot be read until it is
  // admitted again, and a park after that is enqueued, shown and sent as its plan says; past its TTL it leaves
  it("enqueues and shows a park of a record named with no entries, later admitted again", async () => {
    await scenario(F1.slice(0, 7), -1);
    const [item] = queue.view(now);
    expect(item).toMatchObject({ record: "t1", status: { kind: "needs_decision" } });
    expect(sent.filter((p) => p.kind === "individual").flatMap((p) => p.items.map((i) => i.id))).toEqual([item?.id]);
    await scenario(F1.slice(7), -1);
    expect(queue.items()).toEqual([]);
    expect(queueNotes()).toContainEqual({ type: "queue_removed", item: item?.id, why: "ttl_expired", ended: { reason: "ttl_expired", why: expect.stringContaining("TTL has expired") } });
  });

  // proves D-398, D-399 (round 11 F2): a task whose stored admission cannot be read is shown "status unknown, check the
  // console", with no remedy, on the queue's list, the operator's screen and the console's park screen, never sent as a
  // decision; and it leaves at its own TTL (D-403)
  it("shows a task whose admission cannot be read as status unknown, never sends it as a decision, and drops it at its TTL", async () => {
    await scenario(F2.slice(0, 8), -1);
    const before = sent.length;
    await scenario(F2.slice(8, 11), -1);
    const [item] = queue.view(now).filter((i) => i.record === "t1");
    expect(item?.status).toEqual({ kind: "unknown", why: STATUS_UNKNOWN });
    expect(renderAnswer({ queue: queue.view(now), presentations: [] })).toContain(`${String(item?.id)}  awaiting_grant  ${STATUS_UNKNOWN}`);
    const surfaces = new Surfaces(layer);
    const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
    const shown = new JournalRead(layer, surfaces).present(consoleId, "t1", item?.park_seq ?? -1, { applies: false, why: "held elsewhere", remedy: "elsewhere" }, () => "irreversible").presentation.override;
    if (shown.offered) throw new Error("an Override was offered for a task whose plan cannot be read");
    expect(shown.why).toBe(STATUS_UNKNOWN);
    expect(shown.remedy).toBe("none");
    for (const message of sent.slice(before)) for (const listed of message.items) if (listed.id === item?.id) expect(listed.status).toEqual({ kind: "unknown", why: STATUS_UNKNOWN });
    expect(sent.slice(before).filter((p) => p.kind !== "digest")).toEqual([]);
    await scenario(F2.slice(11), -1);
    expect(queue.items().map((i) => i.record)).not.toContain("t1");
    expect(queueNotes()).toContainEqual({ type: "queue_removed", item: item?.id, why: "ttl_expired", status: { kind: "unknown", why: STATUS_UNKNOWN } });
  });

  // proves §6.4, D-319, D-320, D-403 (round 12 F2, the class D-320 closed): after a restart, items whose task's record is
  // gone are shown status unknown, never sent as a decision, and leave at their own TTL; after it, no digest is sent
  it("drops at its own TTL an item whose record is gone after a restart, never sending it as a decision", async () => {
    await scenario(GONE.slice(0, 5), -1);
    const ids = queue.items().map((item) => item.id);
    expect(ids).toHaveLength(2);
    const before = sent.length;
    await scenario(GONE.slice(5), -1);
    expect(queue.items()).toEqual([]);
    for (const id of ids) expect(queueNotes()).toContainEqual({ type: "queue_removed", item: id, why: "ttl_expired", status: { kind: "unknown", why: STATUS_UNKNOWN } });
    for (const message of sent.slice(before)) for (const listed of message.items) expect(listed.status.kind).toBe("unknown");
    expect(sent.slice(before).filter((p) => p.kind !== "digest")).toEqual([]);
    const last = sent.at(-1)?.at ?? 0;
    expect(last).toBeLessThan(T0 + 3 * HOUR);
  });

  // proves D-398, D-399, D-403: with a crash at every point of each scenario (round 11's two cases and round 12's among
  // them), every screen and every message says of each task what its plan says at that moment
  for (const [name, events] of [["F1", F1], ["F2", F2], ["gone", GONE], ["mixed", MIXED]] as const) {
    it(`says what the plan says, with a crash at every point (${name})`, async () => {
      for (let crashAfter = -1; crashAfter < events.length; crashAfter += 1) {
        await restart();
        await scenario(events, crashAfter);
      }
    }, 180_000);
  }

  // proves D-398, D-399, D-403: for generated journals of every kind of event, with crashes anywhere, every screen and
  // message says of each task what its plan says at that moment
  it("says what the plan says for generated journals with crashes anywhere", async () => {
    const task = fc.constantFrom<Task>(...TASKS);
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
        await restart();
        await scenario([...events, { k: "tick" }], -1);
      }),
      { numRuns: 60 },
    );
  }, 300_000);

  // proves D-397 with D-473: the counterexample verify-slow found (seed -913863404, run 48981028265): an admission
  // identical to the one whose payload was lost writes that payload back, and the task reads as its plan says again
  it("says what the plan says when an identical admission restores a lost payload", async () => {
    await restart();
    await scenario([{ k: "admit", t: "h1", ttlH: 44 }, { k: "park", t: "h1", irreversible: false }, { k: "lose_admission", t: "h1" }, { k: "admit", t: "h1", ttlH: 44 }, { k: "lose_admission", t: "t1" }, { k: "crash" }, { k: "empty", t: "t1" }, { k: "tick" }], -1);
  });
});
