import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import process from "node:process";
import { z } from "zod";
import type { EffectiveParameters } from "../../config/src/index.js";
import { givenAs } from "../../documents/src/index.js";
import { type TrajectoryEntry, parseAtBoundary, HostAddress } from "../../contracts/src/index.js";
import { AGENT_RESERVED_VARIABLES, type AgentLauncher, Door, ENGINE_CONTRACT_VERSION, type Engine, HELD_ANSWERS, type EngineDescription, EngineError, type EngineEvent, type EngineOutcome, type EngineSession, type EngineSessionSpec, type EngineState, type EngineUsage, type TurnError, type GivenFile, type PageReader, type ReaderDone, destinationOf, readerServer, turnFailure } from "../../engine/src/index.js";
import { ASKER_GONE, CLAUDE_CODE_TOOLS, type EngineBox, type EngineBoxes, type HookDecision, type HostedConversation, type HostedJudge, hookEngineEvents, sameCall, settledInput } from "../../mediated/src/index.js";
import { RELAY, heldWrite, ownFolder, platform, realPlace } from "../../platform/src/index.js";
import { CLAUDE_SDK_API_KEY_ALLOWED, CLAUDE_SDK_EFFORT, CLAUDE_SDK_HOSTS, CLAUDE_SDK_MAX_TURNS, CLAUDE_SDK_MODEL, CLAUDE_SDK_PARAMETERS, CLAUDE_SDK_THINKING } from "./parameters.js";
import type { ClaudeSdk, PreToolUseOutput, SdkEffort, SdkHookCallback, SdkInputBlock, SdkMessage, SdkOptions, SdkPermission, SdkSpawnOptions, SdkSpawnedProcess, SdkUsage, SdkUserMessage } from "./sdk.js";

/**
 * Engine `claude-sdk` (spec/architecture.md §4.2; Phase 0 Increment 0.4, Spike A; D-495): Claude, through the Claude
 * Agent SDK, signed in with the operator's own plan. The SDK runs the agent loop and Claude Code's own tools (North Star
 * P8: rent the commodity); JUNO's kernel judges every tool call before it runs.
 *
 * `interceptToolCall`: the SDK's own pre-tool-use interception. The engine registers one `PreToolUse` hook for every
 * tool (`onFailure: "block"`, so a hook that fails blocks the call), and hands each call to the kernel's judgement of
 * Claude Code's calls: mode C's (`MediatedSessions.preToolUse`, spec §4.3), the one that already governs Claude Code
 * through its hooks, hosted in JUNO's process instead of over a socket. The engine obeys: a deny is answered `deny`; a
 * park is answered `deny` and the conversation is stopped, parked, until the operator resumes it; an allow lets the call
 * run as JUNO judged it (`updatedInput` for a Bash command, D-152). As a second lock, `canUseTool` allows only a call
 * the kernel allowed. Results go back to the kernel by `PostToolUse`.
 *
 * Built-in tools: the SDK is given exactly the tools the kernel's table judges that are Claude Code's own
 * (`CLAUDE_CODE_TOOLS`: Read, Glob, Grep, Write, Edit, TodoWrite, WebFetch, WebSearch, Bash; Phase 1 Increment 1.4,
 * D-530) as its base set; every other built-in tool is off (D-495 lists them). No settings file, MCP
 * server, plugin or skill of the user's or the project's is loaded (`settingSources: []`, `strictMcpConfig`).
 */
export const CLAUDE_SDK_ENGINE_VERSION = "0.1.0";

/** The one provider a session names: Claude, on the operator's plan. The model is `engine.claude_sdk.model`. */
export const CLAUDE_SDK_PROVIDER = "claude";

/**
 * Built-in tools of Claude Code that are off in this engine, by name (D-495). The base set (`tools`) already leaves
 * them out; they are listed in `disallowedTools` too, so a tool Claude Code would add on its own is still off. Grep,
 * TodoWrite and WebSearch left this list when the kernel's table took them (D-530).
 */
export const CLAUDE_SDK_DISABLED_TOOLS = Object.freeze([
  "Agent",
  "Task",
  "TaskOutput",
  "TaskStop",
  "KillShell",
  "BashOutput",
  "MultiEdit",
  "NotebookEdit",
  "NotebookRead",
  "Skill",
  "SlashCommand",
  "ExitPlanMode",
  "EnterPlanMode",
  "AskUserQuestion",
  "ListMcpResources",
  "ReadMcpResource",
  "ToolSearch",
  "LSP",
]);

/** The engine's words to the model, as data (North Star §4 rule 6; architecture §5.5). */
export const CLAUDE_SDK_PROMPTS_FILE = new URL("../prompts/claude-sdk.json", import.meta.url);
const Prompts = z.strictObject({ who: z.string().min(1), system_append: z.string().min(1), own_shell: z.string().min(1), secret_file: z.string().min(1), secret_search: z.string().min(1), secret_search_clear: z.string().min(1), secret_search_more: z.string().min(1), secret_search_none: z.string().min(1), resume: z.string().min(1), resume_allowed: z.string().min(1), resume_declined: z.string().min(1), that_call: z.string().min(1), earlier: z.string().min(1), earlier_gone_notice: z.string().min(1) });
const PROMPTS = parseAtBoundary(`engine claude-sdk's prompts ${fileURLToPath(CLAUDE_SDK_PROMPTS_FILE)}`, Prompts, JSON.parse(readFileSync(CLAUDE_SDK_PROMPTS_FILE, "utf8")));

/**
 * The environment variables that carry a paid Anthropic API key. The service never passes one (R2); the agent account's
 * own environment keeps one only when `engine.claude_sdk.api_key_allowed` (D-511).
 */
export const API_KEY_VARIABLES = Object.freeze(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]);

/**
 * The kernel, as this engine reaches it: mode C's judgement of Claude Code's calls (`MediatedSessions` satisfies it).
 * A session is admitted with the operator's mode C request; each call and result is the hook input Claude Code sends.
 */
export interface ClaudeSdkKernel {
  admit(request: unknown): Promise<{ readonly admitted: true; readonly task_id: string } | { readonly admitted: false; readonly failures: readonly string[] }>;
  preToolUse(input: unknown, options?: { readonly asker?: AbortSignal }): Promise<HookDecision>;
  /** A call that was allowed, and whose asker had stopped waiting: it never ran (D-700). */
  withdraw(input: unknown): void;
  postToolUse(input: unknown): Promise<{ readonly recorded: boolean }>;
  /** Claude Code's conversation runs for this session until it is ended: the guest hook, where installed, is answered by `judge` (D-659). */
  host(sessionId: string, conversation: string, judge: HostedJudge): HostedConversation;
  /** The session is being stopped: its calls keep their locks whatever is reported of them, until `callsGone` (D-669). */
  stopping(sessionId: string): void;
  /** The session is over and nothing its calls started is alive: their locks are released (D-669). */
  callsGone(sessionId: string): void;
  addGrants(sessionId: string, grantIds: readonly string[]): { readonly ok: true; readonly added: readonly string[] } | { readonly ok: false; readonly failures: readonly string[] };
}

export type ClaudeSdkEngineOptions = {
  /** The SDK (`loadClaudeSdk`), or the scripted fake transport in CI (D-002). */
  readonly sdk: ClaudeSdk;
  readonly kernel: ClaudeSdkKernel;
  /** The kernel's journal (the session layer): the engine reads its sessions' events, and parks, from it as they are written. */
  readonly journal: { observeEntries(observer: (entry: TrajectoryEntry, payload: Uint8Array) => void): () => void };
  /** The effective parameters of the service hosting the engine (its registry holds `CLAUDE_SDK_PARAMETERS`). */
  readonly parameters: EffectiveParameters;
  /**
   * The agent account's launcher (R2, D-511): Claude Code, and every command it runs, starts as the agent account, never
   * as the service's. Nothing of the service's environment reaches it: Claude Code starts from the agent account's own
   * environment and home (where the operator signed Claude Code in), plus the SDK's own variables.
   */
  readonly launcher: AgentLauncher;
  /** The absolute path of the Claude Code executable the SDK starts: one the launcher's configuration lists. */
  readonly program: string;
  /**
   * Where the launcher holds each program in a box (level Strong; 3A.5): how one is made, and JUNO's folder for Claude
   * Code, with the sign-in and a home for each project in it. `scratch`: the projects are made for a moment, and their
   * homes go with their sessions.
   */
  readonly box?: { readonly made: EngineBoxes; readonly home: string; readonly scratch?: boolean };
  /** JUNO's page reader (D-798): offered to the model where it runs on this computer. */
  readonly reader?: PageReader;
};

/** What Claude Code calls the tool that runs commands on this system, for what the kernel's table calls `Bash` (D-706). */
export const COMMAND_TOOL = platform().programs.commandShell?.name ?? "Bash";
/** A tool of Claude Code's by the name the kernel's table has for it. */
const tableName = (tool: unknown): unknown => (tool === COMMAND_TOOL ? "Bash" : tool);
const inTable = (input: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => ({ ...input, tool_name: tableName(input["tool_name"]) });

/** The name of JUNO's tool server at JUNO's address of a box. */
const TOOLS_SERVICE = "tools";
/** The page reader's tool server (D-798), by the name Claude Code knows it and its tool. */
const READER_SERVICE = "juno_reader";
const readerCall = (reader: PageReader): string => `mcp__${READER_SERVICE}__${reader.tool.name}`;
/** The variable that holds JUNO's address in the box: the SDK tells Claude Code of its tool servers over its input, where no address is put in. */
const DOOR_VARIABLE = "JUNO_DOOR";
/** One Claude Code at work in a box: JUNO's one address of it, and what the box may use. */
type Boxed = { readonly door: Door; readonly made: EngineBox; readonly signIn: string };

/** How many clear places a refused search names to the model. */
const NAMED = 40;

/**
 * Why a call of Claude Code's own file tools must not run where nothing holds them (level Basic; D-760): it would open one
 * of `refused`, the project's files no AI may have, which a sandbox keeps from it everywhere else. Null: it may run. The
 * kernel judged the name the call gives; what lies below a searched folder, and what is a secret by its content, is here.
 */
export function openedUnheld(tool: unknown, input: Readonly<Record<string, unknown>>, cwd: string, refused: readonly string[]): string | null {
  const given = ["file_path", "path"].map((field) => input[field]).find((path) => typeof path === "string") ?? (tool === "Grep" ? cwd : null);
  if (given === null) return null;
  const { within } = platform().files;
  const asked = resolve(cwd, given);
  const real = realPlace(asked);
  if (refused.some((path) => within(real, realPlace(path)) !== null)) return PROMPTS.secret_file.replace("{path}", () => asked);
  const below = (folder: string): boolean => refused.some((path) => within(realPlace(path), folder) !== null);
  if (tool !== "Grep" || !below(real)) return null;
  const clear = readdirSync(real).filter((name) => !below(realPlace(join(real, name))));
  const words = clear.length === 0 ? PROMPTS.secret_search_none : (clear.length > NAMED ? PROMPTS.secret_search_more : PROMPTS.secret_search_clear).replace("{names}", () => clear.slice(0, NAMED).join(", "));
  return PROMPTS.secret_search.replace("{path}", () => asked).replace("{clear}", () => words);
}

/** The host a WebFetch asks; null when its address cannot be read, or is not TLS (then nothing is opened for it). */
function hostOf(url: unknown): string | null {
  const read = typeof url === "string" ? URL.parse(url) : null;
  // Claude Code asks over TLS even where the address says `http:`.
  return read !== null && (read.protocol === "https:" || read.protocol === "http:") ? read.hostname : null;
}

/** A session's settings: the workspace Claude Code works in, and the operator's mode C request less its id (the session's). */
const Settings = z.strictObject({ cwd: HostAddress, session: z.record(z.string(), z.unknown()) });
/** What `resume` takes: the grants the operator brings in (each signed, checked as admission checks them). */
const Resume = z.strictObject({ grants: z.array(z.string().min(1)).optional(), answered: z.strictObject({ answer: z.enum(HELD_ANSWERS), call: z.string().nullable() }).optional() });

export class ClaudeSdkEngine implements Engine {
  readonly #options: ClaudeSdkEngineOptions;
  /** Resolves once no Claude Code of an earlier run writes in a conversation's record any more (D-766). */
  readonly #left = new Map<string, Promise<unknown>>();

  constructor(options: ClaudeSdkEngineOptions) {
    this.#options = options;
  }

  describe(): EngineDescription {
    return {
      name: "claude-sdk",
      version: CLAUDE_SDK_ENGINE_VERSION,
      contract: ENGINE_CONTRACT_VERSION,
      models: [CLAUDE_SDK_PROVIDER],
      interceptToolCall: "the Claude Agent SDK's PreToolUse hook hands every tool call to JUNO's kernel (mode C's judgement of Claude Code's calls) before it runs, and canUseTool allows only a call the kernel allowed",
      parameters: CLAUDE_SDK_PARAMETERS,
      instructions: true,
      tools: true,
      conversations: true,
      files: true,
      sees: { [CLAUDE_SDK_PROVIDER]: true },
      takes_pdf: [CLAUDE_SDK_PROVIDER],
    };
  }

  /**
   * Contract 1.10 (D-795): what Claude Code keeps of a deleted conversation goes: its record, its subagents', its copies
   * of files and its notes, in the home of every project. Claude Code names each by the conversation's id.
   */
  forget(names: readonly string[]): Promise<void> {
    return Promise.resolve().then(() => {
      const home = this.#options.box?.home;
      if (home === undefined) throw new EngineError("Claude Code keeps its own record in the account it runs as, which JUNO cannot open here");
      forgetInClaude(join(home, "projects"), names.filter((name) => CONVERSATION_ID.test(name)));
    });
  }

  start(session: EngineSessionSpec): Promise<EngineSession> {
    if (session.model !== CLAUDE_SDK_PROVIDER) return Promise.reject(new EngineError(`engine claude-sdk has no model ${session.model}; it runs ${CLAUDE_SDK_PROVIDER}, and the Claude model is the parameter ${CLAUDE_SDK_MODEL.id}`));
    const settings = Settings.safeParse(session.settings);
    if (!settings.success) return Promise.reject(new EngineError(`engine claude-sdk takes the settings { cwd, session }: ${settings.error.message}`));
    // Contract 1.2 (D-541): the session's own effective parameters, when the service gives them.
    return Promise.resolve(new ClaudeSdkSession({ ...this.#options, parameters: session.parameters ?? this.#options.parameters }, session, settings.data, this.#left));
  }
}

/** A conversation's id as Claude Code takes one: nothing shorter or looser is matched against file names. */
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Removes, under `folder`, whatever is named by one of these conversations, and their lines of Claude Code's history. The
 * folder is written by a model's program: no link in it is ever followed.
 */
function forgetInClaude(folder: string, ids: readonly string[]): void {
  if (ids.length === 0) return;
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (error: unknown) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const path = join(folder, entry.name);
    if (ids.some((id) => entry.name.includes(id))) rmSync(path, { recursive: true, force: true });
    else if (entry.isDirectory()) forgetInClaude(path, ids);
    else if (entry.isFile() && entry.name === "history.jsonl") {
      const lines = readFileSync(path, "utf8").split("\n");
      const kept = lines.filter((line) => !ids.some((id) => line.includes(id)));
      if (kept.length === lines.length) continue;
      rmSync(path, { force: true });
      writeFileSync(path, kept.join("\n"), { mode: 0o600, flag: "wx" });
    }
  }
}

/**
 * The one folder every project's Claude Code shares: the sign-in, and nothing else that any of them reads (B-691). A
 * project's box has a home of its own for all the rest, so nothing one project writes there reaches another.
 */
export const signInFolder = (folder: string): string => realpathSync.native(ownFolder(folder, "sign-in"));

/** The home of the project at `cwd` in JUNO's folder for Claude Code: the same one each time, and no other project's. */
export function projectHome(folder: string, cwd: string): string {
  const name = createHash("sha256").update(realpathSync.native(cwd)).digest("hex").slice(0, 16);
  return ownFolder(ownFolder(folder, "projects"), name);
}

/** Claude Code's own folders in its box: its settings and its conversations; what it writes for a while. */
export const claudeFolders = (home: string): readonly [string, string] => [join(home, ".claude"), join(home, "tmp")];

/**
 * What Claude Code is told in a box, beside what it is told everywhere: its folders, where its sign-in is, JUNO's address as its web proxy, no
 * updates of itself and nothing sent that its work does not need. Where the system's shell is PowerShell, that tool is on, and none is started before
 * it is needed: Claude Code leaves such a one behind when it ends. It hands a command over as it is: its own way
 * around that begins with a command of PowerShell's that JUNO's container does not let it find (D-760).
 */
export function claudeInBox(home: string, signIn: string): Readonly<Record<string, string>> {
  const [settings, temporary] = claudeFolders(home);
  return {
    ...{ CLAUDE_CONFIG_DIR: settings, CLAUDE_SECURESTORAGE_CONFIG_DIR: signIn, CLAUDE_CODE_TMPDIR: temporary },
    ...{ [DOOR_VARIABLE]: "JUNO_ADDRESS", HTTPS_PROXY: "JUNO_ADDRESS", HTTP_PROXY: "JUNO_ADDRESS", NO_PROXY: "localhost,127.0.0.1,::1" },
    ...{ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" },
    ...(platform().programs.commandShell === null ? {} : { CLAUDE_CODE_USE_POWERSHELL_TOOL: "1", CLAUDE_CODE_DISABLE_SHELL_HEAD_START: "1", CLAUDE_CODE_DISABLE_WINDOWS_SHELL_LAUNCHER: "1" }),
  };
}

/** THE SDK option of `engine.claude_sdk.thinking` (D-543): none at `default`. */
function thinkingOf(value: string): Pick<SdkOptions, "thinking"> {
  return value === "adaptive" ? { thinking: { type: "adaptive" } } : value === "disabled" ? { thinking: { type: "disabled" } } : {};
}

const deny = (reason: string): PreToolUseOutput => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });

/** The words of a call's result: Claude Code marks its own refusals as a tool-use error. */
function saidIn(content: unknown): string {
  const blocks = typeof content === "string" ? [content] : Array.isArray(content) ? (content as unknown[]).map((block) => (typeof block === "object" && block !== null && "text" in block && typeof block.text === "string" ? block.text : "")) : [];
  return blocks.join(" ").replace(/<\/?tool_use_error>/g, "").trim() || "no reason given";
}

/** `asker` is gone once `waiting` is. */
function endsWith(waiting: AbortSignal | undefined, asker: AbortController): void {
  if (waiting?.aborted === true) asker.abort();
  else waiting?.addEventListener("abort", () => asker.abort(), { once: true });
}

/** What the pinned Claude Code answers for a conversation it has no record of; the real program is asked in claude-code.real.ts. */
const NO_RECORD = "No conversation found with session ID";

/** How one conversation with the SDK ended. `gone`: it has no record of the one it was to go on with, and asked its model nothing. */
type Ran = { readonly result: { readonly subtype: string; readonly failed: TurnError | null } | null; readonly failure: string | null; readonly gone: boolean };

class ClaudeSdkSession implements EngineSession {
  readonly id: string;
  readonly #options: ClaudeSdkEngineOptions;
  readonly #settings: z.output<typeof Settings>;
  readonly #record: string;
  readonly #events: EngineEvent[] = [];
  readonly #listeners = new Set<() => void>();
  #state: EngineState = "ready";
  #admitted = false;
  /** The SDK's conversation (a UUID), once started; a later input, a resume or a later run goes on with it (D-766). */
  #conversation: string | null;
  /** Whether that conversation's name was reported: once, when Claude Code says it is in it. */
  #told = false;
  readonly #earlier: () => string;
  readonly #file: (id: string) => GivenFile | null;
  readonly #earlierFiles: () => readonly string[];
  readonly #left: Map<string, Promise<unknown>>;
  /** While a conversation runs: what the guest hook is answered by (D-659). */
  #hosted: HostedConversation | null = null;
  /** The one judgement of each call of the running conversation, by its id: the guest hook and the engine's own both use it (D-659). */
  readonly #judgements = new Map<string, { readonly tool: unknown; readonly input: unknown; readonly output: Promise<PreToolUseOutput | Record<string, never>>; /** Aborted when Claude Code no longer waits for it (D-700). */ readonly asker: AbortController }>();
  #abort: AbortController | null = null;
  /** The box of the running Claude Code; null: the launcher makes none. The hosts it opened for calls that still run. */
  #box: Boxed | null = null;
  readonly #hosts = new Map<string, () => void>();
  /** The home of a project that is there for a moment, for all of this session's runs. */
  #scratch: EngineBox | null = null;
  /** Resolves once nothing of any Claude Code this session started is alive (D-669). */
  #gone: Promise<unknown> = Promise.resolve();
  #stopping = false;
  /** Why the kernel parked the session, from its journal, while it waits for the operator. */
  #parked: string | null = null;
  /** The tool uses the kernel allowed: the only ones `canUseTool` allows. */
  readonly #allowed = new Set<string>();
  /** The calls the kernel allowed whose end it has not been told, each as it was judged. */
  readonly #open = new Map<string, Readonly<Record<string, unknown>>>();
  /** The model's calls by id, with each one's tool, and those a decision, a block or a result already accounts for (D-664). */
  readonly #asked = new Map<string, string>();
  readonly #accounted = new Set<string>();
  /** The kernel's journal said no to the call being judged. */
  #kernelDenied = false;
  /** Hooks are answered one at a time, in the order they arrive, so the kernel judges and journals calls in order. */
  #queue: Promise<unknown> = Promise.resolve();
  /** Each model turn's usage, by message id, and the turn whose usage is not yet reported. */
  readonly #turns: { tokens_in: number; tokens_out: number; tokens_cached: number }[] = [];
  #turn: { readonly id: string; usage: SdkUsage } | null = null;
  #seenTurns = new Set<string>();
  #currency = 0;
  /** Why this input's turn failed, as Claude Code said it; and whether the last turn held words or a call. */
  #turnError: TurnError | null = null;
  #answered = false;
  #unobserve: (() => void) | null = null;

  /** Contract 1.3: JUNO's standing instructions, read as each conversation starts or goes on. */
  readonly #instructions: () => string;

  readonly #tools: EngineSessionSpec["tools"];

  constructor(options: ClaudeSdkEngineOptions, spec: EngineSessionSpec, settings: z.output<typeof Settings>, left: Map<string, Promise<unknown>>) {
    const { id } = spec;
    this.#tools = spec.tools;
    this.id = id;
    this.#instructions = spec.instructions ?? (() => "");
    this.#conversation = spec.kept ?? null;
    this.#earlier = spec.earlier ?? (() => "");
    this.#file = spec.file ?? (() => null);
    this.#earlierFiles = spec.earlierFiles ?? (() => []);
    this.#left = left;
    this.#options = options;
    this.#settings = settings;
    this.#record = `session-${id}`;
  }

  async send(input: string, files: readonly string[] = []): Promise<EngineOutcome> {
    if (this.#state === "stopped" || this.#state === "refused" || this.#state === "failed") return this.#outcome(this.#state, "the session has ended");
    if (this.#state === "running" || this.#state === "parked") throw new EngineError(`session ${this.id} is ${this.#state}; ${this.#state === "parked" ? "resume it first" : "wait for its outcome"}`);
    if (!this.#admitted) {
      const admission = await this.#options.kernel.admit({ ...this.#settings.session, session_id: this.id });
      if (!admission.admitted) {
        this.#state = "refused";
        return this.#outcome("refused", admission.failures.join("; "));
      }
      this.#admitted = true;
    }
    // The session's events, and its parks, are read from its journal record as it is written (as engine native's, D-493).
    this.#unobserve ??= this.#options.journal.observeEntries((entry, bytes) => {
      if (entry.task_id === this.#record) this.#observe(entry, bytes);
    });
    return this.#run(input, files);
  }

  events(): readonly EngineEvent[] {
    return [...this.#events];
  }

  /** Contract 1.1 (D-533): `listener` is called after each event, as it is reported. */
  observe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Reports events: kept for `events()`, then told to every listener (a listener's failure is its own). */
  #report(...events: EngineEvent[]): void {
    this.#events.push(...events);
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch {
        // The listener's own.
      }
    }
  }

  stop(): Promise<EngineOutcome> {
    this.#stopping = true;
    this.#options.kernel.stopping(this.id);
    this.#abort?.abort();
    // A session not in a conversation now (not started, parked, ended) is stopped at once; a running one at its next
    // safe point, and no call starts after this returns: every hook from now on is denied.
    if (this.#state !== "running" && this.#state !== "stopped") this.#finish("stopped", "the operator stopped the session");
    return Promise.resolve(this.#outcome("stopped", "the operator stopped the session"));
  }

  async resume(state: Readonly<Record<string, unknown>>): Promise<EngineOutcome> {
    if (this.#state !== "parked") throw new EngineError(`session ${this.id} is ${this.#state}; only a parked session resumes`);
    const parsed = Resume.safeParse(state);
    if (!parsed.success) throw new EngineError(`engine claude-sdk resumes with { grants?, answered? }: ${parsed.error.message}`);
    if (parsed.data.grants !== undefined && parsed.data.grants.length > 0) {
      const added = this.#options.kernel.addGrants(this.id, parsed.data.grants);
      if (!added.ok) throw new EngineError(`the kernel refused the grants: ${added.failures.join("; ")}`);
    }
    // The program may have been interrupted before it told the model why its call did not run: the resume says it (D-700).
    const { answered } = parsed.data;
    const prompt = answered === undefined ? PROMPTS.resume.replace("{reason}", () => this.#parked ?? "parked") : PROMPTS[`resume_${answered.answer}`].replace("{call}", () => (answered.call === null ? PROMPTS.that_call : JSON.stringify(answered.call)));
    this.#parked = null;
    return this.#run(prompt);
  }

  usage(): EngineUsage {
    const tokens = this.#turns.reduce((sum, turn) => sum + turn.tokens_in + turn.tokens_out + turn.tokens_cached, 0);
    return { tokens, currency: this.#currency, turns: this.#turns.length };
  }

  /** One input's work, until it ends, parks or stops. */
  async #run(prompt: string, files: readonly string[] = []): Promise<EngineOutcome> {
    const abort = new AbortController();
    this.#abort = abort;
    this.#state = "running";
    // An earlier run's Claude Code may still be ending: two of them never write in one record.
    if (this.#conversation !== null) await Promise.race([this.#left.get(this.#conversation), new Promise((resolve) => abort.signal.addEventListener("abort", resolve, { once: true }))]);
    let ran = this.#conversation === null ? await this.#anew(prompt, files, abort) : await this.#converse(prompt, files, abort);
    // Its own record is not there: nothing was asked of the model yet, so it is asked again, with JUNO's record.
    if (ran.gone && !abort.signal.aborted) ran = await this.#anew(prompt, files, abort);
    return this.#settled(ran, abort);
  }

  /** A conversation Claude Code has no record of: the words JUNO has of it are given first, and he is told (D-766). */
  #anew(prompt: string, files: readonly string[], abort: AbortController): Promise<Ran> {
    this.#conversation = null;
    this.#told = false;
    const record = this.#earlier();
    if (record === "") return this.#converse(prompt, files, abort);
    this.#report({ type: "notice", text: PROMPTS.earlier_gone_notice });
    const given = { record, input: prompt };
    // With JUNO's record of the conversation go the files said in it.
    return this.#converse(PROMPTS.earlier.replace(/\{(record|input)\}/g, (_, name: "record" | "input") => given[name]), [...new Set([...(this.#earlierFiles()), ...files])], abort);
  }

  /** What is sent: the words, or, with files, one message of blocks that stays open until the turn is over (D-783). */
  #prompt(words: string, files: readonly string[], over: AbortSignal): string | AsyncIterable<SdkUserMessage> {
    if (files.length === 0) return words;
    const each = files.map((id) => {
      const file = this.#file(id);
      return givenAs(file?.name ?? id, file, { place: destinationOf("claude-sdk", CLAUDE_SDK_PROVIDER), sees: true, pdf: true });
    });
    const content: SdkInputBlock[] = [
      ...each.flatMap(({ media }): SdkInputBlock[] => {
        if (media === null) return [];
        const source = { type: "base64" as const, media_type: media.media, data: media.data };
        return [media.kind === "pdf" ? { type: "document", title: media.name, source } : { type: "image", source }];
      }),
      { type: "text", text: [words, ...each.map((file) => file.words)].filter((text) => text !== "").join("\n\n") },
    ];
    return (async function* () {
      yield { type: "user" as const, parent_tool_use_id: null, message: { role: "user" as const, content } };
      if (!over.aborted) await new Promise((resolve) => over.addEventListener("abort", resolve, { once: true }));
    })();
  }

  /** One conversation with the SDK. */
  async #converse(prompt: string, files: readonly string[], abort: AbortController): Promise<Ran> {
    this.#allowed.clear();
    this.#open.clear();
    const resumed = this.#conversation;
    this.#conversation ??= randomUUID();
    this.#judgements.clear();
    const hosted = this.#options.kernel.host(this.id, this.#conversation, async (input, asker) => {
      const answer = (await this.#judge(input, asker)).hookSpecificOutput;
      if (answer?.permissionDecision === "deny") return { decision: "deny", reason: answer.permissionDecisionReason ?? "JUNO blocks this call" };
      return answer?.updatedInput === undefined ? { decision: "none" } : { decision: "allow", updatedInput: answer.updatedInput };
    });
    this.#hosted = hosted;
    this.#turnError = null;
    this.#answered = false;
    let result: Ran["result"] = null;
    let gone = false;
    let failure: string | null = null;
    // What is sent in stays open until the turn is over: the hooks are answered over the same line.
    const over = new AbortController();
    try {
      this.#box = await this.#boxed();
      // A stopped or parked Claude Code asks its model nothing more, however long it takes to end.
      const { door } = this.#box ?? {};
      if (abort.signal.aborted) door?.close();
      else abort.signal.addEventListener("abort", () => door?.close(), { once: true });
      const conversation = this.#options.sdk.query({ prompt: this.#prompt(prompt, files, over.signal), options: this.#sdkOptions(abort, resumed) });
      for await (const message of conversation) {
        this.#read(message);
        if (message.type === "result" && "errors" in message && message.errors?.some((error) => error.includes(NO_RECORD)) === true) gone = true;
        if (message.type === "result") over.abort();
        if (message.type === "result" && "subtype" in message) result = { subtype: message.subtype, failed: message.subtype === "success" && message.is_error ? { code: message.api_error_status ?? null, said: message.result ?? "" } : null };
      }
    } catch (error: unknown) {
      if (!abort.signal.aborted) failure = error instanceof Error ? error.message : String(error);
    } finally {
      over.abort();
      this.#hosted = null;
      hosted.end();
      this.#box?.door.close();
      this.#box = null;
      this.#hosts.clear();
      // The kernel has been told the end of every call before the turn is over.
      await this.#queue;
    }
    return { result, failure, gone: gone && resumed !== null };
  }

  #settled({ result, failure }: Ran, abort: AbortController): EngineOutcome {
    this.#flushTurn();
    if (this.#abort === abort) this.#abort = null;
    if (this.#stopping) return this.#finish("stopped", "the operator stopped the session");
    if (this.#parked !== null) {
      this.#state = "parked";
      return this.#outcome("parked", this.#parked);
    }
    // The model's turn failed, and Claude Code said why (D-663): the conversation is whole, and takes the next input.
    const failed = this.#turnError ?? result?.failed ?? null;
    if (failed !== null) return this.#turnFailed(failed);
    if (failure !== null) return this.#finish("failed", failure);
    if (result === null) return this.#finish("failed", "the conversation ended without a result");
    if (result.subtype === "success") return this.#answered ? this.#finish("ended", null) : this.#turnFailed(null);
    // The model reached `engine.claude_sdk.max_turns`: the input's work ends there, by the operator's limit.
    if (result.subtype === "error_max_turns") return this.#finish("ended", "max_turns");
    return this.#finish("failed", result.subtype);
  }

  /** This turn failed (`error` null: the model answered with nothing); the session takes the next input (contract 1.5). */
  #turnFailed(error: TurnError | null): EngineOutcome {
    const reason = turnFailure(`Claude (${this.#options.parameters.read(CLAUDE_SDK_MODEL)})`, error);
    this.#state = "ended";
    this.#report({ type: "done", state: "failed", reason });
    return { session: this.id, state: "failed", reason, goes_on: true };
  }

  /** The box of one Claude Code (level Strong; 3A.5): it reaches Anthropic, JUNO's tools, and a page while an allowed WebFetch asks for it. */
  async #boxed(): Promise<Boxed | null> {
    const { launcher, box, parameters } = this.#options;
    if (!launcher.boxed) return null;
    if (box === undefined) throw new EngineError("engine claude-sdk is told to hold Claude Code in a sandbox and not how one is made");
    const connect = this.#tools?.connect;
    const reader = this.#reader();
    const services = { ...(connect === undefined ? {} : { [TOOLS_SERVICE]: connect }), ...(reader === null ? {} : { [READER_SERVICE]: readerServer(reader.tool, (input) => this.#readPages(reader, input)) }) };
    const door = new Door({ hosts: parameters.read(CLAUDE_SDK_HOSTS).split(" "), services });
    const { cwd } = this.#settings;
    if (box.scratch === true) this.#scratch ??= await box.made(cwd);
    const made = await box.made(cwd, this.#scratch?.home ?? projectHome(box.home, cwd));
    for (const folder of claudeFolders(made.home)) ownFolder(made.home, basename(folder));
    return { door, made, signIn: signInFolder(box.home) };
  }

  #sdkOptions(abort: AbortController, resumed: string | null): SdkOptions {
    const { parameters } = this.#options;
    const keyAllowed = parameters.read(CLAUDE_SDK_API_KEY_ALLOWED);
    const block = (hook: SdkHookCallback) => [{ hooks: [hook], onFailure: "block" as const }];
    return {
      abortController: abort,
      cwd: this.#settings.cwd,
      model: parameters.read(CLAUDE_SDK_MODEL),
      effort: parameters.read(CLAUDE_SDK_EFFORT) as SdkEffort,
      maxTurns: parameters.read(CLAUDE_SDK_MAX_TURNS),
      ...thinkingOf(parameters.read(CLAUDE_SDK_THINKING)),
      ...(resumed === null ? { sessionId: this.#conversation ?? "" } : { resume: resumed }),
      tools: CLAUDE_CODE_TOOLS.map((tool) => (tool === "Bash" ? COMMAND_TOOL : tool)),
      disallowedTools: [...CLAUDE_SDK_DISABLED_TOOLS],
      settingSources: [],
      strictMcpConfig: true,
      // Contract 1.4: JUNO's own tool server alone. Claude Code gets it on its command line, so it names no key. It waits
      // for it at its start (`alwaysLoad`): else a model asked before the tools are there is not told of them.
      mcpServers: {
        ...(this.#tools === undefined ? {} : { [this.#tools.name]: { type: "stdio", alwaysLoad: true, ...(this.#box === null ? { command: this.#tools.command, args: [...this.#tools.args] } : { command: process.execPath, args: [RELAY, DOOR_VARIABLE, TOOLS_SERVICE] }) } }),
        // The page reader is reached over the box's one line, so only Claude Code in a box is offered it.
        ...(this.#box === null || this.#reader() === null ? {} : { [READER_SERVICE]: { type: "stdio", alwaysLoad: true, command: process.execPath, args: [RELAY, DOOR_VARIABLE, READER_SERVICE] } }),
      },
      includePartialMessages: true,
      permissionMode: "default",
      canUseTool: (_tool, _input, options) => Promise.resolve(this.#permission(options.toolUseID)),
      hooks: {
        PreToolUse: block((input, _id, { signal }) => this.#judge(input, signal)),
        PostToolUse: block((input) => this.#serial(() => this.#result(input))),
        PostToolUseFailure: block((input) => this.#serial(() => this.#result(input))),
      },
      // `snapshot: false` (D-660): by default Claude Code records the first instructions of a conversation and sends that
      // record for ever, so a skill, an agent, a plugin or a document that came later never reached the model.
      systemPrompt: { type: "preset", preset: "claude_code", snapshot: false, append: [PROMPTS.who.replace("{model}", () => parameters.read(CLAUDE_SDK_MODEL)), PROMPTS.system_append, platform().programs.commandShell === null ? "" : PROMPTS.own_shell, this.#instructions()].filter((text) => text !== "").join("\n\n") },
      // Claude Code's own memory across sessions is off, by its setting and by its variable (D-661): JUNO's is Phase 4.
      settings: { autoMemoryEnabled: false },
      // Nothing of the service's environment: the SDK adds only its own variables (D-511), and JUNO these two: no memory,
      // and no file put into a message by its name alone, which would be a read JUNO never judged (D-139).
      env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1" },
      pathToClaudeCodeExecutable: this.#options.program,
      spawnClaudeCodeProcess: (spawn) => this.#spawn(spawn, keyAllowed),
    };
  }

  /** JUNO's page reader, where it runs on this computer and this session may read the web. */
  #reader(): PageReader | null {
    const { reader } = this.#options;
    const tools = this.#settings.session["tools"];
    return reader === undefined || reader.unavailable !== null || (Array.isArray(tools) && !tools.includes("WebFetch")) ? null : reader;
  }

  /** One call of the page reader (D-798): every address and file of it is judged as a call of Claude Code's is. */
  #readPages(reader: PageReader, input: Readonly<Record<string, unknown>>): Promise<ReaderDone> {
    const { cwd } = this.#settings;
    const root = realPlace(cwd);
    const over = this.#abort?.signal ?? new AbortController().signal;
    return reader.read(input, {
      signal: over,
      path: (given) => realPlace(resolve(cwd, given)),
      write: (path, content) => void heldWrite([root], path, content),
      judged: async (tool, asked, work) => {
        const id = `toolu_juno_${randomUUID()}`;
        const call = { session_id: this.#conversation, tool_name: tool, tool_input: asked, tool_use_id: id, cwd };
        const said = (await this.#judge({ ...call, hook_event_name: "PreToolUse" }, over)) as PreToolUseOutput;
        const refused = said.hookSpecificOutput;
        if (refused?.permissionDecision === "deny") return { text: refused.permissionDecisionReason ?? "JUNO blocks this call", failed: true };
        const done = await work().catch((error: unknown): ReaderDone => ({ text: error instanceof Error ? error.message : String(error), failed: true }));
        await this.#serial(() => this.#result({ ...call, ...(done.failed ? { hook_event_name: "PostToolUseFailure", error: done.text } : { hook_event_name: "PostToolUse", tool_response: done.text }) }));
        return done;
      },
    });
  }

  /**
   * R2 (D-511): Claude Code starts through the agent account's launcher, as that account, in the agent account's own
   * home. The variables the SDK passes are its own (the service's environment is never given to it); the account's own
   * key variables are removed unless the operator allowed a paid key.
   */
  #spawn(spawn: SdkSpawnOptions, keyAllowed: boolean): SdkSpawnedProcess {
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(spawn.env)) if (value !== undefined && !API_KEY_VARIABLES.includes(name) && !AGENT_RESERVED_VARIABLES.includes(name)) env[name] = value;
    if (this.#box !== null) Object.assign(env, claudeInBox(this.#box.made.home, this.#box.signIn));
    const confines = this.#box === null ? {} : { confines: this.#box.made.confines({ read: [this.#options.program], write: [this.#box.signIn], keep: [], address: this.#box.door.open }) };
    const started = this.#options.launcher.launch({ program: spawn.command, args: spawn.args, cwd: spawn.cwd ?? this.#settings.cwd, env, ...confines, ...(keyAllowed ? {} : { remove: API_KEY_VARIABLES }), home: "account" });
    this.#gone = Promise.all([this.#gone, started.gone]);
    if (this.#conversation !== null) this.#left.set(this.#conversation, this.#gone);
    if (spawn.signal.aborted) started.kill("SIGTERM");
    else spawn.signal.addEventListener("abort", () => started.kill("SIGTERM"), { once: true });
    return started;
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work, work);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  /**
   * THE judgement of one call (D-413, D-659): made the first time the call is asked about, by the guest hook or by the
   * engine's own interception, and the same answer for every later question about that call. What is judged is the input
   * as Claude Code settles it, which is the one that runs; another input under the same id is another call, and blocked.
   * A command JUNO rebuilt may come back as rebuilt: the guest hook has handed it over already.
   */
  #judge(asked: Readonly<Record<string, unknown>>, waiting?: AbortSignal): Promise<PreToolUseOutput | Record<string, never>> {
    const input = inTable(asked);
    const { tool_use_id: id, tool_name, tool_input, cwd } = input;
    if (typeof id !== "string") return Promise.resolve(deny("the call has no tool use id, so JUNO blocks it"));
    const made = this.#judgements.get(id);
    const settled = settledInput(tool_input, cwd);
    if (made !== undefined) {
      endsWith(waiting, made.asker);
      return made.output.then((output) => {
        const rebuilt = output.hookSpecificOutput?.updatedInput;
        const same = made.tool === tool_name && (sameCall(made.input, settled, cwd) || (rebuilt !== undefined && sameCall(rebuilt, settled, cwd)));
        return same ? output : deny("Claude Code changed this call after JUNO judged it, so JUNO blocks it");
      });
    }
    const asker = new AbortController();
    endsWith(waiting, asker);
    const output = this.#serial(async () => {
      this.#kernelDenied = false;
      const answer = await this.#preToolUse({ ...input, tool_input: settled }, asker.signal);
      const said = answer.hookSpecificOutput;
      if (said?.permissionDecision === "deny") {
        if (this.#kernelDenied) this.#accounted.add(id);
        else this.#blocked(id, typeof tool_name === "string" ? tool_name : "unknown", said.permissionDecisionReason ?? "JUNO blocks this call");
      }
      return answer;
    });
    this.#judgements.set(id, { tool: tool_name, input: settled, output, asker });
    return output;
  }

  /** A call that did not run, and no journal entry says so: reported once, whichever guard blocked it (D-664). */
  #blocked(call: string, tool: string, reason: string): void {
    if (this.#accounted.has(call)) return;
    this.#accounted.add(call);
    this.#report({ type: "tool_blocked", call, tool, reason });
  }

  /** The kernel judges one call; the engine obeys. Never throws: a call it cannot judge is denied. */
  async #preToolUse(input: Readonly<Record<string, unknown>>, asker: AbortSignal): Promise<PreToolUseOutput | Record<string, never>> {
    if (this.#stopping) return deny("the operator stopped this session, so no call runs");
    if (this.#parked !== null) return deny("this session is parked, waiting for the operator, so no call runs");
    // Mode C names a session by JUNO's id; the call must come from this session's own conversation.
    if (input["session_id"] !== this.#conversation) return deny("this call does not come from this session's conversation, so JUNO blocks it");
    if (asker.aborted) return deny(ASKER_GONE);
    // The page reader's own call does nothing by itself: each address and file of it is judged as it is read (D-798).
    const reader = this.#reader();
    if (reader !== null && input["tool_name"] === readerCall(reader)) {
      this.#allowed.add(String(input["tool_use_id"]));
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: input["tool_input"] as Readonly<Record<string, unknown>> } };
    }
    let decision: HookDecision;
    try {
      decision = await this.#options.kernel.preToolUse({ ...input, session_id: this.id }, { asker });
    } catch (error: unknown) {
      return deny(`JUNO failed while judging the call, so it is blocked: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (this.#parked !== null) {
      // The kernel parked the session: the call is denied, and the conversation stops until the operator resumes it.
      this.#abort?.abort();
      return deny(decision.decision === "deny" ? decision.reason : "JUNO parked this session");
    }
    if (this.#stopping) return deny("the operator stopped this session, so no call runs");
    if (decision.decision === "deny") return deny(decision.reason);
    if (asker.aborted) {
      this.#options.kernel.withdraw({ ...input, session_id: this.id });
      return deny(ASKER_GONE);
    }
    const opens = this.#box === null || this.#options.launcher.holds ? null : openedUnheld(input["tool_name"], input["tool_input"] as Readonly<Record<string, unknown>>, this.#settings.cwd, this.#refusedHere());
    if (opens !== null) {
      // The kernel allowed and locked the call; it is told that it failed, and why, and lets go of what it held.
      await this.#options.kernel.postToolUse({ ...input, session_id: this.id, hook_event_name: "PostToolUseFailure", error: opens });
      return deny(opens);
    }
    this.#allowed.add(String(input["tool_use_id"]));
    this.#open.set(String(input["tool_use_id"]), input);
    const host = input["tool_name"] === "WebFetch" ? hostOf((input["tool_input"] as Readonly<Record<string, unknown>>)["url"]) : null;
    if (host !== null && this.#box !== null) this.#hosts.set(String(input["tool_use_id"]), this.#box.door.allow(host));
    // The hosts the kernel let this one command reach (D-769), for as long as it runs.
    if (decision.decision === "allow" && decision.reaches !== undefined && this.#box !== null) {
      const shut = decision.reaches.map((each) => this.#box?.door.allow(each));
      this.#hosts.set(String(input["tool_use_id"]), () => shut.forEach((each) => each?.()));
    }
    if (decision.decision === "allow") return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: decision.updatedInput } };
    // The kernel proceeded and left the call to Claude Code's own permission flow, which asks `canUseTool` (mode C, D-141).
    return {};
  }

  /** The project's files no AI may have, as they were when its program was started. */
  #refusedHere(): readonly string[] {
    return this.#box?.made.confines({ read: [], keep: [], address: () => { throw new EngineError("no program is started here"); } }).refuse ?? [];
  }

  #permission(toolUseId: string): SdkPermission {
    if (this.#stopping || this.#parked !== null) return { behavior: "deny", message: "the session is stopped or parked, so no call runs" };
    return this.#allowed.has(toolUseId) ? { behavior: "allow" } : { behavior: "deny", message: "JUNO's kernel did not allow this call" };
  }

  async #result(asked: Readonly<Record<string, unknown>>): Promise<Record<string, never>> {
    const input = inTable(asked);
    const { tool_use_id: id } = input;
    if (typeof id === "string") {
      this.#shut(id);
      this.#accounted.add(id);
      this.#open.delete(id);
    }
    const reader = this.#reader();
    if (input["session_id"] === this.#conversation && (reader === null || input["tool_name"] !== readerCall(reader))) await this.#options.kernel.postToolUse({ ...input, session_id: this.id });
    return {};
  }

  /**
   * A call the kernel allowed and Claude Code then refused itself (an edit whose old text is not in the file): it did not
   * run, and Claude Code tells no hook so. The guest hook is asked before Claude Code checks the call, so the kernel has
   * allowed and locked it by then; it is told here that the call failed, once, and lets go of what it held (D-659).
   */
  #refused(call: string, said: string): void {
    const input = this.#open.get(call);
    if (input === undefined) return;
    this.#open.delete(call);
    this.#shut(call);
    this.#hosted?.over(call);
    void this.#serial(() => this.#options.kernel.postToolUse({ ...input, session_id: this.id, hook_event_name: "PostToolUseFailure", error: said })).catch(() => undefined);
  }

  /** The host opened for a call closes with it. */
  #shut(call: string): void {
    this.#hosts.get(call)?.();
    this.#hosts.delete(call);
  }

  /** One message of the conversation, as the contract's events. */
  #read(message: SdkMessage): void {
    if (message.type === "result") {
      // A conversation that goes on carries the total it saved (sdk.d.ts, `total_cost_usd`; D-662), so the last total counts;
      // a smaller one is of a conversation whose total was not saved, and is added.
      const cost = "total_cost_usd" in message ? message.total_cost_usd : undefined;
      if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) this.#currency = cost >= this.#currency ? cost : this.#currency + cost;
      return;
    }
    if (message.type === "system" && !this.#told && this.#conversation !== null) {
      this.#told = true;
      this.#report({ type: "kept", as: this.#conversation });
      return;
    }
    if (message.type === "stream_event" && "event" in message) {
      const { event, parent_tool_use_id: parent } = message;
      // The final counts of the turn (D-662): an assistant message holds only what was counted when its stream began.
      if (parent === null && event.type === "message_delta" && event.usage !== undefined && this.#turn !== null) this.#turn.usage = { ...this.#turn.usage, ...Object.fromEntries(Object.entries(event.usage).filter(([, count]) => typeof count === "number")) };
      return;
    }
    if (message.type === "user" && "message" in message) {
      // An error for a call nobody accounted for: Claude Code or another guard on this machine blocked it (D-664).
      if (message.parent_tool_use_id !== null || typeof message.message.content === "string") return;
      for (const { type, tool_use_id: call, is_error, content } of message.message.content) {
        if (type !== "tool_result" || is_error !== true || call === undefined || !this.#asked.has(call)) continue;
        this.#blocked(call, this.#asked.get(call) ?? "", saidIn(content));
        // Claude Code has gone on without the answer (its hook ran out of time, say): the call never runs (D-700).
        this.#judgements.get(call)?.asker.abort();
        this.#refused(call, saidIn(content));
      }
      return;
    }
    if (message.type !== "assistant" || !("message" in message) || message.parent_tool_use_id !== null) return;
    if (message.error !== undefined) {
      // Claude Code's own message in the model's place: why the turn failed, never the model's words, and no turn of its.
      this.#turnError = { code: message.error, said: message.message.content.map((block) => ("text" in block ? block.text : "")).join(" ") };
      return;
    }
    const { id, content, usage } = message.message;
    if (this.#turn?.id !== id) {
      if (this.#seenTurns.has(id)) return;
      this.#flushTurn();
      this.#seenTurns.add(id);
      this.#turn = { id, usage };
      this.#answered = false;
    } else this.#turn.usage = usage;
    for (const block of content) {
      if (block.type === "text" && "text" in block) {
        if (block.text === "") continue;
        this.#answered = true;
        this.#report({ type: "text", text: block.text });
      } else if (block.type === "tool_use" && "name" in block) {
        this.#answered = true;
        // Claude Code's tool names and fields are the kernel's tool table's own (D-533): the input is reported as proposed.
        const fields = typeof block.input === "object" && block.input !== null && !Array.isArray(block.input) ? (block.input as Record<string, unknown>) : null;
        this.#hosted?.seen({ id: block.id, tool: block.name, input: block.input });
        const tool = String(tableName(block.name));
        this.#asked.set(block.id, tool);
        this.#report({ type: "tool_call", call: block.id, tool, ...(fields === null ? {} : { input: { tool, fields } }) });
      }
    }
  }

  /** A turn's usage is reported once, when its last frame has been read. */
  #flushTurn(): void {
    if (this.#turn === null) return;
    const { usage } = this.#turn;
    const turn = { tokens_in: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0), tokens_out: usage.output_tokens, tokens_cached: usage.cache_read_input_tokens ?? 0 };
    this.#turns.push(turn);
    this.#report({ type: "usage", ...turn });
    this.#turn = null;
  }

  /** One entry of the session's journal record, as the contract's events, read by mode C's one reading (`hookEngineEvents`). */
  #observe(entry: TrajectoryEntry, bytes: Uint8Array): void {
    const { events, parked } = hookEngineEvents(entry, bytes);
    if (events.some((event) => event.type === "tool_decision" && event.decision !== "allow")) this.#kernelDenied = true;
    this.#report(...events);
    if (parked !== null) this.#parked = parked;
  }

  #finish(state: EngineState, reason: string | null): EngineOutcome {
    this.#state = state;
    if (state !== "ended") this.#letGo();
    this.#report({ type: "done", state, reason });
    this.#unobserve?.();
    this.#unobserve = null;
    return this.#outcome(state, reason);
  }

  /**
   * The session is over, stopped or failed: its calls let go of the project once nothing of them is alive (D-669), which
   * the outcome does not wait for. No call is judged from now on, and one being judged now is waited for.
   */
  #letGo(): void {
    this.#stopping = true;
    this.#options.kernel.stopping(this.id);
    this.#gone
      .then(() => this.#queue)
      .then(() => {
        this.#scratch?.remove();
        this.#options.kernel.callsGone(this.id);
      })
      // A release that fails is the kernel's to have journalled; the stop is over either way.
      .catch(() => undefined);
  }

  #outcome(state: EngineState, reason: string | null): EngineOutcome {
    return { session: this.id, state, reason };
  }
}
