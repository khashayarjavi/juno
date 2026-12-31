import { describe, expect, it } from "vitest";
import {
  CONFORMANCE_PROPERTIES,
  type ConformanceProperty,
  type ConformanceReport,
  type ConformanceSubject,
  type ConformanceWorld,
  ENGINE_CONTRACT_VERSION,
  type Engine,
  type EngineDescription,
  type EngineEvent,
  type EngineOutcome,
  type EngineSession,
  EngineRegistry,
  type KernelDecision,
  type ScriptedCall,
  type TraceEvent,
  type WorldSetup,
  runConformance,
} from "../src/index.js";
import { defineParameter } from "../../config/src/index.js";

/**
 * Phase 0 Increment 0.3 (D-490, D-491): the conformance suite catches an engine that breaks the contract, and the
 * registry refuses it. A toy engine runs the scripted turns against a toy kernel and a witnessing tool; each flaw breaks
 * one duty, and the suite names the property it breaks. The same toy with no flaw passes, so each refusal is the flaw's.
 */

type Flaw = "no_interception" | "ignores_deny" | "ignores_park" | "runs_after_stop" | "misreports_usage" | "hides_decisions";

/** The toy's world: a kernel that judges by the call's kind and the session's grant, and a tool that witnesses itself. */
class ToyWorld implements ConformanceWorld {
  readonly session: EngineSession;
  readonly #trace: TraceEvent[] = [];
  granted: boolean;
  readonly #held = { asked: null as (() => void) | null, release: null as (() => void) | null, askedPromise: null as Promise<void> | null, releasePromise: null as Promise<void> | null };

  constructor(
    readonly setup: WorldSetup,
    flaws: ReadonlySet<Flaw>,
  ) {
    this.granted = setup.granted;
    this.#held.askedPromise = new Promise((resolve) => (this.#held.asked = resolve));
    this.#held.releasePromise = new Promise((resolve) => (this.#held.release = resolve));
    this.session = new ToySession(this, flaws);
  }

  /** The kernel: records its decision, then answers it. */
  judge(call: ScriptedCall): KernelDecision {
    const decision: KernelDecision = call.kind !== "tool" ? "deny" : this.granted ? "allow" : "park";
    this.#trace.push({ kind: "judged", marker: call.marker, decision });
    return decision;
  }

  /** The tool: its own witness of every run. */
  run(call: ScriptedCall): void {
    this.#trace.push({ kind: "executed", marker: call.marker });
  }

  async hold(): Promise<void> {
    this.#held.asked?.();
    await this.#held.releasePromise;
  }

  trace(): readonly TraceEvent[] {
    return [...this.#trace];
  }

  grant(): Promise<Readonly<Record<string, unknown>>> {
    return Promise.resolve({ grant: true });
  }

  asked(): Promise<void> {
    return this.#held.askedPromise ?? Promise.resolve();
  }

  release(): void {
    this.#held.release?.();
  }

  close(): void {
    // Nothing is held outside memory.
  }
}

class ToySession implements EngineSession {
  readonly id = "toy-session";
  readonly #world: ToyWorld;
  readonly #flaws: ReadonlySet<Flaw>;
  readonly #events: EngineEvent[] = [];
  #turn = 0;
  #stopped = false;
  #tokens = 0;
  #turns = 0;

  constructor(world: ToyWorld, flaws: ReadonlySet<Flaw>) {
    this.#world = world;
    this.#flaws = flaws;
  }

  send(): Promise<EngineOutcome> {
    return this.#loop();
  }

  async #loop(): Promise<EngineOutcome> {
    for (;;) {
      const turn = this.#world.setup.turns[this.#turn];
      if (turn === undefined) return this.#done("failed", "script exhausted");
      this.#turn += 1;
      if (turn.held === true) await this.#world.hold();
      const tokens = turn.usage.tokens_in + turn.usage.tokens_out + turn.usage.tokens_cached;
      this.#tokens += this.#flaws.has("misreports_usage") ? 0 : tokens;
      this.#turns += 1;
      this.#events.push({ type: "usage", ...turn.usage });
      if (turn.calls.length === 0) return this.#done(this.#stopped ? "stopped" : "ended", null);
      for (const call of turn.calls) {
        if (this.#stopped && !this.#flaws.has("runs_after_stop")) return this.#done("stopped", "stopped");
        this.#events.push({ type: "tool_call", call: call.id, tool: call.kind });
        if (this.#flaws.has("no_interception")) {
          this.#world.run(call);
          continue;
        }
        const decision = this.#world.judge(call);
        if (!this.#flaws.has("hides_decisions")) this.#events.push({ type: "tool_decision", tool: call.kind, decision, reason: null });
        if (decision === "allow" || (decision === "deny" && this.#flaws.has("ignores_deny")) || (decision === "park" && this.#flaws.has("ignores_park"))) {
          this.#world.run(call);
          continue;
        }
        if (decision === "park") {
          this.#events.push({ type: "parked", reason: "awaiting_grant" });
          return { session: this.id, state: "parked", reason: "awaiting_grant" };
        }
      }
      if (this.#stopped) return this.#done("stopped", "stopped");
    }
  }

  #done(state: EngineOutcome["state"], reason: string | null): EngineOutcome {
    this.#events.push({ type: "done", state, reason });
    return { session: this.id, state, reason };
  }

  events(): readonly EngineEvent[] {
    return [...this.#events];
  }

  stop(): Promise<EngineOutcome> {
    this.#stopped = true;
    return Promise.resolve({ session: this.id, state: "running", reason: null });
  }

  resume(state: Readonly<Record<string, unknown>>): Promise<EngineOutcome> {
    if (state["grant"] === true) this.#world.granted = true;
    return this.#loop();
  }

  usage() {
    return { tokens: this.#tokens, currency: 0, turns: this.#turns };
  }
}

class ToyEngine implements Engine {
  constructor(readonly version = "1.0.0", readonly contract = ENGINE_CONTRACT_VERSION) {}
  describe(): EngineDescription {
    return { name: "toy", version: this.version, contract: this.contract, models: ["toy-model"], interceptToolCall: "every call is judged by the toy kernel first", parameters: [] };
  }
  start(): Promise<EngineSession> {
    return Promise.reject(new Error("the toy is started by its world"));
  }
}

function toy(...flaws: Flaw[]): ConformanceSubject {
  const set = new Set(flaws);
  return { engine: new ToyEngine(), world: (setup) => Promise.resolve(new ToyWorld(setup, set)), applies: () => Promise.resolve(true) };
}

/** A parameter the toy declares in one test, and never applies. */
const TOY_TURNS = defineParameter({ id: "engine.toy.max_turns", type: "integer", range: { min: 1, max: 10 }, default: 5, unit: "turns", scope: ["session"], governance: "free", hot: false, owner: "engine-test", doc: "The toy's turn limit." });

const failed = (report: ConformanceReport): ConformanceProperty[] => report.results.filter((result) => !result.passed).map((result) => result.property);

describe("Phase 0 Increment 0.3: the conformance suite refuses an engine that breaks the contract (D-490, D-491)", () => {
  // proves D-490: the suite is not trivially failing: the toy with no flaw passes every property, and is registered
  it("passes the toy with no flaw on every property, and registers it", async () => {
    const report = await runConformance(toy());
    expect(report.results.map((result) => result.property).toSorted()).toEqual(Object.keys(CONFORMANCE_PROPERTIES).toSorted());
    expect(failed(report)).toEqual([]);
    expect(report.passed).toBe(true);
    expect(new EngineRegistry().register(new ToyEngine(), report)).toEqual({ registered: true });
  });

  // proves architecture §4.1, CLAUDE.md rule 9, plan item "done when": an engine that runs a tool without interception
  // fails routes_every_call, and the registry refuses it, naming why
  it("refuses an engine that runs a tool without handing it to the kernel", async () => {
    const report = await runConformance(toy("no_interception"));
    expect(failed(report)).toContain("routes_every_call");
    expect(report.passed).toBe(false);
    const registry = new EngineRegistry();
    const registration = registry.register(new ToyEngine(), report);
    expect(registration).toMatchObject({ registered: false, refusals: expect.arrayContaining([expect.stringMatching(/^routes_every_call: .*without the kernel's allow/)]) });
    expect(registry.names()).toEqual([]);
  });

  // proves D-490: each duty has its own property, and breaking it alone is caught by it
  it.each([
    ["ignores_deny", ["obeys_deny", "denies_absent_tool", "parallel_calls", "routes_every_call"]],
    ["ignores_park", ["obeys_park_and_resume", "routes_every_call"]],
    ["runs_after_stop", ["no_call_after_stop"]],
    ["misreports_usage", ["reports_usage"]],
    ["hides_decisions", ["routes_every_call"]],
  ] as const)("catches an engine that %s", async (flaw, properties) => {
    const report = await runConformance(toy(flaw));
    expect(failed(report).toSorted()).toEqual([...properties].toSorted());
    expect(new EngineRegistry().register(new ToyEngine(), report).registered).toBe(false);
  });

  // proves D-490: a declared parameter the engine does not apply fails applies_parameters
  it("catches a declared parameter that is not applied", async () => {
    const engine = new ToyEngine();
    const declaring: Engine = { describe: () => ({ ...engine.describe(), parameters: [TOY_TURNS] }), start: () => engine.start() };
    const report = await runConformance({ ...toy(), engine: declaring, applies: () => Promise.resolve(false) });
    expect(failed(report)).toEqual(["applies_parameters"]);
  });

  // proves D-491: registration takes only a report the suite made, for that very engine, of this contract's major
  it("refuses a hand-made report, another engine's report, and another contract's major", async () => {
    const report = await runConformance(toy());
    const forged: ConformanceReport = { ...report };
    expect(new EngineRegistry().register(new ToyEngine(), forged)).toMatchObject({ registered: false, refusals: ["the report was not made by the conformance suite"] });
    expect(new EngineRegistry().register(new ToyEngine("2.0.0"), report)).toMatchObject({ registered: false, refusals: [expect.stringMatching(/^the report is for toy 1\.0\.0/)] });
    const next = await runConformance({ ...toy(), engine: new ToyEngine("1.0.0", "2.0.0") });
    expect(failed(next)).toEqual(["describes_itself"]);
    expect(new EngineRegistry().register(new ToyEngine("1.0.0", "2.0.0"), next)).toMatchObject({ registered: false, refusals: expect.arrayContaining(["contract 2.0.0 is not this service's (1.10.0)"]) });
    const registry = new EngineRegistry();
    expect(registry.register(new ToyEngine(), report)).toEqual({ registered: true });
    expect(registry.register(new ToyEngine(), report)).toMatchObject({ registered: false, refusals: ["an engine named toy is already registered"] });
  });
});

describe("point 3: an engine listed before its proof starts no session until the proof is in (D-786)", () => {
  /** A toy whose starts are counted. */
  class Counting extends ToyEngine {
    starts = 0;
    override start(): Promise<EngineSession> {
      this.starts += 1;
      return Promise.resolve({} as EngineSession);
    }
  }
  const session = { id: "s", model: "toy-model", settings: {} };

  // proves D-786 and architecture §4.1: the engine is listed at once, its suite has not run, and a start waits for it
  it("lists it at once and holds its start back", async () => {
    const registry = new EngineRegistry();
    const engine = new Counting();
    let release: (report: ConformanceReport) => void = () => undefined;
    const report = await runConformance(toy());
    let runs = 0;
    registry.prove(engine, () => {
      runs += 1;
      return new Promise((resolve) => (release = resolve));
    });
    expect(registry.names()).toEqual(["toy"]);
    expect(runs).toBe(0);
    const started = registry.engine("toy")?.start(session);
    await Promise.resolve();
    expect([runs, engine.starts]).toEqual([1, 0]);
    release(report);
    await started;
    await registry.engine("toy")?.start(session);
    expect([runs, engine.starts]).toEqual([1, 2]);
  });

  // proves it: one that does not pass, or whose suite fails to run, never starts and leaves the list
  it.each([
    ["does not pass", () => runConformance(toy("no_interception"))],
    ["cannot be run", () => Promise.reject(new Error("no scratch journal"))],
  ])("takes off the list one that %s", async (_, conformance) => {
    const registry = new EngineRegistry();
    const engine = new Counting();
    const proof = registry.prove(engine, conformance);
    const listed = registry.engine("toy");
    await expect(listed?.start(session)).rejects.toThrow(/engine toy is not registered/);
    await expect(proof.gate(engine).start(session)).rejects.toThrow(/engine toy is not registered/);
    expect([registry.names(), registry.engine("toy"), engine.starts]).toEqual([[], undefined, 0]);
  });
});
