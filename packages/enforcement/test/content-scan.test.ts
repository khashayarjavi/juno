import { describe, expect, it, vi } from "vitest";
import type { DataClass } from "../../contracts/src/index.js";
import { ContentScanner, SCAN_DEADLINE_MS } from "../src/content-scan.js";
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
