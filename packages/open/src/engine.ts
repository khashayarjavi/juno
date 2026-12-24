import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { EffectiveParameters } from "../../config/src/index.js";
import { type TrajectoryEntry, parseAtBoundary, HostAddress } from "../../contracts/src/index.js";
import { Door, ENGINE_CONTRACT_VERSION, type Engine, type EngineDescription, EngineError, type EngineEvent, type EngineOutcome, type EngineSession, type EngineSessionSpec, type EngineState, type EngineUsage, NeedsNewRun, turnFailure } from "../../engine/src/index.js";
import { ASKER_GONE, type EngineBox, type EngineBoxes, type HookDecision, hookEngineEvents } from "../../mediated/src/index.js";
import { RELAY, platform } from "../../platform/src/index.js";
import { ProviderGateway, gatewayAnswers, gatewayProviders, gatewayRoutes } from "./gateway.js";
import { GovernorChannel, type PluginAnswer, type PluginCall, type PluginResult } from "./governor.js";
import { GOVERNOR_VARIABLE, type OpenCodeHost, type OpenCodeLaunch, type OpenCodeServer, type OpenMessage } from "./opencode.js";
import { OPEN_MAX_TURNS, OPEN_PARAMETERS, OPEN_START_DEADLINE, withSampling } from "./parameters.js";
import { OpenProvider } from "./providers-file.js";
import { fromKernel, toKernel } from "./translate.js";

/**
 * Engine `open` (spec/architecture.md §4.2; Phase 0 Increment 0.5, Spike B, candidate A; D-499): any model, through
 * OpenCode's server. OpenCode runs the agent loop, its providers (the Vercel AI SDK's) and its tools (North Star P8: rent
 * the commodity); JUNO's kernel judges every tool call before it runs.
 *
 * `interceptToolCall`: OpenCode's own plugin hook. Each session's OpenCode server loads JUNO's governor plugin
 * (`plugin/index.js`), and nothing else of the user's or the project's: its whole configuration is the one this engine
 * writes. The plugin's `execute.before` hook hands every tool call, the main agent's, a sub-agent's and Code Mode's, to
 * this engine over a private Unix socket (`GovernorChannel`) and blocks it unless the engine answers allow. The engine
 * translates the call into the kernel's tool table (`translate.ts`) and asks the kernel's judgement of such calls, mode C
 * (`MediatedSessions.preToolUse`, as engine claude-sdk does), and obeys: a deny blocks the call; a park blocks it and
 * interrupts the session until the operator resumes it; an allow runs the call as the kernel judged it. Results go back
 * to the kernel (`execute.after`). The engine does not use a server until the plugin has reported ready.
 */
export const OPEN_ENGINE_VERSION = "0.1.0";

/** The OpenCode version this engine was built and proven against (D-499). */
export const OPENCODE_VERSION = "2.5.1";

/** The engine's words to the model, as data (North Star §4 rule 6; architecture §5.5). */
export const OPEN_PROMPTS_FILE = new URL("../prompts/open.json", import.meta.url);
const Prompts = z.strictObject({ own_shell: z.string().min(1), resume: z.string().min(1) });
const PROMPTS = parseAtBoundary(`engine open's prompts ${fileURLToPath(OPEN_PROMPTS_FILE)}`, Prompts, JSON.parse(readFileSync(OPEN_PROMPTS_FILE, "utf8")));

/** JUNO's governor plugin, as OpenCode loads it: a folder with its package.json. */
export const OPEN_PLUGIN_FOLDER = fileURLToPath(new URL("../plugin/", import.meta.url));

/**
 * Configuration the engine always sets, whatever the operator's: OpenCode features that would act without a tool call
 * JUNO judges (formatters and language servers run programs after an edit; automations run work on a timer; sharing
 * uploads a session), or that reach the network on their own (update checks). Not parameters: each would open a way
 * around the kernel (North Star P4). A folder that rests is never put aside, for OpenCode would read settings and plugins
 * anew when it takes it up again (`experimental.location_idle_timeout`; D-722). `policies`: OpenCode's own skills, its built-in ones too, are not used; JUNO loads
 * skills (P2-R1).
 */
export const OPEN_FIXED_CONFIG = Object.freeze({ formatter: false, lsp: false, automations: false, share: "disabled", autoupdate: false, update: "disable", snapshots: false, experimental: Object.freeze({ location_idle_timeout: false }), policies: Object.freeze([Object.freeze({ action: "skill.use", resource: "*", effect: "deny" })]), permissions: Object.freeze([Object.freeze({ action: "skill", resource: "*", effect: "deny" })]) });

/**
 * D-505: the variables of OpenCode's own process that no command it starts may see: the server's password (with it a
 * command could drive OpenCode's API, whose actions pass no tool hook) and the configuration, which holds the channel's
 * token (with it a command could forge results). The provider keys the configuration names are hidden too
 * (`#hidden`). The governor plugin removes each from every shell command's environment before it starts.
 */
export const OPEN_HIDDEN_VARIABLES: readonly string[] = Object.freeze(["OPENCODE_SERVER_PASSWORD", "OPENCODE_PASSWORD", "OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG", GOVERNOR_VARIABLE]);

/**
 * D-504: a shell result OpenCode answers while the command still runs (it was moved to the background, or asked to
 * run there): its shell's id and no exit code yet (OpenCode 2.5.1's result, observed 2026-12-13).
 */
const StillRunning = z.object({ output: z.object({ shellID: z.string().min(1), exitCode: z.null() }) });

/**
 * The kernel, as this engine reaches it: mode C's judgement of calls in the tool table's terms (`MediatedSessions`
 * satisfies it). A session is admitted with the operator's mode C request; each call and result is a hook input.
 */
export interface OpenKernel {
  admit(request: unknown): Promise<{ readonly admitted: true; readonly task_id: string } | { readonly admitted: false; readonly failures: readonly string[] }>;
  preToolUse(input: unknown, options?: { readonly asker?: AbortSignal }): Promise<HookDecision>;
  /** A call that was allowed, and whose asker had stopped waiting: it never ran (D-700). */
  withdraw(input: unknown): void;
  postToolUse(input: unknown): Promise<{ readonly recorded: boolean }>;
  /** The session is being stopped: its calls keep their locks whatever is reported of them, until `callsGone` (D-669). */
  stopping(sessionId: string): void;
  /** The session is over and nothing its calls started is alive: their locks are released (D-669). */
  callsGone(sessionId: string): void;
  addGrants(sessionId: string, grantIds: readonly string[]): { readonly ok: true; readonly added: readonly string[] } | { readonly ok: false; readonly failures: readonly string[] };
}

export { OpenProvider };

type Providers = Readonly<Record<string, OpenProvider>>;

export type OpenEngineOptions = {
  /** OpenCode's server: `openCodeHost` on the agent account's launcher (R2, D-511), or the scripted fake OpenCode in CI (D-002). */
  readonly host: OpenCodeHost;
  /** The absolute path of the operator's `opencode` program. */
  readonly program: string;
  readonly kernel: OpenKernel;
  /** The kernel's journal (the session layer): the engine reads its sessions' decisions and parks from it as they are written. */
  readonly journal: { observeEntries(observer: (entry: TrajectoryEntry, payload: Uint8Array) => void): () => void };
  /** The effective parameters of the service hosting the engine (its registry holds `OPEN_PARAMETERS`). */
  readonly parameters: EffectiveParameters;
  /**
   * The operator's providers, by id: a session's model is `<provider>/<model>` of one of them. A function when they may
   * change while the engine runs (/keys, D-594): it is asked each time.
   */
  readonly providers: Providers | (() => Providers);
  /**
   * The folder where each server's governor channel is made (D-511): the service's, its group the agent account's
   * (made by the installer, mode 2750), so the governor plugin, running in OpenCode as the agent account, can reach the
   * channel's socket and nothing else of the service's.
   */
  readonly exchangeFolder: string;
  /** How the box of a server is made, where the host holds each server in one (level Strong; 3A.5). */
  readonly boxes?: EngineBoxes;
  /**
   * Where the operator's provider keys are read (default: this process's environment): each `{env:NAME}` a provider's
   * settings name, or a function that gives a key now. None of it reaches OpenCode: the engine's gateway reads each key
   * as it passes a request on (D-511, D-594).
   */
  readonly environment?: Readonly<Record<string, string | undefined>> | ((name: string) => string | undefined);
  /** Whether a provider's model is known to need payment (its preset's list says; D-663). None: none is known to. */
  readonly paid?: (provider: string, model: string) => boolean;
};

/** The options, with the providers and keys as they are now. */
type LiveOptions = Omit<OpenEngineOptions, "providers" | "environment"> & { readonly providers: () => Providers; readonly key: (name: string) => string | undefined };

/** A session's settings: the folder OpenCode works in, and the operator's mode C request less its id (the session's). */
const Settings = z.strictObject({ cwd: HostAddress, session: z.record(z.string(), z.unknown()) });
/** What `resume` takes: the grants the operator brings in (each signed, checked as admission checks them). */
const Resume = z.strictObject({ grants: z.array(z.string().min(1)).optional() });

export class OpenEngine implements Engine {
  readonly #options: LiveOptions;

  constructor(given: OpenEngineOptions) {
    const { providers, environment = process.env, ...rest } = given;
    const options: LiveOptions = { ...rest, providers: typeof providers === "function" ? providers : () => providers, key: typeof environment === "function" ? environment : (name) => environment[name] };
    for (const [id, provider] of Object.entries(options.providers())) {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new EngineError(`engine open's provider id ${JSON.stringify(id)} must be lower-case letters, digits, - and _`);
      OpenProvider.parse(provider);
    }
    // Every provider that names a key is routed through the gateway (D-511); one that cannot be is refused here.
    try {
      gatewayRoutes(options.providers(), () => "checked");
    } catch (error: unknown) {
      throw new EngineError(error instanceof Error ? error.message : String(error));
    }
    this.#options = options;
  }

  describe(): EngineDescription {
    const named = Object.entries(this.#options.providers()).flatMap(([provider, configured]) => Object.keys(configured.models).map((model) => ({ provider, model })));
    return {
      name: "open",
      version: OPEN_ENGINE_VERSION,
      contract: ENGINE_CONTRACT_VERSION,
      // Every model a session may name: `<provider>/<model>` of the operator's providers (D-542).
      models: named.map(({ provider, model }) => `${provider}/${model}`).sort(),
      paid: named.filter(({ provider, model }) => this.#options.paid?.(provider, model) === true).map(({ provider, model }) => `${provider}/${model}`).sort(),
      interceptToolCall: "OpenCode's execute.before plugin hook hands every tool call (the main agent's, a sub-agent's and Code Mode's) to JUNO's governor plugin, which blocks it unless JUNO's kernel (mode C's judgement, through the tool table) allowed it",
      parameters: OPEN_PARAMETERS,
      instructions: true,
      tools: true,
    };
  }

  start(session: EngineSessionSpec): Promise<EngineSession> {
    const model = this.model(session.model);
    if (model === null) return Promise.reject(new EngineError(this.#noModel(session.model)));
    const settings = Settings.safeParse(session.settings);
    if (!settings.success) return Promise.reject(new EngineError(`engine open takes the settings { cwd, session }: ${settings.error.message}`));
    return Promise.resolve(new OpenSession({ ...this.#options, parameters: session.parameters ?? this.#options.parameters }, session.id, model, settings.data, this, session.instructions, session.tools));
  }

  /** THE reading of a session's model, `<provider>/<model>` of the operator's providers, in OpenCode's terms; or null. */
  model(name: string): { readonly providerID: string; readonly id: string } | null {
    const slash = name.indexOf("/");
    const provider = slash > 0 ? name.slice(0, slash) : "";
    const model = slash > 0 ? name.slice(slash + 1) : "";
    const providers = this.#options.providers();
    const configured = Object.hasOwn(providers, provider) ? providers[provider] : undefined;
    return configured === undefined || !Object.hasOwn(configured.models, model) ? null : { providerID: provider, id: model };
  }

  #noModel(name: string): string {
    return `engine open has no model ${JSON.stringify(name)}; a session names <provider>/<model> of the operator's providers (${this.describe().models.join(", ")})`;
  }

  /** Why `name` is no model of this engine, for a switch. */
  noModel(name: string): string {
    return this.#noModel(name);
  }
}

/** The host of an address a call reads, or null. */
const hostOf = (address: unknown): string | null => (typeof address === "string" ? (URL.parse(address)?.hostname ?? null) : null);

const deny = (reason: string): PluginAnswer => ({ decision: "deny", reason });

/** The name of JUNO's tool server at JUNO's address of a box. */
const TOOLS_SERVICE = "juno-tools";

/** How one OpenCode server reaches JUNO: its governor channel, the providers' gateway and the tool server. */
type Way = {
  readonly channel: GovernorChannel;
  readonly door: Door | null;
  readonly providers: Providers;
  /** The governor plugin as OpenCode's settings name it; null: OpenCode finds it in its box. */
  readonly plugin: Readonly<Record<string, unknown>> | null;
  readonly tools: (tools: NonNullable<EngineSessionSpec["tools"]>) => readonly string[];
  readonly box?: NonNullable<OpenCodeLaunch["box"]>;
  readonly close: () => Promise<void>;
};

class OpenSession implements EngineSession {
  readonly id: string;
  readonly #options: LiveOptions;
  #model: { readonly providerID: string; readonly id: string };
  readonly #engine: OpenEngine;
  readonly #settings: z.output<typeof Settings>;
  readonly #record: string;
  readonly #events: EngineEvent[] = [];
  readonly #listeners = new Set<() => void>();
  #state: EngineState = "ready";
  #admitted = false;
  #server: { readonly opencode: OpenCodeServer; readonly made: EngineBox | null; readonly channel: GovernorChannel; readonly close: () => Promise<void>; readonly knows: (model: { readonly providerID: string; readonly id: string }) => boolean } | null = null;
  /** JUNO's one address of the server's box, which opens a host while a call the kernel allowed needs it. */
  #door: Door | null = null;
  /** The box whose folder a new one takes over: it stays when its programs are gone. */
  #keptHome: EngineBox | null = null;
  /** OpenCode's session, once created; a later input or a resume goes on with it. */
  #conversation: string | null = null;
  #stopping = false;
  /** Why the engine stopped OpenCode itself (D-504), once it has. */
  #halted: string | null = null;
  /** Resolves once nothing of any OpenCode server this session started is alive (D-669). */
  #gone: Promise<unknown> = Promise.resolve();
  /** Why the kernel parked the session, from its journal, while it waits for the operator. */
  #parked: string | null = null;
  /**
   * Calls are judged one at a time, in the order they arrive, so the kernel judges and journals them in order. OpenCode
   * runs a turn's calls side by side; an allowed call holds the queue until its result is recorded (or the run ends), so
   * the kernel sees one call at a time, as mode C's judgement expects (a result outstanding denies the next call).
   */
  #queue: Promise<unknown> = Promise.resolve();
  /** The allowed calls whose result has not been recorded yet, by OpenCode's call id. */
  readonly #outstanding = new Map<string, () => void>();
  /** The hosts opened for a call that runs, each to be closed with its result. */
  readonly #hosts = new Map<string, () => void>();
  /** Results are recorded one at a time, in arrival order. */
  #results: Promise<unknown> = Promise.resolve();
  /** The assistant messages already reported, and each turn's usage. */
  readonly #seen = new Set<string>();
  /** The model's calls already reported, and those a decision, a block or a result already accounts for (D-664). */
  readonly #asked = new Set<string>();
  readonly #accounted = new Set<string>();
  /** The kernel's journal said no to the call being judged. */
  #kernelDenied = false;
  readonly #turns: { tokens_in: number; tokens_out: number; tokens_cached: number }[] = [];
  #currency = 0;
  #unobserve: (() => void) | null = null;
  readonly #instructions: () => string;
  /** Contract 1.4: JUNO's own tool server, when this session has one. */
  readonly #tools: EngineSessionSpec["tools"];
  /** The instructions OpenCode's session holds now. */
  #instructed: string | null = "";

  constructor(options: LiveOptions, id: string, model: { readonly providerID: string; readonly id: string }, settings: z.output<typeof Settings>, engine: OpenEngine, instructions: () => string = () => "", tools?: EngineSessionSpec["tools"]) {
    this.#tools = tools;
    this.id = id;
    this.#instructions = instructions;
    this.#options = options;
    this.#model = model;
    this.#engine = engine;
    this.#settings = settings;
    this.#record = `session-${id}`;
  }

  async send(input: string): Promise<EngineOutcome> {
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
    // The session's decisions, and its parks, are read from its journal record as it is written (as engine claude-sdk's).
    this.#unobserve ??= this.#options.journal.observeEntries((entry, bytes) => {
      if (entry.task_id !== this.#record) return;
      const { events, parked } = hookEngineEvents(entry, bytes);
      if (events.some((event) => event.type === "tool_decision" && event.decision !== "allow")) this.#kernelDenied = true;
      this.#report(...events);
      if (parked !== null) this.#parked = parked;
    });
    this.#state = "running";
    try {
      await this.#ensureServer();
    } catch (error: unknown) {
      return this.#finish("failed", error instanceof Error ? error.message : String(error));
    }
    return this.#run(input);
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

  async stop(): Promise<EngineOutcome> {
    this.#over();
    // From now on every call is denied (`#judge`), so no call starts after this returns; the agent is interrupted too.
    this.#releaseOutstanding();
    if (this.#state === "running") {
      if (this.#server !== null && this.#conversation !== null) await this.#server.opencode.interrupt(this.#conversation).catch(() => undefined);
    } else if (this.#state !== "stopped") await this.#close("stopped", "the operator stopped the session");
    return this.#outcome("stopped", "the operator stopped the session");
  }

  async resume(state: Readonly<Record<string, unknown>>): Promise<EngineOutcome> {
    if (this.#state !== "parked") throw new EngineError(`session ${this.id} is ${this.#state}; only a parked session resumes`);
    const parsed = Resume.safeParse(state);
    if (!parsed.success) throw new EngineError(`engine open resumes with { grants? }: ${parsed.error.message}`);
    if (parsed.data.grants !== undefined && parsed.data.grants.length > 0) {
      const added = this.#options.kernel.addGrants(this.id, parsed.data.grants);
      if (!added.ok) throw new EngineError(`the kernel refused the grants: ${added.failures.join("; ")}`);
    }
    // The program may have been interrupted before it told the model why its call did not run: the resume says it (D-700).
    const prompt = PROMPTS.resume.replace("{reason}", () => this.#parked ?? "parked");
    this.#parked = null;
    this.#state = "running";
    return this.#run(prompt);
  }

  /**
   * Contract 1.2 (D-542): the model changes in place, from the next model call on: OpenCode's own session takes it
   * (`POST /api/session/:id/model`), so the conversation, its server and the kernel's session go on unchanged. Refused
   * while the agent runs, and for a model the operator's providers do not have.
   */
  async switchModel(name: string): Promise<void> {
    const model = this.#engine.model(name);
    if (model === null) throw new EngineError(this.#engine.noModel(name));
    if (this.#state === "running") throw new EngineError(`session ${this.id} is running; switch its model when its turn has ended`);
    // D-595: OpenCode was started before the operator added this model in /keys, so its server does not have it.
    if (this.#server !== null && !this.#server.knows(model)) throw new NeedsNewRun(`the running OpenCode was started before ${name} was added`);
    if (this.#server !== null && this.#conversation !== null) await this.#server.opencode.setModel(this.#conversation, model);
    this.#model = model;
  }

  usage(): EngineUsage {
    const tokens = this.#turns.reduce((sum, turn) => sum + turn.tokens_in + turn.tokens_out + turn.tokens_cached, 0);
    return { tokens, currency: this.#currency, turns: this.#turns.length };
  }

  /**
   * Starts this session's OpenCode server with JUNO's governor plugin, as the agent account (R2, D-511), and waits until
   * the plugin is ready. The provider keys stay with the engine's gateway; OpenCode gets only this server's tokens.
   */
  async #ensureServer(): Promise<void> {
    const running = this.#server;
    // OpenCode reads its settings again when it takes up a folder it had put aside: never ones a command left there (D-722).
    if (running?.opencode.untouched() === false) {
      await this.#undermined(running.opencode);
      throw new EngineError(this.#halted ?? "");
    }
    // A package turned on or off since: OpenCode goes on with the same conversation in a box that reads what is on now.
    const renewed = (await running?.made?.renewed()) ?? null;
    if (running !== null) {
      if (renewed === null) return;
      this.#server = null;
      this.#keptHome = running.made;
      await running.opencode.close();
      await running.opencode.gone;
      await running.close();
      this.#keptHome = null;
      this.#instructed = null;
    }
    const { parameters } = this.#options;
    const deadline = parameters.read(OPEN_START_DEADLINE);
    // The providers as they are now; a server keeps those it was started with (`knows`), its gateway asks for each key anew.
    const providers = this.#options.providers();
    const way = this.#options.host.boxed ? await this.#boxedWay(providers, renewed) : await this.#openWay(providers);
    const { channel } = way;
    let opencode: OpenCodeServer | null = null;
    try {
      channel.handle({ judge: (call, asker) => this.#serial(() => this.#answer(call, asker)), result: (result) => this.#recordResult(result) });
      const config = {
        ...OPEN_FIXED_CONFIG,
        model: `${this.#model.providerID}/${this.#model.id}`,
        providers: withSampling(way.providers, parameters),
        ...(way.plugin === null ? {} : { plugins: [way.plugin] }),
        agents: { build: { steps: parameters.read(OPEN_MAX_TURNS) } },
        // Contract 1.4: JUNO's own tool server alone; each of its tools is one the model calls (`codemode` off), so the
        // governor plugin sees every call by its name.
        ...(this.#tools === undefined ? {} : { mcp: { servers: { [this.#tools.name]: { type: "local", command: way.tools(this.#tools), codemode: false } } } }),
      };
      opencode = await this.#options.host.launch({ program: this.#options.program, cwd: this.#settings.cwd, config, password: randomBytes(24).toString("hex"), deadline, ...(way.box === undefined ? {} : { box: way.box }) });
      this.#gone = Promise.all([this.#gone, opencode.gone]);
      // The box's folder goes once nothing of the box is alive.
      void opencode.gone.then(() => {
        if (way.box !== undefined && way.box.made !== this.#keptHome) way.box.made.remove();
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new EngineError(`JUNO's governor plugin did not report ready within ${String(deadline)} ms, so OpenCode is not used`)), deadline)));
      await Promise.race([channel.ready(), late]).finally(() => clearTimeout(timer));
      if (!opencode.untouched()) throw new EngineError("OpenCode's settings in its sandbox are not as JUNO made them, so it is not used");
    } catch (error: unknown) {
      await opencode?.close().catch(() => undefined);
      await way.close();
      throw error;
    }
    this.#door = way.door;
    this.#server = { opencode, made: way.box?.made ?? null, channel, close: way.close, knows: (model) => Object.hasOwn(providers, model.providerID) && Object.hasOwn(providers[model.providerID]?.models ?? {}, model.id) };
  }

  /** How OpenCode reaches JUNO as another account of this machine: a socket, and a port of the gateway's (D-511). */
  async #openWay(providers: Providers): Promise<Way> {
    const routes = gatewayRoutes(providers, this.#options.key);
    const gateway = await ProviderGateway.open(new Map([...routes].map(([id, routed]) => [id, routed.route])));
    const channel = await GovernorChannel.open(this.#options.exchangeFolder).catch(async (error: unknown) => {
      await gateway.close().catch(() => undefined);
      throw error;
    });
    return {
      channel,
      door: null,
      providers: gatewayProviders(providers, routes, gateway.address),
      plugin: { package: OPEN_PLUGIN_FOLDER, options: { socket: channel.socket === null ? null : platform().channels.address(channel.socket), token: channel.token, strip: this.#hidden(providers) } },
      tools: ({ command, args }) => [command, ...args],
      close: async () => {
        await channel.close().catch(() => undefined);
        await gateway.close().catch(() => undefined);
      },
    };
  }

  /** How OpenCode reaches JUNO from the system's own box (level Strong; 3A.5): one address, which is all it reaches. */
  async #boxedWay(providers: Providers, renewed: EngineBox | null): Promise<Way> {
    const { boxes } = this.#options;
    if (boxes === undefined) throw new EngineError("engine open is told to hold OpenCode in a sandbox and not how one is made");
    const routes = gatewayRoutes(providers, this.#options.key, true);
    const channel = GovernorChannel.behind();
    const gateway = gatewayAnswers(new Map([...routes].map(([id, routed]) => [id, routed.route])));
    const connect = this.#tools?.connect;
    const door = new Door({
      // No provider's id starts with `-`, so the channel's requests are never a provider's.
      answer: (request, response) => {
        if (request.url?.startsWith("/-/") !== true) return gateway(request, response);
        request.url = request.url.slice(2);
        channel.serve(request, response);
      },
      ...(connect === undefined ? {} : { services: { [TOOLS_SERVICE]: connect } }),
    });
    const made = renewed ?? (await boxes(this.#settings.cwd));
    return {
      channel,
      door,
      providers: gatewayProviders(providers, routes, "JUNO_ADDRESS"),
      plugin: null,
      tools: () => [process.execPath, RELAY, "JUNO_ADDRESS", TOOLS_SERVICE],
      box: { made, address: door.open, governor: { address: "JUNO_ADDRESS", token: channel.token, strip: this.#hidden(providers) } },
      close: () => {
        door.close();
        return Promise.resolve();
      },
    };
  }

  /** The variables the operator's providers name (`{env:NAME}`): their keys. */
  #providerVariables(providers: Providers): string[] {
    const names: string[] = [];
    for (const match of JSON.stringify(providers).matchAll(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g)) if (match[1] !== undefined && match[1] !== "PATH") names.push(match[1]);
    return names;
  }

  /** D-505: what no command OpenCode starts may see: OpenCode's own secrets and the provider keys' variables. */
  #hidden(providers: Providers): string[] {
    return [...new Set([...OPEN_HIDDEN_VARIABLES, ...this.#providerVariables(providers)])];
  }

  /** One input, until OpenCode's agent stops: ended, parked or stopped. */
  async #run(text: string): Promise<EngineOutcome> {
    const server = this.#server;
    if (server === null) return this.#finish("failed", "the session has no OpenCode server");
    let failed: string | null = null;
    try {
      this.#conversation ??= await server.opencode.createSession(this.#settings.cwd, this.#model);
      // Contract 1.3: the instructions as they are now; told to OpenCode only when they changed.
      const instructions = [platform().programs.commandShell === null ? "" : PROMPTS.own_shell, this.#instructions()].filter((text) => text !== "").join("\n\n");
      if (instructions !== this.#instructed) await server.opencode.setInstructions(this.#conversation, instructions);
      this.#instructed = instructions;
      if (!server.opencode.untouched()) throw new EngineError(await this.#undermined(server.opencode));
      await server.opencode.prompt(this.#conversation, text);
      await server.opencode.wait(this.#conversation);
      // D-504: the agent has stopped, so no command of this input may run on: any still running is stopped.
      for (const shell of await server.opencode.runningShells(this.#settings.cwd)) await server.opencode.stopShell(this.#settings.cwd, shell);
      if (this.#halted !== null) throw new EngineError(this.#halted);
      failed = this.#read(await server.opencode.messages(this.#conversation));
    } catch (error: unknown) {
      this.#releaseOutstanding();
      if (!this.#stopping) return this.#close("failed", this.#halted ?? (error instanceof Error ? error.message : String(error)));
    }
    // The agent has stopped: a call whose result never came no longer holds the queue (mode C records it missing).
    this.#releaseOutstanding();
    if (this.#stopping) return this.#close("stopped", "the operator stopped the session");
    if (this.#parked !== null) {
      this.#state = "parked";
      return this.#outcome("parked", this.#parked);
    }
    this.#state = "ended";
    if (failed !== null) {
      // Only this turn failed (contract 1.5, D-663): the conversation is whole, and takes the operator's next input.
      this.#report({ type: "done", state: "failed", reason: failed });
      return { session: this.id, state: "failed", reason: failed, goes_on: true };
    }
    this.#report({ type: "done", state: "ended", reason: null });
    return this.#outcome("ended", null);
  }

  /**
   * Runs one judgement after every earlier one, and after the result of every call allowed before it. Answers the
   * judgement as soon as it is made; the queue goes on only once an allowed call's result is recorded.
   */
  #serial(work: () => Promise<PluginAnswer>): Promise<PluginAnswer> {
    const next = this.#queue.then(work, work);
    this.#queue = next.then(
      (answer) => (answer.decision === "allow" ? this.#waitFor(answer) : undefined),
      () => undefined,
    );
    return next;
  }

  #waitFor(answer: PluginAnswer & { readonly decision: "allow" }): Promise<void> {
    const id = this.#allowedId.get(answer);
    if (id === undefined) return Promise.resolve();
    return new Promise<void>((resolve) => this.#outstanding.set(id, resolve));
  }

  /** Which call each allow was made for. */
  readonly #allowedId = new WeakMap<object, string>();

  #releaseOutstanding(): void {
    for (const close of this.#hosts.values()) close();
    this.#hosts.clear();
    for (const release of this.#outstanding.values()) release();
    this.#outstanding.clear();
  }

  /** A call that did not run, and no journal entry says so: reported once, whichever guard blocked it (D-664). */
  #blocked(call: string, tool: string, reason: string): void {
    if (this.#accounted.has(call)) return;
    this.#accounted.add(call);
    this.#report({ type: "tool_blocked", call, tool, reason });
  }

  /** Records one result with the kernel, in arrival order, then lets the judgement queue go on. */
  #recordResult(result: PluginResult): Promise<void> {
    const work = async (): Promise<void> => {
      try {
        await this.#endShell(result);
        await this.#result(result);
      } finally {
        this.#hosts.get(result.id)?.();
        this.#hosts.delete(result.id);
        this.#outstanding.get(result.id)?.();
        this.#outstanding.delete(result.id);
      }
    };
    const next = this.#results.then(work, work);
    this.#results = next.catch(() => undefined);
    return next;
  }

  /** One call, as the model proposed it: reported once, as the kernel's tool table reads it (OpenCode's names translated; D-533). */
  #proposed(call: Pick<PluginCall, "id" | "tool" | "input">): void {
    if (this.#asked.has(call.id)) return;
    this.#asked.add(call.id);
    const translated = toKernel(call, this.#settings.cwd, this.#tools?.name);
    this.#report({ type: "tool_call", call: call.id, tool: call.tool, input: { tool: translated.tool_name, fields: translated.tool_input } });
  }

  /** The answer to one call, and its report: what the kernel denied is in its journal, any other denial is said here (D-664). */
  async #answer(call: PluginCall, asker: AbortSignal): Promise<PluginAnswer> {
    this.#proposed(call);
    this.#kernelDenied = false;
    const answer = await this.#judge(call, asker);
    if (answer.decision === "deny" && !this.#kernelDenied) this.#blocked(call.id, call.tool, answer.reason);
    this.#accounted.add(call.id);
    return answer;
  }

  /** Something OpenCode ran changed its settings, where it finds JUNO's plugin: nothing of this server is trusted any more. */
  async #undermined(opencode: OpenCodeServer): Promise<string> {
    this.#halted = "a command changed OpenCode's own settings in its sandbox, so JUNO stopped it";
    await opencode.close().catch(() => undefined);
    return this.#halted;
  }

  /** The kernel judges one call; the engine obeys. Never throws: a call it cannot judge is denied. */
  async #judge(call: PluginCall, asker: AbortSignal): Promise<PluginAnswer> {
    if (this.#stopping) return deny("the operator stopped this session, so no call runs");
    if (this.#parked !== null) return deny("this session is parked, waiting for the operator, so no call runs");
    if (this.#state !== "running") return deny(`this session is ${this.#state}, so no call runs`);
    if (asker.aborted) return deny(ASKER_GONE);
    if (this.#server?.opencode.untouched() === false) return deny(await this.#undermined(this.#server.opencode));
    const translated = toKernel(call, this.#settings.cwd, this.#tools?.name);
    const asked = { session_id: this.id, hook_event_name: "PreToolUse", tool_name: translated.tool_name, tool_input: translated.tool_input, tool_use_id: call.id, cwd: this.#settings.cwd };
    let decision: HookDecision;
    try {
      decision = await this.#options.kernel.preToolUse(asked, { asker });
    } catch (error: unknown) {
      return deny(`JUNO failed while judging the call, so it is blocked: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (this.#parked !== null) {
      // The kernel parked the session: the agent is interrupted before the call's denial is answered, so OpenCode does
      // not ask the model again while the session waits for the operator; the call is blocked either way.
      if (this.#server !== null && this.#conversation !== null) await this.#server.opencode.interrupt(this.#conversation).catch(() => undefined);
      return deny(decision.decision === "deny" ? decision.reason : "JUNO parked this session");
    }
    if (this.#stopping) return deny("the operator stopped this session, so no call runs");
    if (decision.decision === "deny") return deny(decision.reason);
    if (asker.aborted) {
      this.#options.kernel.withdraw(asked);
      return deny(ASKER_GONE);
    }
    // `none`: the kernel proceeded with the call as translated; `allow`: as the kernel rebuilt it (a Bash command, D-152).
    const input = fromKernel(call.tool, decision.decision === "allow" ? decision.updatedInput : translated.tool_input, this.#tools?.name);
    if (input === null) return deny("JUNO could not hand this call back to OpenCode as it judged it, so it is blocked");
    if (this.#server?.opencode.untouched() === false) {
      this.#options.kernel.withdraw(asked);
      return deny(await this.#undermined(this.#server.opencode));
    }
    const host = translated.tool_name === "WebFetch" ? hostOf(translated.tool_input["url"]) : null;
    if (host !== null && this.#door !== null) this.#hosts.set(call.id, this.#door.allow(host));
    const answer: PluginAnswer = { decision: "allow", input };
    this.#allowedId.set(answer, call.id);
    return answer;
  }

  /**
   * D-504: a shell command ends with its result. The kernel judges a command as Claude Code runs it, stopped at its
   * timeout; OpenCode instead moves a command still running at its timeout (120 s unless the model names one) to the
   * background and answers at once. Such a command is stopped here, before its result is recorded and before the
   * judgement queue goes on, so no command runs past the result the kernel sees (whose words about the background keep
   * its locks until the session ends, U1). If it cannot be stopped, the whole server is, which stops every command it
   * started, and the session fails.
   */
  async #endShell(result: PluginResult): Promise<void> {
    if (result.tool !== "shell") return;
    const running = StillRunning.safeParse(result.output);
    if (!running.success || this.#server === null) return;
    const server = this.#server;
    try {
      await server.opencode.stopShell(this.#settings.cwd, running.data.output.shellID);
    } catch (error: unknown) {
      this.#halted = `JUNO could not stop a shell command OpenCode moved to the background, so it stopped OpenCode: ${error instanceof Error ? error.message : String(error)}`;
      await server.opencode.close().catch(() => undefined);
    }
  }

  async #result(result: PluginResult): Promise<void> {
    const translated = toKernel({ tool: result.tool, input: result.input }, this.#settings.cwd, this.#tools?.name);
    const done = result.status === "completed";
    await this.#options.kernel.postToolUse({ session_id: this.id, hook_event_name: done ? "PostToolUse" : "PostToolUseFailure", tool_name: translated.tool_name, tool_input: translated.tool_input, tool_use_id: result.id, cwd: this.#settings.cwd, ...(done ? { tool_response: result.output ?? null } : { error: result.output ?? null }) });
    // Its `tool_result` event comes from the journal's record of it (`hookEngineEvents`), as every decision's does.
  }

  /**
   * The session's assistant turns not yet reported: their text and their usage, oldest first. Answers why the last of them
   * failed, or null: the provider's error, or a turn with no words and no call (D-663).
   */
  #read(messages: readonly OpenMessage[]): string | null {
    const turns = messages.flatMap((message) => (message.type === "assistant" && "content" in message && !this.#seen.has(message.id) ? [message] : [])).reverse();
    for (const turn of turns) {
      this.#seen.add(turn.id);
      for (const part of turn.content) {
        if (part.type === "text" && "text" in part && part.text !== "") this.#report({ type: "text", text: part.text });
        // A call OpenCode refused before JUNO was asked (a tool it does not have, an input it does not take).
        if (part.type !== "tool" || !("name" in part) || part.state?.error === undefined || this.#accounted.has(part.id)) continue;
        this.#proposed({ id: part.id, tool: part.name, input: part.state.input ?? {} });
        this.#blocked(part.id, part.name, part.state.error.message);
      }
      // A turn the provider refused counted nothing.
      if (turn.error !== undefined && turn.tokens === undefined) continue;
      const tokens = turn.tokens ?? { input: 0, output: 0 };
      const usage = { tokens_in: tokens.input + (tokens.cache?.write ?? 0), tokens_out: tokens.output + (tokens.reasoning ?? 0), tokens_cached: tokens.cache?.read ?? 0 };
      this.#turns.push(usage);
      this.#report({ type: "usage", ...usage });
      if (typeof turn.cost === "number" && Number.isFinite(turn.cost) && turn.cost >= 0) this.#currency += turn.cost;
    }
    const last = turns.at(-1);
    const answered = last?.content.some((part) => (part.type === "text" && "text" in part && part.text.trim() !== "") || part.type === "tool") ?? false;
    // The newest message is the end of this input: it says why too, when no turn does.
    const end = messages[0];
    const error = last?.error ?? (end?.type === "idle" && "outcome" in end && end.outcome === "failed" ? end.error : undefined);
    if (error === undefined && answered) return null;
    const keys = this.#providerVariables(this.#options.providers()).map((name) => this.#options.key(name) ?? "");
    return turnFailure(`${this.#model.providerID}/${this.#model.id}`, error === undefined ? null : { code: error.status ?? null, said: error.message }, keys);
  }

  /** From now on no call is judged, and no result of one lets go of the project (D-669). */
  #over(): void {
    this.#stopping = true;
    this.#options.kernel.stopping(this.id);
  }

  /** Ends the session for good: its OpenCode server and channel are closed. */
  async #close(state: EngineState, reason: string | null): Promise<EngineOutcome> {
    const server = this.#server;
    this.#server = null;
    this.#over();
    if (server !== null) {
      await server.opencode.close().catch(() => undefined);
      await server.close();
    }
    return this.#finish(state, reason);
  }

  /**
   * The session is over, stopped or failed: its calls let go of the project once nothing of them is alive (D-669), which
   * the outcome does not wait for. A call being judged now is waited for.
   */
  async #letGo(): Promise<void> {
    this.#over();
    await this.#gone;
    this.#releaseOutstanding();
    await Promise.all([this.#queue, this.#results]);
    this.#options.kernel.callsGone(this.id);
  }

  #finish(state: EngineState, reason: string | null): EngineOutcome {
    this.#state = state;
    // A release that fails is the kernel's to have journalled; the stop is over either way.
    if (state !== "ended") this.#letGo().catch(() => undefined);
    this.#report({ type: "done", state, reason });
    this.#unobserve?.();
    this.#unobserve = null;
    return this.#outcome(state, reason);
  }

  #outcome(state: EngineState, reason: string | null): EngineOutcome {
    return { session: this.id, state, reason };
  }
}
