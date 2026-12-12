import { Worker } from "node:worker_threads";
import { z } from "zod";
import { DataClass, compareSensitivity } from "../../contracts/src/index.js";
import type { SecretPattern } from "./classify-content.js";
import type { EffectiveParameters } from "../../config/src/index.js";
import { SCAN_DEADLINE, enforcementDefaults } from "./parameters.js";

/**
 * D-456 (director ruling, closing D-453's class): no content scan may freeze the runner or run without a limit.
 *
 * THE classifier (`classifyContent`, classify-content.ts; D-413, D-451) runs in a worker thread. The main thread asks it
 * through `ContentScanner.scan` and keeps no copy of it, not even a fast path. Each scan has a hard deadline of
 * `kernel.content_scan.deadline_ms` (D-485; 5 s by default): at the deadline the worker is terminated and the content is classed `secret`. A worker that cannot
 * start within the same bound, crashes, exits, or answers anything but a class at least as sensitive as the declared one
 * with the same integrity, is a failed scan, classed `secret` too. A timeout or a failure only ever raises the class
 * (§1.4); it never lowers or skips one.
 *
 * The answer's `scan` says how the class was reached ("scanned", "deadline", "failed"); the caller journals the class
 * where the replay reads it, so a restart never scans again (D-365).
 */

/** How a scan's class was reached. */
export type ScanOutcome = "scanned" | "deadline" | "failed";

/** THE class of a piece of content (§1.4), as the worker's classifier decided it, or `secret` when it could not. */
export type ScannedClass = { readonly dataClass: DataClass; readonly hits: readonly string[]; readonly raised: boolean; readonly scan: ScanOutcome };

/**
 * The clock the deadline runs on: calls `fire` once `ms` have passed, and returns a cancel. The service uses the real
 * timer; a test may inject its own (D-456 item 7), so a deadline test needs no slow pattern in the shipped list.
 */
export type ScanTimer = (fire: () => void, ms: number) => () => void;

const realTimer: ScanTimer = (fire, ms) => {
  const handle = setTimeout(fire, ms);
  return () => {
    clearTimeout(handle);
  };
};

/** The classifier's module, beside this one: the TypeScript source when running from source, the built file otherwise. */
const CLASSIFIER = new URL(import.meta.url.endsWith(".ts") ? "./classify-content.ts" : "./classify-content.js", import.meta.url).href;

/** The worker: it loads the one classifier, says it is ready, then answers each content with its class. */
const WORKER_SOURCE = `"use strict";
const { parentPort, workerData } = require("node:worker_threads");
import(workerData.classifier).then((classifier) => {
  parentPort.on("message", (request) => {
    const patterns = request.patterns.map((pattern) => ({ id: pattern.id, description: pattern.description, regex: new RegExp(pattern.source, pattern.flags) }));
    parentPort.postMessage({ answer: classifier.classifyContent(request.dataClass, request.value, patterns) });
  });
  parentPort.postMessage({ ready: true });
});
`;

/**
 * The workers, shared by every scanner in this process: at most `SCAN_WORKERS` at once (each a thread with its own heap),
 * idle ones kept for the next scan; a worker that timed out or failed is never put back.
 *
 * D-460 (director ruling): a scan's wait is bounded end to end. Its deadline starts when the scan is requested, so it
 * covers the wait for a worker, a worker's start and the scan itself. Scans take workers first-in, first-out: a free
 * worker always goes to the oldest scan still waiting, so no newer scan can take a worker ahead of an older one.
 */
export const SCAN_WORKERS = 4;

/** A scan asked for and not yet answered: waiting in `queue`, or running on a worker (`stop` then ends it). */
type Pending = {
  readonly declared: DataClass;
  readonly value: unknown;
  readonly patterns: readonly WirePattern[];
  /** Its scanner's deadline, in milliseconds (D-485): its own, and the bound of a worker started for it. */
  readonly deadlineMs: number;
  settled: boolean;
  stop: ((result: ScannedClass) => void) | null;
  /** Told once the scan is handed to a worker (D-465: an event a test waits on; never decides anything). */
  readonly running: () => void;
  readonly end: (result: ScannedClass) => void;
};

type WirePattern = { readonly id: string; readonly description: string; readonly source: string; readonly flags: string };

const idle: Worker[] = [];
/** Workers alive or starting. */
let live = 0;
/** Workers starting, not yet ready. */
let starting = 0;
/** THE order scans take workers in (D-460): first-in, first-out. */
const queue: Pending[] = [];

/** Gives each free worker to the oldest waiting scan, and starts workers for scans still waiting, up to the limit. */
function pump(): void {
  for (;;) {
    while (queue[0]?.settled === true) queue.shift();
    const oldest = queue[0];
    if (oldest === undefined) return;
    const worker = idle.pop();
    if (worker === undefined) break;
    queue.shift();
    run(oldest, worker);
  }
  const waiting = queue.filter((pending) => !pending.settled).length;
  while (live < SCAN_WORKERS && starting < waiting) {
    live += 1;
    starting += 1;
    // The start is bounded by the deadline of the oldest scan waiting, the one it will serve first (D-460, D-485).
    start(queue.find((pending) => !pending.settled)?.deadlineMs ?? enforcementDefaults().read(SCAN_DEADLINE)).then(
      (worker) => {
        starting -= 1;
        worker.unref();
        idle.push(worker);
        pump();
      },
      () => {
        starting -= 1;
        live -= 1;
        // A worker that cannot start fails the oldest waiting scan: it is classed secret, never left without a class.
        const oldest = queue.find((pending) => !pending.settled);
        oldest?.end(unscanned(oldest.declared, "failed"));
        pump();
      },
    );
  }
}

/** Runs `pending` on `worker` until it answers, fails, or its deadline (`stop`) ends it. */
function run(pending: Pending, worker: Worker): void {
  let done = false;
  const finish = (result: ScannedClass, reusable: boolean): void => {
    if (done) return;
    done = true;
    pending.stop = null;
    worker.off("message", onMessage);
    worker.off("error", onFailure);
    worker.off("exit", onFailure);
    if (reusable) {
      worker.unref();
      idle.push(worker);
    } else {
      live -= 1;
      void worker.terminate();
    }
    pending.end(result);
    pump();
  };
  const onMessage = (message: unknown): void => {
    const answer = answerOf(pending.declared, message);
    finish(answer === null ? unscanned(pending.declared, "failed") : { ...answer, scan: "scanned" }, answer !== null);
  };
  const onFailure = (): void => {
    finish(unscanned(pending.declared, "failed"), false);
  };
  worker.on("message", onMessage);
  worker.on("error", onFailure);
  worker.on("exit", onFailure);
  worker.ref();
  pending.stop = (result) => {
    finish(result, false);
  };
  try {
    worker.postMessage({ dataClass: pending.declared, value: pending.value, patterns: pending.patterns });
  } catch {
    finish(unscanned(pending.declared, "failed"), false);
    return;
  }
  pending.running();
}

/**
 * A new worker, once it has loaded the classifier. Its start is bounded by `deadlineMs` (the scan deadline, D-485) on the
 * real timer (D-460, autopilot ruling): the bound keeps a hung start from holding one of the shared places; it is not any scan's deadline,
 * which runs on that scan's own clock from its request.
 */
function start(deadlineMs: number): Promise<Worker> {
  return new Promise<Worker>((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { classifier: CLASSIFIER } });
    // D-456 (review round 2, note B): a worker's error while no scan listens (idle, or being stopped at its deadline)
    // is never an uncaught exception in the service: the worker is stopped and freed; a scan in flight has its own.
    worker.on("error", () => undefined);
    const done = (): void => {
      clearTimeout(bound);
      worker.off("message", onMessage);
      worker.off("error", onFailure);
      worker.off("exit", onFailure);
    };
    const onMessage = (message: unknown): void => {
      if (typeof message !== "object" || message === null || (message as Record<string, unknown>)["ready"] !== true) return;
      done();
      resolve(worker);
    };
    const onFailure = (error?: unknown): void => {
      done();
      void worker.terminate();
      reject(error instanceof Error ? error : new Error("the content scan worker stopped before it was ready (D-456)"));
    };
    worker.on("message", onMessage);
    worker.on("error", onFailure);
    worker.on("exit", onFailure);
    const bound = setTimeout(() => {
      onFailure(new Error("the content scan worker did not start within the deadline (D-456)"));
    }, deadlineMs);
  });
}

const Answer = z.object({ answer: z.strictObject({ dataClass: DataClass, hits: z.array(z.string()), raised: z.boolean() }) });

/** The worker's answer, if it is a class this scan may take: never less sensitive, never another integrity (§1.4). */
function answerOf(declared: DataClass, message: unknown): Omit<ScannedClass, "scan"> | null {
  const parsed = Answer.safeParse(message);
  if (!parsed.success) return null;
  const { dataClass, hits, raised } = parsed.data.answer;
  if (compareSensitivity(dataClass.sensitivity, declared.sensitivity) < 0 || dataClass.integrity !== declared.integrity) return null;
  return { dataClass, hits, raised };
}

/** The class a scan that did not finish gives: `secret`, the declared integrity kept; raised unless already secret. */
function unscanned(declared: DataClass, scan: "deadline" | "failed"): ScannedClass {
  return { dataClass: { sensitivity: "secret", integrity: declared.integrity }, hits: [], raised: declared.sensitivity !== "secret", scan };
}

export class ContentScanner {
  readonly #patterns: readonly WirePattern[];
  readonly #timer: ScanTimer;
  readonly #running: () => void;
  readonly #deadlineMs: number;

  /**
   * `parameters`: where the deadline is read (`kernel.content_scan.deadline_ms`, D-485); its declared default when absent.
   * `timer`: the clock the deadline runs on (D-456 item 7). `running`: told each time one of this scanner's scans is
   * handed to a worker, so a test waits for that event instead of a wall-clock interval (D-465); it decides nothing.
   */
  constructor(patterns: readonly SecretPattern[], options: { readonly parameters?: EffectiveParameters; readonly timer?: ScanTimer; readonly running?: () => void } = {}) {
    this.#deadlineMs = (options.parameters ?? enforcementDefaults()).read(SCAN_DEADLINE);
    this.#patterns = patterns.map((pattern) => ({ id: pattern.id, description: pattern.description, source: pattern.regex.source, flags: pattern.regex.flags }));
    this.#timer = options.timer ?? realTimer;
    this.#running = options.running ?? (() => undefined);
  }

  /**
   * THE class of `value` declared at `declared` (§1.4): the worker's answer within the deadline, else `secret`. The
   * deadline starts now, at the request (D-460): expiry while waiting for a worker or while running classes it secret.
   */
  scan(declared: DataClass, value: unknown): Promise<ScannedClass> {
    return new Promise<ScannedClass>((resolve) => {
      let cancel = (): void => undefined;
      const pending: Pending = {
        declared,
        value,
        patterns: this.#patterns,
        deadlineMs: this.#deadlineMs,
        settled: false,
        stop: null,
        running: this.#running,
        end: (result) => {
          if (pending.settled) return;
          pending.settled = true;
          cancel();
          resolve(result);
        },
      };
      cancel = this.#timer(() => {
        const result = unscanned(declared, "deadline");
        if (pending.stop === null) pending.end(result);
        else pending.stop(result);
      }, this.#deadlineMs);
      queue.push(pending);
      pump();
    });
  }
}
