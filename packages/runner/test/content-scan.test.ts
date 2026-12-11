import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ScanTimer } from "../../enforcement/src/index.js";
import { SLOW_PATTERN, SLOW_TEXT, manualTimer } from "../../enforcement/test/scan-helpers.js";
import { type Harness, harness, request, shellRun, turn } from "./helpers.js";

/**
 * D-456 (director ruling) through the runner: the class a scan decided at context assembly, its deadline or failure
 * included, is journalled where the replay reads it; the replay never scans again, and a restart changes nothing (D-365).
 */

/** Settles `running`, firing every deadline that has waited past any ordinary scan's time meanwhile. */
async function drive<T>(clock: ReturnType<typeof manualTimer>, running: Promise<T>): Promise<T> {
  let settled = false;
  const done = running.finally(() => {
    settled = true;
  });
  while (!settled) {
    clock.fireOlderThan(250);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return done;
}

describe("D-456 item 3: the class a scan decided is journalled, and a restart never scans again", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(() => {
    h.cleanup();
  });

  // proves D-456 items 2 and 3 and D-365: content whose scan reaches its deadline is secret in the live run (its entry,
  // its context entry and the task's floor), each deadline recorded; a runner restarted on the journal
  // rebuilds exactly the same task and context classes without asking for a single scan
  it("journals a deadline's class where the replay reads it; a restart rebuilds it with no scan", async () => {
    const clock = manualTimer();
    const { runner } = h.runner([turn([shellRun([SLOW_TEXT])]), turn([])], { secretPatterns: [SLOW_PATTERN], scanTimer: clock.timer });
    const admitted = await runner.admit(request({ objective: "read the notes" }));
    if (!admitted.admitted) throw new Error(JSON.stringify(admitted.failures));
    await drive(clock, runner.run("task-1"));
    const entries = h.entries("task-1");
    // The model's turn quoted the slow text: its scan reached the deadline, so the turn is secret, and the call it asked
    // for is then held at the task's ceiling (fail-closed), never run on an unscanned class.
    expect(entries.find((entry) => entry.kind === "turn")?.data_class.sensitivity).toBe("secret");
    expect(entries.find((entry) => entry.kind === "park")).toBeDefined();
    const deadlines = entries.filter((entry) => entry.kind === "classification_contradiction").map(h.payload);
    expect(deadlines.length).toBeGreaterThan(0);
    for (const payload of deadlines) expect(payload).toMatchObject({ source: "secret_detector", scan: "deadline", raised_to: { sensitivity: "secret" } });
    const contextClasses = entries.filter((entry) => entry.kind === "note").map(h.payload).filter((payload) => payload["type"] === "context").map((payload) => payload["data_class"]);
    expect(contextClasses).toContainEqual(expect.objectContaining({ sensitivity: "secret" }));
    const live = runner.task("task-1");
    expect(live?.sensitivity_floor).toBe("secret");
    runner.close();

    // The restart: no scan at all (no deadline set), and the same task.
    const counting = manualTimer();
    const { runner: again } = h.runner([], { secretPatterns: [SLOW_PATTERN], scanTimer: counting.timer });
    expect(again.task("task-1")).toEqual(live);
    expect(counting.set()).toBe(0);
    expect(h.entries("task-1")).toEqual(entries);
  });

  // proves D-456 item 5 (a worker crash): a scan whose worker fails classes its content secret, and the failure is
  // journalled, never "no secret"
  it("journals a failed scan, and classes its content secret", async () => {
    class Uncompilable extends RegExp {
      override get source(): string {
        return "(";
      }
    }
    const timer: ScanTimer = (fire, ms) => {
      const handle = setTimeout(fire, ms);
      return () => {
        clearTimeout(handle);
      };
    };
    const { runner } = h.runner([turn([shellRun(["notes.txt"])]), turn([])], { secretPatterns: [{ id: "broken", description: "test only", regex: new Uncompilable("x", "u") }], scanTimer: timer });
    const admitted = await runner.admit(request());
    if (!admitted.admitted) throw new Error(JSON.stringify(admitted.failures));
    expect(admitted.admission.warnings.join(" ")).toMatch(/scan failed/);
    await runner.run("task-1");
    const entries = h.entries("task-1");
    expect(entries.find((entry) => entry.kind === "turn")?.data_class.sensitivity).toBe("secret");
    const failed = entries.map(h.payload).filter((payload) => payload["scan"] === "failed");
    expect(failed.length).toBeGreaterThan(0);
    expect(failed).toContainEqual(expect.objectContaining({ type: "content_scan", class: expect.objectContaining({ sensitivity: "secret" }) }));
    expect(entries.map(h.payload).filter((payload) => payload["source"] === "secret_detector" && payload["scan"] !== "failed")).toEqual([]);
  });
});
