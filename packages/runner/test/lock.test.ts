import { execFile } from "node:child_process";
import { closeSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AbsolutePath } from "../../contracts/src/index.js";
import { makePipe, startTimeOfStat } from "../../platform/src/index.js";
import { readTrajectory } from "../../journal/src/index.js";
import { type HostProbe, LIVENESS_PIPE, LOCK_FILE, RunnerLockError, RunnerLockRefused, TAKEOVER_FILE, acquireRunnerLock, ensureLivenessPipe, judgeLock, pipeHasReader, systemProbe } from "../src/lock.js";
import { RUNNER_RECORD } from "../src/runner.js";
import { type Harness, harness } from "./helpers.js";

const HOST = `${"a".repeat(32)}/juno-host`;
const BOOT = "11111111-2222-3333-4444-555555555555";
const NS = "pid:[4026531836]";
const OWNER = 4242;
const OWNER_START = 777_000;

/** A host where only `running` decides whether OWNER is alive. */
const probe = (overrides: Partial<HostProbe> = {}, running: boolean | null = true): HostProbe => ({
  pid: 9999,
  hostId: () => HOST,
  bootId: () => BOOT,
  pidNamespace: () => NS,
  isRunning: (pid) => (pid === OWNER ? running : true),
  startTime: (pid) => (pid === OWNER ? OWNER_START : 5),
  ...overrides,
});

const holder = (fields: Record<string, unknown> = {}): string =>
  JSON.stringify({ pid: OWNER, host: HOST, boot: BOOT, pid_ns: NS, pid_start: OWNER_START, started_at: "2026-10-29T09:00:00.000Z", nonce: "dead", ...fields });
/** A lock as JUNO wrote it before D-243 (commit bef25fe and earlier): no start time. */
const oldHolder = (fields: Record<string, unknown> = {}): string =>
  JSON.stringify({ pid: OWNER, host: HOST, boot: BOOT, pid_ns: NS, started_at: "2026-10-29T09:00:00.000Z", nonce: "old", ...fields });

let root: AbsolutePath;
let lockPath: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "juno-lock-")) as AbsolutePath;
  lockPath = join(root, LOCK_FILE);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** The lock refused to start, and the file it found is byte-for-byte unchanged. */
const expectRefused = (p: HostProbe, reason: RegExp): void => {
  const before = readFileSync(lockPath);
  expect(() => acquireRunnerLock(root, () => new Date(), p)).toThrow(RunnerLockError);
  expect(() => acquireRunnerLock(root, () => new Date(), p)).toThrow(reason);
  expect(readFileSync(lockPath).equals(before)).toBe(true);
  expect(existsSync(join(root, TAKEOVER_FILE))).toBe(false);
};

describe("a stale runner lock is cleared only when its owner is provably dead (D-025, D-064 amended by D-069)", () => {
  // proves D-690: on a system without PID namespaces (Windows, macOS) a PID nobody has ends the lock; one somebody has,
  // or that cannot be asked about, never does; and nothing of it holds where namespaces exist but cannot be read
  it("takes a PID nobody has as proof only where the machine numbers all its processes in one row", () => {
    const lone = holder({ pid_ns: null, pid_start: null });
    const at = (running: boolean | null, oneNumbering: boolean) => judgeLock(lone, probe({ pidNamespace: () => null, oneNumbering }, running));
    expect(at(false, true)).toEqual({ dead: true, reason: "owner_not_running" });
    for (const judged of [at(true, true), at(null, true), at(false, false)]) expect(judged).toEqual({ dead: false, reason: "pid_namespace_unknown" });
    // A lock from a system that has namespaces, and one whose sign of life is held, stay.
    expect(judgeLock(holder(), probe({ pidNamespace: () => null, oneNumbering: true }, false))).toMatchObject({ dead: false });
    expect(judgeLock(holder({ pid_ns: null, pid_start: null, pipe: { dev: 1, ino: 2 } }), probe({ pidNamespace: () => null, oneNumbering: true }, false), () => true)).toEqual({ dead: false, reason: "owner_holds_pipe" });
  });

  // proves D-069 case 1: a live owner on the same host keeps the journal; the new runner refuses
  it("refuses when the recorded owner is running", () => {
    writeFileSync(lockPath, holder());
    expectRefused(probe({}, true), /owner_running/);
  });

  // proves D-069 case 1: liveness that cannot be read is not proof of death
  it("refuses when the owner's liveness is unknown", () => {
    writeFileSync(lockPath, holder());
    expectRefused(probe({}, null), /liveness_unknown/);
  });

  // proves D-069 case 1 on the real host: this process holds the lock, so a second acquire refuses
  it("refuses a second lock while this live process holds it", () => {
    const lock = acquireRunnerLock(root);
    expect(lock.cleared).toBeNull();
    expectRefused(systemProbe, /owner_running/);
    lock.release();
    expect(existsSync(lockPath)).toBe(false);
  });

  // proves D-069 case 2: same host and boot, recorded PID not running, same PID namespace: cleared
  it("clears the lock of a dead owner on the same host", () => {
    writeFileSync(lockPath, holder());
    const lock = acquireRunnerLock(root, () => new Date(), probe({}, false));
    expect(lock.cleared).toMatchObject({ reason: "owner_not_running", holder: { pid: OWNER, nonce: "dead" } });
    expect(JSON.parse(readFileSync(lockPath, "utf8"))).toMatchObject({ pid: 9999, host: HOST, boot: BOOT, pid_ns: NS });
    expect(existsSync(join(root, TAKEOVER_FILE))).toBe(false);
    // The new lock is held: a further runner refuses.
    expectRefused(probe({ pid: 1234 }), /owner_running/);
    lock.release();
  });

  // proves D-069 case 2: the same host has rebooted since the lock was written, so its owner cannot be running
  it("clears the lock when the same host has rebooted since", () => {
    writeFileSync(lockPath, holder({ boot: "99999999-2222-3333-4444-555555555555" }));
    const lock = acquireRunnerLock(root, () => new Date(), probe({}, true));
    expect(lock.cleared).toMatchObject({ reason: "host_rebooted" });
    lock.release();
  });

  // proves D-069 case 2 on the real host: a process that has exited, recorded with this host's identity, is cleared
  it("clears the lock of a real process that has exited", async () => {
    const pid = await new Promise<number>((resolve, reject) => {
      const child = execFile(process.execPath, ["-e", "0"]);
      child.on("error", reject);
      child.on("exit", () => {
        if (child.pid === undefined) reject(new Error("no pid"));
        else resolve(child.pid);
      });
    });
    expect(systemProbe.isRunning(pid)).toBe(false);
    writeFileSync(lockPath, holder({ pid, host: systemProbe.hostId(), boot: systemProbe.bootId(), pid_ns: systemProbe.pidNamespace(), pid_start: 1 }));
    const lock = acquireRunnerLock(root);
    expect(lock.cleared).toMatchObject({ reason: "owner_not_running", holder: { pid } });
    lock.release();
  });

  // proves D-069 case 3: a lock written on another host is never cleared, even if its PID is not running here
  it("refuses a lock from another host", () => {
    writeFileSync(lockPath, holder({ host: `${"b".repeat(32)}/juno-host` }));
    expectRefused(probe({}, false), /other_host/);
    // Another host's reboot proves nothing either.
    writeFileSync(lockPath, holder({ host: `${"b".repeat(32)}/other`, boot: "99999999-2222-3333-4444-555555555555" }));
    expectRefused(probe({}, false), /other_host/);
  });

  // proves D-069 case 3: no host identity on either side is never "the same host"
  it("refuses when either host identity is unknown", () => {
    writeFileSync(lockPath, holder({ host: null }));
    expectRefused(probe({}, false), /host_unknown/);
    writeFileSync(lockPath, holder());
    expectRefused(probe({ hostId: () => null }, false), /host_unknown/);
  });

  // proves D-069 case 3: a different PID namespace on the same host cannot prove the owner dead
  it("refuses when the owner ran in another PID namespace, or the boot is unknown", () => {
    writeFileSync(lockPath, holder({ pid_ns: "pid:[4026532000]" }));
    expectRefused(probe({}, false), /pid_namespace_differs/);
    writeFileSync(lockPath, holder({ boot: null }));
    expectRefused(probe({}, false), /boot_unknown/);
  });

  // proves D-069 case 4: a lock that cannot be read or parsed refuses, whatever it says
  it("refuses an unreadable lock", () => {
    const unreadable = [
      "",
      "not json",
      "[]",
      JSON.stringify({ pid: OWNER, started_at: "2026-10-29T09:00:00.000Z", nonce: "old-format" }),
      holder({ pid: 0 }),
      holder({ pid: -1 }),
      holder({ pid: 1.5 }),
      holder({ extra: true }),
    ];
    for (const content of unreadable) {
      writeFileSync(lockPath, content);
      expectRefused(probe({}, false), /lock_unreadable/);
    }
    // A lock path that cannot be read as a file.
    rmSync(lockPath);
    mkdirSync(lockPath);
    expect(() => acquireRunnerLock(root, () => new Date(), probe({}, false))).toThrow(/lock_unreadable/);
    expect(existsSync(lockPath)).toBe(true);
  });

  // proves D-069: a lock replaced after it was judged (another runner's fresh lock) is never removed
  it("refuses when the lock changed between judging and clearing", () => {
    writeFileSync(lockPath, holder());
    const fresh = holder({ pid: 777, nonce: "fresh" });
    const racing = probe({
      isRunning: () => {
        writeFileSync(lockPath, fresh);
        return false;
      },
    });
    expect(() => acquireRunnerLock(root, () => new Date(), racing)).toThrow(/lock_changed/);
    expect(readFileSync(lockPath, "utf8")).toBe(fresh);
    expect(existsSync(join(root, TAKEOVER_FILE))).toBe(false);
  });

  // proves D-069: only one runner clears a stale lock; a takeover in progress (or left by a crash) refuses
  it("refuses while another runner holds the takeover", () => {
    writeFileSync(lockPath, holder());
    writeFileSync(join(root, TAKEOVER_FILE), "other");
    const before = readFileSync(lockPath);
    expect(() => acquireRunnerLock(root, () => new Date(), probe({}, false))).toThrow(/clearing this lock/);
    expect(readFileSync(lockPath).equals(before)).toBe(true);
    expect(readFileSync(join(root, TAKEOVER_FILE), "utf8")).toBe("other");
  });
});

describe("the runner records a cleared lock (D-069)", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(() => {
    h.cleanup();
  });

  // proves D-069 / §3.4: a runner that clears a dead owner's lock starts, and the clearing is in its journal record
  it("starts over a dead owner's lock and journals the clearing", async () => {
    const pid = await new Promise<number>((resolve, reject) => {
      const child = execFile(process.execPath, ["-e", "0"]);
      child.on("error", reject);
      child.on("exit", () => (child.pid === undefined ? reject(new Error("no pid")) : resolve(child.pid)));
    });
    writeFileSync(join(h.journal.root, LOCK_FILE), holder({ pid, host: systemProbe.hostId(), boot: systemProbe.bootId(), pid_ns: systemProbe.pidNamespace(), pid_start: 1 }));
    const { runner } = h.runner([]);
    const notes = readTrajectory(h.journal.root, RUNNER_RECORD).map(h.payload);
    expect(notes).toEqual([expect.objectContaining({ type: "stale_lock_cleared", reason: "owner_not_running", holder: expect.objectContaining({ pid }) })]);
    runner.close();
    // The record reads back at the next start.
    expect(() => h.runner([])).not.toThrow();
  });
});

describe("a lock left by a service killed without a stop is taken over; one JUNO cannot prove dead refuses in plain words (D-243)", () => {
  // proves D-243: an unreadable namespace is not reported as a different one, and still refuses (restrictive)
  it("refuses with pid_namespace_unknown when either namespace cannot be read, never pid_namespace_differs", () => {
    writeFileSync(lockPath, holder({ pid_ns: null }));
    expectRefused(probe({}, false), /pid_namespace_unknown/);
    writeFileSync(lockPath, holder());
    expectRefused(probe({ pidNamespace: () => null }, false), /pid_namespace_unknown/);
    // Different, readable namespaces still refuse as before (D-069 case 3).
    writeFileSync(lockPath, holder({ pid_ns: "pid:[4026532000]" }));
    expectRefused(probe({}, false), /pid_namespace_differs/);
  });

  // proves D-243: in the same namespace, a PID now held by a process that started at another time is not the owner
  it("takes over a lock whose PID now belongs to a different process, by start time", () => {
    writeFileSync(lockPath, holder());
    const lock = acquireRunnerLock(root, () => new Date(), probe({ startTime: (pid) => (pid === OWNER ? OWNER_START + 1 : 5) }, true));
    expect(lock.cleared).toMatchObject({ reason: "owner_pid_reused", holder: { pid: OWNER } });
    lock.release();
    // The same start time is the owner: refused.
    writeFileSync(lockPath, holder());
    expectRefused(probe({}, true), /owner_running/);
    // A start time that cannot be read proves nothing.
    expectRefused(probe({ startTime: () => null }, true), /liveness_unknown/);
  });

  // proves D-243: WSL's teardown gives the new instance the dead one's namespace name and, often, the service's PID again;
  // the lock's PID is then this very process, which holds no such lock
  it("takes over a lock whose PID is this process's own, written by an earlier process", () => {
    // A lock written before D-243 records no start time; this process always records one, so it is not this one's.
    writeFileSync(lockPath, oldHolder({ pid: 9999 }));
    const old = acquireRunnerLock(root, () => new Date(), probe());
    expect(old.cleared).toMatchObject({ reason: "owner_pid_reused", holder: { pid: 9999, nonce: "old" } });
    old.release();
    // A lock with another start time is an earlier process's.
    writeFileSync(lockPath, holder({ pid: 9999, pid_start: 3 }));
    const earlier = acquireRunnerLock(root, () => new Date(), probe());
    expect(earlier.cleared).toMatchObject({ reason: "owner_pid_reused" });
    earlier.release();
    // This process's own start time: it is this process's lock, held, so refused.
    writeFileSync(lockPath, holder({ pid: 9999, pid_start: 5 }));
    expectRefused(probe(), /owner_running/);
  });

  // proves D-243 against the real host: this process's own lock records its start time, and a second acquire by the same
  // process is refused as owner_running, never taken over as a reused PID
  it("records the real start time, and this live process's own lock is never taken over", () => {
    const mine = systemProbe.startTime(process.pid);
    expect(typeof mine).toBe("number");
    const lock = acquireRunnerLock(root);
    expect(JSON.parse(readFileSync(lockPath, "utf8"))).toMatchObject({ pid: process.pid, pid_start: mine });
    expectRefused(systemProbe, /owner_running/);
    expect(judgeLock(readFileSync(lockPath, "utf8"), systemProbe)).toEqual({ dead: false, reason: "owner_running" });
    lock.release();
  });

  // proves D-243: a lock written by JUNO before D-243 (no start time) whose owner is not running is still taken over
  it("takes over an old-format lock whose owner is not running, and refuses one whose PID is in use", () => {
    writeFileSync(lockPath, oldHolder());
    const lock = acquireRunnerLock(root, () => new Date(), probe({}, false));
    expect(lock.cleared).toMatchObject({ reason: "owner_not_running", holder: { nonce: "old" } });
    lock.release();
    writeFileSync(lockPath, oldHolder());
    expectRefused(probe({}, true), /does not record when its owner started/);
  });

  // proves D-243: the refusal names the journal's real path (never the handle /proc/self/fd/<n>) and a command that works
  it("names the lock's real path and how to remove it, and never says to stop a service that is not provably running", () => {
    writeFileSync(lockPath, holder({ pid_ns: "pid:[4026532000]" }));
    let thrown: unknown;
    try {
      acquireRunnerLock(root, () => new Date(), probe({}, false), { shown: "/var/lib/juno-runner/journal" });
    } catch (error: unknown) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RunnerLockRefused);
    const refused = thrown as RunnerLockRefused;
    expect(refused.reason).toBe("pid_namespace_differs");
    expect(refused.lockPath).toBe("/var/lib/juno-runner/journal/runner.lock");
    expect(refused.message).toContain("rm /var/lib/juno-runner/journal/runner.lock");
    expect(refused.message).toContain("pgrep -af 'juno[.]js (hook serve|checkpoint restore)|runner/src/main[.]js'");
    expect(refused.message).not.toContain("/proc/self/fd");
    expect(refused.message).not.toMatch(/systemctl --user stop/);
  });

  // proves D-243: a caller that must not take a lock over (the checkpoint restore) is refused with owner_dead, the lock unchanged
  it("refuses with owner_dead, changing nothing, when taking over is not allowed", () => {
    writeFileSync(lockPath, holder());
    const before = readFileSync(lockPath);
    expect(() => acquireRunnerLock(root, () => new Date(), probe({}, false), { reclaim: false })).toThrow(/owner_dead/);
    expect(readFileSync(lockPath).equals(before)).toBe(true);
    expect(existsSync(join(root, TAKEOVER_FILE))).toBe(false);
  });

  // proves D-243 (review round 2 of PR #65): a take-over file left by a crash in the middle of a take-over is named by
  // its real path, never the handle /proc/self/fd/<n>, and the remedy removes it with the lock, after the same check
  it("names a leftover take-over file by its real path, and removes it in the remedy", () => {
    writeFileSync(lockPath, holder());
    writeFileSync(join(root, TAKEOVER_FILE), holder());
    // The folder held by a handle, as the hook and gateway services hold the journal (D-213).
    const fd = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY);
    let thrown: unknown;
    try {
      acquireRunnerLock(`/proc/self/fd/${String(fd)}` as AbsolutePath, () => new Date(), probe({}, false), { shown: "/var/lib/juno-runner/journal" });
    } catch (error: unknown) {
      thrown = error;
    } finally {
      closeSync(fd);
    }
    expect(thrown).toBeInstanceOf(RunnerLockRefused);
    const refused = thrown as RunnerLockRefused;
    expect(refused.reason).toBe("takeover_in_progress");
    expect(refused.message).toContain("clearing this lock");
    expect(refused.message).toContain("rm /var/lib/juno-runner/journal/runner.lock.takeover /var/lib/juno-runner/journal/runner.lock");
    expect(refused.message).toContain("pgrep -af 'juno[.]js (hook serve|checkpoint restore)|runner/src/main[.]js'");
    expect(refused.message).not.toContain("/proc/self/fd");
    expect(refused.message).not.toContain(root);
    // Nothing was changed.
    expect(readFileSync(lockPath, "utf8")).toBe(holder());
    expect(readFileSync(join(root, TAKEOVER_FILE), "utf8")).toBe(holder());
  });

  // proves D-243: every refusal says why once, in words, never the bare reason twice
  it("explains every refusal reason in words", () => {
    for (const [content, p, reason] of [[holder({ pid_ns: null }), probe({}, false), "pid_namespace_unknown"], [holder(), probe({}, null), "liveness_unknown"], [holder({ host: `${"b".repeat(32)}/x` }), probe({}, false), "other_host"]] as const) {
      writeFileSync(lockPath, content);
      expect(() => acquireRunnerLock(root, () => new Date(), p)).toThrow(new RegExp(`is held \\(${reason}\\): (?!${reason})`));
    }
  });

  // proves D-243: neither form of the checkpoint restore takes a dead owner's lock over; it refuses, changing nothing
  it("never takes a lock over in a checkpoint restore, in the container form too", async () => {
    const { runCheckpointCli } = await import("../src/restore.js");
    const journalDir = join(root, "journal");
    mkdirSync(journalDir, { mode: 0o700 });
    // The last number Linux could give, above every one of macOS, and odd, which Windows never gives: a small one belonged to a program on a CI machine once.
    const NOBODY = 4_194_303;
    const stale = holder({ pid: NOBODY, host: systemProbe.hostId(), boot: systemProbe.bootId(), pid_ns: systemProbe.pidNamespace(), pid_start: 1 });
    // A PID that is not running here: the owner is provably dead, so only the refusal to take over can stop the restore.
    expect(systemProbe.isRunning(NOBODY)).toBe(false);
    writeFileSync(join(journalDir, LOCK_FILE), stale);
    const lines: string[] = [];
    const io = { readFile: () => "", out: (text: string) => lines.push(text), err: (text: string) => lines.push(text) };
    const code = await runCheckpointCli(["restore", "--journal", journalDir, "--checkpoints", join(root, "store"), "--compose", "/nonexistent/docker-compose.yml", "--project", "p", "--principal", "alireza", "task-1", "0".repeat(64)], io);
    expect(code).toBe(1);
    expect(lines.join("")).toContain("(owner_dead)");
    expect(readFileSync(join(journalDir, LOCK_FILE), "utf8")).toBe(stale);
  });

  // proves D-243: the start time is field 22 of /proc/<pid>/stat, read after the last ")" of the command name
  it("reads the start time from a stat line whose command name holds spaces and parentheses", () => {
    const tail = (start: string): string => ["S", ...Array.from({ length: 18 }, (_, i) => String(i + 1)), start, "0", "0"].join(" ");
    expect(startTimeOfStat(`123 (node) ${tail("4567")}`)).toEqual({ pid: 123, start: 4567 });
    expect(startTimeOfStat(`123 (a) (b c) ${tail("89")}`)).toEqual({ pid: 123, start: 89 });
    expect(startTimeOfStat("123 (node) S 1 2")).toBeNull();
    expect(startTimeOfStat(`x (node) ${tail("1")}`)).toBeNull();
    expect(startTimeOfStat(`123 (node) ${tail("-1")}`)).toBeNull();
    const self = startTimeOfStat(readFileSync("/proc/self/stat", "utf8"));
    expect(self?.pid).toBe(process.pid);
  });
});

/** A separate, live process that holds `path` open for reading until killed (as a JUNO holder in another namespace would). */
async function pipeHolder(path: string): Promise<{ stop: () => Promise<void> }> {
  const code = 'const fs = require("node:fs"); fs.openSync(process.argv[1], fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); process.stdout.write("holding\\n"); setInterval(() => undefined, 1000);';
  let ended: () => void = () => undefined;
  const done = new Promise<void>((resolve) => (ended = resolve));
  const child = execFile(process.execPath, ["-e", code, path], () => ended());
  await new Promise<void>((resolve) => child.stdout?.on("data", () => resolve()));
  return { stop: async () => { child.kill("SIGKILL"); await done; } };
}

describe("D-270 (finding 19 of the field report): a lock from another PID namespace is judged by the journal's liveness pipe", () => {
  const OTHER_NS = "pid:[4026532999]";
  const pipeOf = (): { dev: number; ino: number } => {
    const info = lstatSync(join(root, LIVENESS_PIPE));
    return { dev: info.dev, ino: info.ino };
  };

  // proves D-270: the start makes the pipe once, a named pipe only the journal folder's owner can open; anything else
  // already there is left alone and said
  it("makes the liveness pipe once, and leaves anything else there alone", async () => {
    expect(await ensureLivenessPipe(root, root)).toBeNull();
    const made = lstatSync(join(root, LIVENESS_PIPE));
    expect(made.isFIFO()).toBe(true);
    expect(made.mode & 0o777).toBe(0o600);
    expect(made.uid).toBe(statSync(root).uid);
    expect(await ensureLivenessPipe(root, root)).toBeNull();
    expect(lstatSync(join(root, LIVENESS_PIPE)).ino).toBe(made.ino);
    rmSync(join(root, LIVENESS_PIPE));
    writeFileSync(join(root, LIVENESS_PIPE), "not a pipe");
    expect(await ensureLivenessPipe(root, "/var/lib/juno-runner/journal")).toBe("/var/lib/juno-runner/journal/runner.lock.pipe is there but is not a named pipe of the journal folder's owner");
    expect(readFileSync(join(root, LIVENESS_PIPE), "utf8")).toBe("not a pipe");
    expect(pipeHasReader(root, pipeOf())).toBeNull();
    rmSync(join(root, LIVENESS_PIPE));
    expect(await makePipe(root, root, LIVENESS_PIPE, join(root, "no-such-mkfifo"))).toMatch(/could not make .*runner\.lock\.pipe/);
  });

  // proves D-270: a holder keeps the pipe open while it holds the lock and records it; it lets it go on release, and a
  // program it starts does not keep it (opened close-on-exec), so a holder that is gone leaves no reader behind
  it("holds the pipe while the lock is held, records it, and lets it go on release, whatever it started", async () => {
    expect(await ensureLivenessPipe(root, root)).toBeNull();
    const lock = acquireRunnerLock(root, () => new Date(), probe({}, false));
    expect(JSON.parse(readFileSync(lockPath, "utf8"))).toMatchObject({ pipe: pipeOf() });
    expect(pipeHasReader(root, pipeOf())).toBe(true);
    let ended: () => void = () => undefined;
    const done = new Promise<void>((resolve) => (ended = resolve));
    const child = execFile("/bin/sleep", ["3"], () => ended());
    lock.release();
    expect(existsSync(lockPath)).toBe(false);
    expect(pipeHasReader(root, pipeOf())).toBe(false);
    child.kill("SIGKILL");
    await done;
  });

  // proves D-270: with no pipe in the journal folder the lock records none, as before
  it("records no pipe when the journal folder has none", () => {
    const lock = acquireRunnerLock(root, () => new Date(), probe({}, false));
    expect(JSON.parse(readFileSync(lockPath, "utf8"))).not.toHaveProperty("pipe");
    lock.release();
  });

  // proves D-270 for finding 19: a lock taken in another PID namespace on the same machine and boot (WSL's earlier
  // instance), whose owner held the pipe, is taken over when no process holds the pipe any more
  it("takes over a lock from another namespace whose pipe nobody holds", async () => {
    expect(await ensureLivenessPipe(root, root)).toBeNull();
    writeFileSync(lockPath, holder({ pid_ns: OTHER_NS, pipe: pipeOf() }));
    const lock = acquireRunnerLock(root, () => new Date(), probe());
    expect(lock.cleared).toMatchObject({ reason: "owner_pipe_closed", holder: { pid_ns: OTHER_NS } });
    expect(JSON.parse(readFileSync(lockPath, "utf8"))).toMatchObject({ pid: 9999, pid_ns: NS, pipe: pipeOf() });
    lock.release();
  });

  // proves D-270 (the case a PID and a start time cannot decide): the same lock while a live process holds the pipe is
  // refused, unchanged, and the refusal gives no command that removes it
  it("refuses a lock from another namespace while a live process holds the pipe", async () => {
    expect(await ensureLivenessPipe(root, root)).toBeNull();
    writeFileSync(lockPath, holder({ pid_ns: OTHER_NS, pipe: pipeOf() }));
    const holding = await pipeHolder(join(root, LIVENESS_PIPE));
    try {
      expectRefused(probe({}, false), /owner_holds_pipe/);
      let refused: RunnerLockRefused | null = null;
      try {
        acquireRunnerLock(root, () => new Date(), probe({}, false), { shown: "/var/lib/juno-runner/journal" });
      } catch (error: unknown) {
        refused = error as RunnerLockRefused;
      }
      expect(refused?.reason).toBe("owner_holds_pipe");
      expect(refused?.message).toContain("a JUNO process still holds the journal's liveness pipe /var/lib/juno-runner/journal/runner.lock.pipe open");
      expect(refused?.message).toContain("Do not remove the lock while a process holds the pipe");
      expect(refused?.message).not.toContain("`rm ");
    } finally {
      await holding.stop();
    }
    // Once the holder is gone, the next start takes the lock over.
    expect(acquireRunnerLock(root, () => new Date(), probe()).cleared).toMatchObject({ reason: "owner_pipe_closed" });
  });

  // proves D-270: in the lock's own namespace both proofs are needed: a PID that is not running does not take over a lock
  // whose pipe a live process still holds
  it("refuses in the same namespace while the pipe is held, though the PID is not running", async () => {
    expect(await ensureLivenessPipe(root, root)).toBeNull();
    writeFileSync(lockPath, holder({ pipe: pipeOf() }));
    const holding = await pipeHolder(join(root, LIVENESS_PIPE));
    try {
      expectRefused(probe({}, false), /owner_holds_pipe/);
    } finally {
      await holding.stop();
    }
    expect(acquireRunnerLock(root, () => new Date(), probe({}, false)).cleared).toMatchObject({ reason: "owner_not_running" });
  });

  // proves D-270: a pipe replaced since the lock was taken is not the owner's (another inode), so JUNO cannot tell and
  // refuses; a lock from another namespace with no pipe recorded refuses as before (D-243), naming D-270
  it("refuses a replaced pipe, and a lock from another namespace that records none", async () => {
    expect(await ensureLivenessPipe(root, root)).toBeNull();
    const first = pipeOf();
    const holding = await pipeHolder(join(root, LIVENESS_PIPE));
    try {
      rmSync(join(root, LIVENESS_PIPE));
      expect(await ensureLivenessPipe(root, root)).toBeNull();
      expect(pipeOf().ino).not.toBe(first.ino);
      writeFileSync(lockPath, holder({ pid_ns: OTHER_NS, pipe: first }));
      expectRefused(probe({}, false), /pipe_unknown/);
    } finally {
      await holding.stop();
    }
    writeFileSync(lockPath, holder({ pid_ns: OTHER_NS }));
    expectRefused(probe({}, false), /pid_namespace_differs\): the lock was taken in another PID namespace .*does not record that its owner held the journal's liveness pipe/);
  });

  // proves D-270's bounds: the pipe proves nothing about another machine or an unknown boot (another kernel); it decides
  // when this process's namespace cannot be read, on the same boot
  it("uses the pipe only on the same machine and boot", async () => {
    expect(await ensureLivenessPipe(root, root)).toBeNull();
    const closed = () => false;
    expect(judgeLock(holder({ pid_ns: OTHER_NS, pipe: pipeOf(), host: `${"b".repeat(32)}/x` }), probe(), closed)).toEqual({ dead: false, reason: "other_host" });
    expect(judgeLock(holder({ pid_ns: OTHER_NS, pipe: pipeOf(), boot: null }), probe(), closed)).toEqual({ dead: false, reason: "boot_unknown" });
    expect(judgeLock(holder({ pid_ns: OTHER_NS, pipe: pipeOf() }), probe({ bootId: () => null }), closed)).toEqual({ dead: false, reason: "boot_unknown" });
    expect(judgeLock(holder({ pipe: pipeOf() }), probe({ pidNamespace: () => null }), closed)).toEqual({ dead: true, reason: "owner_pipe_closed" });
    expect(judgeLock(holder({ pid_ns: OTHER_NS, pipe: pipeOf() }), probe(), () => null)).toEqual({ dead: false, reason: "pipe_unknown" });
    expect(judgeLock(holder({ pid_ns: OTHER_NS, pipe: pipeOf(), boot: "99999999-2222-3333-4444-555555555555" }), probe(), () => true)).toEqual({ dead: false, reason: "owner_holds_pipe" });
    expect(judgeLock(holder({ pid_ns: OTHER_NS, pipe: pipeOf(), boot: "99999999-2222-3333-4444-555555555555" }), probe(), closed)).toEqual({ dead: true, reason: "host_rebooted" });
  });
});
