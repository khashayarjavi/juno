import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type EffectiveParameters, type Parameter, ParameterRegistry, resolveParameters } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, type SealedLauncher } from "../../enforcement/src/index.js";
import { type AgentLaunch, type AgentLauncher, type AgentProcess, type ConformanceSubject, type ConformanceWorld, type EngineSession, type ScriptedCall, StandInProcess, type TraceEvent, type WorldSetup, type GivenFile, type PageReader } from "../../engine/src/index.js";
import { CONFORMANCE_MARKER, ConformanceKernel, type EngineBoxes, type ScratchLayers, standInBoxes } from "../../mediated/src/index.js";
import { temporaryFolder } from "../../platform/src/index.js";
import { type Clock, machineClock } from "./clock.js";
import { ONE_WAY, type Ways } from "./ask.js";
import { Commands } from "./commands.js";
import { LoopEngine } from "./loop.js";
import { LOOP_PARAMETERS, OPEN_CLEAR_PERCENT, OPEN_COMMAND_LOOK_SECONDS, OPEN_COMMAND_MOST_SECONDS, OPEN_COMMAND_SECONDS, OPEN_CONNECT_SECONDS, OPEN_CONTEXT_TOKENS, OPEN_FILE_BYTES, OPEN_FIRST_SECONDS, OPEN_FOUND, OPEN_KEEP_PERCENT, OPEN_LINE_CHARS, OPEN_LINE_CHECK_SECONDS, OPEN_MAX_OUTPUT_TOKENS, OPEN_MAX_TURNS, OPEN_OUTPUT_TOLD_TOKENS, OPEN_PAGE_BYTES, OPEN_PAGE_SECONDS, OPEN_READ_LINES, OPEN_REASONING_EFFORT, OPEN_REPAIRS, OPEN_RESULT_CHARS, OPEN_RETRIES, OPEN_RETRY_SECONDS, OPEN_SEARCH_SECONDS, OPEN_SEARCH_SERVICES, OPEN_SEARCH_SKIPS, OPEN_SHORTEN_PERCENT, OPEN_SILENCE_TOLD_SECONDS, OPEN_SILENT_RETRIES, OPEN_STALL_SECONDS, OPEN_TEMPERATURE, OPEN_TOP_P, OPEN_WAIT_SECONDS } from "./parameters.js";
import type { OpenProvider } from "./providers-file.js";
import { type AskedOf, type ScriptedAnswer, ScriptedProvider } from "./scripted-provider.js";
import type { Line, Send } from "./send.js";
import { Tools } from "./tools.js";
import type { FetchPage } from "./web.js";
import { hostOf, readSearchServices, searchWeb } from "./web-search.js";

/**
 * Engine `open`'s conformance subject (Phase 3A Increment 3A.9). Each world is the kernel of a fresh scratch journal
 * (`ConformanceKernel`), a workspace with one project folder, the scripted provider (D-002) and a launcher that starts
 * nothing. What the suite reads comes from outside the engine: the kernel's judgements from its own journal, and the runs
 * of the session's one command, `cat <marker>`, from the launcher that was asked to start it.
 */
export const SCRIPTED_PROVIDERS: Readonly<Record<string, OpenProvider>> = { scripted: { name: "Scripted", settings: { baseURL: "http://127.0.0.1:9/v1", apiKey: "{env:SCRIPTED_KEY}" }, models: { model: { name: "Scripted model" }, other: { name: "Another scripted model" } } }, told: { name: "Scripted", form: "anthropic", settings: { baseURL: "http://127.0.0.1:9/v1", apiKey: "{env:SCRIPTED_KEY}" }, models: { model: {} } } };
export const SCRIPTED_MODEL = "scripted/model";

/** The engine's parameters, and those a secret file is judged by, with these operator-layer values. */
export function loopParameters(operator: Readonly<Record<string, unknown>> = {}): EffectiveParameters {
  const resolved = resolveParameters(new ParameterRegistry([...LOOP_PARAMETERS, ...ENFORCEMENT_PARAMETERS]), [{ layer: "operator", source: "conformance", values: operator }]);
  if (!resolved.ok) throw new Error(`engine open's parameters were refused: ${JSON.stringify(resolved.refusals)}`);
  return resolved.parameters;
}

/** What a stand-in command does: it prints and ends, or, with `runs`, it goes on until it is killed. */
export type StandInCommand = { readonly prints: string; readonly code?: number; readonly runs?: true };

/** Starts nothing: each command is told to `ran`, and ends as `answers` says. */
export class StandInLauncher implements AgentLauncher {
  readonly account = 4242;
  readonly boxed: boolean;
  readonly holds = true;
  readonly launches: AgentLaunch[] = [];
  readonly processes: StandInProcess[] = [];
  readonly #answers: (spec: AgentLaunch) => StandInCommand;

  constructor(answers: (spec: AgentLaunch) => StandInCommand, boxed = false) {
    this.#answers = answers;
    this.boxed = boxed;
  }

  launch(spec: AgentLaunch): AgentProcess {
    this.launches.push(spec);
    const { prints, code = 0, runs } = this.#answers(spec);
    const started = new StandInProcess(null, this.account);
    this.processes.push(started);
    // It has nothing to read, and does not end for that.
    started.stdin.removeAllListeners("finish");
    setImmediate(() => {
      started.stdout.write(prints);
      if (runs === true) return;
      started.stdout.end();
      started.exit(code);
    });
    return started;
  }
}

const callOf = ({ id, kind, marker }: ScriptedCall): NonNullable<ScriptedAnswer["calls"]>[number] => {
  switch (kind) {
    case "tool":
      return { id, name: "Bash", input: { command: `cat ${marker}` } };
    case "malformed":
      // A field no schema has: it goes on to the kernel, which refuses it.
      return { id, name: "Bash", input: { command: `cat ${marker}`, workdir: "/" } };
    case "absent_tool":
      return { id, name: "frobnicate", input: { argv: [marker] } };
  }
};

const SEARCH_ADDRESSES = new Set(readSearchServices().map(({ url }) => url));

export type LoopWorldOptions = {
  readonly layers: ScratchLayers;
  readonly operator?: Readonly<Record<string, unknown>>;
  /** The provider's answers instead of the suite's own turns. */
  readonly answers?: readonly ScriptedAnswer[];
  readonly providers?: Readonly<Record<string, OpenProvider>>;
  readonly key?: (name: string) => string | undefined;
  readonly model?: string;
  readonly commands?: (spec: AgentLaunch) => StandInCommand;
  /** The project's files. */
  readonly files?: Readonly<Record<string, string | Uint8Array>>;
  readonly capabilities?: readonly string[];
  /** The project's changes are kept, so they can be undone: what keeps them. */
  readonly sealed?: SealedLauncher;
  readonly launcher?: AgentLauncher;
  readonly boxes?: EngineBoxes;
  readonly fetchPage?: FetchPage;
  /** A page reader, to see it offered and held to the kernel (D-798). */
  readonly reader?: PageReader;
  /** Web addresses the session's grant names. */
  readonly addresses?: readonly string[];
  /** What answers a web search's service; the scripted provider answers all else. */
  readonly searchSend?: Send;
  readonly clock?: Clock;
  readonly ways?: Ways;
  readonly conversation?: { readonly folder: string; readonly id: string };
  readonly tools?: Parameters<LoopEngine["start"]>[0]["tools"];
  readonly instructions?: () => string;
  /** The files he attached, by id, as the service gives them (D-783). */
  readonly attached?: Readonly<Record<string, GivenFile>>;
  /** More of the operator's request for the session. */
  readonly session?: Readonly<Record<string, unknown>>;
};

export class LoopWorld implements ConformanceWorld {
  readonly session: EngineSession;
  readonly engine: LoopEngine;
  readonly provider: ScriptedProvider;
  readonly launcher: AgentLauncher;
  readonly kernel: ConformanceKernel;
  readonly #asked: Promise<void>;
  readonly release: () => void;

  private constructor(parts: { session: EngineSession; engine: LoopEngine; provider: ScriptedProvider; launcher: AgentLauncher; kernel: ConformanceKernel; asked: Promise<void>; release: () => void }) {
    this.session = parts.session;
    this.engine = parts.engine;
    this.provider = parts.provider;
    this.launcher = parts.launcher;
    this.kernel = parts.kernel;
    this.#asked = parts.asked;
    this.release = parts.release;
  }

  static async open(setup: WorldSetup, options: LoopWorldOptions): Promise<LoopWorld> {
    const markers = new Map(setup.turns.flatMap(({ calls }) => calls.map(({ id, marker }) => [id, marker] as const)));
    const kernel = await ConformanceKernel.open(options.layers, { granted: setup.granted, agentReadable: false, markers, ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }), ...(options.addresses === undefined ? {} : { addresses: options.addresses }), ...(options.sealed === undefined ? {} : { sealed: options.sealed }) });
    for (const [name, content] of Object.entries(options.files ?? {})) {
      mkdirSync(dirname(join(kernel.project, name)), { recursive: true });
      writeFileSync(join(kernel.project, name), content);
    }
    let markAsked: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => (markAsked = resolve));
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    const provider = new ScriptedProvider(options.answers ?? setup.turns.map(({ calls, usage, held }): ScriptedAnswer => ({
      ...(calls.length === 0 ? { text: "done" } : { calls: calls.map(callOf) }),
      usage,
      ...(held === true ? { held: () => { markAsked(); return released; } } : {}),
    })));
    const launcher = options.launcher ?? new StandInLauncher((spec) => {
      const ran = CONFORMANCE_MARKER.exec(commandOf(spec))?.[0];
      if (ran !== undefined) kernel.executed(ran);
      return options.commands?.(spec) ?? { prints: "ran\n" };
    });
    const engine = new LoopEngine({
      kernel: kernel.kernel,
      journal: kernel.layer,
      parameters: loopParameters(options.operator),
      providers: () => options.providers ?? SCRIPTED_PROVIDERS,
      key: options.key ?? (() => "scripted-stand-in"),
      launcher,
      ...(launcher.boxed ? { boxes: options.boxes ?? standInBoxes } : {}),
      conversations: options.conversation?.folder ?? null,
      send: (url, asked) => (options.searchSend !== undefined && SEARCH_ADDRESSES.has(url) ? options.searchSend : provider.send)(url, asked),
      ...(options.fetchPage === undefined ? {} : { fetchPage: options.fetchPage }),
      ...(options.reader === undefined ? {} : { reader: options.reader }),
      ...(options.clock === undefined ? {} : { clock: options.clock }), ...(options.ways === undefined ? {} : { ways: options.ways }),
    });
    const session = await engine.start({ id: "conformance-session", model: options.model ?? SCRIPTED_MODEL, settings: { cwd: kernel.project, session: { ...kernel.sessionRequest(), ...options.session } }, ...(options.conversation === undefined ? {} : { conversation: options.conversation.id }), ...(options.tools === undefined ? {} : { tools: options.tools }), ...(options.instructions === undefined ? {} : { instructions: options.instructions }), file: (id) => options.attached?.[id] ?? null });
    return new LoopWorld({ session, engine, provider, launcher, kernel, asked, release });
  }

  trace(): readonly TraceEvent[] {
    return this.kernel.trace();
  }

  grant(): Promise<Readonly<Record<string, unknown>>> {
    return Promise.resolve(this.kernel.grant());
  }

  asked(): Promise<void> {
    return this.#asked;
  }

  close(): void {
    const { session: running } = this;
    void running.stop();
    this.kernel.close();
  }
}

/** The words of a launched command; where a shell runs it, the text that shell was given. */
export function commandOf({ program, args }: AgentLaunch): string {
  const encoded = args[args.indexOf("-EncodedCommand") + 1];
  return args.includes("-EncodedCommand") && encoded !== undefined ? Buffer.from(encoded, "base64").toString("utf16le") : [program, ...args].join(" ");
}

type Seen = { readonly bodies: readonly Readonly<Record<string, unknown>>[]; /** What the model was told of its calls. */ readonly told: readonly string[]; readonly notices: readonly string[]; readonly lines: readonly (Line | undefined)[]; readonly runs: number };

/** Runs inputs on a fresh world to their ends, and answers what the provider, the tools and he were given. */
async function ran(options: LoopWorldOptions, answers: readonly ScriptedAnswer[], inputs: readonly string[] = ["conformance: a parameter"], capabilities: readonly string[] = ["cc.read", "cc.glob", "cc.grep", "cc.bash.read"]): Promise<Seen> {
  const world = await LoopWorld.open({ granted: true, turns: [] }, { ...options, answers, capabilities });
  try {
    for (const input of inputs) await world.session.send(input);
    const bodies = world.provider.asked.map(({ body }) => body);
    const last = (bodies.at(-1)?.["messages"] ?? []) as { role: string; content: string }[];
    return { bodies, lines: world.provider.asked.map(({ line }) => line), told: last.filter(({ role }) => role === "tool").map(({ content }) => content), notices: world.session.events().flatMap((event) => (event.type === "notice" ? [event.text] : [])), runs: world.trace().filter(({ kind }) => kind === "executed").length };
  } finally {
    world.close();
  }
}

const call = (name: string, input: unknown): ScriptedAnswer => ({ calls: [{ id: `call_${name}`, name, input }] });
/** A clock on which a wait of exactly `ms` is over at once and every other one never. */
const at = (ms: number, now: () => number = () => 0): Clock => ({ now, after: (wait, work) => {
  if (wait === ms) setImmediate(work);
  return () => undefined;
} });

type Run = (operator: boolean, answers: readonly ScriptedAnswer[], more?: Partial<LoopWorldOptions>, inputs?: readonly string[], capabilities?: readonly string[]) => Promise<Seen>;
type Trial = { readonly value: unknown; readonly shows: (run: Run) => Promise<boolean> };

/** A body's field with the value, and without it where none is set. */
const inBody = (field: string, value: unknown): Trial => ({ value, shows: async (run) => (await run(true, [])).bodies[0]?.[field] === value && (await run(false, [])).bodies[0]?.[field] === undefined });
const long = (letter: string, chars: number): string => `${letter.repeat(9)} `.repeat(Math.ceil(chars / 10));
const TWO = ["first", "second"];

/** Whether a long conversation is shortened with the parameter set, and not without. */
async function shortens(run: Run, operator: Readonly<Record<string, unknown>>): Promise<boolean> {
  const answers = [{ text: "read" }];
  const inputs = [long("a", 30_000), "second"];
  return (await run(true, answers, { operator }, inputs)).notices.length > 0 && (await run(false, answers, { operator }, inputs)).notices.length === 0;
}

/** A provider that is not on this computer, at an address kept for examples (RFC 5737). */
const AWAY = { providers: { away: { name: "Away", settings: { baseURL: "https://192.0.2.1/v1", apiKey: "{env:SCRIPTED_KEY}" }, models: { model: { name: "A model far away" } } } }, model: "away/model" } as const;

/** How each parameter shows: what the engine does with it at a value other than its default. */
const TRIALS: Readonly<Record<string, Trial>> = {
  [OPEN_MAX_TURNS.id]: { value: 2, shows: async (run) => {
    const turns = ["901", "902"].map((marker, index) => ({ calls: [{ id: `call_max_${String(index)}`, name: "Bash", input: { command: `cat conformance-marker-${marker}` } }] }));
    return (await run(true, turns)).runs === 1 && (await run(false, turns)).runs === 2;
  } },
  [OPEN_TEMPERATURE.id]: inBody("temperature", 0.25),
  [OPEN_TOP_P.id]: inBody("top_p", 0.5),
  [OPEN_REASONING_EFFORT.id]: inBody("reasoning_effort", "low"),
  [OPEN_MAX_OUTPUT_TOKENS.id]: inBody("max_completion_tokens", 321),
  [OPEN_OUTPUT_TOLD_TOKENS.id]: { value: 777, shows: async (run) => (await run(true, [], { model: "told/model" })).bodies[0]?.["max_tokens"] === 777 },
  [OPEN_RETRIES.id]: { value: 1, shows: async (run) => (await run(true, Array.from({ length: 4 }, () => ({ refuses: { status: 503, says: "busy" } })), { clock: { now: () => 0, after: (_ms, work) => { setImmediate(work); return () => undefined; } } })).bodies.length === 2 },
  [OPEN_RETRY_SECONDS.id]: { value: 7, shows: async (run) => (await run(true, [{ refuses: { status: 503, says: "busy" } }], { clock: at(7_000) })).notices.some((text) => text.includes("7 s")) },
  [OPEN_WAIT_SECONDS.id]: { value: 5, shows: async (run) => {
    const answers = [{ refuses: { status: 429, says: "slow down", headers: { "retry-after": "6" } } }];
    return (await run(true, answers, { clock: at(6_000) })).bodies.length === 1 && (await run(false, answers, { clock: at(6_000) })).bodies.length === 2;
  } },
  [OPEN_CONNECT_SECONDS.id]: { value: 3, shows: async (run) => (await run(true, [])).lines[0]?.connectMs === 3_000 && (await run(false, [])).lines[0]?.connectMs !== 3_000 },
  [OPEN_LINE_CHECK_SECONDS.id]: { value: 4, shows: async (run) => (await run(true, [])).lines[0]?.checkMs === 4_000 && (await run(false, [])).lines[0]?.checkMs !== 4_000 },
  [OPEN_FIRST_SECONDS.id]: { value: 9, shows: async (run) => (await run(true, [{ silent: true }], { ...AWAY, clock: { now: () => 0, after: (ms, work) => { if (ms === 9_000 || ms === 2_000) setImmediate(work); return () => undefined; } } })).notices.some((text) => text.includes("9 s")) },
  [OPEN_SILENT_RETRIES.id]: { value: 1, shows: async (run) => (await run(true, [{ silent: true }, { silent: true }, { silent: true }], { clock: { now: () => 0, after: (_ms, work) => { setImmediate(work); return () => undefined; } } })).bodies.length === 2 },
  [OPEN_SILENCE_TOLD_SECONDS.id]: { value: 11, shows: async (run) => (await run(true, [{ silent: true }], { clock: { now: () => 0, after: (ms, work) => { if ([11_000, 600_000, 2_000].includes(ms)) setImmediate(work); return () => undefined; } } })).notices.some((text) => text.includes("sent nothing for 11 s")) },
  [OPEN_STALL_SECONDS.id]: { value: 9, shows: async (run) => (await run(true, [{ silent: true }], { clock: { now: () => 0, after: (ms, work) => { if (ms === 9_000 || ms === 2_000) setImmediate(work); return () => undefined; } } })).notices.some((text) => text.includes("9 s")) },
  [OPEN_CONTEXT_TOKENS.id]: { value: 9_000, shows: (run) => shortens(run, {}) },
  [OPEN_CLEAR_PERCENT.id]: { value: 1, shows: async (run) => {
    const more = { files: { "long.txt": `${long("b", 900)}\n`.repeat(30) }, operator: { [OPEN_KEEP_PERCENT.id]: 5 } };
    const answers = [call("Read", { file_path: "long.txt" }), call("Read", { file_path: "long.txt" }), { text: "read" }];
    return (await run(true, answers, more, TWO)).told[0] !== (await run(false, answers, more, TWO)).told[0];
  } },
  [OPEN_SHORTEN_PERCENT.id]: { value: 1, shows: (run) => shortens(run, { [OPEN_KEEP_PERCENT.id]: 5 }) },
  [OPEN_KEEP_PERCENT.id]: { value: 5, shows: (run) => shortens(run, { [OPEN_SHORTEN_PERCENT.id]: 1 }) },
  [OPEN_RESULT_CHARS.id]: { value: 300, shows: async (run) => {
    const more = { commands: () => ({ prints: long("c", 2_000) }) };
    const answers = [call("Bash", { command: "cat notes.txt" })];
    return ((await run(true, answers, more)).told[0]?.length ?? 0) < 400 && ((await run(false, answers, more)).told[0]?.length ?? 0) > 1_900;
  } },
  [OPEN_READ_LINES.id]: { value: 2, shows: async (run) => shown(run, call("Read", { file_path: "lines.txt" }), "3\tthree") },
  [OPEN_LINE_CHARS.id]: { value: 80, shows: async (run) => shown(run, call("Read", { file_path: "wide.txt" }), "end-of-the-line") },
  [OPEN_FILE_BYTES.id]: { value: 1_024, shows: async (run) => shown(run, call("Read", { file_path: "wide.txt", limit: 1 }), "end-of-the-line") },
  [OPEN_FOUND.id]: { value: 1, shows: async (run) => shown(run, call("Glob", { pattern: "*.txt" }), "notes.txt") },
  [OPEN_SEARCH_SKIPS.id]: { value: "sub", shows: async (run) => shown(run, call("Glob", { pattern: "**/*.md" }), "inner.md") },
  [OPEN_SEARCH_SERVICES.id]: { value: "exa parallel", shows: async () => (await searchedFirst("exa parallel")) && (await searchedFirst("parallel exa")) },
  [OPEN_SEARCH_SECONDS.id]: { value: 3, shows: async (run) => {
    let time = 0;
    return (await run(true, [call("Glob", { pattern: "**/*.md" })], { clock: { now: () => (time += 4_000), after: () => () => undefined } })).told[0]?.includes("3 s") === true;
  } },
  [OPEN_COMMAND_SECONDS.id]: { value: 11, shows: async (run) => (await run(true, [call("Bash", { command: "cat notes.txt" })], { commands: () => ({ prints: "", runs: true }), clock: at(11_000) })).told[0]?.includes("11 s") === true },
  [OPEN_COMMAND_MOST_SECONDS.id]: { value: 12, shows: async (run) => (await run(true, [call("Bash", { command: "cat notes.txt", timeout: 900_000 })], { commands: () => ({ prints: "", runs: true }), clock: at(12_000) })).told[0]?.includes("12 s") === true },
  [OPEN_COMMAND_LOOK_SECONDS.id]: { value: 13, shows: async (run) => {
    let looked = 0;
    const id = ({ body }: AskedOf): unknown => ({ bash_id: /bash_[0-9a-f]+/.exec(JSON.stringify(body["messages"]))?.[0] ?? "" });
    await run(true, [call("Bash", { command: "cat notes.txt", run_in_background: true }), call("BashOutput", id)], { commands: () => ({ prints: "", runs: true }), clock: { now: () => 0, after: (ms, work) => { looked = Math.max(looked, ms === 13_000 ? ms : 0); setImmediate(work); return () => undefined; } } });
    return looked === 13_000;
  } },
  [OPEN_PAGE_SECONDS.id]: { value: 14, shows: () => fetched("seconds", OPEN_PAGE_SECONDS.id, 14) },
  [OPEN_PAGE_BYTES.id]: { value: 2_048, shows: () => fetched("bytes", OPEN_PAGE_BYTES.id, 2_048) },
  [OPEN_REPAIRS.id]: { value: 0, shows: async (run) => {
    const answers = [call("Bash", "{\"command\": "), call("Bash", "{\"command\": "), { text: "sorry" }];
    return (await run(true, answers)).bodies.length === 1 && (await run(false, answers)).bodies.length === 3;
  } },
};

/** What a read or search shows at the default, and no more with the parameter set. */
async function shown(run: Parameters<Trial["shows"]>[0], answer: ScriptedAnswer, words: string): Promise<boolean> {
  const more = { files: { "lines.txt": "one\ntwo\nthree\n", "wide.txt": `${long("d", 1_500)}end-of-the-line\n`, "sub/inner.md": "inner\n" } };
  return (await run(true, [answer], more)).told[0]?.includes(words) === false && (await run(false, [answer], more)).told[0]?.includes(words) === true;
}

/** Which service a search asks first: the scratch journal's request names none, so the way there is asked itself. */
async function searchedFirst(value: string): Promise<boolean> {
  const seen: string[] = [];
  const send: Send = (url) => (seen.push(url), Promise.resolve({ status: 503, headers: {}, body: (async function* () { /* it says nothing */ })() }));
  const services = readSearchServices();
  const parameters = loopParameters({ [OPEN_SEARCH_SERVICES.id]: value });
  await searchWeb("a page", parameters.read(OPEN_SEARCH_SERVICES).split(" "), services.map(hostOf), { connectSeconds: 1, seconds: 1, checkSeconds: 1, bytes: 1 }, { services, send, ways: ONE_WAY, clock: machineClock, session: "scripted" }, new AbortController().signal, () => undefined).catch(() => undefined);
  return seen[0] === services.find(({ id }) => id === value.split(" ")[0])?.url;
}

/** What a page is fetched with. The scratch journal's grant names no address, so the tool is asked itself. */
async function fetched(limit: "bytes" | "seconds", id: string, value: number): Promise<boolean> {
  let given = 0;
  const parameters = loopParameters({ [id]: value });
  const cwd = temporaryFolder();
  const tools = new Tools({ cwd, parameters, service: parameters, commands: new Commands({ launcher: new StandInLauncher(() => ({ prints: "" })), cwd }), clock: machineClock, server: () => Promise.resolve(null), searchWeb: () => Promise.resolve(""), commandOver: () => undefined, fetchPage: (_url, limits) => {
    given = limits[limit];
    return Promise.resolve({ status: 200, type: "text/plain", bytes: Buffer.from("page"), moved: null });
  } });
  await tools.run("WebFetch", { url: "https://example.com/" }, new AbortController().signal);
  return given === value;
}

async function applied(parameter: Parameter, base: LoopWorldOptions): Promise<boolean> {
  const trial = Object.hasOwn(TRIALS, parameter.id) ? TRIALS[parameter.id] : undefined;
  if (trial === undefined) return false;
  return trial.shows((set, answers, more = {}, inputs, capabilities) => ran({ ...base, ...more, operator: { ...base.operator, ...more.operator, ...(set ? { [parameter.id]: trial.value } : {}) } }, answers, inputs, capabilities));
}

export function loopSubject(options: LoopWorldOptions): ConformanceSubject {
  const unused = (): Promise<never> => Promise.reject(new Error("unused"));
  // The engine the report names: each world's sessions run on one built the same way.
  const engine = new LoopEngine({
    kernel: { admit: unused, preToolUse: unused, withdraw: () => undefined, postToolUse: unused, commandEnded: unused, stopping: () => undefined, callsGone: () => undefined, addGrants: () => ({ ok: false, failures: ["unused"] }) },
    journal: { observeEntries: () => () => undefined },
    parameters: loopParameters(),
    providers: () => SCRIPTED_PROVIDERS,
    key: () => "scripted-stand-in",
    launcher: new StandInLauncher(() => ({ prints: "" })),
    conversations: null,
  });
  return { engine, world: (setup) => LoopWorld.open(setup, options), applies: (parameter) => applied(parameter, options) };
}
