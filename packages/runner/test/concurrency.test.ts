import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProviderRequest } from "../src/provider.js";
import type { Runner } from "../src/runner.js";
import { RUNNER_RECORD } from "../src/runner.js";
import { OWN_LOOP_MAX_TASKS, runnerDefaults } from "../src/parameters.js";
import { Happening } from "../../../test/support/events.js";
import { type Harness, harness, request, turn, withMaxTasks } from "./helpers.js";

/**
 * Slice 2 Increment 6, D-305 (operator ruling): tasks of JUNO's own loop run at once, at most 4 by default (a configured
 * constant); admission refuses one beyond the limit, journalled in the runner's own record, and admits it once one of
 * them has ended. No task starts, steers or reads another.
 */

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(() => {
  h.cleanup();
});

const admit = (runner: Runner, id: string) => runner.admit(request({ id }));

describe("D-305: concurrent tasks in JUNO's own loop, at most 4 at once by default", () => {
  // proves D-305: up to the limit, the tasks run at once (each waits on its own model turn, all running together); the
  // next admission is refused, journalled in the runner's own record (never under its id), and admitted once one ended
  it("runs up to the limit at once, refuses the next, and admits it once one has ended", async () => {
    expect(runnerDefaults().read(OWN_LOOP_MAX_TASKS)).toBe(4);
    // D-456: the tasks reach their model in whatever order their scans finish, so each held turn is kept by its task.
    const releases: ((value: unknown) => void)[] = [];
    const byTask = new Map<string, (value: unknown) => void>();
    const askedFor = new Happening();
    const held = (asked: ProviderRequest): Promise<unknown> =>
      new Promise((resolve) => {
        releases.push(resolve);
        askedFor.mark();
        const id = ["task-1", "task-2", "task-3", "task-4"].find((task) => JSON.stringify(asked.context).includes(`"${task}"`));
        if (id !== undefined) byTask.set(id, resolve);
      });
    const { runner } = h.runner([held, held, held, held, turn([])]);
    for (const id of ["task-1", "task-2", "task-3", "task-4"]) expect((await admit(runner, id)).admitted, id).toBe(true);
    const runs = ["task-1", "task-2", "task-3", "task-4"].map((id) => runner.run(id));
    await askedFor.reached(4);
    expect(releases).toHaveLength(4);
    for (const id of ["task-1", "task-2", "task-3", "task-4"]) expect(runner.task(id)?.state, id).toBe("running");
    const refused = await admit(runner, "task-5");
    expect(refused).toMatchObject({ admitted: false, failures: [expect.objectContaining({ check: "concurrency" })] });
    expect(h.entries(RUNNER_RECORD).map(h.payload)).toContainEqual({ type: "admission_deferred", task: "task-5", live: 4, limit: 4 });
    expect(h.entries("task-5")).toEqual([]);
    expect([...byTask.keys()].toSorted()).toEqual(["task-1", "task-2", "task-3", "task-4"]);
    byTask.get("task-1")?.(turn([]));
    expect((await runs[0])?.state).toBe("complete_unverified");
    expect((await admit(runner, "task-5")).admitted).toBe(true);
    for (const id of ["task-2", "task-3", "task-4"]) byTask.get(id)?.(turn([]));
    await Promise.all(runs);
  });

  // proves D-305: the limit is a configured constant; a task that has only been admitted, or is parked, counts until it
  // has ended; a runner on the same journal counts the same (it reads the layer's admissions, not its own memory)
  it("holds a configured limit, counting tasks not yet ended, the same after a restart", async () => {
    const first = h.runner([], { parameters: withMaxTasks(2) }).runner;
    expect((await admit(first, "task-1")).admitted).toBe(true);
    expect((await admit(first, "task-2")).admitted).toBe(true);
    expect((await admit(first, "task-3")).admitted).toBe(false);
    first.close();
    const again = h.runner([], { parameters: withMaxTasks(2) }).runner;
    expect(await admit(again, "task-3")).toMatchObject({ admitted: false, failures: [expect.objectContaining({ check: "concurrency" })] });
    expect(() => h.runner([], { parameters: withMaxTasks(0) })).toThrow(/at least 1/);
  });

  // proves D-305 ("no delegation between tasks"): what each task's model is shown holds its own task and nothing of the
  // other's: its id, objective and constants only
  it("shows each task's model its own task only", async () => {
    const { runner, provider } = h.runner([turn([]), turn([])]);
    expect((await runner.admit(request({ id: "task-1", objective: "read the notes" }))).admitted).toBe(true);
    expect((await runner.admit(request({ id: "task-2", objective: "list the project" }))).admitted).toBe(true);
    await Promise.all([runner.run("task-1"), runner.run("task-2")]);
    expect(provider.requests).toHaveLength(2);
    for (const sent of provider.requests) {
      const text = JSON.stringify(sent.context);
      const own = text.includes('"task-1"') ? "task-1" : "task-2";
      const other = own === "task-1" ? "task-2" : "task-1";
      expect(text).not.toContain(`"${other}"`);
      expect(text).not.toContain(own === "task-1" ? "list the project" : "read the notes");
    }
  });

  // proves D-305 ("One task never starts, steers or reads another"): a task's model is offered only the registered
  // capabilities, none of JUNO's own (D-299), so it has no tool that starts or steers a task; a call naming one anyway
  // is rejected (`unknown_capability`), and the other task's record gains nothing
  it("offers no model a way to start or steer another task", async () => {
    const reach = { id: "reach-1", capability: "juno.task.steer", arguments: { target_task: "task-2", intent: "abort" } };
    const { runner, provider } = h.runner([turn([reach]), turn([]), turn([])]);
    expect((await admit(runner, "task-1")).admitted).toBe(true);
    expect((await admit(runner, "task-2")).admitted).toBe(true);
    await runner.run("task-1");
    const registered = h.registry.capabilities().map((capability) => capability.id).sort();
    for (const sent of provider.requests) {
      const offered = sent.tools.map((tool) => tool.capability).sort();
      expect(offered).toEqual(registered);
      expect(offered.some((id) => id.startsWith("juno"))).toBe(false);
    }
    const calls = h.entries("task-1").filter((entry) => entry.kind === "capability_call").map(h.payload);
    expect(calls).toEqual([expect.objectContaining({ verdict: expect.objectContaining({ outcome: "reject" }) })]);
    expect(h.entries("task-2").map((entry) => entry.kind)).toEqual(["note"]);
    expect(runner.task("task-2")?.state).toBe("admitted");
  });
});
