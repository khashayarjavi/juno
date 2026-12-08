import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type HostProbe, systemProbe } from "../../journal/src/index.js";
import { type Acquired, type LockState, type LockTable, NO_LOCKS, type Resource, release, tryAcquire } from "./locks.js";

/**
 * The lock table shared by every mode on the host (Slice 2 Increment 6; D-289, D-442). The runner, the hook service and
 * the gateway are separate processes, all as juno-runner; a lock one holds must hold against the others, so the table is
 * kept in one folder only juno-runner can reach (0700, its own, outside every workload mount).
 *
 * - **One change at a time:** every read-and-change runs under a mutual-exclusion file created exclusively. A mutex left
 *   by a process that is provably no longer running (another boot, its PID not running, or its PID reused, as the
 *   journal lock judges it, D-243) is removed; one held by a running process is waited for, briefly, then the change
 *   fails closed (the caller treats the call as blocked, or denies it).
 * - **A process's locks die with it:** each process is recorded with its PID, the PID's start time and the boot; at
 *   every change, the locks and waits of a process provably no longer running are dropped.
 * - **Written whole:** the table is written to a new file, synced, then renamed over the old one.
 */

const MUTEX = "locks.mutex";
const TABLE = "locks.json";
const WAIT_STEP_MS = 5;

export class LockStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockStoreError";
  }
}

const Owner = z.strictObject({ pid: z.number().int().min(1), pid_start: z.number().int().nullable(), boot: z.string().nullable() });
type Owner = z.infer<typeof Owner>;
const Resource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("path"), path: z.string() }),
  z.strictObject({ kind: z.literal("exact"), key: z.string() }),
  z.strictObject({ kind: z.literal("unresolved"), capability: z.string() }),
]);
const Table = z.strictObject({
  owners: z.record(z.string(), Owner),
  held: z.array(z.strictObject({ holder: z.string(), resource: Resource })),
  waits: z.record(z.string(), z.array(z.string())),
});
type Table = z.infer<typeof Table>;

/** A holder's process key: the part of a holder id before its first "/". */
function processOf(holder: string): string {
  const slash = holder.indexOf("/");
  return slash < 0 ? holder : holder.slice(0, slash);
}

/** Whether an owner is provably no longer running (another boot, its PID gone, or reused; D-243). */
function gone(owner: Owner, probe: HostProbe): boolean {
  const boot = probe.bootId();
  if (owner.boot !== null && boot !== null && owner.boot !== boot) return true;
  if (owner.pid === probe.pid) {
    const mine = probe.startTime(probe.pid);
    return owner.pid_start !== null && mine !== null && owner.pid_start !== mine;
  }
  const running = probe.isRunning(owner.pid);
  if (running === false) return true;
  if (running === null || owner.pid_start === null) return false;
  const start = probe.startTime(owner.pid);
  return start !== null && start !== owner.pid_start;
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export class LockStore implements LockTable {
  readonly #folder: string;
  readonly #probe: HostProbe;
  readonly #self: Owner;
  readonly #key: string;
  readonly #waitMs: number;

  /**
   * The store in `folder`, for this process, named `service`. The folder must be this process's user's own and reachable
   * by no one else (0700): it is checked here, and fails closed otherwise.
   */
  constructor(folder: string, service: string, options: { readonly probe?: HostProbe; readonly waitMs?: number } = {}) {
    const facts = statSync(folder);
    const uid = process.getuid?.() ?? -1;
    if (!facts.isDirectory() || facts.uid !== uid || (facts.mode & 0o077) !== 0) throw new LockStoreError(`the lock folder ${folder} must be this service's own, mode 0700 (D-442)`);
    this.#folder = folder;
    this.#probe = options.probe ?? systemProbe;
    this.#self = { pid: this.#probe.pid, pid_start: this.#probe.startTime(this.#probe.pid), boot: this.#probe.bootId() };
    this.#key = `${service}:${String(this.#self.pid)}`;
    this.#waitMs = options.waitMs ?? 2_000;
  }

  /** The folder the table is kept in: a service checks it is state its start-up check judged (D-194, D-445). */
  get folder(): string {
    return this.#folder;
  }

  /** The holder id of one task in this process: `<service>:<pid>/<task>`. */
  holder(task: string): string {
    return `${this.#key}/${task}`;
  }

  /** The table as it stands, with every lock of a process no longer running dropped. Reads only. */
  read(): LockState {
    return this.#live(this.#load());
  }

  /**
   * One change of the table, under the mutex: `change` is given the table as it stands (the dead dropped) and answers the
   * new table and a value. This process is recorded as an owner whenever it holds or waits. Fails closed (throws) when
   * the mutex stays held by a running process for longer than the wait.
   */
  change<T>(change: (state: LockState) => { readonly state: LockState; readonly value: T }): T {
    this.#lock();
    try {
      const table = this.#load();
      const live = this.#live(table);
      const { state, value } = change(live);
      const owners: Record<string, Owner> = {};
      for (const holder of [...state.held.map((lock) => lock.holder), ...Object.keys(state.waits)]) {
        const process = processOf(holder);
        const owner = process === this.#key ? this.#self : table.owners[process];
        if (owner !== undefined) owners[process] = owner;
      }
      this.#save({ owners, held: [...state.held], waits: Object.fromEntries(Object.entries(state.waits).map(([waiter, on]) => [waiter, [...on]])) });
      return value;
    } finally {
      this.#unlock();
    }
  }

  #load(): Table {
    let text: string;
    try {
      text = readFileSync(join(this.#folder, TABLE), "utf8");
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return { owners: {}, ...NO_LOCKS, held: [], waits: {} };
      throw error;
    }
    const parsed = Table.safeParse(JSON.parse(text));
    if (!parsed.success) throw new LockStoreError("the lock table cannot be read, so no lock is granted (D-442, fail-closed)");
    return parsed.data;
  }

  /** The table without the locks and waits of a process provably no longer running. */
  #live(table: Table): LockState {
    const dead = new Set(Object.entries(table.owners).filter(([key, owner]) => key !== this.#key && gone(owner, this.#probe)).map(([key]) => key));
    const keep = (holder: string): boolean => !dead.has(processOf(holder)) && (table.owners[processOf(holder)] !== undefined || processOf(holder) === this.#key);
    return {
      held: table.held.filter((lock) => keep(lock.holder)),
      waits: Object.fromEntries(Object.entries(table.waits).filter(([waiter]) => keep(waiter)).map(([waiter, on]) => [waiter, on.filter(keep)])),
    };
  }

  #save(table: Table): void {
    const temp = join(this.#folder, `${TABLE}.${String(process.pid)}.tmp`);
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try {
      writeSync(fd, JSON.stringify(table));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, join(this.#folder, TABLE));
  }

  #lock(): void {
    const path = join(this.#folder, MUTEX);
    const deadline = Date.now() + this.#waitMs;
    for (;;) {
      try {
        const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try {
          writeSync(fd, JSON.stringify(this.#self));
          if (fstatSync(fd).uid !== (process.getuid?.() ?? -1)) throw new LockStoreError("the lock mutex is not this service's own (D-442)");
        } finally {
          closeSync(fd);
        }
        return;
      } catch (error: unknown) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      }
      // Held: removed if its process is provably no longer running; else waited for, briefly.
      let holder: Owner | null;
      try {
        const parsed = Owner.safeParse(JSON.parse(readFileSync(path, "utf8")));
        holder = parsed.success ? parsed.data : null;
      } catch {
        holder = null;
      }
      if (holder !== null && gone(holder, this.#probe)) {
        try {
          unlinkSync(path);
        } catch {
          // Another process removed it first.
        }
        continue;
      }
      if (Date.now() >= deadline) throw new LockStoreError("the lock table is busy, so no lock is granted now (D-442, fail-closed)");
      sleep(WAIT_STEP_MS);
    }
  }

  #unlock(): void {
    try {
      unlinkSync(join(this.#folder, MUTEX));
    } catch {
      // Already gone.
    }
  }
}

/**
 * D-289 (D-445): one call's locks in hook or gateway mode, taken at once or not at all: a call that contends with a lock
 * another task holds is denied, never held, so it records no wait. A call that locks nothing takes nothing. A table that
 * cannot be read or stays busy grants nothing (fail-closed): the call is denied, naming no holder.
 */
export function lockForCall(table: LockTable, holder: string, resources: readonly Resource[]): Acquired {
  if (resources.length === 0) return { ok: true };
  try {
    return table.change((state) => {
      const next = tryAcquire(state, holder, resources);
      return { state: next.state, value: next.result };
    });
  } catch (error: unknown) {
    if (!(error instanceof LockStoreError)) throw error;
    return { ok: false, blockers: [], deadlock: false };
  }
}

/** D-289 (D-445): releases one hook or gateway call's locks; a busy table drops them once this process no longer runs. */
export function unlockCall(table: LockTable, holder: string): void {
  try {
    table.change((state) => ({ state: release(state, holder), value: null }));
  } catch (error: unknown) {
    if (!(error instanceof LockStoreError)) throw error;
  }
}

/** D-289: the reason a contended hook or gateway call is denied, in plain words. */
export function lockDeniedText(blockers: readonly string[]): string {
  const who = blockers.length === 0 ? "JUNO's lock table could not be read now" : `another task holds a lock on what this call would change (${blockers.join(", ")})`;
  return `JUNO denied this call at once: ${who}. It is not held; retry once that work has finished (§3.3, D-289)`;
}
