import { KEEPS_MODES } from "../../../test/support/programs.js";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const probe = (pid: number, boot = "boot-1", ns = "ns"): HostProbe => ({
  pid,
  hostId: () => "host",
  bootId: () => boot,
  pidNamespace: () => ns,
  isRunning: (other) => running.has(other),
  startTime: (other) => running.get(other) ?? null,
});
const path = (value: string): Resource => ({ kind: "path", path: value });
/** A lock file's content as the journal lock writes it (D-243), for an owner `pid` on this host, boot and namespace. */
const ownerRecord = (pid: number, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ pid, host: "host", boot: "boot-1", pid_ns: "ns", pid_start: 1, started_at: new Date(0).toISOString(), nonce: "n", ...extra });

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

  // proves D-445 (D-069, D-243 by the journal lock's own code): the table's lock file left by a process provably no
  // longer running is taken over; one held by a running process makes a change fail closed after the wait, granting
  // nothing, with the reason
  it("takes over the lock of a process no longer running, and fails closed on a held one", () => {
    const hook = new LockStore(join(dir, "locks"), "hook", { probe: probe(202), waitMs: 30 });
    writeFileSync(join(dir, "locks", "runner.lock"), ownerRecord(303), { mode: 0o600 });
    expect(hook.change((state) => ({ state, value: "changed" }))).toBe("changed");
    expect(existsSync(join(dir, "locks", "runner.lock"))).toBe(false);
    writeFileSync(join(dir, "locks", "runner.lock"), ownerRecord(101, { pid_start: 5000 }), { mode: 0o600 });
    expect(() => hook.change((state) => ({ state: acquire(state, hook.holder("s"), [path("/x")]).state, value: null }))).toThrow(/owner_running/);
    expect(hook.read().held).toEqual([]);
  });

  // proves D-445 (D-069's "clearing is exclusive"): while another process is taking a stale lock over (its take-over file
  // is there), no other clears it at the same time; and a lock file left empty by a crash is never judged stale. Each
  // fails closed, and the refusal names the file and the remedy
  it("never clears a lock another process is taking over, nor an empty one, and names the remedy", () => {
    const hook = new LockStore(join(dir, "locks"), "hook", { probe: probe(202), waitMs: 20 });
    writeFileSync(join(dir, "locks", "runner.lock"), ownerRecord(303), { mode: 0o600 });
    writeFileSync(join(dir, "locks", "runner.lock.takeover"), ownerRecord(303), { mode: 0o600 });
    expect(() => hook.change((state) => ({ state, value: null }))).toThrow(/takeover_in_progress[\s\S]*runner\.lock\.takeover/);
    rmSync(join(dir, "locks", "runner.lock.takeover"));
    writeFileSync(join(dir, "locks", "runner.lock"), "", { mode: 0o600 });
    expect(() => hook.change((state) => ({ state, value: null }))).toThrow(/lock_unreadable[\s\S]*runner\.lock/);
  });

  // proves D-445 (D-243's rules): an owner in another PID namespace, or one whose boot cannot be known, is never judged
  // dead: its locks stay, and contend
  it("keeps the locks of an owner it cannot prove dead: another namespace, an unknown boot", () => {
    for (const [why, owner] of [["another namespace", probe(101, "boot-1", "ns-other")], ["an unknown boot", { ...probe(101), bootId: () => null }]] as const) {
      rmSync(join(dir, "locks", "locks.json"), { force: true });
      running.delete(101);
      const runner = new LockStore(join(dir, "locks"), "runner", { probe: owner });
      runner.change((state) => ({ state: acquire(state, runner.holder("task-1"), [path("/x")]).state, value: null }));
      const hook = new LockStore(join(dir, "locks"), "hook", { probe: probe(202) });
      expect(hook.read().held, why).toEqual([{ holder: runner.holder("task-1"), resource: path("/x") }]);
      running.set(101, 5000);
    }
  });

  // proves D-445 (review round 2 F2): a process is named by its whole identity, never by its service and PID alone. A
  // live gateway in one PID namespace keeps its lock though a gateway with the same PID in another namespace wrote the
  // table and is gone; and a new process that reuses a dead one's PID neither adopts its locks nor keeps them alive
  it("never confuses two processes that share a service name and a PID", () => {
    running.set(345, 7000);
    const live = new LockStore(join(dir, "locks"), "gateway", { probe: probe(345, "boot-1", "ns-x") });
    live.change((state) => ({ state: acquire(state, live.holder("gw-1"), [path("/work/a")]).state, value: null }));
    const twin = new LockStore(join(dir, "locks"), "gateway", { probe: probe(345, "boot-1", "ns-y") });
    expect(twin.holder("gw-1")).not.toBe(live.holder("gw-1"));
    twin.change((state) => ({ state: acquire(state, twin.holder("gw-2"), [path("/work/b")]).state, value: null }));
    // The twin is gone; a hook in the twin's namespace judges: the twin dead, the live gateway (another namespace) not.
    running.delete(345);
    const hook = new LockStore(join(dir, "locks"), "hook", { probe: probe(202, "boot-1", "ns-y") });
    expect(hook.change((state) => { const next = acquire(state, hook.holder("s"), [path("/work/a")]); return { state: next.state, value: next.result }; })).toEqual({ ok: false, blockers: [live.holder("gw-1")], deadlock: false });
    expect(hook.read().held.map((lock) => lock.holder)).not.toContain(twin.holder("gw-2"));
    // PID 101 dies and is reused by a new process (another start time): the new one is another holder, and the old
    // one's lock is dropped.
    const old = new LockStore(join(dir, "locks"), "runner", { probe: probe(101) });
    old.change((state) => ({ state: acquire(state, old.holder("task-1"), [path("/work/c")]).state, value: null }));
    running.set(101, 9999);
    const reused = new LockStore(join(dir, "locks"), "runner", { probe: probe(101) });
    expect(reused.holder("task-1")).not.toBe(old.holder("task-1"));
    expect(reused.read().held.map((lock) => lock.holder)).not.toContain(old.holder("task-1"));
  });

  // proves D-442: the folder must be the service's own and reachable by no one else; a table it cannot read grants nothing
  it("refuses a folder others can reach, and an unreadable table", () => {
    chmodSync(join(dir, "locks"), 0o750);
    // Where the system keeps no mode, whose folder it is, is where it lies.
    if (KEEPS_MODES) expect(() => new LockStore(join(dir, "locks"), "hook", { probe: probe(202) })).toThrow(/0700/);
    chmodSync(join(dir, "locks"), 0o700);
    writeFileSync(join(dir, "locks", "locks.json"), "{not json", { mode: 0o600 });
    const hook = new LockStore(join(dir, "locks"), "hook", { probe: probe(202) });
    expect(() => hook.change((state) => ({ state, value: null }))).toThrow(LockStoreError);
    expect(() => hook.read()).toThrow(/cannot be read, so no lock is granted/);
  });
});
