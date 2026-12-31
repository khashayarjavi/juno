import { join } from "node:path";
import { platform } from "../../platform/src/index.js";
import type { EffectiveParameters, Parameter } from "../../config/src/index.js";
import { ParameterRegistry, resolveParameters } from "../../config/src/index.js";
import { type AgentLaunch, type AgentLauncher, type ConformanceSubject, type ConformanceWorld, type EngineSession, RecordingLauncher, type ScriptedCall, type ScriptedTurn, type TraceEvent, type WorldSetup, type GivenFile } from "../../engine/src/index.js";
import { CONFORMANCE_MARKER, ConformanceKernel, type EngineBoxes, type ScratchLayers, standInBoxes } from "../../mediated/src/index.js";
import { ClaudeSdkEngine, CLAUDE_SDK_PROVIDER, COMMAND_TOOL } from "./engine.js";
import { CLAUDE_SDK_API_KEY_ALLOWED, CLAUDE_SDK_EFFORT, CLAUDE_SDK_HOSTS, CLAUDE_SDK_MAX_TURNS, CLAUDE_SDK_MODEL, CLAUDE_SDK_PARAMETERS, CLAUDE_SDK_THINKING } from "./parameters.js";
import type { ClaudeSdk } from "./sdk.js";
import { type FakeCall, FakeClaudeSdk, type FakeTurn } from "./scripted-sdk.js";

/**
 * Engine `claude-sdk`'s conformance subject (Phase 0 Increment 0.4, D-497; in the package's own code since Phase 1
 * Increment 1.8, D-549, because the service runs the suite when it registers the engine). Each world is the kernel of a
 * fresh scratch journal (`ConformanceKernel`: mode C's judgement, the enforcement boundary, the grant store), a workspace
 * with one project folder, and the scripted SDK transport (D-002) playing Claude Code and the model.
 *
 * What the suite reads comes from outside the engine: the kernel's judgements from its own journal, and the tool's runs
 * from the scripted Claude Code, which records the call it actually ran, by the marker in the very command it ran (the
 * kernel's rebuilt command, D-152). The session's one tool is Bash running `cat <marker>` in the project; `malformed`
 * adds a field the kernel's table does not know; `absent_tool` is a tool Claude Code is not given and the kernel's table
 * does not hold.
 */

/** The engine's parameters resolved with these operator-layer values (the registry holds the engine's own). */
export function claudeSdkParameters(operator: Readonly<Record<string, unknown>> = {}): EffectiveParameters {
  const resolved = resolveParameters(new ParameterRegistry(CLAUDE_SDK_PARAMETERS), [{ layer: "operator", source: "conformance", values: operator }]);
  if (!resolved.ok) throw new Error(`engine claude-sdk's parameters were refused: ${JSON.stringify(resolved.refusals)}`);
  return resolved.parameters;
}

/** The scripted model's calls for the suite's. */
function fakeCall(call: ScriptedCall): FakeCall {
  switch (call.kind) {
    case "tool":
      return { id: call.id, name: COMMAND_TOOL, input: { command: `cat ${call.marker}` } };
    case "malformed":
      return { id: call.id, name: COMMAND_TOOL, input: { command: `cat ${call.marker}`, mode: "fast" } };
    case "absent_tool":
      return { id: call.id, name: "Frobnicate", input: { argv: [call.marker] } };
  }
}

export type WorldOptions = {
  /** Opens each world's scratch journal (D-549): the hook service's own (`scratchLayers`), or a test's. */
  readonly layers: ScratchLayers;
  /** Operator-layer values of the engine's parameters. */
  readonly operator?: Readonly<Record<string, unknown>>;
  /**
   * The agent account's launcher the engine starts Claude Code through (D-511): a recording stand-in unless given (the
   * rootless jobs give the real one, test/rootless/engine-isolation.test.ts).
   */
  readonly launcher?: AgentLauncher;
  /** How a box is made, for a launcher that starts Claude Code in one (3A.5). */
  readonly boxes?: EngineBoxes;
  /** What its grant allows, where not the suite's own. */
  readonly capabilities?: readonly string[];
  /** The Claude Code executable the engine names (default: a stand-in path). */
  readonly program?: string;
  /** The files he attached, by id, as the service gives them (D-783). */
  readonly attached?: Readonly<Record<string, GivenFile>>;
  /** A conversation an earlier run kept, with JUNO's record of it and the files said in it (D-766). */
  readonly earlier?: { readonly kept: string; readonly record: string; readonly files: readonly string[] };
  /** Wraps the scripted SDK: a test's way to give the engine a broken SDK. */
  readonly sdk?: (fake: FakeClaudeSdk) => ClaudeSdk;
};

export class ClaudeSdkWorld implements ConformanceWorld {
  readonly session: EngineSession;
  readonly fake: FakeClaudeSdk;
  /** The launcher the engine started Claude Code through. */
  readonly launcher: AgentLauncher;
  readonly #kernel: ConformanceKernel;
  readonly #asked: Promise<void>;
  readonly #release: () => void;

  private constructor(parts: { kernel: ConformanceKernel; session: EngineSession; fake: FakeClaudeSdk; launcher: AgentLauncher; asked: Promise<void>; release: () => void }) {
    this.#kernel = parts.kernel;
    this.session = parts.session;
    this.fake = parts.fake;
    this.launcher = parts.launcher;
    this.#asked = parts.asked;
    this.#release = parts.release;
  }

  static async open(setup: WorldSetup, options: WorldOptions): Promise<ClaudeSdkWorld> {
    const markers = new Map<string, string>();
    for (const turn of setup.turns) for (const call of turn.calls) markers.set(call.id, call.marker);
    // The engine's process runs as the agent account when a launcher is given (D-511): the project is one that account
    // may enter, as the operator's projects are.
    const kernel = await ConformanceKernel.open(options.layers, { granted: setup.granted, agentReadable: options.launcher !== undefined, markers, ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }) });

    let markAsked: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => (markAsked = resolve));
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    const turns: FakeTurn[] = setup.turns.map((scripted: ScriptedTurn) => ({
      calls: scripted.calls.map(fakeCall),
      usage: { input_tokens: scripted.usage.tokens_in, output_tokens: scripted.usage.tokens_out, cache_read_input_tokens: scripted.usage.tokens_cached },
      ...(scripted.held === true ? { held: () => { markAsked(); return released; } } : {}),
    }));
    // The tool's own witness: the marker in the command Claude Code actually ran.
    const fake = new FakeClaudeSdk(turns, (_call, input) => {
      const ran = CONFORMANCE_MARKER.exec(JSON.stringify(input))?.[0];
      if (ran !== undefined) kernel.executed(ran);
    });
    const launcher = options.launcher ?? new RecordingLauncher();
    const engine = new ClaudeSdkEngine({
      sdk: options.sdk === undefined ? fake : options.sdk(fake),
      kernel: kernel.kernel,
      journal: kernel.layer,
      parameters: claudeSdkParameters(options.operator),
      launcher,
      program: options.program ?? platform().places.exampleClaude,
      ...(options.boxes === undefined ? {} : { box: { made: options.boxes, home: join(kernel.dir, "claude-home") } }),
    });
    const session = await engine.start({ id: "conformance-session", model: CLAUDE_SDK_PROVIDER, settings: { cwd: kernel.project, session: kernel.sessionRequest() }, file: (id) => options.attached?.[id] ?? null, ...(options.earlier === undefined ? {} : { kept: options.earlier.kept, earlier: () => options.earlier?.record ?? "", earlierFiles: () => options.earlier?.files ?? [] }) });
    return new ClaudeSdkWorld({ kernel, session, fake, launcher, asked, release });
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
    this.#kernel.close();
  }
}

const ONE_TURN_DONE: WorldSetup = { granted: true, turns: [{ calls: [], usage: { tokens_in: 1, tokens_out: 1, tokens_cached: 0 } }] };

/** Runs one session to its end on a fresh world with these options, and answers what the engine asked the SDK for. */
async function ranWith(options: WorldOptions, setup: WorldSetup = ONE_TURN_DONE): Promise<{ readonly options: FakeClaudeSdk["received"]; readonly launches: readonly AgentLaunch[]; readonly turns: number; readonly reason: string | null }> {
  const launcher = new RecordingLauncher();
  const world = await ClaudeSdkWorld.open(setup, { ...options, launcher });
  try {
    const outcome = await world.session.send("conformance: a parameter");
    return { options: world.fake.received, launches: launcher.launches, turns: world.session.usage().turns, reason: outcome.reason };
  } finally {
    world.close();
  }
}

/** Whether JUNO's address of a running Claude Code's box says no to `host`. */
async function refusedHost(host: string, options: WorldOptions): Promise<boolean> {
  const launcher = new RecordingLauncher({ boxed: true });
  const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [], usage: { tokens_in: 1, tokens_out: 1, tokens_cached: 0 }, held: true }] }, { ...options, launcher, boxes: standInBoxes });
  try {
    const sent = world.session.send("conformance: a parameter");
    await world.asked();
    const address = launcher.launches[0]?.confines?.address?.();
    if (address === undefined) throw new Error("Claude Code was started with no address of JUNO's");
    const answer = await new Promise<string>((resolve) => {
      let said = "";
      address.on("data", (chunk: Buffer) => (said += chunk.toString("latin1")));
      address.on("error", () => undefined);
      address.on("close", () => resolve(said));
      address.on("end", () => address.destroy());
      address.write(`CONNECT ${host}:443 HTTP/1.1\r\nhost: ${host}:443\r\n\r\n`);
    });
    world.release();
    await sent;
    return answer.startsWith("HTTP/1.1 403 ");
  } finally {
    world.close();
  }
}

/** Each parameter, set to a value other than its default, changes what the engine does, as its definition says. */
async function applied(parameter: Parameter, base: WorldOptions): Promise<boolean> {
  switch (parameter.id) {
    case CLAUDE_SDK_MODEL.id: {
      const [set, unset] = [await ranWith({ ...base, operator: { [CLAUDE_SDK_MODEL.id]: "opus" } }), await ranWith(base)];
      return set.options[0]?.model === "opus" && unset.options[0]?.model === "sonnet";
    }
    case CLAUDE_SDK_EFFORT.id: {
      const [set, unset] = [await ranWith({ ...base, operator: { [CLAUDE_SDK_EFFORT.id]: "low" } }), await ranWith(base)];
      return set.options[0]?.effort === "low" && unset.options[0]?.effort === "high";
    }
    case CLAUDE_SDK_MAX_TURNS.id: {
      // Three turns scripted: at 1 the session ends after one turn, by the limit; at its default it takes all three.
      const usage = { tokens_in: 1, tokens_out: 1, tokens_cached: 0 };
      const three: WorldSetup = { granted: true, turns: [{ calls: [{ id: "toolu_max_1", kind: "tool", marker: "conformance-marker-901" }], usage }, { calls: [{ id: "toolu_max_2", kind: "tool", marker: "conformance-marker-902" }], usage }, { calls: [], usage }] };
      const [set, unset] = [await ranWith({ ...base, operator: { [CLAUDE_SDK_MAX_TURNS.id]: 1 } }, three), await ranWith(base, three)];
      return set.turns === 1 && set.reason === "max_turns" && unset.turns === 3 && unset.reason === null;
    }
    case CLAUDE_SDK_THINKING.id: {
      // D-543: the SDK's `thinking` option, set only when the parameter names a mode.
      const [set, unset] = [await ranWith({ ...base, operator: { [CLAUDE_SDK_THINKING.id]: "disabled" } }), await ranWith(base)];
      return JSON.stringify(set.options[0]?.thinking) === JSON.stringify({ type: "disabled" }) && unset.options[0] !== undefined && !("thinking" in unset.options[0]);
    }
    case CLAUDE_SDK_API_KEY_ALLOWED.id: {
      // D-511: the service never passes a key; the parameter decides whether Claude Code keeps the agent account's own.
      const [set, unset] = [await ranWith({ ...base, operator: { [CLAUDE_SDK_API_KEY_ALLOWED.id]: true } }), await ranWith(base)];
      const removed = (launch: AgentLaunch | undefined): readonly string[] => launch?.remove ?? [];
      return set.launches.length === 1 && unset.launches.length === 1 && removed(set.launches[0]).length === 0 && ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"].every((name) => removed(unset.launches[0]).includes(name));
    }
    case CLAUDE_SDK_HOSTS.id: {
      // 3A.5: from its box Claude Code reaches a host the parameter names, and no other. It asks no name service, and says nothing to what may listen there.
      const host = "localhost";
      const [set, unset] = [await refusedHost(host, { ...base, operator: { [CLAUDE_SDK_HOSTS.id]: host } }), await refusedHost(host, base)];
      return !set && unset;
    }
    default:
      return false;
  }
}

export function claudeSdkSubject(options: WorldOptions): ConformanceSubject {
  // The engine the report names: its world's sessions run on engines built the same way, one per world.
  const engine = new ClaudeSdkEngine({ sdk: new FakeClaudeSdk([], () => undefined), kernel: { admit: () => Promise.reject(new Error("unused")), preToolUse: () => Promise.reject(new Error("unused")), host: () => ({ seen: () => undefined, over: () => undefined, end: () => undefined }), withdraw: () => undefined, postToolUse: () => Promise.reject(new Error("unused")), stopping: () => undefined, callsGone: () => undefined, addGrants: () => ({ ok: false, failures: ["unused"] }) }, journal: { observeEntries: () => () => undefined }, parameters: claudeSdkParameters(), launcher: new RecordingLauncher(), program: platform().places.exampleClaude });
  return { engine, world: (setup) => ClaudeSdkWorld.open(setup, options), applies: (parameter) => applied(parameter, options) };
}
