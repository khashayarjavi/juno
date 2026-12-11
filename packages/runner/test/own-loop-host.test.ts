import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCommand } from "../../mediated/src/console-cli.js";
import { hostOwnLoop } from "../src/own-loop-host.js";
import { type Harness, harness, request, turn } from "./helpers.js";

/**
 * D-454 (operator ruling, Increment 9): the own loop the hook service hosts. The console asks the runner for what it
 * holds; the estate's recovery runs once each local day (§9.1 step 4, D-448).
 */

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(() => {
  h.cleanup();
});

describe("D-454: the hosted own loop", () => {
  // proves §9.1 step 4, D-448: the host runs the estate's recovery at the first tick of each local day, and only then
  it("runs estate recovery once each local day", async () => {
    const { runner } = h.runner([]);
    const recover = vi.spyOn(runner, "recoverEstate");
    const host = hostOwnLoop(runner, h.registry, { utcOffsetMinutes: 210 });
    const day = Date.parse("2026-10-28T00:00:00Z");
    await host.tick(day);
    await host.tick(day + 60_000);
    expect(recover).toHaveBeenCalledTimes(1);
    // 20:30 UTC is the next local day at UTC+03:30.
    await host.tick(Date.parse("2026-10-28T20:31:00Z"));
    expect(recover).toHaveBeenCalledTimes(2);
  });

  // proves D-454, D-413: the console's side holds exactly the records the runner holds, and its side effects are the
  // registry's
  it("holds the runner's own tasks only, with the registry's side effects", async () => {
    const { runner } = h.runner([turn([])]);
    const admitted = await runner.admit(request());
    if (!admitted.admitted) throw new Error(JSON.stringify(admitted.failures));
    const host = hostOwnLoop(runner, h.registry, { utcOffsetMinutes: 0 });
    expect(host.console.holds("task-1")).toBe(true);
    expect(host.console.holds("session-x")).toBe(false);
    // A real Claude Code session's record on the same journal is the hook side's, not the runner's.
    const ttl = 86_400_000;
    h.layer.admit("session-cc", { rejection_limit: 3, ttl, budget: { tokens: 0, currency: 0, wall_clock_ms: ttl, turns: 1000 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" }, { dataClass: { sensitivity: "internal", integrity: "operator" }, actor: "juno.test", payload: { mode: "hook", admitted_at: h.now.value.toISOString(), task: { ttl, budget: { tool_calls: 1000 } } } });
    expect(host.console.holds("session-cc")).toBe(false);
    expect(host.console.holds("task-1")).toBe(true);
    expect(host.sideEffect("shell.run")).toBe("read");
    expect(host.sideEffect("cc.write")).toBeNull();
  });

  // proves D-454: the console's steer commands make the runner's steer request shapes, and nothing else
  it("parses the console's steer commands", () => {
    expect(parseCommand("steer task-1 narrow grant-2 grant-3")).toEqual({ request: { steer: { target_task: "task-1", payload: { intent: "narrow_authority", remove_grants: ["grant-2", "grant-3"] } } } });
    expect(parseCommand("steer task-1 abort not needed")).toEqual({ request: { steer: { target_task: "task-1", payload: { intent: "abort", reason: "not needed" } } } });
    expect(parseCommand("steer task-1 redirect read it again")).toEqual({ request: { steer: { target_task: "task-1", payload: { intent: "redirect", objective: "read it again" } } } });
    expect(parseCommand("steer task-1 constraint be brief")).toEqual({ request: { steer: { target_task: "task-1", payload: { intent: "add_constraint", constraint: "be brief" } } } });
    expect(parseCommand("steer task-1 widen grant-9")).toMatchObject({ invalid: expect.any(String) });
    expect(parseCommand("steer task-1 abort")).toMatchObject({ invalid: expect.any(String) });
  });
});
