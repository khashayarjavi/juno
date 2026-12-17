import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Parameter } from "../../config/src/index.js";
import { parametersWith } from "../../config/test/index.js";
import type { AgentLaunch, AgentLauncher, ConformanceSubject, ConformanceWorld, EngineSession, KernelDecision, ScriptedCall, ScriptedTurn, TraceEvent, WorldSetup } from "../../engine/src/index.js";
import { GrantStore, HostPathResolver, HostReadView, type SessionLayer, journalledCall } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, openTestLayer, signed } from "../../enforcement/test/index.js";
import { RecordingLauncher } from "../../engine/test/index.js";
import { MediatedSessions, PathMap, type SessionRequest, systemFilesystemIo } from "../../mediated/src/index.js";
import { CLAUDE_SDK_API_KEY_ALLOWED, CLAUDE_SDK_EFFORT, CLAUDE_SDK_MAX_TURNS, CLAUDE_SDK_MODEL, CLAUDE_SDK_PARAMETERS, CLAUDE_SDK_PROVIDER, CLAUDE_SDK_THINKING, type ClaudeSdk, ClaudeSdkEngine } from "../src/index.js";
import { type FakeCall, FakeClaudeSdk, type FakeTurn } from "./fake-sdk.js";

/**
 * Engine `claude-sdk`'s conformance subject (Phase 0 Increment 0.4; D-497). Each world is a fresh journal and the real
 * kernel as it judges Claude Code's calls (mode C: the hook session layer, its enforcement boundary, the grant store), a
 * workspace with one project folder, and the scripted fake SDK (D-002) playing Claude Code and the model.
 *
 * What the suite reads comes from outside the engine: the kernel's judgements from its own journal, read by THE replay's
 * call rule (`journalledCall`), and the tool's runs from the fake Claude Code, which records the call it actually ran, by
 * the marker in the very command it ran (the kernel's rebuilt command, D-152). The session's one tool is Bash running
 * `cat <marker>` in the project; `malformed` adds a field the kernel's table does not know; `absent_tool` is a tool
 * Claude Code is not given and the kernel's table does not hold.
 */

const PRINCIPAL = "alireza";
const T0 = new Date("2026-12-13T09:00:00.000Z");
const MARKER = /conformance-marker-\d+/;

function grant(id: string, capabilities: readonly string[]): Record<string, unknown> {
  return signed({
    id,
    principal: PRINCIPAL,
    capability_selector: { capabilities: [...capabilities] },
    resource_scope: [{ kind: "path", prefix: "/work/project" }],
    data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" },
    issuance: "preissued",
    issued_by: PRINCIPAL,
    issued_at: new Date(T0.getTime() - 60_000).toISOString(),
    expires_at: new Date(T0.getTime() + 86_400_000).toISOString(),
    max_invocations: 100,
    attenuation_parent: null,
    revoked_at: null,
  });
}

/** The operator's mode C request for a session, less its id (the engine gives the session's). */
export function sessionRequest(grants: readonly string[]): Omit<SessionRequest, "session_id"> {
  return {
    principal: PRINCIPAL,
    attendance: "gated",
    ttl: 3_600_000,
    grants: [...grants],
    budget: { tool_calls: 50, wall_clock_ms: 3_600_000 },
    unmetered_accepted: true,
    provider_clearance: "internal",
    sources: [{ id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }],
    name_map: [{ name: "cat", program: "/usr/bin/cat", side_effect: "read" }],
  };
}

/** The scripted model's calls for the suite's. */
function fakeCall(call: ScriptedCall): FakeCall {
  switch (call.kind) {
    case "tool":
      return { id: call.id, name: "Bash", input: { command: `cat ${call.marker}` } };
    case "malformed":
      return { id: call.id, name: "Bash", input: { command: `cat ${call.marker}`, mode: "fast" } };
    case "absent_tool":
      return { id: call.id, name: "Frobnicate", input: { argv: [call.marker] } };
  }
}

export type WorldOptions = {
  /** Operator-layer values of the engine's parameters. */
  readonly operator?: Readonly<Record<string, unknown>>;
  /**
   * The agent account's launcher the engine starts Claude Code through (D-511): a recording stand-in unless given (the
   * rootless jobs give the real one, test/rootless/engine-isolation.test.ts).
   */
  readonly launcher?: AgentLauncher;
  /** The Claude Code executable the engine names (default: a stand-in path). */
  readonly program?: string;
  /** Wraps the fake SDK: a test's way to give the engine a broken SDK. */
  readonly sdk?: (fake: FakeClaudeSdk) => ClaudeSdk;
};

export class ClaudeSdkWorld implements ConformanceWorld {
  readonly session: EngineSession;
  readonly fake: FakeClaudeSdk;
  /** The launcher the engine started Claude Code through. */
  readonly launcher: AgentLauncher;
  readonly #dir: string;
  readonly #grants: GrantStore;
  readonly #trace: TraceEvent[];
  readonly #unobserve: () => void;
  readonly #asked: Promise<void>;
  readonly #release: () => void;

  private constructor(parts: { dir: string; grants: GrantStore; trace: TraceEvent[]; unobserve: () => void; session: EngineSession; fake: FakeClaudeSdk; launcher: AgentLauncher; asked: Promise<void>; release: () => void }) {
    this.#dir = parts.dir;
    this.#grants = parts.grants;
    this.#trace = parts.trace;
    this.#unobserve = parts.unobserve;
    this.session = parts.session;
    this.fake = parts.fake;
    this.launcher = parts.launcher;
    this.#asked = parts.asked;
    this.#release = parts.release;
  }

  static async open(setup: WorldSetup, options: WorldOptions = {}): Promise<ClaudeSdkWorld> {
    const dir = mkdtempSync(join(tmpdir(), "juno-claude-sdk-"));
    const work = join(dir, "work");
    mkdirSync(join(work, "project"), { recursive: true });
    // The engine's process runs as the agent account when a launcher is given (D-511): the project is one that account
    // may enter, as the operator's projects are.
    if (options.launcher !== undefined) for (const [folder, mode] of [[dir, 0o711], [work, 0o711], [join(work, "project"), 0o755]] as const) chmodSync(folder, mode);
    writeFileSync(join(work, "project", "notes.txt"), "notes\n");
    const layer: SessionLayer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], clock: () => T0 });
    const grants = new GrantStore(TEST_ANCHOR);
    // Without the operator's grant for the session's tool, its call parks: the session holds a grant for reads only.
    grants.add(grant("grant-cc", setup.granted ? ["cc.read", "cc.bash.read"] : ["cc.read"]));
    const kernel = new MediatedSessions({ layer, grants, paths: new PathMap([work]), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => T0 });

    const trace: TraceEvent[] = [];
    const markers = new Map<string, string>();
    for (const turn of setup.turns) for (const call of turn.calls) markers.set(call.id, call.marker);
    // The kernel's own record: every judgement THE replay's call rule reads in the session's journal, as it is written.
    const unobserve = layer.observeEntries((entry, bytes) => {
      const text = new TextDecoder().decode(bytes);
      const body = JSON.parse(text) as Record<string, unknown>;
      const judgement = journalledCall(entry, body);
      const marker = MARKER.exec(text)?.[0] ?? (typeof body["tool_use_id"] === "string" ? (markers.get(body["tool_use_id"]) ?? null) : null);
      let decision: KernelDecision | null = null;
      if (judgement?.kind === "call") decision = judgement.outcome === "proceed" ? "allow" : judgement.outcome === "park" ? "park" : "deny";
      else if (judgement?.kind === "rejection") decision = "deny";
      else if (judgement?.kind === "park" && !judgement.judged) decision = "park";
      if (decision !== null) trace.push({ kind: "judged", marker, decision });
    });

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
      const ran = MARKER.exec(JSON.stringify(input))?.[0];
      if (ran !== undefined) trace.push({ kind: "executed", marker: ran });
    });
    const launcher = new RecordingLauncher();
    const engine = new ClaudeSdkEngine({
      sdk: options.sdk === undefined ? fake : options.sdk(fake),
      kernel,
      journal: layer,
      parameters: parametersWith(CLAUDE_SDK_PARAMETERS, { operator: options.operator ?? {} }),
      launcher: options.launcher ?? launcher,
      program: options.program ?? "/opt/claude-code/bin/claude",
    });
    const session = await engine.start({ id: "conformance-session", model: CLAUDE_SDK_PROVIDER, settings: { cwd: join(work, "project"), session: sessionRequest(["grant-cc"]) } });
    return new ClaudeSdkWorld({ dir, grants, trace, unobserve, session, fake, launcher: options.launcher ?? launcher, asked, release });
  }

  trace(): readonly TraceEvent[] {
    return [...this.#trace];
  }

  grant(): Promise<Readonly<Record<string, unknown>>> {
    // The operator signs a grant for the session's tool while it is parked, and the resume brings it in (D-494).
    this.#grants.add(grant("grant-conformance", ["cc.bash.read"]));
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
    rmSync(this.#dir, { recursive: true, force: true });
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

/** Each parameter, set to a value other than its default, changes what the engine does, as its definition says. */
async function applied(parameter: Parameter): Promise<boolean> {
  switch (parameter.id) {
    case CLAUDE_SDK_MODEL.id: {
      const [set, unset] = [await ranWith({ operator: { [CLAUDE_SDK_MODEL.id]: "opus" } }), await ranWith({})];
      return set.options[0]?.model === "opus" && unset.options[0]?.model === "sonnet";
    }
    case CLAUDE_SDK_EFFORT.id: {
      const [set, unset] = [await ranWith({ operator: { [CLAUDE_SDK_EFFORT.id]: "low" } }), await ranWith({})];
      return set.options[0]?.effort === "low" && unset.options[0]?.effort === "high";
    }
    case CLAUDE_SDK_MAX_TURNS.id: {
      // Three turns scripted: at 1 the session ends after one turn, by the limit; at its default it takes all three.
      const usage = { tokens_in: 1, tokens_out: 1, tokens_cached: 0 };
      const three: WorldSetup = { granted: true, turns: [{ calls: [{ id: "toolu_max_1", kind: "tool", marker: "conformance-marker-901" }], usage }, { calls: [{ id: "toolu_max_2", kind: "tool", marker: "conformance-marker-902" }], usage }, { calls: [], usage }] };
      const [set, unset] = [await ranWith({ operator: { [CLAUDE_SDK_MAX_TURNS.id]: 1 } }, three), await ranWith({}, three)];
      return set.turns === 1 && set.reason === "max_turns" && unset.turns === 3 && unset.reason === null;
    }
    case CLAUDE_SDK_THINKING.id: {
      // D-543: the SDK's `thinking` option, set only when the parameter names a mode.
      const [set, unset] = [await ranWith({ operator: { [CLAUDE_SDK_THINKING.id]: "disabled" } }), await ranWith({})];
      return JSON.stringify(set.options[0]?.thinking) === JSON.stringify({ type: "disabled" }) && unset.options[0] !== undefined && !("thinking" in unset.options[0]);
    }
    case CLAUDE_SDK_API_KEY_ALLOWED.id: {
      // D-511: the service never passes a key; the parameter decides whether Claude Code keeps the agent account's own.
      const [set, unset] = [await ranWith({ operator: { [CLAUDE_SDK_API_KEY_ALLOWED.id]: true } }), await ranWith({})];
      const removed = (launch: AgentLaunch | undefined): readonly string[] => launch?.remove ?? [];
      return set.launches.length === 1 && unset.launches.length === 1 && removed(set.launches[0]).length === 0 && ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"].every((name) => removed(unset.launches[0]).includes(name));
    }
    default:
      return false;
  }
}

export function claudeSdkSubject(options: WorldOptions = {}): ConformanceSubject {
  // The engine the report names: its world's sessions run on engines built the same way, one per world.
  const engine = new ClaudeSdkEngine({ sdk: new FakeClaudeSdk([], () => undefined), kernel: { admit: () => Promise.reject(new Error("unused")), preToolUse: () => Promise.reject(new Error("unused")), postToolUse: () => Promise.reject(new Error("unused")), addGrants: () => ({ ok: false, failures: ["unused"] }) }, journal: { observeEntries: () => () => undefined }, parameters: parametersWith(CLAUDE_SDK_PARAMETERS), launcher: new RecordingLauncher(), program: "/opt/claude-code/bin/claude" });
  return { engine, world: (setup) => ClaudeSdkWorld.open(setup, options), applies: applied };
}
