import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ScanTimer, Surfaces } from "../../enforcement/src/index.js";
import { RUNNER_RECORD } from "../src/runner.js";
import { SLOW_PATTERN, SLOW_TEXT, manualTimer } from "../../enforcement/test/scan-helpers.js";
import { settlement } from "../../../test/support/events.js";
import { closesMidRun } from "../../../test/support/runs-settled.js";
import { type Harness, harness, request, shellRun, turn } from "./helpers.js";

/**
 * D-456 (director ruling) through the runner: the class a scan decided at context assembly, its deadline or failure
 * included, is journalled where the replay reads it; the replay never scans again, and a restart changes nothing (D-365).
 */

/**
 * Settles `running`, every scan it waits on reaching its deadline: each deadline is fired as soon as it is set (D-465:
 * the event is the deadline being set; no clock is read), until `running` has settled.
 */
async function drive<T>(clock: ReturnType<typeof manualTimer>, running: Promise<T>): Promise<T> {
  const end = settlement(running);
  for (;;) {
    clock.fireAll();
    if (end.settled()) return running;
    await Promise.race([end.done, clock.nextSet()]);
  }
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
    // D-465: a deadline that never fires on its own; the worker's failure answers first, whatever the machine's speed.
    const timer: ScanTimer = manualTimer().timer;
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

describe("D-458: a runner closed while a scan is pending writes and decides nothing more", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
  });
  afterEach(() => {
    h.cleanup();
  });

  /** Resolves once `clock` has a deadline pending: the scan has been asked for (D-460: its deadline starts at the request). */
  async function scanning(clock: ReturnType<typeof manualTimer>): Promise<void> {
    if (clock.pending() === 0) await clock.nextSet();
  }

  // proves D-458 (review round 1): an admission whose scan was pending when its runner closed writes nothing (neither its
  // admission nor its refusal) once the scan answers, and admits nothing
  it("refuses an admission whose scan answered after the close", async () => {
    const clock = manualTimer();
    const { runner } = h.runner([turn([])], { secretPatterns: [SLOW_PATTERN], scanTimer: clock.timer });
    const pending = runner.admit(request({ objective: SLOW_TEXT })).then(
      () => "answered",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    await scanning(clock);
    // D-465 item 3: this test closes the runner with the call in flight on purpose (D-458), and awaits the call below.
    closesMidRun(runner);
    runner.close();
    expect(await drive(clock, pending)).toMatch(/this runner was closed and released the journal's lock/);
    expect(h.entries("task-1")).toEqual([]);
  });

  // proves D-458 (review round 1): a steer whose scan was pending when its runner closed is never written once it answers
  it("refuses a steer whose scan answered after the close", async () => {
    const clock = manualTimer();
    const { runner } = h.runner([() => Promise.reject(new Error("the provider is unavailable"))], { secretPatterns: [SLOW_PATTERN], scanTimer: clock.timer });
    const admitted = await drive(clock, runner.admit(request()));
    if (!admitted.admitted) throw new Error(JSON.stringify(admitted.failures));
    expect((await drive(clock, runner.run("task-1"))).state).toBe("parked");
    const before = h.entries("task-1");
    const runnerBefore = h.entries(RUNNER_RECORD);
    const surfaces = new Surfaces(h.layer);
    const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
    const pending = runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "add_constraint", constraint: SLOW_TEXT }, timing: "next_turn" }).then(
      () => "answered",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    await scanning(clock);
    // D-465 item 3: this test closes the runner with the call in flight on purpose (D-458), and awaits the call below.
    closesMidRun(runner);
    runner.close();
    expect(await drive(clock, pending)).toMatch(/this runner was closed and released the journal's lock/);
    expect(h.entries("task-1")).toEqual(before);
    expect(h.entries(RUNNER_RECORD)).toEqual(runnerBefore);
  });
});
