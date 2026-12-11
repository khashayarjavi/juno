import { existsSync, watch } from "node:fs";
import { basename, dirname } from "node:path";
import type { TrajectoryEntry } from "../../packages/contracts/src/index.js";

/**
 * Director ruling D-465: no test may depend on how fast the machine is. A test waits for the event it needs (a promise
 * the fake provider resolves when asked, a journal entry, a lock note, a file appearing), never for a wall-clock
 * interval, and never with a limit raised. These are the event sources the tests wait on. None of them has a time limit
 * of its own: an event that never comes is a test that never ends, which the runner's own test limit reports, the same
 * on every machine. `test/evidence/no-clock-waits.test.ts` fails the build on any other kind of wait.
 */

/** Something that happens a number of times: `reached(n)` resolves once it has happened at least `n` times. */
export class Happening {
  #count = 0;
  readonly #waiting: { readonly n: number; readonly resolve: () => void }[] = [];

  /** It happened once more. */
  mark(): void {
    this.#count += 1;
    for (const waiter of [...this.#waiting]) {
      if (this.#count < waiter.n) continue;
      this.#waiting.splice(this.#waiting.indexOf(waiter), 1);
      waiter.resolve();
    }
  }

  get count(): number {
    return this.#count;
  }

  /** Resolves once it has happened at least `n` times in all (at once, if it already has). */
  reached(n = 1): Promise<void> {
    if (this.#count >= n) return Promise.resolve();
    return new Promise((resolve) => this.#waiting.push({ n, resolve }));
  }

  /** Resolves once it has happened `more` times after now. */
  next(more = 1): Promise<void> {
    return this.reached(this.#count + more);
  }
}

/** A model turn the test answers by hand. `asked` resolves when the runner asks the fake provider for it. */
export type HeldStep = {
  /** The provider's step: asked by the runner, answered by `answer`. */
  readonly step: () => Promise<unknown>;
  /** Answers the turn (once it has been asked). */
  readonly answer: (value: unknown) => void;
  /** Resolves when the runner has asked for this turn: the event a test waits on before acting on a running task. */
  readonly asked: Promise<void>;
  /** Whether it has been asked yet (read, never polled). */
  readonly wasAsked: () => boolean;
};

export function heldStep(): HeldStep {
  let resolve: ((value: unknown) => void) | null = null;
  const asked = new Happening();
  return {
    step: () =>
      new Promise((done) => {
        resolve = done;
        asked.mark();
      }),
    answer: (value) => {
      if (resolve === null) throw new Error("D-465: a held turn was answered before the runner asked for it");
      resolve(value);
    },
    asked: asked.reached(1),
    wasAsked: () => asked.count > 0,
  };
}

/** What `observeEntries` gives: every entry a layer's journal takes, with its payload. */
export type EntrySource = { readonly observeEntries: (observer: (entry: TrajectoryEntry, payload: Uint8Array) => void) => () => void };

/** One journal entry and its payload (parsed as JSON where it is JSON, else `{}`). */
export type SeenEntry = { readonly entry: TrajectoryEntry; readonly payload: Record<string, unknown> };

function parsed(payload: Uint8Array): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(payload));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Every entry `layer` journals from now on, as it is written. `until(match)` resolves with the first entry seen (from
 * when the watch began) that matches: the event a test waits on for a lock note, a park, a call, or a session's end.
 */
export class JournalWatch {
  readonly #seen: SeenEntry[] = [];
  readonly #waiting: { readonly match: (seen: SeenEntry) => boolean; readonly resolve: (seen: SeenEntry) => void }[] = [];
  readonly #stop: () => void;

  constructor(layer: EntrySource) {
    // Runs on the writer's path: it only notes the entry and wakes a waiter; it never throws.
    this.#stop = layer.observeEntries((entry, payload) => {
      const seen = { entry, payload: parsed(payload) };
      this.#seen.push(seen);
      for (const waiter of [...this.#waiting]) {
        if (!waiter.match(seen)) continue;
        this.#waiting.splice(this.#waiting.indexOf(waiter), 1);
        waiter.resolve(seen);
      }
    });
  }

  /** Resolves with the first entry seen that matches `match` (at once, if one already has been). */
  until(match: (seen: SeenEntry) => boolean): Promise<SeenEntry> {
    const found = this.#seen.find(match);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve) => this.#waiting.push({ match, resolve }));
  }

  /** Resolves with the first note of `type` in record `record`. */
  note(record: string, type: string): Promise<Record<string, unknown>> {
    return this.until(({ entry, payload }) => entry.task_id === record && entry.kind === "note" && payload["type"] === type).then((seen) => seen.payload);
  }

  /** Resolves with the first entry of `kind` in record `record`. */
  entry(record: string, kind: string): Promise<SeenEntry> {
    return this.until(({ entry }) => entry.task_id === record && entry.kind === kind);
  }

  /** Every entry seen so far that matches. */
  count(match: (seen: SeenEntry) => boolean): number {
    return this.#seen.filter(match).length;
  }

  close(): void {
    this.#stop();
  }
}

/** Resolves once `path` exists: told by the kernel when its folder changes (inotify), never by polling a clock. */
export function untilFile(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const watcher = watch(dirname(path), (_event, name) => {
      if (name !== null && name !== basename(path)) return;
      if (!existsSync(path)) return;
      watcher.close();
      resolve();
    });
    watcher.on("error", (error) => {
      watcher.close();
      reject(error);
    });
    // Watching first, then looking, so a file made between the two is never missed.
    if (existsSync(path)) {
      watcher.close();
      resolve();
    }
  });
}

/** A promise's settlement, as a flag read without waiting: for a test that proves something has NOT happened yet. */
export function settlement(promise: Promise<unknown>): { readonly settled: () => boolean; readonly done: Promise<void> } {
  let settled = false;
  const done = promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  return { settled: () => settled, done };
}

/** One turn of the event loop: lets work already queued (I/O callbacks, resolved promises) run. Not a clock. */
export function turnOfLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * A time-limit clock that never fires: for a service whose client in the test always answers, so the limit can never
 * decide the outcome on a slow machine (D-465). A test of the limit itself fires a clock by hand instead.
 */
export const NEVER: (fire: () => void, ms: number) => () => void = () => () => undefined;

/** Resolves once `path` no longer exists: told by the kernel when its folder changes (inotify), never by a clock. */
export function untilGone(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const watcher = watch(dirname(path), (_event, name) => {
      if (name !== null && name !== basename(path)) return;
      if (existsSync(path)) return;
      watcher.close();
      resolve();
    });
    watcher.on("error", (error) => {
      watcher.close();
      reject(error);
    });
    if (!existsSync(path)) {
      watcher.close();
      resolve();
    }
  });
}
