/**
 * Resource locks (spec §3.3; Slice 2 Increment 6; D-289, D-292, D-442). The one place that decides whether two locks
 * contend, and whether a wait would close a cycle (D-413). It holds no I/O: a store shares it between the services
 * (D-442), and the modes ask it before a `write` or `irreversible` call runs.
 *
 * - **Locks key on resolved concrete resources, never on declared scope selectors** (§3.3): a resolved absolute path, or
 *   an exact key (a repository id, a `host:port`, a record id), or, for a resource that could not be resolved before the
 *   call, the whole of its class.
 * - **Contention is containment for paths** (either path contains the other, whole segments only), **equality for
 *   exact keys**, and an unresolved resource contends with every lock (D-442: §3.3's "everything in their capability
 *   class" read restrictively, the class being undefined).
 * - **A call acquires all its resources or none.** A holder never contends with itself.
 * - **The wait-for graph:** a holder that cannot acquire waits on the holders of the locks it contends with; a wait that
 *   would close a cycle is a deadlock (§3.3, `resource_deadlock`).
 */

export type Resource =
  /** An absolute, normalized path with links resolved (§3.3; the boundary's canonical resolution, C4). */
  | { readonly kind: "path"; readonly path: string }
  /** A non-hierarchical resource: a repository id, a `host:port`, a record id. */
  | { readonly kind: "exact"; readonly key: string }
  /** A resource that could not be resolved before the call: contends with every lock (D-442). */
  | { readonly kind: "unresolved"; readonly capability: string };

export type Lock = { readonly holder: string; readonly resource: Resource };

/** Whether `inner` is `outer` or lies beneath it, by whole path segments. */
function within(inner: string, outer: string): boolean {
  if (inner === outer) return true;
  const base = outer.endsWith("/") ? outer : `${outer}/`;
  return inner.startsWith(base);
}

/** THE contention rule (§3.3, D-442): whether two resources contend. */
export function contends(a: Resource, b: Resource): boolean {
  if (a.kind === "unresolved" || b.kind === "unresolved") return true;
  if (a.kind === "path" && b.kind === "path") return within(a.path, b.path) || within(b.path, a.path);
  if (a.kind === "exact" && b.kind === "exact") return a.key === b.key;
  return false;
}

export type Acquired = { readonly ok: true } | { readonly ok: false; readonly blockers: readonly string[]; readonly deadlock: boolean };

/** The table of held locks and waits: plain data a store can read, write and share (D-442). */
export type LockState = { readonly held: readonly Lock[]; readonly waits: Readonly<Record<string, readonly string[]>> };

export const NO_LOCKS: LockState = Object.freeze({ held: Object.freeze([]), waits: Object.freeze({}) });

/** The waits, without `holder`'s own. */
function without(waits: Readonly<Record<string, readonly string[]>>, holder: string): Readonly<Record<string, readonly string[]>> {
  return Object.fromEntries(Object.entries(waits).filter(([waiter]) => waiter !== holder));
}

/** Whether `from` reaches `to` in the wait-for graph. */
function reaches(waits: Readonly<Record<string, readonly string[]>>, from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const at = stack.pop() as string;
    if (at === to) return true;
    if (seen.has(at)) continue;
    seen.add(at);
    stack.push(...(waits[at] ?? []));
  }
  return false;
}

/**
 * One acquisition: every resource of one call, by `holder`, all or none. On success the locks are held (a holder's
 * earlier locks stay) and the holder waits on no one. Otherwise the holder waits on every holder of a contending lock;
 * `deadlock` says whether that wait closes a cycle (§3.3): a holder it waits on already waits, directly or not, on it.
 */
export function acquire(state: LockState, holder: string, resources: readonly Resource[]): { readonly state: LockState; readonly result: Acquired } {
  const blockers = [...new Set(state.held.filter((lock) => lock.holder !== holder && resources.some((resource) => contends(resource, lock.resource))).map((lock) => lock.holder))].sort();
  if (blockers.length === 0) {
    return { state: { held: [...state.held, ...resources.map((resource) => ({ holder, resource }))], waits: without(state.waits, holder) }, result: { ok: true } };
  }
  const deadlock = blockers.some((blocker) => reaches(state.waits, blocker, holder));
  return { state: { held: state.held, waits: { ...state.waits, [holder]: blockers } }, result: { ok: false, blockers, deadlock } };
}

/** Releases every lock `holder` holds and its wait (completion, park, abort or TTL, §3.3, §6.4). */
export function release(state: LockState, holder: string): LockState {
  return { held: state.held.filter((lock) => lock.holder !== holder), waits: without(state.waits, holder) };
}

/** Withdraws `holder`'s wait and keeps its locks: a waiter that stopped waiting (D-445) closes no cycle. */
export function withdraw(state: LockState, holder: string): LockState {
  return { held: state.held, waits: without(state.waits, holder) };
}

/** Whether blocked time threatens the task's TTL (D-292): it has waited longer than the TTL it has left. */
export function starved(blockedSinceMs: number, ttlEndMs: number, nowMs: number): boolean {
  return nowMs - blockedSinceMs > ttlEndMs - nowMs;
}

/** D-442: the wait before the next try: bounded exponential backoff with jitter (§3.3). */
export function backoffMs(attempt: number, random: () => number, baseMs = 100, capMs = 10_000): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, Math.min(30, attempt)));
  return Math.floor(ceiling / 2 + random() * (ceiling / 2));
}

/**
 * Takes every resource for `holder` at once, or nothing, and never waits (D-289): a contended call in hook or gateway
 * mode is denied at once, so it records no wait. The answer names the holders it contends with.
 */
export function tryAcquire(state: LockState, holder: string, resources: readonly Resource[]): { readonly state: LockState; readonly result: Acquired } {
  const attempt = acquire(state, holder, resources);
  return attempt.result.ok ? attempt : { state, result: { ok: false, blockers: attempt.result.blockers, deadlock: false } };
}

/**
 * A lock table: the one shared by every mode on the host (`LockStore`, D-442), or one held in a process's memory
 * (`MemoryLockTable`) for a service given no shared folder, so its own tasks still contend (D-444).
 */
export interface LockTable {
  /** The holder id of one task (or one call) in this process. */
  holder(task: string): string;
  /** The table as it stands. Reads only. */
  read(): LockState;
  /** One change of the table, made whole: `change` is given the table and answers the new one and a value. */
  change<T>(change: (state: LockState) => { readonly state: LockState; readonly value: T }): T;
}

/** A lock table held in this process's memory (D-444): it dies with the process, and its locks with it. */
export class MemoryLockTable implements LockTable {
  #state: LockState = NO_LOCKS;
  readonly #service: string;

  constructor(service = "memory") {
    this.#service = service;
  }

  holder(task: string): string {
    return `${this.#service}/${task}`;
  }

  read(): LockState {
    return this.#state;
  }

  change<T>(change: (state: LockState) => { readonly state: LockState; readonly value: T }): T {
    const { state, value } = change(this.#state);
    this.#state = state;
    return value;
  }
}
