import { platform } from "../../platform/src/index.js";
import { chmodSync, closeSync, fsyncSync, mkdirSync, readFileSync, statSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { HostPath } from "../../contracts/src/index.js";
import { type HostProbe, type RunnerLock, RunnerLockRefused, acquireRunnerLock, judgeLock, systemProbe } from "../../journal/src/index.js";
import { type Acquired, type LockState, type LockTable, NO_LOCKS, type Resource, release, tryAcquire } from "./locks.js";

/**
 * The lock table shared by every mode on the host (Slice 2 Increment 6; D-289, D-442, D-445). The runner, the hook
 * service and the gateway are separate processes, all as juno-runner; a lock one holds must hold against the others, so
 * the table is kept in one folder only juno-runner can reach (0700, its own, judged as state at every start-up).
 *
 * - **One change at a time, by the journal's own lock (D-413, D-445):** every read-and-change holds the folder's lock
 *   file, taken exactly as a journal's is (`acquireRunnerLock`): created exclusively, a stale one taken over only through
 *   the exclusive take-over file after its owner is proved dead and the lock re-read unchanged, and only this process's
 *   own lock removed on release (D-069, D-243, D-270). A lock held by a running process is waited for, briefly; then,
 *   or on any refusal that names no live owner, the change fails closed with the journal lock's own reason and remedy
 *   (the caller treats the call as blocked, or denies it).
 * - **A process's locks die with it, by the journal lock's one judgement (`judgeLock`, D-243):** each process is
 *   recorded as a journal lock records its owner (host, boot, PID namespace, PID and its start time). Its locks and
 *   waits are dropped only once it is provably no longer running; an unknown host, boot or namespace, or another
 *   namespace, proves nothing, and its locks stay (fail-closed: a lock kept too long only makes others wait).
 * - **Written whole:** the table is written to a new file, synced, then renamed over the old one.
 */

const TABLE = "locks.json";
const WAIT_STEP_MS = 5;

export class LockStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockStoreError";
  }
}

const Resource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("path"), path: z.string() }),
  z.strictObject({ kind: z.literal("exact"), key: z.string() }),
  z.strictObject({ kind: z.literal("unresolved"), capability: z.string() }),
]);
const Table = z.strictObject({
  /** Each process with locks or waits, by its key: its owner record, as a journal lock records its owner (D-243). */
  owners: z.record(z.string(), z.string()),
  held: z.array(z.strictObject({ holder: z.string(), resource: Resource })),
  waits: z.record(z.string(), z.array(z.string())),
});
type Table = z.infer<typeof Table>;

/** A holder's process key: the part of a holder id before its first "/". */
function processOf(holder: string): string {
  const slash = holder.indexOf("/");
  return slash < 0 ? holder : holder.slice(0, slash);
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** What tells this process from every other where the system cannot: one nonce for as long as it lives. */
const nonces = new WeakMap<HostProbe, string>();
function nonceOf(probe: HostProbe): string {
  const nonce = nonces.get(probe) ?? randomUUID();
  nonces.set(probe, nonce);
  return nonce;
}

export class LockStore implements LockTable {
  readonly #folder: string;
  readonly #probe: HostProbe;
  /** This process's owner record, in the journal lock's form (D-243). */
  readonly #self: string;
  readonly #key: string;
  readonly #waitMs: number;

  /**
   * The store in `folder`, for this process, named `service`. The folder must be this process's user's own and reachable
   * by no one else (0700): it is checked here, and fails closed otherwise.
   */
  constructor(folder: string, service: string, options: { readonly probe?: HostProbe; readonly waitMs?: number } = {}) {
    const facts = statSync(folder);
    const uid = platform().accounts.self.started;
    const holder = platform().files.holder(folder, facts);
    if (!facts.isDirectory() || holder.uid !== uid || (holder.mode & 0o077) !== 0) throw new LockStoreError(`the lock folder ${folder} must be this service's own, mode 0700 (D-442)`);
    this.#folder = folder;
    this.#probe = options.probe ?? systemProbe;
    const probe = this.#probe;
    const identity = { pid: probe.pid, host: probe.hostId(), boot: probe.bootId(), pid_ns: probe.pidNamespace(), pid_start: probe.startTime(probe.pid) };
    this.#self = JSON.stringify({ ...identity, started_at: new Date().toISOString(), nonce: Math.random().toString(36).slice(2) });
    // D-445 (review round 2 F2): a process is named by everything that tells it from every other (host, boot, PID
    // namespace, PID and its start time), never by its PID alone; with any of those unknown, by a nonce of its own too (one for
    // the process, whatever number of stores it opens). So
    // two processes never share a key: none overwrites another's owner record, and only this process's own is spared
    // the liveness judgement.
    const known = Object.values(identity).every((part) => part !== null);
    const fingerprint = createHash("sha256").update(JSON.stringify(identity)).update(known ? "" : `/${nonceOf(probe)}`).digest("hex").slice(0, 16);
    this.#key = `${service}:${String(probe.pid)}@${fingerprint}`;
    this.#waitMs = options.waitMs ?? 2_000;
  }

  /** The folder the table is kept in: a service checks it is state its start-up check judged (D-194, D-445). */
  get folder(): string {
    return this.#folder;
  }

  /** The holder id of one task in this process: `<service>:<pid>@<identity>/<task>`. */
  holder(task: string): string {
    return `${this.#key}/${task}`;
  }

  /** The table as it stands, with every lock of a process provably no longer running dropped. Reads only. */
  read(): LockState {
    return this.#live(this.#load());
  }

  /**
   * One change of the table, under the folder's lock: `change` is given the table as it stands (the dead dropped) and
   * answers the new table and a value. This process is recorded as an owner whenever it holds or waits. Fails closed
   * (throws `LockStoreError`) when the lock cannot be taken in time, or the table cannot be read.
   */
  change<T>(change: (state: LockState) => { readonly state: LockState; readonly value: T }): T {
    const mutex = this.#lock();
    try {
      const table = this.#load();
      const live = this.#live(table);
      const { state, value } = change(live);
      const owners: Record<string, string> = {};
      for (const holder of [...state.held.map((lock) => lock.holder), ...Object.keys(state.waits)]) {
        const process = processOf(holder);
        const owner = process === this.#key ? this.#self : table.owners[process];
        if (owner !== undefined) owners[process] = owner;
      }
      this.#save({ owners, held: [...state.held], waits: Object.fromEntries(Object.entries(state.waits).map(([waiter, on]) => [waiter, [...on]])) });
      return value;
    } finally {
      mutex.release();
    }
  }

  #load(): Table {
    let text: string;
    try {
      text = readFileSync(join(this.#folder, TABLE), "utf8");
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return { owners: {}, ...NO_LOCKS, held: [], waits: {} };
      throw new LockStoreError(`the lock table cannot be read, so no lock is granted (D-442, fail-closed): ${error instanceof Error ? error.message : String(error)}`);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    const parsed = Table.safeParse(json);
    if (!parsed.success) throw new LockStoreError(`the lock table ${join(this.#folder, TABLE)} cannot be read, so no lock is granted (D-442, fail-closed)`);
    return parsed.data;
  }

  /** The table without the locks and waits of a process provably no longer running (`judgeLock`, D-243). */
  #live(table: Table): LockState {
    const dead = new Set(Object.entries(table.owners).filter(([key, owner]) => key !== this.#key && judgeLock(owner, this.#probe).dead).map(([key]) => key));
    const keep = (holder: string): boolean => !dead.has(processOf(holder)) && (table.owners[processOf(holder)] !== undefined || processOf(holder) === this.#key);
    return {
      held: table.held.filter((lock) => keep(lock.holder)),
      waits: Object.fromEntries(Object.entries(table.waits).filter(([waiter]) => keep(waiter)).map(([waiter, on]) => [waiter, on.filter(keep)])),
    };
  }

  #save(table: Table): void {
    const temp = join(this.#folder, `${TABLE}.${String(process.pid)}.tmp`);
    const fd = platform().files.open(temp, "replace", 0o600);
    try {
      writeSync(fd, JSON.stringify(table));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    platform().files.replace(temp, join(this.#folder, TABLE));
  }

  /** The folder's lock, as a journal's is taken (D-069, D-243, D-270); retried briefly while refused, then fails closed. */
  #lock(): RunnerLock {
    const deadline = Date.now() + this.#waitMs;
    for (;;) {
      try {
        return acquireRunnerLock(this.#folder as HostPath, () => new Date(), this.#probe, { shown: this.#folder });
      } catch (error: unknown) {
        if (!(error instanceof RunnerLockRefused)) throw error;
        if (Date.now() >= deadline) throw new LockStoreError(`the lock table in ${this.#folder} is busy or its own lock cannot be taken, so no lock is granted now (D-442, D-445, fail-closed). Its lock file is taken as a journal's lock is, so the reason below speaks of a journal; here it is the lock table's: ${error.message}`);
      }
      sleep(WAIT_STEP_MS);
    }
  }
}

/**
 * D-289 (D-445, review round 1 F2): THE shared lock folder of a service: the one given (`--locks`), else `locks` beside
 * its journal folder, so services whose journals sit side by side (the operator guide's layout) share one table without
 * being told. Every mode always locks in a shared folder. It is named to the start-up check as state before anything is
 * made, so one inside a workspace is refused first; `openLockStore` then makes it.
 */
export function sharedLockFolder(given: string | undefined, journal: string): string {
  return given ?? join(dirname(journal), "locks");
}

/** D-445: the store in a service's shared lock folder, after its start-up check judged it: made 0700 when absent. */
export function openLockStore(folder: string, service: string): LockStore {
  try {
    mkdirSync(folder, { mode: 0o700 });
    chmodSync(folder, 0o700);
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  return new LockStore(folder, service);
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

/**
 * D-289, D-445 (review rounds 3 and 4): THE reason a contended hook or gateway call is denied, in true words. A lock held
 * by this service's own earlier call (its holders start with `own.prefix`) is named as that, with what releases it
 * (`own.ends`); any other as another task's.
 */
export function lockDeniedText(blockers: readonly string[], own?: { readonly prefix: string; readonly ends: string }): string {
  if (blockers.length === 0) return "JUNO denied this call at once: JUNO's lock table could not be read now. It is not held; retry shortly (§3.3, D-289)";
  if (own !== undefined && blockers.every((blocker) => blocker.startsWith(own.prefix))) {
    const calls = blockers.map((blocker) => blocker.slice(own.prefix.length)).join(", ");
    return `JUNO denied this call at once: an earlier call JUNO allowed here (${calls}) still holds a lock on what this call would change, because JUNO has not seen it end and it may still be running. The lock is released when ${own.ends}. It is not held; retry then (§3.3, D-445)`;
  }
  return `JUNO denied this call at once: another task holds a lock on what this call would change (${blockers.join(", ")}). It is not held; retry once that work has finished (§3.3, D-289)`;
}
