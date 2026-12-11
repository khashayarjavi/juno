import { describe, expect, it, vi } from "vitest";
import type { DataClass } from "../../contracts/src/index.js";
import { ContentScanner, SCAN_DEADLINE_MS, SCAN_WORKERS } from "../src/content-scan.js";
import { SLOW_PATTERN, SLOW_TEXT, manualTimer } from "./scan-helpers.js";

/**
 * D-456 (director ruling): no content scan may freeze the runner or run without a limit. The classifier runs in a worker
 * with a hard deadline; at the deadline, or when the worker fails, the content is classed secret, never lower.
 */

const DECLARED: DataClass = { sensitivity: "internal", integrity: "untrusted" };

describe("D-456: the content scan has a hard deadline, and only ever raises a class", () => {
  // proves D-456 item 2: a scan still running at the deadline is ended (the worker terminated) and the content is secret,
  // its integrity kept, recorded as raised by a deadline; the next scan runs on a fresh worker and answers normally
  it("classes content secret at the deadline, and the next scan still answers", async () => {
    expect(SCAN_DEADLINE_MS).toBe(5_000);
    const clock = manualTimer();
    const scanner = new ContentScanner([SLOW_PATTERN], { timer: clock.timer });
    const scanning = scanner.scan(DECLARED, { stdout: SLOW_TEXT });
    // The scan is running (its deadline set and not cancelled) well past any ordinary scan's time.
    await vi.waitFor(() => expect(clock.fireOlderThan(300)).toBeGreaterThan(0), { timeout: 4_000, interval: 50 });
    expect(await scanning).toEqual({ dataClass: { sensitivity: "secret", integrity: "untrusted" }, hits: [], raised: true, scan: "deadline" });
    expect(await scanner.scan(DECLARED, { stdout: "plain" })).toEqual({ dataClass: DECLARED, hits: [], raised: false, scan: "scanned" });
  });

  // proves D-456 item 2 (only ever raises): content already secret stays secret at the deadline, and is not "raised"
  it("keeps secret content secret at the deadline", async () => {
    const clock = manualTimer();
    const scanner = new ContentScanner([SLOW_PATTERN], { timer: clock.timer });
    const declared: DataClass = { sensitivity: "secret", integrity: "derived" };
    const scanning = scanner.scan(declared, SLOW_TEXT);
    await vi.waitFor(() => expect(clock.fireOlderThan(300)).toBeGreaterThan(0), { timeout: 4_000, interval: 50 });
    expect(await scanning).toEqual({ dataClass: declared, hits: [], raised: false, scan: "deadline" });
  });

  // proves D-456 item 5 (a worker crash): a worker that fails while scanning classes the content secret, never "no secret"
  it("classes content secret when the worker crashes", async () => {
    // A pattern whose source cannot compile where the worker rebuilds it: the worker throws and dies (test harness only).
    class Uncompilable extends RegExp {
      override get source(): string {
        return "(";
      }
    }
    const scanner = new ContentScanner([{ id: "broken", description: "test only: does not compile in the worker", regex: new Uncompilable("x", "u") }]);
    expect(await scanner.scan(DECLARED, { stdout: "plain" })).toEqual({ dataClass: { sensitivity: "secret", integrity: "untrusted" }, hits: [], raised: true, scan: "failed" });
    // Content the worker cannot even be given is a failed scan too.
    expect(await new ContentScanner([]).scan(DECLARED, { stdout: () => "a function" })).toMatchObject({ dataClass: { sensitivity: "secret" }, scan: "failed" });
  });

  // proves D-456 item 1: scans run at once in their own workers; a slow one does not hold up another
  it("answers an ordinary scan while a slow one runs", async () => {
    const clock = manualTimer();
    const scanner = new ContentScanner([SLOW_PATTERN], { timer: clock.timer });
    const slow = scanner.scan(DECLARED, SLOW_TEXT);
    const started = Date.now();
    expect(await scanner.scan(DECLARED, "plain")).toMatchObject({ scan: "scanned", raised: false });
    expect(Date.now() - started).toBeLessThan(3_000);
    await vi.waitFor(() => expect(clock.fireOlderThan(300)).toBeGreaterThan(0), { timeout: 4_000, interval: 50 });
    expect(await slow).toMatchObject({ scan: "deadline" });
  });
});

describe("D-460: a content scan's wait is bounded, end to end", () => {
  /** Waits (bounded) until `promise` settles; answers whether it did. */
  async function settles(promise: Promise<unknown>, ms: number): Promise<boolean> {
    let settled = false;
    void promise.finally(() => {
      settled = true;
    });
    for (const until = Date.now() + ms; !settled && Date.now() < until; ) await new Promise((resolve) => setTimeout(resolve, 20));
    return settled;
  }

  // proves D-460 item 1: a scan queued behind slow scans that hold every worker has its 5 s deadline set at its request,
  // not when a worker comes free; at that deadline it is classed secret while every worker is still busy
  it("classes a scan queued behind slow scans secret at 5 s from its request, not later", async () => {
    const clock = manualTimer();
    const scanner = new ContentScanner([SLOW_PATTERN], { timer: clock.timer });
    const slow = Array.from({ length: SCAN_WORKERS }, () => scanner.scan(DECLARED, SLOW_TEXT));
    // Let the slow scans reach their workers: they then hold every worker for good (until their own deadlines).
    await new Promise((resolve) => setTimeout(resolve, 300));
    const before = clock.set();
    const queued = scanner.scan(DECLARED, { stdout: "plain" });
    // Its deadline is set at the request itself, for exactly SCAN_DEADLINE_MS.
    expect(clock.set()).toBe(before + 1);
    expect(clock.lengths().at(-1)).toBe(SCAN_DEADLINE_MS);
    // That deadline passes (the clock fires it alone): the queued scan is secret now, every slow scan still running.
    expect(clock.fireNewest()).toBe(true);
    expect(await settles(queued, 2_000)).toBe(true);
    expect(await queued).toEqual({ dataClass: { sensitivity: "secret", integrity: "untrusted" }, hits: [], raised: true, scan: "deadline" });
    expect(clock.pending()).toBe(SCAN_WORKERS);
    clock.fireAll();
    for (const result of await Promise.all(slow)) expect(result).toMatchObject({ scan: "deadline" });
  });

  // proves D-460 item 2 (closes D-456 residual note D): scans take workers first-in, first-out; under a continuous flood of
  // crafted (slow) outputs from another task, each new one asked the moment a worker comes free, an earlier scan is never
  // overtaken: it takes the first worker freed and answers, with its own deadline never reached
  it("never lets a flood of newer scans overtake an earlier one", async () => {
    const floodClock = manualTimer();
    const flood = new ContentScanner([SLOW_PATTERN], { timer: floodClock.timer });
    const earlierClock = manualTimer();
    const earlier = new ContentScanner([SLOW_PATTERN], { timer: earlierClock.timer });
    const flooding: Promise<unknown>[] = Array.from({ length: SCAN_WORKERS }, () => flood.scan(DECLARED, SLOW_TEXT));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const waiting = earlier.scan(DECLARED, { stdout: "plain" });
    let answered = false;
    void waiting.finally(() => {
      answered = true;
    });
    // The flood: again and again, one crafted scan reaches its deadline (freeing a worker) and, in the same moment, a new
    // crafted scan is asked for. The earlier scan must still be the one given a worker.
    for (let round = 0; round < 100 && !answered; round += 1) {
      floodClock.fireOldest();
      flooding.push(flood.scan(DECLARED, SLOW_TEXT));
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    expect(answered).toBe(true);
    expect(earlierClock.pending()).toBe(0);
    expect(await waiting).toEqual({ dataClass: DECLARED, hits: [], raised: false, scan: "scanned" });
    floodClock.fireAll();
    await new Promise((resolve) => setTimeout(resolve, 50));
    floodClock.fireAll();
    for (const result of await Promise.all(flooding)) expect(result).toMatchObject({ scan: "deadline" });
  });
});
