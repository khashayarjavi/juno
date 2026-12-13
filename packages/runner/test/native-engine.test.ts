import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFORMANCE_PROPERTIES, ENGINE_CONTRACT_VERSION, EngineRegistry, runConformance } from "../../engine/src/index.js";
import { Surfaces } from "../../enforcement/src/index.js";
import { NativeEngine } from "../src/native-engine.js";
import { RUNNER_PARAMETERS } from "../src/parameters.js";
import { PREAMBLE_FILE } from "../src/runner.js";
import { type Harness, harness, request, shellRun, turn } from "./helpers.js";
import { nativeSubject, sessionSettings } from "./native-conformance.js";

/**
 * Phase 0 Increment 0.3 item 3 (D-493): JUNO's own loop (mode A), wrapped as engine `native`, passes the Engine
 * conformance suite on the real kernel, and is registered.
 */

let h: Harness;
let engine: NativeEngine;
beforeEach(async () => {
  h = await harness();
  const { runner } = h.runner([]);
  const surfaces = new Surfaces(h.layer);
  engine = new NativeEngine({ runner, layer: h.layer, surfaces, console: surfaces.open("console", "operator", { journal_read: true }).id });
});
afterEach(() => {
  h.cleanup();
});

describe("Phase 0 Increment 0.3: engine native (D-493)", () => {
  // proves plan item 3, "done when": native passes every property of the conformance suite, and the registry takes it
  it("passes the conformance suite and is registered", async () => {
    const report = await runConformance(nativeSubject(engine));
    expect(report.results.filter((result) => !result.passed)).toEqual([]);
    expect(report.results.map((result) => result.property).toSorted()).toEqual(Object.keys(CONFORMANCE_PROPERTIES).toSorted());
    const registry = new EngineRegistry();
    expect(registry.register(engine, report)).toEqual({ registered: true });
    expect(registry.engine("native")).toBe(engine);
  });

  // proves architecture §4.1 describe(): native names this contract, its models (the runner's providers) and its
  // parameters (the runner's registered ones)
  it("describes itself from the runner it wraps", () => {
    expect(engine.describe()).toMatchObject({ name: "native", contract: ENGINE_CONTRACT_VERSION, models: ["juno.scripted"], parameters: RUNNER_PARAMETERS });
  });

  // proves D-493: a session names one of the engine's models, and its task is the runner's to admit: a refused
  // admission is the session's outcome, and nothing runs
  it("refuses a model it lacks, and reports a refused admission as the outcome", async () => {
    await expect(engine.start({ id: "s-1", model: "elsewhere", settings: {} })).rejects.toThrow(/no model elsewhere/);
    const session = await engine.start({ id: "s-1", model: "juno.scripted", settings: sessionSettings({ budget: { tokens: -1 } }) });
    expect(await session.send("read the notes")).toMatchObject({ state: "refused" });
    expect(session.usage()).toEqual({ tokens: 0, currency: 0, turns: 0 });
  });

  // proves D-493: events() reports what the journal holds of the session: the turn's usage, the call proposed, the
  // kernel's decision, the result, and the end
  it("reports the session's events from its journal record", async () => {
    h.cleanup();
    h = await harness();
    const built = h.runner([turn([shellRun(["notes.txt"])], { tokens_in: 2, tokens_out: 1, tokens_cached: 0 }), turn([])]);
    const surfaces = new Surfaces(h.layer);
    const native = new NativeEngine({ runner: built.runner, layer: h.layer, surfaces, console: surfaces.open("console", "operator", { journal_read: true }).id });
    const session = await native.start({ id: "task-1", model: "juno.scripted", settings: sessionSettings() });
    expect(await session.send("read the notes in the project")).toEqual({ session: "task-1", state: "ended", reason: "model_claimed_done" });
    expect(session.events().map((event) => event.type)).toEqual(["usage", "tool_call", "tool_decision", "tool_result", "usage", "done"]);
    expect(session.events()).toContainEqual({ type: "tool_decision", tool: "shell.run", decision: "allow", reason: null });
    expect(session.usage()).toMatchObject({ tokens: 3, turns: 2 });
    await expect(session.send("again")).rejects.toThrow(/already has its input/);
  });

  // proves D-492 (North Star §4 rule 6): the own loop's preamble is data, and it is what the model is sent first
  it("sends the model the preamble from its data file", async () => {
    h.cleanup();
    h = await harness();
    const { runner, provider } = h.runner([turn([])]);
    expect((await runner.admit(request())).admitted).toBe(true);
    await runner.run("task-1");
    expect(provider.requests[0]?.context[0]).toEqual({ role: "system", content: JSON.parse(readFileSync(PREAMBLE_FILE, "utf8")) as unknown });
  });
});
