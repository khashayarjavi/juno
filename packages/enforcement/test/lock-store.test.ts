import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostProbe } from "../../journal/src/index.js";
import { LockStore, LockStoreError, type Resource, acquire, release } from "../src/index.js";

/**
 * Slice 2 Increment 6 (D-289, D-442): the lock table shared by every mode on the host. Two stores on one folder stand
 * for two processes (the runner and the hook service, say); each is told its own PID and which PIDs are running.
 */

let dir: string;
const running = new Map<number, number>();
const probe = (pid: number, boot = "boot-1"): HostProbe => ({
  pid,
  hostId: () => "host",
  bootId: () => boot,
  pidNamespace: () => "ns",
  isRunning: (other) => running.has(other),
  startTime: (other) => running.get(other) ?? null,
});
const path = (value: string): Resource => ({ kind: "path", path: value });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-locks-"));
  mkdirSync(join(dir, "locks"), { mode: 0o700 });
  chmodSync(join(dir, "locks"), 0o700);
  running.clear();
  running.set(101, 5000);
  running.set(202, 6000);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("D-289, D-442: one lock table for every mode on the host", () => {
  // proves D-289: a lock one process holds (the runner's task) holds against another process (the hook service's
  // session): its acquisition of a contending resource is refused, naming the holder; released, it is granted
  it("holds a lock of one process against another", () => {
    const runner = new LockStore(join(dir, "locks"), "runner", { probe: probe(101) });
    const hook = new LockStore(join(dir, "locks"), "hook", { probe: probe(202) });
    const task = runner.holder("task-1");
    const session = hook.holder("session-a");
    expect(runner.change((state) => { const next = acquire(state, task, [path("/repo")]); return { state: next.state, value: next.result }; })).toEqual({ ok: true });
    expect(hook.change((state) => { const next = acquire(state, session, [path("/repo/src/a")]); return { state: next.state, value: next.result }; })).toEqual({ ok: false, blockers: [task], deadlock: false });
    runner.change((state) => ({ state: release(state, task), value: null }));
    expect(hook.change((state) => { const next = acquire(state, session, [path("/repo/src/a")]); return { state: next.state, value: next.result }; })).toEqual({ ok: true });
  });

  // proves D-442 (D-243's liveness): the locks of a process that is no longer running, or whose PID was reused, or that
  // ran in another boot, are dropped, so a crash never holds a resource for good
  it("drops the locks of a process no longer running, reused, or from another boot", () => {
    for (const [reason, kill] of [["not running", () => running.delete(101)], ["reused", () => running.set(101, 9999)]] as const) {
      running.set(101, 5000);
      const runner = new LockStore(join(dir, "locks"), "runner", { probe: probe(101) });
      runner.change((state) => ({ state: acquire(state, runner.holder("task-1"), [path("/x")]).state, value: null }));
      kill();
      const hook = new LockStore(join(dir, "locks"), "hook", { probe: probe(202) });
      expect(hook.read().held, reason).toEqual([]);
    }
    running.set(101, 5000);
    const before = new LockStore(join(dir, "locks"), "runner", { probe: probe(101, "boot-0") });
    before.change((state) => ({ state: acquire(state, before.holder("task-1"), [path("/x")]).state, value: null }));
    expect(new LockStore(join(dir, "locks"), "hook", { probe: probe(202, "boot-1") }).read().held).toEqual([]);
  });

  // proves D-442: a mutex left by a process no longer running is removed; one held by a running process makes a change
  // fail closed after the wait, granting nothing
  it("clears a stale mutex, and fails closed on a held one", () => {
    const hook = new LockStore(join(dir, "locks"), "hook", { probe: probe(202), waitMs: 30 });
    writeFileSync(join(dir, "locks", "locks.mutex"), JSON.stringify({ pid: 303, pid_start: 1, boot: "boot-1" }), { mode: 0o600 });
    expect(hook.change((state) => ({ state, value: "changed" }))).toBe("changed");
    writeFileSync(join(dir, "locks", "locks.mutex"), JSON.stringify({ pid: 101, pid_start: 5000, boot: "boot-1" }), { mode: 0o600 });
    expect(() => hook.change((state) => ({ state: acquire(state, hook.holder("s"), [path("/x")]).state, value: null }))).toThrow(LockStoreError);
    expect(hook.read().held).toEqual([]);
  });

  // proves D-442: the folder must be the service's own and reachable by no one else; a table it cannot read grants nothing
  it("refuses a folder others can reach, and an unreadable table", () => {
    chmodSync(join(dir, "locks"), 0o750);
    expect(() => new LockStore(join(dir, "locks"), "hook", { probe: probe(202) })).toThrow(/0700/);
    chmodSync(join(dir, "locks"), 0o700);
    writeFileSync(join(dir, "locks", "locks.json"), "{not json", { mode: 0o600 });
    const hook = new LockStore(join(dir, "locks"), "hook", { probe: probe(202) });
    expect(() => hook.change((state) => ({ state, value: null }))).toThrow();
  });
});
