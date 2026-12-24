import { platform } from "../../platform/src/index.js";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EffectiveParameters, type Parameter, ParameterRegistry, resolveParameters } from "../../config/src/index.js";
import type { AgentLauncher, ConformanceSubject, ConformanceWorld, EngineSession, ScriptedCall, ScriptedTurn, TraceEvent, WorldSetup } from "../../engine/src/index.js";
import { CONFORMANCE_MARKER, ConformanceKernel, type EngineBoxes, type ScratchLayers, standInBoxes } from "../../mediated/src/index.js";
import { OpenEngine, type OpenProvider } from "./engine.js";
import { type OpenCodeHost, type OpenCodeLaunch, openCodeHost } from "./opencode.js";
import { OPEN_MAX_OUTPUT_TOKENS, OPEN_MAX_TURNS, OPEN_PARAMETERS, OPEN_REASONING_EFFORT, OPEN_START_DEADLINE, OPEN_TEMPERATURE, OPEN_TOP_P } from "./parameters.js";
import { type FakeCall, FakeOpenCode, type FakeRun, type FakeTurn } from "./scripted-opencode.js";
import { ScriptedModel } from "./scripted-model.js";

/**
 * Engine `open`'s conformance subject (Phase 0 Increment 0.5, D-502; in the package's own code since Phase 1 Increment
 * 1.8, D-549, because the service runs the suite when it registers the engine). Each world is the kernel of a fresh
 * scratch journal (`ConformanceKernel`: mode C's judgement, the enforcement boundary, the grant store), a workspace with
 * one project folder, and the scripted OpenCode (`FakeOpenCode`, D-002) playing OpenCode and the model, with JUNO's real
 * governor plugin loaded into it and reaching the engine over its real Unix socket channel.
 *
 * What the suite reads comes from outside the engine: the kernel's judgements from its own journal, and the tool's runs
 * from the scripted OpenCode, which records the call it actually ran, by the marker in the very input it ran (the one
 * the plugin handed back). The session's one tool is OpenCode's `shell` running `cat <marker>` in the project;
 * `malformed` adds `workdir`, a field of OpenCode's shell tool the kernel's table does not have; `absent_tool` is a tool
 * OpenCode does not have and the kernel's table does not hold.
 */

/** The operator's one provider in the conformance worlds: the scripted model, reached by no network. */
export const SCRIPTED_PROVIDERS: Readonly<Record<string, OpenProvider>> = { scripted: { name: "Scripted", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: "http://127.0.0.1:9/v1", apiKey: "{env:SCRIPTED_KEY}" }, models: { model: { name: "Scripted model" }, other: { name: "Another scripted model" } } } };
export const SCRIPTED_MODEL = "scripted/model";

/** The engine's parameters resolved with these operator-layer values (the registry holds the engine's own). */
export function openParameters(operator: Readonly<Record<string, unknown>> = {}): EffectiveParameters {
  const resolved = resolveParameters(new ParameterRegistry(OPEN_PARAMETERS), [{ layer: "operator", source: "conformance", values: operator }]);
  if (!resolved.ok) throw new Error(`engine open's parameters were refused: ${JSON.stringify(resolved.refusals)}`);
  return resolved.parameters;
}

/** The scripted model's calls for the suite's. */
function fakeCall(call: ScriptedCall): FakeCall {
  switch (call.kind) {
    case "tool":
      return { id: call.id, tool: "shell", input: { command: `cat ${call.marker}` } };
    case "malformed":
      // A field OpenCode's shell tool has and the kernel's table does not: OpenCode passes it on (it drops a field its
      // own schema lacks, so such a call never reaches the hook as sent), and the kernel refuses it.
      return { id: call.id, tool: "shell", input: { command: `cat ${call.marker}`, workdir: "/" } };
    case "absent_tool":
      return { id: call.id, tool: "frobnicate", input: { argv: [call.marker] } };
  }
}

export type WorldOptions = {
  /** Opens each world's scratch journal (D-549): the hook service's own (`scratchLayers`), or a test's. */
  readonly layers: ScratchLayers;
  /** Operator-layer values of the engine's parameters. */
  readonly operator?: Readonly<Record<string, unknown>>;
  /** Where the provider keys are read (the engine's gateway holds them; none reaches OpenCode, D-511). */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /**
   * The agent account's launcher OpenCode is started through (D-511): required with the real program; for the scripted
   * OpenCode, none unless given (the rootless jobs give the real one).
   */
  readonly launcher?: AgentLauncher;
  /** With the scripted OpenCode: the program the engine names, which it starts through `launcher` (default: a stand-in path). */
  readonly agentProgram?: string;
  /** The service's exchange folder for the governor channels (default: a folder of the world's). */
  readonly exchange?: string;
  /** Replaces the scripted OpenCode: a test's way to give the engine a broken one. */
  readonly host?: (turns: readonly FakeTurn[], run: FakeRun) => OpenCodeHost;
  /** With a `host` that runs in a box: how one is made (default: a folder of its own, and nothing held). */
  readonly boxes?: EngineBoxes;
  /**
   * The proof's way (`packages/open/test/proof/open.proof.ts`, never CI): the real `opencode` program at this absolute
   * path, started through `launcher`, talking to the scripted model (`ScriptedModel`) on the loopback address; the
   * tool's witness is then the real program's output reaching the model.
   */
  readonly program?: string;
  /**
   * The session's own effective parameters (contract 1.2, D-541), as the hosting service resolves them per session; the
   * engine's own (`operator`) are then not read.
   */
  readonly session?: Readonly<Record<string, unknown>>;
  /** With `program`: a real provider and model instead of the scripted model (the operator's proof with his own key). */
  readonly live?: { readonly providers: Readonly<Record<string, OpenProvider>>; readonly model: string };
};

/** Records what the engine launched each server with, and launches it on `inner`. */
class Recording implements OpenCodeHost {
  readonly boxed: boolean;
  readonly launched: OpenCodeLaunch[] = [];
  readonly #inner: OpenCodeHost;
  constructor(inner: OpenCodeHost) {
    this.#inner = inner;
    this.boxed = inner.boxed;
  }
  launch(options: OpenCodeLaunch): ReturnType<OpenCodeHost["launch"]> {
    this.launched.push(options);
    return this.#inner.launch(options);
  }
}

export class OpenWorld implements ConformanceWorld {
  readonly session: EngineSession;
  readonly host: OpenCodeHost;
  readonly #kernel: ConformanceKernel;
  readonly #asked: Promise<void>;
  readonly #release: () => void;
  readonly #model: ScriptedModel | null;

  private constructor(parts: { kernel: ConformanceKernel; session: EngineSession; host: OpenCodeHost; asked: Promise<void>; release: () => void; model: ScriptedModel | null }) {
    this.#model = parts.model;
    this.#kernel = parts.kernel;
    this.session = parts.session;
    this.host = parts.host;
    this.#asked = parts.asked;
    this.#release = parts.release;
  }

  static async open(setup: WorldSetup, options: WorldOptions): Promise<OpenWorld> {
    const markers = new Map<string, string>();
    for (const turn of setup.turns) for (const call of turn.calls) markers.set(call.id, call.marker);
    if (options.program !== undefined && options.launcher === undefined) throw new Error("engine open's world with the real program needs the agent account's launcher (D-511)");
    // The engine's process runs as the agent account when a launcher is given (D-511): the project is one that account
    // may enter, as the operator's projects are.
    const kernel = await ConformanceKernel.open(options.layers, { granted: setup.granted, agentReadable: options.launcher !== undefined, markers });
    const state = join(kernel.dir, "state");
    mkdirSync(state, { mode: 0o700 });

    let markAsked: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => (markAsked = resolve));
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    const turns: FakeTurn[] = setup.turns.map((scripted: ScriptedTurn) => ({
      calls: scripted.calls.map(fakeCall),
      tokens: { input: scripted.usage.tokens_in, output: scripted.usage.tokens_out, cache: { read: scripted.usage.tokens_cached, write: 0 } },
      ...(scripted.held === true ? { held: () => { markAsked(); return released; } } : {}),
    }));
    // The tool's own witness: the marker in the input OpenCode actually ran.
    const run = (_call: FakeCall, input: Readonly<Record<string, unknown>>): void => {
      const ran = CONFORMANCE_MARKER.exec(JSON.stringify(input))?.[0];
      if (ran !== undefined) kernel.executed(ran);
    };
    let model: ScriptedModel | null = null;
    let providers = SCRIPTED_PROVIDERS;
    let host: OpenCodeHost;
    if (options.program !== undefined && options.launcher !== undefined && options.live !== undefined) {
      providers = options.live.providers;
      host = new Recording(openCodeHost(options.launcher));
    } else if (options.program !== undefined && options.launcher !== undefined) {
      // The real program: each marker is a file in the project whose content only a real run of `cat` can bring back.
      for (const turn of setup.turns) for (const call of turn.calls) kernel.writeProjectFile(call.marker, `ran ${call.marker}\n`);
      model = await ScriptedModel.open(setup.turns, (scripted) => { const made = fakeCall(scripted); return { tool: made.tool, input: made.input }; }, (marker) => kernel.executed(marker), markAsked, released);
      providers = { scripted: { ...SCRIPTED_PROVIDERS["scripted"], settings: { baseURL: model.url, apiKey: "none" }, models: { model: { name: "Scripted model" } } } };
      host = new Recording(openCodeHost(options.launcher));
    } else if (options.host !== undefined) host = options.host(turns, run);
    else {
      const fake = new FakeOpenCode(turns, run);
      fake.launcher = options.launcher ?? null;
      host = fake;
    }
    const engine = new OpenEngine({
      host,
      program: options.program ?? options.agentProgram ?? platform().places.exampleOpenCode,
      kernel: kernel.kernel,
      journal: kernel.layer,
      parameters: openParameters(options.operator),
      providers,
      exchangeFolder: options.exchange ?? state,
      ...(host.boxed ? { boxes: options.boxes ?? standInBoxes } : {}),
      environment: options.environment ?? { SCRIPTED_KEY: "scripted-stand-in" },
    });
    const session = await engine.start({ id: "conformance-session", model: options.live?.model ?? SCRIPTED_MODEL, settings: { cwd: kernel.project, session: kernel.sessionRequest() }, ...(options.session === undefined ? {} : { parameters: openParameters(options.session) }) });
    return new OpenWorld({ kernel, session, host, asked, release, model });
  }

  trace(): readonly TraceEvent[] {
    return this.#kernel.trace();
  }

  grant(): Promise<Readonly<Record<string, unknown>>> {
    // The operator signs a grant for the session's tool while it is parked, and the resume brings it in (D-494).
    return Promise.resolve(this.#kernel.grant());
  }

  asked(): Promise<void> {
    return this.#asked;
  }

  release(): void {
    this.#release();
  }

  close(): void {
    // Every session is stopped first, so its OpenCode server and channel are closed.
    const engineSession = this.session;
    void engineSession.stop();
    this.#model?.close();
    this.#kernel.close();
  }
}

const ONE_TURN_DONE: WorldSetup = { granted: true, turns: [{ calls: [], usage: { tokens_in: 1, tokens_out: 1, tokens_cached: 0 } }] };

/** Runs one session to its end on a fresh world with these options, and answers what the engine launched and how many tool runs happened. */
async function ranWith(options: WorldOptions, setup: WorldSetup = ONE_TURN_DONE): Promise<{ readonly launched: readonly OpenCodeLaunch[]; readonly runs: number }> {
  const world = await OpenWorld.open(setup, options);
  try {
    await world.session.send("conformance: a parameter");
    return { launched: world.host instanceof FakeOpenCode || world.host instanceof Recording ? world.host.launched : [], runs: world.trace().filter((event) => event.kind === "executed").length };
  } finally {
    world.close();
  }
}

/** Each parameter, set to a value other than its default, changes what the engine does, as its definition says. */
async function applied(parameter: Parameter, base: WorldOptions): Promise<boolean> {
  switch (parameter.id) {
    case OPEN_MAX_TURNS.id: {
      // Three turns scripted, two with a call: at 2 only the first turn's call runs (OpenCode asks its last turn without
      // tools); at its default both run.
      const usage = { tokens_in: 1, tokens_out: 1, tokens_cached: 0 };
      const three: WorldSetup = { granted: true, turns: [{ calls: [{ id: "call_max_1", kind: "tool", marker: "conformance-marker-901" }], usage }, { calls: [{ id: "call_max_2", kind: "tool", marker: "conformance-marker-902" }], usage }, { calls: [], usage }] };
      const [set, unset] = [await ranWith({ ...base, operator: { [OPEN_MAX_TURNS.id]: 2 } }, three), await ranWith(base, three)];
      return set.runs === 1 && unset.runs === 2;
    }
    case OPEN_START_DEADLINE.id: {
      const [set, unset] = [await ranWith({ ...base, operator: { [OPEN_START_DEADLINE.id]: 5_000 } }), await ranWith(base)];
      return set.launched[0]?.deadline === 5_000 && unset.launched[0]?.deadline === openParameters().read(OPEN_START_DEADLINE);
    }
    case OPEN_TEMPERATURE.id:
    case OPEN_TOP_P.id:
    case OPEN_REASONING_EFFORT.id: {
      // D-543: each provider's request body carries the field, as OpenCode 2.5.1 sends it to the provider (observed);
      // unset, the body carries none.
      const [field, value] = parameter.id === OPEN_TEMPERATURE.id ? ["temperature", 0.25] : parameter.id === OPEN_TOP_P.id ? ["top_p", 0.5] : ["reasoning_effort", "low"];
      const [set, unset] = [await ranWith({ ...base, operator: { [parameter.id]: value } }), await ranWith(base)];
      const bodies = (launched: readonly OpenCodeLaunch[]): unknown[] => Object.values((launched[0]?.config["providers"] ?? {}) as Record<string, { body?: Record<string, unknown> }>).map((provider) => provider.body?.[field]);
      return bodies(set.launched).length > 0 && bodies(set.launched).every((held) => held === value) && bodies(unset.launched).every((held) => held === undefined);
    }
    case OPEN_MAX_OUTPUT_TOKENS.id: {
      // D-543: every model's `limit.output`, which OpenCode 2.5.1 sends as `max_completion_tokens` (observed).
      const limits = (launched: readonly OpenCodeLaunch[]): unknown[] => Object.values((launched[0]?.config["providers"] ?? {}) as Record<string, { models: Record<string, { limit?: { output?: number } }> }>).flatMap((provider) => Object.values(provider.models).map((model) => model.limit?.output));
      const [set, unset] = [await ranWith({ ...base, operator: { [OPEN_MAX_OUTPUT_TOKENS.id]: 321 } }), await ranWith(base)];
      return limits(set.launched).length > 0 && limits(set.launched).every((held) => held === 321) && limits(unset.launched).every((held) => held === undefined);
    }
    default:
      return false;
  }
}

export function openSubject(options: WorldOptions): ConformanceSubject {
  // The engine the report names: its world's sessions run on engines built the same way, one per world.
  const engine = new OpenEngine({
    host: new FakeOpenCode([], () => undefined),
    program: platform().places.exampleOpenCode,
    kernel: { admit: () => Promise.reject(new Error("unused")), preToolUse: () => Promise.reject(new Error("unused")), withdraw: () => undefined, postToolUse: () => Promise.reject(new Error("unused")), stopping: () => undefined, callsGone: () => undefined, addGrants: () => ({ ok: false, failures: ["unused"] }) },
    journal: { observeEntries: () => () => undefined },
    parameters: openParameters(),
    providers: SCRIPTED_PROVIDERS,
    exchangeFolder: tmpdir(),
  });
  return { engine, world: (setup) => OpenWorld.open(setup, options), applies: (parameter) => applied(parameter, options) };
}
