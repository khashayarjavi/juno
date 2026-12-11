import { Worker } from "node:worker_threads";
import { z } from "zod";
import { DataClass, compareSensitivity } from "../../contracts/src/index.js";
import type { SecretPattern } from "./classify-content.js";

/**
 * D-456 (director ruling, closing D-453's class): no content scan may freeze the runner or run without a limit.
 *
 * THE classifier (`classifyContent`, classify-content.ts; D-413, D-451) runs in a worker thread. The main thread asks it
 * through `ContentScanner.scan` and keeps no copy of it, not even a fast path. Each scan has a hard deadline of
 * `SCAN_DEADLINE_MS`: at the deadline the worker is terminated and the content is classed `secret`. A worker that cannot
 * start within the same bound, crashes, exits, or answers anything but a class at least as sensitive as the declared one
 * with the same integrity, is a failed scan, classed `secret` too. A timeout or a failure only ever raises the class
 * (§1.4); it never lowers or skips one.
 *
 * The answer's `scan` says how the class was reached ("scanned", "deadline", "failed"); the caller journals the class
 * where the replay reads it, so a restart never scans again (D-365).
 */

/** D-456: the hard deadline of one scan, and of one worker's start, in milliseconds. */
export const SCAN_DEADLINE_MS = 5_000;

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
 * The workers, shared by every scanner in this process: at most `MAX_WORKERS` at once (each a thread with its own heap),
 * idle ones kept for the next scan; a worker that timed out or failed is never put back. A scan that finds every worker
 * busy waits for one; its deadline starts once it is given to one, and every busy worker is itself bounded by a deadline.
 */
const MAX_WORKERS = 4;
const idle: Worker[] = [];
let live = 0;
const waiting: (() => void)[] = [];

/** A worker's place is free again (it went idle, or it ended): the next waiting scan goes on. */
function freed(): void {
  waiting.shift()?.();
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
  readonly #patterns: readonly { readonly id: string; readonly description: string; readonly source: string; readonly flags: string }[];
  readonly #timer: ScanTimer;

  constructor(patterns: readonly SecretPattern[], options: { readonly timer?: ScanTimer } = {}) {
    this.#patterns = patterns.map((pattern) => ({ id: pattern.id, description: pattern.description, source: pattern.regex.source, flags: pattern.regex.flags }));
    this.#timer = options.timer ?? realTimer;
  }

  /** THE class of `value` declared at `declared` (§1.4): the worker's answer within the deadline, else `secret`. */
  async scan(declared: DataClass, value: unknown): Promise<ScannedClass> {
    let worker: Worker;
    try {
      worker = await this.#acquire();
    } catch {
      return unscanned(declared, "failed");
    }
    return new Promise<ScannedClass>((resolve) => {
      let settled = false;
      let cancel = (): void => undefined;
      const finish = (result: ScannedClass, reusable: boolean): void => {
        if (settled) return;
        settled = true;
        cancel();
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
        freed();
        resolve(result);
      };
      const onMessage = (message: unknown): void => {
        const answer = answerOf(declared, message);
        finish(answer === null ? unscanned(declared, "failed") : { ...answer, scan: "scanned" }, answer !== null);
      };
      const onFailure = (): void => {
        finish(unscanned(declared, "failed"), false);
      };
      worker.on("message", onMessage);
      worker.on("error", onFailure);
      worker.on("exit", onFailure);
      worker.ref();
      cancel = this.#timer(() => {
        finish(unscanned(declared, "deadline"), false);
      }, SCAN_DEADLINE_MS);
      try {
        worker.postMessage({ dataClass: declared, value, patterns: this.#patterns });
      } catch {
        finish(unscanned(declared, "failed"), false);
      }
    });
  }

  /** An idle worker, or a new one once it has loaded the classifier, within the same deadline; or the next one free. */
  async #acquire(): Promise<Worker> {
    for (;;) {
      const ready = idle.pop();
      if (ready !== undefined) return ready;
      if (live < MAX_WORKERS) {
        live += 1;
        try {
          return await this.#start();
        } catch (error: unknown) {
          live -= 1;
          freed();
          throw error;
        }
      }
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
  }

  #start(): Promise<Worker> {
    return new Promise<Worker>((resolve, reject) => {
      const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { classifier: CLASSIFIER } });
      // D-456 (review round 2, note B): a worker's error while no scan listens (idle, or being stopped at its deadline)
      // is never an uncaught exception in the service: the worker is stopped and freed; a scan in flight has its own.
      worker.on("error", () => undefined);
      let cancel = (): void => undefined;
      const done = (): void => {
        cancel();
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
      cancel = this.#timer(() => {
        onFailure(new Error("the content scan worker did not start within the deadline (D-456)"));
      }, SCAN_DEADLINE_MS);
    });
  }
}
