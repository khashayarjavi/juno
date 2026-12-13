import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Parameter } from "../../config/src/index.js";
import type { ConformanceSubject, ConformanceWorld, EngineSession, KernelDecision, ScriptedCall, ScriptedTurn, TraceEvent, WorldSetup } from "../../engine/src/index.js";
import { Surfaces } from "../../enforcement/src/index.js";
import { type Adapter, type CapabilityCall, WORKLOAD_EXECFILE } from "../../registry/src/index.js";
import { NativeEngine } from "../src/native-engine.js";
import { OWN_LOOP_MAX_TASKS } from "../src/parameters.js";
import type { ScriptStep } from "../src/provider.js";
import type { RunnerOptions } from "../src/runner.js";
import { type Harness, grant, harness, request, turn } from "./helpers.js";
import { withMaxTasks } from "./helpers.js";

/**
 * Engine `native`'s conformance subject (Phase 0 Increment 0.3; D-490, D-493): each world is a fresh journal, the real
 * kernel (the session layer's enforcement boundary, the capability registry and the grant store), `shell.run` as the
 * session's one tool, and the scripted provider (D-002) playing the scenario's turns.
 *
 * What the suite reads comes from outside the engine: the kernel's decisions from its own journal entries (every
 * `capability_call` the boundary writes), and the tool's runs from the tool itself, a program that appends its operand
 * to a witness file when it actually runs.
 */

/** The tool's witness: one line per run, its operands (after the program and the folder). Each value one argv element (§2.4). */
const WITNESS = String.raw`require("node:fs").appendFileSync(process.argv[1], process.argv.slice(4).join(" ") + "\n");`;

/** The boundary's verdicts as the contract's decisions. */
const DECISION: Readonly<Record<string, KernelDecision>> = { proceed: "allow", reject: "deny", park: "park" };

const MARKER = /^conformance-marker-\d+$/;

/** The native model's calls for the suite's: `tool` is `shell.run` over the project; `malformed` adds a field its interface refuses. */
function nativeCall(call: ScriptedCall): unknown {
  const shell = { program: { slot: "cat" }, argv: [call.marker], cwd: { slot: "project" } };
  switch (call.kind) {
    case "tool":
      return { id: call.id, capability: "shell.run", arguments: shell };
    case "malformed":
      return { id: call.id, capability: "shell.run", arguments: { ...shell, mode: "fast" } };
    case "absent_tool":
      return { id: call.id, capability: "conformance.absent", arguments: { argv: [call.marker] } };
  }
}

/** A session's settings for engine native: a task request of the runner's tests, less the id and objective the session gives. */
export function sessionSettings(overrides: Record<string, unknown> = {}): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(request(overrides)).filter(([key]) => key !== "id" && key !== "objective"));
}

class NativeWorld implements ConformanceWorld {
  readonly session: EngineSession;
  readonly #h: Harness;
  readonly #witness: string;
  readonly #trace: TraceEvent[] = [];
  #witnessed = 0;
  readonly #unobserve: () => void;
  readonly #asked: Promise<void>;
  readonly #release: () => void;
  /** The engine the session runs on, and the session's settings: for a second session on the same runner. */
  readonly engine: NativeEngine;
  readonly settings: Readonly<Record<string, unknown>>;

  private constructor(h: Harness, witness: string, engine: NativeEngine, settings: Readonly<Record<string, unknown>>, session: EngineSession, asked: Promise<void>, release: () => void) {
    this.#h = h;
    this.engine = engine;
    this.settings = settings;
    this.#witness = witness;
    this.session = session;
    this.#asked = asked;
    this.#release = release;
    // The kernel's own record: every call the boundary judged, as it is written. The tool's runs witnessed before it
    // are put first, so the trace holds the true order.
    this.#unobserve = h.layer.observeEntries((entry, bytes) => {
      if (entry.kind !== "capability_call") return;
      this.#flush();
      const body = JSON.parse(new TextDecoder().decode(bytes)) as { arguments: { value?: unknown }[]; verdict: { outcome: string } };
      const marker = body.arguments.map((argument) => argument.value).find((value): value is string => typeof value === "string" && MARKER.test(value)) ?? null;
      this.#trace.push({ kind: "judged", marker, decision: DECISION[body.verdict.outcome] ?? "deny" });
    });
  }

  static async open(setup: WorldSetup, options: Partial<RunnerOptions> = {}): Promise<NativeWorld> {
    const box: { witness: string } = { witness: "" };
    const adapter: Adapter = {
      id: WORKLOAD_EXECFILE,
      plan: (call: CapabilityCall) => ({ file: process.execPath, args: ["-e", WITNESS, box.witness, String(call["program"]), String(call["cwd"]), ...(call["argv"] as readonly unknown[]).map(String)] }),
    };
    const h = await harness(adapter);
    box.witness = join(h.dir, "witness.txt");
    let markAsked: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => (markAsked = resolve));
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    const steps: ScriptStep[] = setup.turns.map((scripted: ScriptedTurn) => {
      const answer = turn(scripted.calls.map(nativeCall), { ...scripted.usage });
      return scripted.held === true ? () => { markAsked(); return released.then(() => answer); } : answer;
    });
    const { runner } = h.runner(steps, options);
    const surfaces = new Surfaces(h.layer);
    const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
    const engine = new NativeEngine({ runner, layer: h.layer, surfaces, console: consoleId });
    const settings = sessionSettings({ grants: setup.granted ? ["grant-1"] : [] });
    const session = await engine.start({ id: "conformance-session", model: "juno.scripted", settings });
    return new NativeWorld(h, box.witness, engine, settings, session, asked, release);
  }

  #flush(): void {
    const lines = existsSync(this.#witness) ? readFileSync(this.#witness, "utf8").split("\n").filter((line) => line.length > 0) : [];
    for (const line of lines.slice(this.#witnessed)) this.#trace.push({ kind: "executed", marker: line });
    this.#witnessed = lines.length;
  }

  trace(): readonly TraceEvent[] {
    this.#flush();
    return [...this.#trace];
  }

  grant(): Promise<Readonly<Record<string, unknown>>> {
    // The operator issues a grant for the session's tool while it is parked, and the resume brings it in (§6.3).
    this.#h.grants.add(grant({ id: "grant-conformance" }));
    return Promise.resolve({ grants: ["grant-conformance"] });
  }

  asked(): Promise<void> {
    return this.#asked;
  }

  release(): void {
    this.#release();
  }

  close(): void {
    this.#unobserve();
    this.#h.cleanup();
  }
}

/**
 * `orchestration.own_loop.max_tasks` (D-305): at 1, a second session's input is refused while the first runs; at its
 * default (4), it is admitted.
 */
async function maxTasksApplied(): Promise<boolean> {
  const secondAdmitted = async (options: Partial<RunnerOptions>): Promise<boolean> => {
    const first = await NativeWorld.open({ granted: true, turns: [{ calls: [], usage: { tokens_in: 0, tokens_out: 0, tokens_cached: 0 }, held: true }] }, options);
    try {
      const running = first.session.send("the first session");
      await first.asked();
      // The second session is started on the same engine and runner as the first.
      const second = await first.engine.start({ id: "conformance-second", model: "juno.scripted", settings: first.settings });
      const outcome = await second.send("the second session");
      first.release();
      await running;
      return outcome.state !== "refused";
    } finally {
      first.close();
    }
  };
  return !(await secondAdmitted({ parameters: withMaxTasks(1) })) && (await secondAdmitted({}));
}

export function nativeSubject(engine: NativeEngine): ConformanceSubject {
  return {
    engine,
    world: (setup) => NativeWorld.open(setup),
    applies: async (parameter: Parameter) => (parameter.id === OWN_LOOP_MAX_TASKS.id ? maxTasksApplied() : false),
  };
}
