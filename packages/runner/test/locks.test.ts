import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DecisionQueue, MemoryLockTable, type Presentation, Surfaces } from "../../enforcement/src/index.js";
import { loadRegistryEntry } from "../../registry/src/index.js";
import type { Runner } from "../src/runner.js";
import { type Harness, SHELL_RUN_FILE, grant, harness, request, standInAdapter, turn, writeWork } from "./helpers.js";

/**
 * Slice 2 Increment 6: resource locks in JUNO's own loop (§3.3, §6.2, §6.3 step 4, §6.4; D-292, D-365, D-444, D-445).
 * A `write` or `irreversible` call locks the canonical resources it changes before its effect; the task keeps them until
 * it completes, parks, is aborted or reaches its TTL. A task that cannot take a lock is `blocked` (a sub-state of
 * running): no park, no queue item, no message. Only a deadlock or starvation parks it.
 */

let h: Harness;
let locks: MemoryLockTable;
beforeEach(async () => {
  h = await harness();
  locks = new MemoryLockTable("runner");
  const reader = loadRegistryEntry(SHELL_RUN_FILE);
  const definition = { ...reader, capability: { ...reader.capability, id: "shell.write", side_effect: "write" as const } };
  if (!h.registry.register(definition, [standInAdapter]).registered) throw new Error("shell.write did not register");
  h.grants.add(grant({ id: "grant-src", capability_selector: { capabilities: ["shell.write", "shell.run"] }, resource_scope: [{ kind: "path", prefix: "/work/project/src" }], max_invocations: 20 }));
  h.grants.add(grant({ id: "grant-repo", capability_selector: { capabilities: ["shell.write", "shell.run"] }, resource_scope: [{ kind: "path", prefix: "/work/project" }], max_invocations: 20 }));
  writeWork({ "/work/project/src/a.txt": "a\n", "/work/project/one/x.txt": "x\n", "/work/project/two/y.txt": "y\n" });
});
afterEach(() => {
  h.cleanup();
});

/** A quick real wait between tries, so a blocked task retries while the test watches. */
const wait = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1));

const CONSTANTS = {
  cat: { value: "/usr/bin/cat" },
  src: { value: "/work/project/src" },
  project: { value: "/work/project" },
  link: { value: "/work/project/link" },
  one: { value: "/work/project/one" },
  two: { value: "/work/project/two" },
  a: { value: "a.txt" },
  src_a: { value: "src/a.txt" },
  x: { value: "x.txt" },
  y: { value: "y.txt" },
};

let ids = 0;
/** A call of `capability` running `cat <file>` in `cwd`, every value a constant the operator fixed. */
function call(capability: "shell.write" | "shell.run", cwd: keyof typeof CONSTANTS, file: keyof typeof CONSTANTS): unknown {
  ids += 1;
  return { id: `lock-call-${String(ids)}`, capability, arguments: { program: { slot: "cat" }, argv: [{ slot: file }], cwd: { slot: cwd } } };
}

async function admit(runner: Runner, id: string, grants: readonly string[], overrides: Record<string, unknown> = {}): Promise<void> {
  const result = await runner.admit(request({ id, grants: [...grants], constants: CONSTANTS, ...overrides }));
  if (!result.admitted) throw new Error(`${id} was not admitted: ${JSON.stringify(result.failures)}`);
}

const notes = (id: string, type: string): Record<string, unknown>[] => h.entries(id).filter((entry) => entry.kind === "note").map(h.payload).filter((payload) => payload["type"] === type);
const results = (id: string): number => h.entries(id).filter((entry) => entry.kind === "capability_result").length;
const parks = (id: string): Record<string, unknown>[] => h.entries(id).filter((entry) => entry.kind === "park").map(h.payload);

/** A provider turn held until the test answers it. */
function holder(): { readonly step: () => Promise<unknown>; readonly answer: (value: unknown) => void; readonly asked: () => boolean } {
  let resolve: ((value: unknown) => void) | null = null;
  let asked = false;
  return {
    step: () =>
      new Promise((done) => {
        asked = true;
        resolve = done;
      }),
    answer: (value) => resolve?.(value),
    asked: () => asked,
  };
}

describe("§3.3: locks key on canonical resources, by containment, for writes only", () => {
  // proves §3.3 ("Locks key on resolved concrete resources, never on declared scope selectors"; "Contention is
  // containment"): one task granted `/work/project/src` and one granted `/work/project` write the same file; the second
  // is blocked while the first holds its lock, and its write runs only once the first has ended. A lock keyed on the
  // two grants' selectors (different) would have let both writes run at once.
  it("never runs two writes of the same file at once, whatever the grants' selectors", async () => {
    const first = holder();
    const { runner } = h.runner([turn([call("shell.write", "src", "a")]), first.step, turn([call("shell.write", "project", "src_a")]), turn([])], { locks, wait });
    await admit(runner, "task-a", ["grant-src"]);
    await admit(runner, "task-b", ["grant-repo"]);
    const runA = runner.run("task-a");
    await vi.waitFor(() => expect(first.asked()).toBe(true));
    expect(notes("task-a", "locked")).toEqual([{ type: "locked", call_seq: expect.any(Number), resources: [{ kind: "path", path: "/work/project/src" }, { kind: "path", path: "/work/project/src/a.txt" }] }]);
    const runB = runner.run("task-b");
    await vi.waitFor(() => expect(runner.task("task-b")?.runtime_substate).toBe("blocked"));
    // Blocked: still running, its write not made, waiting on task-a, and no park.
    expect(runner.task("task-b")?.state).toBe("running");
    expect(results("task-b")).toBe(0);
    expect(notes("task-b", "blocked")).toEqual([expect.objectContaining({ waits_on: [locks.holder("task-a")], resources: [{ kind: "path", path: "/work/project" }, { kind: "path", path: "/work/project/src/a.txt" }] })]);
    expect(parks("task-b")).toEqual([]);
    first.answer(turn([]));
    expect((await runA).state).toBe("complete_unverified");
    expect((await runB).state).toBe("complete_unverified");
    // task-a released at its completion, and task-b's write ran only after: unblocked, then locked, then its result.
    expect(notes("task-a", "locks_released")).toEqual([expect.objectContaining({ state: "complete_unverified" })]);
    const order = h.entries("task-b").map((entry) => (entry.kind === "note" ? String(h.payload(entry)["type"]) : entry.kind));
    expect(order.indexOf("unblocked")).toBeLessThan(order.indexOf("locked"));
    expect(order.indexOf("locked")).toBeLessThan(order.indexOf("capability_result"));
    expect(locks.read().held).toEqual([]);
  });

  // proves §3.3 ("`read` does not lock"): a read of the very file another task holds locked runs at once, takes no lock
  // and never waits
  it("lets a read run against a locked file, taking no lock", async () => {
    const first = holder();
    const { runner } = h.runner([turn([call("shell.write", "src", "a")]), first.step, turn([call("shell.run", "src", "a")]), turn([])], { locks, wait });
    await admit(runner, "task-a", ["grant-src"]);
    await admit(runner, "task-c", ["grant-src"]);
    const runA = runner.run("task-a");
    await vi.waitFor(() => expect(first.asked()).toBe(true));
    expect((await runner.run("task-c")).state).toBe("complete_unverified");
    expect(results("task-c")).toBe(1);
    for (const type of ["locked", "blocked", "locks_released"]) expect(notes("task-c", type), type).toEqual([]);
    first.answer(turn([]));
    await runA;
  });

  // proves §3.3 ("absolute normalized paths with symlinks resolved"): a write through a symlink contends with a write
  // of its target, because both lock the target's canonical path
  it("makes a path through a symlink contend with its target", async () => {
    symlinkSync(join(h.dir, "work/project/src"), join(h.dir, "work/project/link"));
    const first = holder();
    const { runner } = h.runner([turn([call("shell.write", "src", "a")]), first.step, turn([call("shell.write", "link", "a")]), turn([])], { locks, wait });
    await admit(runner, "task-a", ["grant-src"]);
    await admit(runner, "task-l", ["grant-repo"]);
    const runA = runner.run("task-a");
    await vi.waitFor(() => expect(first.asked()).toBe(true));
    const runL = runner.run("task-l");
    await vi.waitFor(() => expect(runner.task("task-l")?.runtime_substate).toBe("blocked"));
    expect(notes("task-l", "blocked")[0]?.["resources"]).toContainEqual({ kind: "path", path: "/work/project/src/a.txt" });
    first.answer(turn([]));
    await Promise.all([runA, runL]);
    expect(runner.task("task-l")?.state).toBe("complete_unverified");
  });
});

describe("§3.3: blocked is a sub-state of running: no queue item, no message", () => {
  // proves §3.3 ("No queue item, no notification, no operator action"): while a task is blocked, the decision queue,
  // stepped over the whole journal, holds nothing and sends nothing; the task proceeds by itself once the lock is free
  it("makes no queue item and sends nothing while blocked, and proceeds on release", async () => {
    const sent: Presentation[] = [];
    const queue = new DecisionQueue(h.layer, { notifier: { send: (presentation) => void sent.push(presentation) }, sideEffect: (id) => (id === "shell.write" ? "write" : "read"), utcOffsetMinutes: 0 });
    const first = holder();
    const { runner } = h.runner([turn([call("shell.write", "src", "a")]), first.step, turn([call("shell.write", "src", "a")]), turn([])], { locks, wait });
    await admit(runner, "task-a", ["grant-src"]);
    await admit(runner, "task-b", ["grant-src"]);
    const runA = runner.run("task-a");
    await vi.waitFor(() => expect(first.asked()).toBe(true));
    const runB = runner.run("task-b");
    await vi.waitFor(() => expect(runner.task("task-b")?.runtime_substate).toBe("blocked"));
    await queue.step(() => h.now.value.getTime());
    queue.tick(h.now.value.getTime());
    expect(queue.items()).toEqual([]);
    expect(sent).toEqual([]);
    first.answer(turn([]));
    await Promise.all([runA, runB]);
    expect(runner.task("task-b")).toMatchObject({ state: "complete_unverified", runtime_substate: null });
    expect(notes("task-b", "unblocked")).toHaveLength(1);
    await queue.step(() => h.now.value.getTime());
    expect(queue.items()).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("§7.2, D-445: a steer reaches a blocked task", () => {
  // proves §7.2 ("the calls of this step not yet made are abandoned and recorded") for a call waiting for its locks: it
  // has not been made, so an abort sent while it waits stops the wait (the wait withdrawn, so it closes no cycle),
  // abandons the call, and lands; the call never runs, and a replay holds the same state
  it("abandons a call waiting for its locks when a next_turn steer arrives, and applies the steer", async () => {
    const surfaces = new Surfaces(h.layer);
    const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
    const first = holder();
    const { runner } = h.runner([turn([call("shell.write", "src", "a")]), first.step, turn([call("shell.write", "src", "a")])], { locks, wait });
    await admit(runner, "task-a", ["grant-src"]);
    await admit(runner, "task-b", ["grant-src"]);
    const runA = runner.run("task-a");
    await vi.waitFor(() => expect(first.asked()).toBe(true));
    const runB = runner.run("task-b");
    await vi.waitFor(() => expect(runner.task("task-b")?.runtime_substate).toBe("blocked"));
    await runner.steer(surfaces, consoleId, { target_task: "task-b", payload: { intent: "abort", reason: "not needed" } });
    expect(await runB).toMatchObject({ state: "aborted" });
    expect(results("task-b")).toBe(0);
    expect(notes("task-b", "unblocked")).toEqual([expect.objectContaining({ acquired: false })]);
    expect(h.entries("task-b").filter((entry) => entry.kind === "abandon").map(h.payload)).toEqual([expect.objectContaining({ abandoned: [expect.any(String)], done: [] })]);
    expect(Object.keys(locks.read().waits)).toEqual([]);
    const at = h.now.value.getTime();
    expect(runner.replayState("task-b", at)).toEqual(runner.derivedState("task-b", at));
    first.answer(turn([]));
    expect((await runA).state).toBe("complete_unverified");
  });
});

describe("§7.2, §6.3 step 4, D-445: a steer reaches a task blocked on its resume", () => {
  // proves D-445: a resumed task waiting to re-take its locks is reached by an abort sent while it waits: it stops
  // waiting, the abort lands, and it never took the locks or made a call
  it("lands an abort on a task waiting to re-take its locks on resume", async () => {
    const surfaces = new Surfaces(h.layer);
    const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
    const second = holder();
    const { runner } = h.runner([turn([call("shell.write", "src", "a")]), () => Promise.reject(new Error("the provider is down")), turn([call("shell.write", "src", "a")]), second.step], { locks, wait });
    await admit(runner, "task-a", ["grant-src"]);
    await admit(runner, "task-b", ["grant-src"]);
    expect(await runner.run("task-a")).toMatchObject({ state: "parked", reason: "routing_unavailable" });
    const runB = runner.run("task-b");
    await vi.waitFor(() => expect(second.asked()).toBe(true));
    const resumed = runner.resume("task-a");
    await vi.waitFor(() => expect(runner.task("task-a")?.runtime_substate).toBe("blocked"));
    const lockedBefore = notes("task-a", "locked").length;
    await runner.steer(surfaces, consoleId, { target_task: "task-a", payload: { intent: "abort", reason: "not needed" } });
    expect(await resumed).toMatchObject({ state: "aborted" });
    expect(notes("task-a", "locked")).toHaveLength(lockedBefore);
    expect(results("task-a")).toBe(1);
    second.answer(turn([]));
    expect((await runB).state).toBe("complete_unverified");
    expect(locks.read()).toEqual({ held: [], waits: {} });
  });
});

describe("§3.3, §6.2, D-292: only a deadlock or starvation parks", () => {
  // proves §3.3 ("Park only on deadlock detection (a cycle in the wait-for graph) → resource_deadlock"): task-a holds
  // `one` and task-b holds `two`; task-b waits for `one`, then task-a asks for `two`, closing the cycle: task-a parks
  // `resource_deadlock` (overridable, §6.2), its locks are released, and task-b proceeds to completion
  it("parks resource_deadlock for the task whose wait closes a cycle; the other proceeds", async () => {
    const first = holder();
    const { runner } = h.runner([turn([call("shell.write", "one", "x")]), first.step, turn([call("shell.write", "two", "y")]), turn([call("shell.write", "one", "x")]), turn([])], { locks, wait });
    await admit(runner, "task-a", ["grant-repo"]);
    await admit(runner, "task-b", ["grant-repo"]);
    const runA = runner.run("task-a");
    await vi.waitFor(() => expect(first.asked()).toBe(true));
    const runB = runner.run("task-b");
    await vi.waitFor(() => expect(runner.task("task-b")?.runtime_substate).toBe("blocked"));
    first.answer(turn([call("shell.write", "two", "y")]));
    expect(await runA).toMatchObject({ state: "parked", reason: "resource_deadlock" });
    expect(parks("task-a")).toEqual([expect.objectContaining({ reason: "resource_deadlock", overridable: true, waits_on: [locks.holder("task-b")], tool_call: expect.any(String), not_acted_on: [] })]);
    expect(notes("task-a", "locks_released")).toEqual([expect.objectContaining({ state: "parked" })]);
    expect((await runB).state).toBe("complete_unverified");
    expect(parks("task-b")).toEqual([]);
  });

  // proves D-292 (S2-17 (a)): a blocked task that has waited longer than its TTL has left parks `resource_starved`; one
  // that has waited less does not (it stays blocked)
  it("parks resource_starved once it has waited longer than it has left, and not before", async () => {
    const first = holder();
    const { runner } = h.runner([turn([call("shell.write", "src", "a")]), first.step, turn([call("shell.write", "src", "a")])], { locks, wait });
    await admit(runner, "task-a", ["grant-src"]);
    await admit(runner, "task-b", ["grant-src"], { ttl: 10 * 60 * 1000 });
    const runA = runner.run("task-a");
    await vi.waitFor(() => expect(first.asked()).toBe(true));
    const runB = runner.run("task-b");
    await vi.waitFor(() => expect(runner.task("task-b")?.runtime_substate).toBe("blocked"));
    // Waited 4 minutes, with 6 left: not starved; it keeps trying (several more tries pass), still blocked.
    h.now.value = new Date(h.now.value.getTime() + 4 * 60 * 1000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runner.task("task-b")).toMatchObject({ state: "running", runtime_substate: "blocked" });
    expect(parks("task-b")).toEqual([]);
    // Waited 5 minutes and a second, with less than 5 left: starved.
    h.now.value = new Date(h.now.value.getTime() + 60 * 1000 + 1000);
    expect(await runB).toMatchObject({ state: "parked", reason: "resource_starved" });
    expect(parks("task-b")).toEqual([expect.objectContaining({ reason: "resource_starved", overridable: true, waits_on: [locks.holder("task-a")] })]);
    first.answer(turn([]));
    await runA;
  });
});

describe("§6.4 and §6.3 step 4: TTL releases every lock; resume re-acquires", () => {
  // proves §6.4 ("On expiry → failed with ttl_expired; releases all locks"): a task holding locks that reaches its TTL
  // fails `ttl_expired`, journals the release of every lock it held, and the table holds none of its locks
  it("releases every lock when the task reaches its TTL", async () => {
    const first = holder();
    const { runner } = h.runner([turn([call("shell.write", "one", "x"), call("shell.write", "two", "y")]), first.step], { locks, wait });
    await admit(runner, "task-a", ["grant-repo"], { ttl: 10 * 60 * 1000 });
    const runA = runner.run("task-a");
    await vi.waitFor(() => expect(first.asked()).toBe(true));
    expect(locks.read().held.map((lock) => lock.resource)).toHaveLength(4);
    h.now.value = new Date(h.now.value.getTime() + 11 * 60 * 1000);
    first.answer(turn([]));
    expect(await runA).toMatchObject({ state: "failed", reason: "ttl_expired" });
    const released = notes("task-a", "locks_released");
    expect(released).toHaveLength(1);
    expect(released[0]?.["resources"]).toHaveLength(4);
    expect(locks.read()).toEqual({ held: [], waits: {} });
  });

  // proves §6.3 step 4 ("Re-acquire resource locks; failure → blocked, not park"): a parked task's locks were released;
  // another task takes them; resuming the parked task makes it blocked (running, no park), and once the other ends it
  // re-acquires them (a `locked` note naming no call) and runs on to completion
  it("re-acquires a resumed task's locks; one it cannot take makes it blocked, not parked", async () => {
    const second = holder();
    const { runner } = h.runner([turn([call("shell.write", "src", "a")]), () => Promise.reject(new Error("the provider is down")), turn([call("shell.write", "src", "a")]), second.step, turn([])], { locks, wait });
    await admit(runner, "task-a", ["grant-src"]);
    await admit(runner, "task-b", ["grant-src"]);
    expect(await runner.run("task-a")).toMatchObject({ state: "parked", reason: "routing_unavailable" });
    const released = notes("task-a", "locks_released");
    expect(released).toEqual([{ type: "locks_released", state: "parked", resources: [{ kind: "path", path: "/work/project/src" }, { kind: "path", path: "/work/project/src/a.txt" }] }]);
    const runB = runner.run("task-b");
    await vi.waitFor(() => expect(second.asked()).toBe(true));
    const resumed = runner.resume("task-a");
    await vi.waitFor(() => expect(runner.task("task-a")?.runtime_substate).toBe("blocked"));
    expect(runner.task("task-a")?.state).toBe("running");
    expect(parks("task-a")).toHaveLength(1);
    expect(notes("task-a", "blocked")).toEqual([expect.objectContaining({ call_seq: null, waits_on: [locks.holder("task-b")] })]);
    second.answer(turn([]));
    expect((await runB).state).toBe("complete_unverified");
    expect((await resumed).state).toBe("complete_unverified");
    expect(notes("task-a", "locked").at(-1)).toEqual({ type: "locked", call_seq: null, resources: released[0]?.["resources"] });
  });
});

describe("D-365, D-444: the release on a park is journalled, so a replay derives the same state", () => {
  // proves D-365 for locks (operator instruction, Increment 6): a task that held locks and parked has its release in
  // its journal; the state the running runner holds equals a fresh replay of the journal, in the same run and in a
  // runner started again on the same journal, and that runner re-acquires exactly what was released when it resumes
  it("replays the same locks after a park, in the same run and across a restart", async () => {
    const { runner } = h.runner([turn([call("shell.write", "one", "x"), call("shell.write", "two", "y")]), () => Promise.reject(new Error("the provider is down"))], { locks, wait });
    await admit(runner, "task-a", ["grant-repo"]);
    expect(await runner.run("task-a")).toMatchObject({ state: "parked", reason: "routing_unavailable" });
    const at = h.now.value.getTime();
    const live = runner.derivedState("task-a", at);
    expect(live).toMatchObject({ locks: [], blocked_since: null });
    expect(live?.released).toHaveLength(4);
    expect(runner.replayState("task-a", at)).toEqual(live);
    expect(locks.read()).toEqual({ held: [], waits: {} });
    runner.close();
    // A restart: a new runner on the same journal, with a fresh lock table (the old process's locks died with it).
    const fresh = new MemoryLockTable("runner");
    const again = h.runner([turn([])], { locks: fresh, wait }).runner;
    expect(again.task("task-a")?.state).toBe("parked");
    expect(again.derivedState("task-a", at)).toEqual(live);
    expect(again.replayState("task-a", at)).toEqual(live);
    expect((await again.resume("task-a")).state).toBe("complete_unverified");
    expect(notes("task-a", "locked").at(-1)).toEqual({ type: "locked", call_seq: null, resources: live?.released });
    expect(fresh.read()).toEqual({ held: [], waits: {} });
  });
});
