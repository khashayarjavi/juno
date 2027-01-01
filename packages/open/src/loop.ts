import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { EffectiveParameters } from "../../config/src/index.js";
import { HostAddress, type TrajectoryEntry } from "../../contracts/src/index.js";
import { type AgentLauncher, ENGINE_CONTRACT_VERSION, type Engine, HELD_ANSWERS, type EngineDescription, EngineError, type EngineEvent, type EngineOutcome, type EngineSession, type EngineSessionSpec, type EngineState, type EngineUsage, type GivenFile, type PageReader, type ReaderDone, destinationOf, turnFailure } from "../../engine/src/index.js";
import { type EngineBoxes, type HookDecision, hookEngineEvents, withinTools } from "../../mediated/src/index.js";
import { withFiles } from "./attached.js";
import { AskFailed, type Limits, type To, ONE_WAY, type Ways, ask } from "./ask.js";
import { type Clock, machineClock, unlessAborted } from "./clock.js";
import { Commands, ownShell } from "./commands.js";
import { Conversation, type Message } from "./conversation.js";
import { CallFailed } from "./files.js";
import type { Answer, Asked, Effort, Form, Offered, Sampling } from "./forms/form.js";
import { FORM_NAMES, formNamed, keyHeaders } from "./forms/forms.js";
import { LOOP_PARAMETERS, OPEN_CLEAR_PERCENT, OPEN_CONNECT_SECONDS, OPEN_CONTEXT_TOKENS, OPEN_FIRST_SECONDS, OPEN_LINE_CHECK_SECONDS, OPEN_PAGE_BYTES, OPEN_PAGE_SECONDS, OPEN_SEARCH_SERVICES, OPEN_SILENCE_TOLD_SECONDS, OPEN_SILENT_RETRIES, OPEN_KEEP_PERCENT, OPEN_MAX_OUTPUT_TOKENS, OPEN_MAX_TURNS, OPEN_OUTPUT_TOLD_TOKENS, OPEN_REASONING_EFFORT, OPEN_REPAIRS, OPEN_RETRIES, OPEN_RETRY_SECONDS, OPEN_SHORTEN_PERCENT, OPEN_STALL_SECONDS, OPEN_TEMPERATURE, OPEN_TOP_P, OPEN_WAIT_SECONDS } from "./parameters.js";
import { addressRefusal, isOwn } from "./address.js";
import { OpenProvider } from "./providers-file.js";
import { type Read, readCall, writtenCalls } from "./repair.js";
import { type Send, machineSend } from "./send.js";
import { PICTURE_TOKENS, cutAt, sizeOf, toClear, tokensOf } from "./shorten.js";
import { ToolServer } from "./tool-server.js";
import { Tools } from "./tools.js";
import { type FetchPage, pageFetcher } from "./web.js";
import { hostOf, readSearchServices, searchWeb } from "./web-search.js";
import { WORDS, filled, notice, ofCall } from "./words.js";

/**
 * Engine `open` (spec/architecture.md §4.2; Phase 3A Increment 3A.9; D-757): JUNO's own agent loop, for every model but
 * Claude on his plan. The conversation, the providers' connections and their keys live here, in JUNO's own process;
 * reading, searching, editing and web pages are JUNO's own work; only a command runs in a box, and nothing of JUNO is in it.
 *
 * `interceptToolCall`: `#judged`, the one way from a model's call to `Tools.run`. It asks the kernel (mode C,
 * `MediatedSessions.preToolUse`, the same door as Claude's calls), obeys, runs what the kernel judged, and hands the result
 * back. Calls run one after another, in the order the model wrote them.
 */
export const LOOP_ENGINE_VERSION = "1.0.0";
const SEARCH_SERVICES = readSearchServices();

/** The kernel, as this engine reaches it (`MediatedSessions` satisfies it). */
export interface LoopKernel {
  admit(request: unknown): Promise<{ readonly admitted: true; readonly task_id: string } | { readonly admitted: false; readonly failures: readonly string[] }>;
  preToolUse(input: unknown, options?: { readonly asker?: AbortSignal; readonly watched?: boolean }): Promise<HookDecision>;
  withdraw(input: unknown): void;
  postToolUse(input: unknown, how?: { readonly runs?: string | null; readonly ended?: boolean }): Promise<{ readonly recorded: boolean }>;
  commandEnded(sessionId: string, command: string): Promise<void>;
  stopping(sessionId: string): void;
  callsGone(sessionId: string): void;
  addGrants(sessionId: string, grantIds: readonly string[]): { readonly ok: true; readonly added: readonly string[] } | { readonly ok: false; readonly failures: readonly string[] };
}

export type LoopEngineOptions = {
  readonly kernel: LoopKernel;
  /** The kernel's journal: the engine reads its sessions' decisions and parks from it as they are written. */
  readonly journal: { observeEntries(observer: (entry: TrajectoryEntry, payload: Uint8Array) => void): () => void };
  readonly parameters: EffectiveParameters;
  /** The operator's providers as they are now, by id: a session's model is `<provider>/<model>` of one of them. */
  readonly providers: () => Readonly<Record<string, OpenProvider>>;
  /** A provider's key now, by the name its settings give it (`{env:NAME}`). */
  readonly key: (name: string) => string | undefined;
  readonly paid?: (provider: string, model: string) => boolean;
  /** What became of a question by the name of the key it went with: its limit reached, or answered (D-799). */
  readonly limited?: (key: string, reached: boolean) => void;
  /** How many tokens a model takes, where that is known. */
  readonly context?: (provider: string, model: string) => number | null;
  /** Whether a model sees pictures, where its provider's list says so (D-783). */
  readonly sees?: (provider: string, model: string) => boolean | null;
  /** What starts a command, and how its box is made where the machine has them. */
  readonly launcher: AgentLauncher;
  readonly boxes?: EngineBoxes;
  /** JUNO's page reader (D-798): offered to the model where it runs on this computer. */
  readonly reader?: PageReader;
  /** Where conversations are kept, by the id the service gives each; null: in memory alone. */
  readonly conversations: string | null;
  /** How providers and pages are reached; the machine's own way, unless a test stands in (D-002). */
  readonly send?: Send;
  readonly fetchPage?: FetchPage;
  readonly clock?: Clock;
  /** The ways to a provider, and the log of each question (D-768); without them, straight to it and unlogged. */
  readonly ways?: Ways;
};

const Settings = z.strictObject({ cwd: HostAddress, session: z.record(z.string(), z.unknown()) });
const Resume = z.strictObject({ grants: z.array(z.string().min(1)).optional(), answered: z.strictObject({ answer: z.enum(HELD_ANSWERS), call: z.string().nullable() }).optional() });
const REFERENCE = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** THE judgement of where and how a provider is asked (D-413), or why it cannot be. */
export function providerWay(id: string, provider: OpenProvider, key: (name: string) => string | undefined): { readonly form: Form; readonly base: string; readonly headers: Readonly<Record<string, string>>; readonly secrets: readonly string[]; readonly own: boolean } {
  const settings = provider.settings ?? {};
  const refuse = (why: string): never => {
    throw new EngineError(`the provider ${id} cannot be asked: ${why}`);
  };
  const form = formNamed(provider.form) ?? refuse(`JUNO does not know the form ${JSON.stringify(provider.form)}; it knows ${FORM_NAMES.join(", ")}`);
  const base = typeof settings["baseURL"] === "string" ? URL.parse(settings["baseURL"]) : null;
  if (base === null) return refuse("its settings give no plain https address (baseURL)");
  const wrong = addressRefusal(base);
  if (wrong !== null) return refuse(wrong);
  const secrets: string[] = [];
  const read = (text: string): string => text.replace(REFERENCE, (_whole, name: string) => {
    const value = key(name) ?? "";
    if (value === "") refuse(`its key ${name} is not in JUNO`);
    secrets.push(value);
    return value;
  });
  const given = typeof settings["apiKey"] === "string" ? read(settings["apiKey"]) : "";
  const own = settings["headers"];
  const more = typeof own === "object" && own !== null ? Object.fromEntries(Object.entries(own).flatMap(([name, value]) => (typeof value === "string" ? [[name.toLowerCase(), read(value)]] : []))) : {};
  // A server on this computer may need no key: then none is sent, not an empty one.
  return { form, base: base.href.replace(/\/+$/, ""), headers: { ...keyHeaders(form, given), ...more }, secrets, own: isOwn(base) };
}

/** Forms whose providers take a picture's and a PDF's own bytes, whatever their list says. */
const OWN_FILE_FORMS: readonly string[] = ["anthropic", "gemini"];

export class LoopEngine implements Engine {
  readonly #options: LoopEngineOptions;
  /** Models that refused a picture while this service ran. */
  readonly #refusedPictures = new Set<string>();

  constructor(options: LoopEngineOptions) {
    for (const [id, provider] of Object.entries(options.providers())) {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new EngineError(`engine open's provider id ${JSON.stringify(id)} must be lower-case letters, digits, - and _`);
      OpenProvider.parse(provider);
    }
    this.#options = options;
  }

  describe(): EngineDescription {
    const named = Object.entries(this.#options.providers()).flatMap(([provider, { models }]) => Object.keys(models).map((model) => ({ provider, model })));
    const text = ({ provider, model }: { readonly provider: string; readonly model: string }): string => `${provider}/${model}`;
    return {
      name: "open",
      version: LOOP_ENGINE_VERSION,
      contract: ENGINE_CONTRACT_VERSION,
      models: named.map(text).sort(),
      paid: named.filter(({ provider, model }) => this.#options.paid?.(provider, model) === true).map(text).sort(),
      files: true,
      sees: Object.fromEntries(named.flatMap((each) => {
        const sees = this.sees(each.provider, each.model);
        return sees === null ? [] : [[text(each), sees]];
      })),
      takes_pdf: named.filter((each) => this.takesPdf(each.provider)).map(text).sort(),
      interceptToolCall: "JUNO's own loop hands every tool call of the model to the kernel (mode C's judgement) before anything of it is done, and does only what the kernel judged; there is no other way to a tool",
      parameters: LOOP_PARAMETERS,
      instructions: true,
      tools: true,
      conversations: true,
    };
  }

  /** Contract 1.10 (D-795): a deleted conversation's file goes. */
  forget(names: readonly string[]): Promise<void> {
    return Promise.resolve().then(() => {
      if (this.#options.conversations !== null) for (const name of names) Conversation.forget(this.#options.conversations, name);
    });
  }

  start(session: EngineSessionSpec): Promise<EngineSession> {
    if (this.model(session.model) === null) return Promise.reject(new EngineError(this.noModel(session.model)));
    const settings = Settings.safeParse(session.settings);
    if (!settings.success) return Promise.reject(new EngineError(`engine open takes the settings { cwd, session }: ${settings.error.message}`));
    return Promise.resolve(new LoopSession(this.#options, this, session, settings.data));
  }

  /** THE reading of a session's model, `<provider>/<model>` of the operator's providers; or null. */
  model(name: string): { readonly provider: string; readonly id: string; readonly configured: OpenProvider } | null {
    const slash = name.indexOf("/");
    const [provider, id] = slash > 0 ? [name.slice(0, slash), name.slice(slash + 1)] : ["", ""];
    const providers = this.#options.providers();
    const configured = Object.hasOwn(providers, provider) ? providers[provider] : undefined;
    return configured === undefined || !Object.hasOwn(configured.models, id) ? null : { provider, id, configured };
  }

  /** THE judgement of whether a model sees pictures, within a running service (D-413, D-783); null: nobody has said. */
  sees(provider: string, model: string): boolean | null {
    if (this.#refusedPictures.has(`${provider}/${model}`)) return false;
    return this.#options.sees?.(provider, model) ?? (this.takesPdf(provider) ? true : null);
  }

  takesPdf(provider: string): boolean {
    const providers = this.#options.providers();
    return OWN_FILE_FORMS.includes((Object.hasOwn(providers, provider) ? providers[provider]?.form : undefined) ?? "");
  }

  refusedPictures(model: string): void {
    this.#refusedPictures.add(model);
  }

  noModel(name: string): string {
    return `engine open has no model ${JSON.stringify(name)}; a session names <provider>/<model> of the operator's providers (${this.describe().models.join(", ")})`;
  }
}

/** What a file weighs in a question, for the estimate the conversation is shortened by. */
const tokensOfFile = (file: GivenFile): number => (file.kind === "picture" ? PICTURE_TOKENS : tokensOf(file.text ?? ""));

/** English and code have three to four letters a token (`tokensOf`); the lower one, so that a result surely fits. */
const LETTERS_A_TOKEN = 3;

/** Why the calls after one did not run. */
type Halt = "parked" | "stopped" | null;
/** What became of a call; `wrong`: it named a tool nobody knows. */
type Called = Halt | "wrong";

class LoopSession implements EngineSession {
  readonly id: string;
  readonly #options: LoopEngineOptions;
  readonly #engine: LoopEngine;
  readonly #settings: z.output<typeof Settings>;
  readonly #parameters: EffectiveParameters;
  readonly #spec: EngineSessionSpec;
  readonly #conversation: Conversation;
  readonly #commands: Commands;
  readonly #tools: Tools;
  readonly #events: EngineEvent[] = [];
  readonly #listeners = new Set<() => void>();
  readonly #turns: { readonly tokens_in: number; readonly tokens_out: number; readonly tokens_cached: number }[] = [];
  /** Every call's id so far: the kernel takes one once. */
  readonly #ids = new Set<string>();
  /** What he said while the model was at work, for its next turn. */
  #steered: string[] = [];
  #model: string;
  #state: EngineState = "ready";
  #admitted = false;
  #stopping = false;
  #parked: string | null = null;
  #kernelDenied = false;
  #abort = new AbortController();
  #partial = "";
  /** What a search service tells this conversation's searches from others by: it names nobody. */
  readonly #searches = randomUUID();
  readonly #searchedAt = new Set<string>();
  #server: Promise<ToolServer | null> | null = null;
  #unobserve: (() => void) | null = null;
  /** What the kernel is told of commands that ended, one after another. */
  #ends: Promise<unknown> = Promise.resolve();
  /** The turn at work, so a stop is over only once nothing of it goes on. */
  #work: Promise<unknown> = Promise.resolve();
  /** How the provider counts what JUNO estimates, by the last answer. */
  #ratio = 1;
  /** What a provider's refusal taught of the model's context. */
  #learnt: { readonly model: string; readonly tokens: number } | null = null;

  constructor(options: LoopEngineOptions, engine: LoopEngine, spec: EngineSessionSpec, settings: z.output<typeof Settings>) {
    this.id = spec.id;
    this.#options = options;
    this.#engine = engine;
    this.#spec = spec;
    this.#settings = settings;
    this.#model = spec.model;
    this.#parameters = spec.parameters ?? options.parameters;
    this.#conversation = new Conversation(options.conversations === null || spec.conversation === undefined ? null : Conversation.fileIn(options.conversations, spec.conversation), WORDS.conversation);
    const clock = options.clock ?? machineClock;
    this.#commands = new Commands({ launcher: options.launcher, cwd: settings.cwd, clock, ...(options.boxes === undefined ? {} : { boxes: options.boxes }) });
    this.#tools = new Tools({
      cwd: settings.cwd,
      parameters: this.#parameters,
      service: options.parameters,
      commands: this.#commands,
      clock,
      fetchPage: options.fetchPage ?? pageFetcher(),
      searchWeb: (query, allowed, signal) => this.#searched(query, allowed, signal),
      server: () => this.#toolServer(),
      // As much as stays whole when the conversation is shortened, at three letters a token.
      room: () => Math.floor(((this.#context(this.#engine.model(this.#model), this.#model) * this.#parameters.read(OPEN_KEEP_PERCENT)) / 100) * LETTERS_A_TOKEN),
      commandOver: (id) => {
        this.#ends = this.#ends.then(() => options.kernel.commandEnded(this.id, id)).catch(() => undefined);
      },
    });
  }

  async send(input: string, files: readonly string[] = []): Promise<EngineOutcome> {
    if (["stopped", "refused", "failed"].includes(this.#state)) return this.#outcome(this.#state, "the session has ended");
    if (this.#state === "running" || this.#state === "parked") throw new EngineError(`session ${this.id} is ${this.#state}; ${this.#state === "parked" ? "resume it first" : "wait for its outcome"}`);
    if (!this.#admitted) {
      const admission = await this.#options.kernel.admit({ ...this.#settings.session, session_id: this.id });
      if (!admission.admitted) {
        this.#state = "refused";
        return this.#outcome("refused", admission.failures.join("; "));
      }
      this.#admitted = true;
    }
    this.#unobserve ??= this.#options.journal.observeEntries((entry, bytes) => {
      if (entry.task_id !== `session-${this.id}`) return;
      const { events, parked } = hookEngineEvents(entry, bytes);
      if (events.some((event) => event.type === "tool_decision" && event.decision !== "allow")) this.#kernelDenied = true;
      this.#report(...events);
      if (parked !== null) this.#parked = parked;
    });
    return this.#run(input, files);
  }

  async resume(state: Readonly<Record<string, unknown>>): Promise<EngineOutcome> {
    if (this.#state !== "parked") throw new EngineError(`session ${this.id} is ${this.#state}; only a parked session resumes`);
    const parsed = Resume.safeParse(state);
    if (!parsed.success) throw new EngineError(`engine open resumes with { grants?, answered? }: ${parsed.error.message}`);
    if (parsed.data.grants !== undefined && parsed.data.grants.length > 0) {
      const added = this.#options.kernel.addGrants(this.id, parsed.data.grants);
      if (!added.ok) throw new EngineError(`the kernel refused the grants: ${added.failures.join("; ")}`);
    }
    const { answered } = parsed.data;
    const words = answered === undefined ? filled(WORDS.resume, { reason: this.#parked ?? "parked" }) : filled(WORDS.answered[answered.answer], { call: answered.call === null ? WORDS.answered.that_call : JSON.stringify(answered.call) });
    this.#parked = null;
    return this.#run(words);
  }

  /** Contract 1.6: what he says while the model is at work reaches it with its next turn. False: it is at rest, so it is to be sent. */
  steer(input: string): boolean {
    if (this.#state !== "running" || this.#stopping) return false;
    this.#steered.push(input);
    return true;
  }

  /** Contract 1.6: the words of the answer that is being written. */
  partial(): string {
    return this.#partial;
  }

  switchModel(name: string): Promise<void> {
    if (this.#engine.model(name) === null) return Promise.reject(new EngineError(this.#engine.noModel(name)));
    if (this.#state === "running") return Promise.reject(new EngineError(`session ${this.id} is running; switch its model when its turn has ended`));
    this.#model = name;
    this.#ratio = 1;
    return Promise.resolve();
  }

  async stop(): Promise<EngineOutcome> {
    this.#over();
    this.#abort.abort();
    if (this.#state === "running") await this.#work.catch(() => undefined);
    else if (this.#state !== "stopped") this.#finish("stopped", "the operator stopped the session");
    return this.#outcome("stopped", "the operator stopped the session");
  }

  usage(): EngineUsage {
    return { tokens: this.#turns.reduce((sum, turn) => sum + turn.tokens_in + turn.tokens_out + turn.tokens_cached, 0), currency: 0, turns: this.#turns.length };
  }

  events(): readonly EngineEvent[] {
    return [...this.#events];
  }

  observe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #tell(): void {
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch {
        // The listener's own.
      }
    }
  }

  #report(...events: EngineEvent[]): void {
    if (events.length === 0) return;
    this.#events.push(...events);
    this.#tell();
  }

  /** One web search. He is told which service gets its words, before it does, the first time each is asked. */
  #searched(query: string, allowed: readonly string[], signal: AbortSignal): Promise<string> {
    const p = this.#parameters;
    const { send = machineSend, ways = ONE_WAY, clock = machineClock } = this.#options;
    const limit = { connectSeconds: p.read(OPEN_CONNECT_SECONDS), seconds: p.read(OPEN_PAGE_SECONDS), checkSeconds: p.read(OPEN_LINE_CHECK_SECONDS), bytes: p.read(OPEN_PAGE_BYTES) };
    return searchWeb(query, p.read(OPEN_SEARCH_SERVICES).split(" "), allowed, limit, { services: SEARCH_SERVICES, send, ways, clock, session: this.#searches }, signal, (service) => {
      if (this.#searchedAt.has(service.id)) return;
      this.#searchedAt.add(service.id);
      this.#notice(notice("searches", { service: service.title, host: hostOf(service) }));
    });
  }

  #notice(text: string): void {
    this.#report({ type: "notice", text });
  }

  #run(input: string, files: readonly string[] = []): Promise<EngineOutcome> {
    this.#state = "running";
    this.#abort = new AbortController();
    const work = this.#turnsOf(input, files);
    this.#work = work;
    return work;
  }

  /** One input, until the model is done, a call parks the session or he stops it. */
  async #turnsOf(input: string, attached: readonly string[]): Promise<EngineOutcome> {
    let failed: string | null = null;
    try {
      const record = this.#conversation.length === 0 ? (this.#spec.earlier?.() ?? "") : "";
      if (record !== "") this.#notice(notice("earlier"));
      // With JUNO's record of the conversation go the files said in it: the engine's own record of them is gone too.
      const files = [...new Set([...(record === "" ? [] : (this.#spec.earlierFiles?.() ?? [])), ...attached])].flatMap((id) => {
        const file = this.#spec.file?.(id) ?? null;
        return file === null ? [] : [{ id, name: file.name, tokens: tokensOfFile(file) }];
      });
      this.#conversation.add({ role: "user", text: record === "" ? input : filled(WORDS.earlier, { record, input }), ...(files.length === 0 ? {} : { files }) });
      await this.#tools.look();
      failed = await this.#loop();
    } catch (error: unknown) {
      if (!this.#stopping) failed = this.#why(error);
    }
    this.#partial = "";
    await this.#settle();
    if (this.#stopping) return this.#finish("stopped", "the operator stopped the session");
    if (this.#parked !== null) {
      this.#state = "parked";
      return this.#outcome("parked", this.#parked);
    }
    this.#state = "ended";
    if (failed !== null) {
      // Only this turn failed (D-663): the conversation is whole, and takes his next input.
      this.#report({ type: "done", state: "failed", reason: failed });
      return { session: this.id, state: "failed", reason: failed, goes_on: true };
    }
    this.#report({ type: "done", state: "ended", reason: null });
    return this.#outcome("ended", null);
  }

  /** No command outlives the turn it was started in, and the kernel has heard of each end (D-504, D-757). */
  async #settle(): Promise<void> {
    this.#conversation.settle();
    // Stopped: `#finish` ends them all, and waits for none before it says so (D-669).
    if (this.#stopping) return;
    for (const id of this.#commands.alive) await this.#commands.end(id);
    await this.#ends;
  }

  /** Why the last turn gave nothing, for him. */
  #why(error: unknown): string {
    if (error instanceof AskFailed) return turnFailure(this.#model, { code: error.code, said: error.message }, error.secrets);
    return error instanceof Error ? error.message : String(error);
  }

  /** The turns; answers why the last gave nothing, or null. */
  async #loop(): Promise<string | null> {
    const most = this.#parameters.read(OPEN_MAX_TURNS);
    const own = new Set(WORDS.tools.map(({ name }) => name));
    let wrong = 0;
    for (let turn = 1; ; turn += 1) {
      for (const text of this.#steered.splice(0)) this.#conversation.add({ role: "user", text });
      const last = turn >= most;
      const offered = await this.#offered();
      const { answer, by, form } = await this.#ask(offered, !last);
      if (this.#stopping) return null;
      const usage = answer.usage ?? { tokens_in: 0, tokens_out: 0, tokens_cached: 0 };
      this.#turns.push(usage);
      const written = answer.calls.length === 0 && !last ? writtenCalls(answer.text, offered) : null;
      const text = written?.text ?? answer.text;
      const raw = written?.calls ?? answer.calls;
      const reads = raw.map((call, index) => this.#named(readCall(call, offered, own, answer.end === "length" && index === raw.length - 1)));
      const changed = written !== null || reads.some((read, index) => read.repaired || read.wrong !== null || read.id !== raw[index]?.id);
      this.#partial = "";
      if (text !== "") this.#report({ type: "text", text });
      this.#report({ type: "usage", ...usage });
      this.#conversation.add({ role: "assistant", text, calls: reads.map(({ id, name, input }) => ({ id, name, input })), by, ...(answer.kept === undefined || (changed && form.keepsCalls) ? {} : { kept: answer.kept }) });
      if (answer.end === "withheld") this.#notice(notice("withheld", { model: this.#model }));
      else if (answer.end === "length") this.#notice(notice("cut", { model: this.#model }));
      if (reads.length === 0) {
        if (this.#steered.length > 0) continue;
        return text.trim() === "" && answer.end !== "withheld" ? turnFailure(this.#model, null) : null;
      }
      if (reads.some(({ wrong: why }) => why !== null)) this.#notice(notice("sent_back", { model: this.#model }));
      else if (written !== null || reads.some(({ repaired }) => repaired)) this.#notice(notice("repaired", { model: this.#model }));
      let right = false;
      let halt: Halt = last ? "stopped" : null;
      for (const read of reads) {
        if (halt === null) {
          const called = await this.#call(read);
          if (called !== "wrong") halt = called;
          right ||= called !== "wrong" && read.wrong === null;
        } else this.#answered(read, ofCall("not_reached"), true);
      }
      wrong = right ? 0 : wrong + 1;
      if (halt !== null) return null;
      if (wrong > this.#parameters.read(OPEN_REPAIRS)) return notice("gave_up", { model: this.#model, times: wrong });
    }
  }

  /** A call under an id no other call of this session has: some servers number the calls of every answer alike. */
  #named(read: Read): Read {
    const id = read.id === "" || this.#ids.has(read.id) ? `call_${randomBytes(6).toString("hex")}` : read.id;
    this.#ids.add(id);
    return { ...read, id };
  }

  /** The tools the model is told of: those its agent may use, and those of JUNO's tool server. */
  async #offered(): Promise<readonly Offered[]> {
    const given = this.#settings.session["tools"];
    const tools = Array.isArray(given) ? given.filter((tool): tool is string => typeof tool === "string") : undefined;
    const server = await this.#toolServer();
    const reader = this.#reader();
    return [...WORDS.tools.filter(({ name }) => withinTools(tools, name === "MultiEdit" ? "Patch" : name)), ...(reader !== null && withinTools(tools, "WebFetch") ? [reader.tool] : []), ...(server?.tools ?? []).filter(({ name }) => withinTools(tools, server?.named(name) ?? name))];
  }

  #reader(): PageReader | null {
    const { reader } = this.#options;
    return reader === undefined || reader.unavailable !== null ? null : reader;
  }

  #toolServer(): Promise<ToolServer | null> {
    const { tools } = this.#spec;
    if (tools?.connect === undefined) return Promise.resolve(null);
    const { connect, name } = tools;
    this.#server ??= ToolServer.open(name, connect());
    return this.#server.then((server) => {
      if (server?.ended !== true) return server;
      this.#server = null;
      return this.#toolServer();
    }, (error: unknown) => {
      this.#server = null;
      throw new EngineError(`JUNO's tool server did not answer: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  #sampling(): Sampling {
    const parameters = this.#parameters;
    const [temperature, topP, output, effort] = [parameters.read(OPEN_TEMPERATURE), parameters.read(OPEN_TOP_P), parameters.read(OPEN_MAX_OUTPUT_TOKENS), parameters.read(OPEN_REASONING_EFFORT)];
    return { temperature: temperature < 0 ? null : temperature, topP: topP < 0 ? null : topP, output: output === 0 ? null : output, outputTold: parameters.read(OPEN_OUTPUT_TOLD_TOKENS), effort: effort === "provider" ? null : (effort as Effort) };
  }

  #system(model: { readonly provider: string; readonly id: string; readonly configured: OpenProvider }): string {
    return [filled(WORDS.who, { model: model.id, provider: model.configured.name ?? model.provider }), filled(WORDS.system.join("\n"), { folder: this.#settings.cwd }), ...(ownShell() ? [WORDS.own_shell] : []), this.#spec.instructions?.() ?? ""].filter((text) => text !== "").join("\n\n");
  }

  /** One answer of the model as it is now; a conversation too long for it is shortened, before it is sent or once the provider says so. */
  async #ask(tools: readonly Offered[], mayCall: boolean): Promise<{ readonly answer: Answer; readonly by: string; readonly form: Form }> {
    const model = this.#engine.model(this.#model);
    if (model === null) throw new EngineError(this.#engine.noModel(this.#model));
    const { form, base, headers, secrets, own } = providerWay(model.provider, model.configured, this.#options.key);
    const by = this.#model;
    // The key this question goes with, whatever he chooses while it is asked (D-799).
    const reference = model.configured.settings?.["apiKey"];
    const keyed = typeof reference === "string" ? /^\{env:([A-Za-z0-9_]+)\}$/.exec(reference)?.[1] : undefined;
    const heard = (reached: boolean): void => void (keyed === undefined ? undefined : this.#options.limited?.(keyed, reached));
    const to: To = { form, base, headers, model: model.id, own, secrets };
    const system = this.#system(model);
    const beside = tokensOf(system) + tokensOf(JSON.stringify(tools));
    let pictured = false;
    const say = (messages: readonly Message[], calls: boolean): Promise<Answer> => {
      // His files go in as this model takes them, made anew for each question (D-783).
      const sent = withFiles(messages, { place: destinationOf("open", by), sees: this.#engine.sees(model.provider, model.id) !== false, pdf: this.#engine.takesPdf(model.provider) }, (id) => this.#spec.file?.(id) ?? null);
      pictured = sent.some((message) => message.role === "user" && message.media?.some((each) => each.kind === "picture") === true);
      return ask(to, { model: model.id, system, messages: sent, tools, mayCall: calls, sampling: this.#sampling() } satisfies Asked, this.#options.send ?? machineSend, this.#limits(), this.#abort.signal, { partial: (text) => { this.#partial = text; this.#tell(); }, notice: (text) => this.#notice(text), limit: () => heard(true) }, this.#options.clock, this.#options.ways).then((answer) => {
        heard(false);
        return answer;
      });
    };
    for (let tries = 0; ; tries += 1) {
      await this.#makeRoom(model, by, beside, (messages) => say(messages, false));
      const estimate = this.#estimate(beside);
      try {
        const answer = await say(this.#conversation.messages(by), mayCall);
        const counted = answer.usage === null ? 0 : answer.usage.tokens_in + answer.usage.tokens_cached;
        if (counted > 0) this.#ratio = Math.min(4, Math.max(0.25, (this.#ratio * counted) / estimate));
        return { answer, by, form };
      } catch (error: unknown) {
        if (!(error instanceof AskFailed) || tries >= 3) throw error;
        if (error.overflow) this.#learnt = { model: by, tokens: Math.floor(estimate * 0.8) };
        // A model nobody knew to be blind refused a question with a picture: asked once more without it, and he is told.
        else if (error.code === 400 && pictured && this.#engine.sees(model.provider, model.id) === null) {
          this.#engine.refusedPictures(by);
          this.#notice(notice("blind", { model: by }));
        }
        // What the provider kept with its answers no longer fits them, or it is another now: asked once more without it.
        else if (error.code !== 400 || !this.#conversation.unkeep()) throw error;
      }
    }
  }

  #limits(): Limits {
    const parameters = this.#parameters;
    return { retries: parameters.read(OPEN_RETRIES), retrySeconds: parameters.read(OPEN_RETRY_SECONDS), waitSeconds: parameters.read(OPEN_WAIT_SECONDS), stallSeconds: parameters.read(OPEN_STALL_SECONDS), connectSeconds: parameters.read(OPEN_CONNECT_SECONDS), firstSeconds: parameters.read(OPEN_FIRST_SECONDS), silentRetries: parameters.read(OPEN_SILENT_RETRIES), silenceToldSeconds: parameters.read(OPEN_SILENCE_TOLD_SECONDS), lineCheckSeconds: parameters.read(OPEN_LINE_CHECK_SECONDS) };
  }

  /** How many tokens the next question has, as the provider counts them. */
  #estimate(beside: number): number {
    return Math.ceil((beside + this.#conversation.sent().reduce((sum, { message }) => sum + sizeOf(message), 0) + tokensOf(this.#conversation.summary ?? "")) * this.#ratio);
  }

  /** How many tokens the model takes, by what is known of it and what its provider's refusals taught. */
  #context(model: { readonly provider: string; readonly id: string } | null, by: string): number {
    const known = (model === null ? null : this.#options.context?.(model.provider, model.id)) ?? this.#parameters.read(OPEN_CONTEXT_TOKENS);
    return this.#learnt?.model === by ? Math.min(known, this.#learnt.tokens) : known;
  }

  /** Shortens the conversation where it nears what the model takes: older results first, then its beginning. */
  async #makeRoom(model: { readonly provider: string; readonly id: string }, by: string, beside: number, say: (messages: readonly Message[]) => Promise<Answer>): Promise<void> {
    const parameters = this.#parameters;
    const context = this.#context(model, by);
    const share = (percent: number): number => (context * percent) / 100;
    const keep = share(parameters.read(OPEN_KEEP_PERCENT)) / this.#ratio;
    const from = (): number => this.#conversation.sent()[0]?.at ?? this.#conversation.length;
    if (this.#estimate(beside) > share(parameters.read(OPEN_CLEAR_PERCENT))) {
      const cleared = toClear(this.#conversation, keep, WORDS.conversation.cleared);
      if (cleared.length > 0) {
        this.#conversation.shorten({ messages: from(), summary: null, cleared });
        this.#notice(notice("cleared", { model: by }));
      }
    }
    if (this.#estimate(beside) <= share(parameters.read(OPEN_SHORTEN_PERCENT))) return;
    const cut = cutAt(this.#conversation, keep);
    if (cut === null) return;
    const old = this.#conversation.messages(by).slice(0, cut - from() + (this.#conversation.summary === null ? 0 : 1));
    if (old.length === 0) return;
    let summary = "";
    try {
      const answer = await say([...old, { role: "user", text: WORDS.summarise }]);
      summary = answer.text.trim();
      if (answer.usage !== null) {
        this.#turns.push(answer.usage);
        this.#report({ type: "usage", ...answer.usage });
      }
    } catch (error: unknown) {
      if (!(error instanceof AskFailed) || this.#stopping || !(error.overflow || error.refused)) throw error;
    }
    this.#partial = "";
    // The model could not: what he said himself stays, as much of it as fits.
    if (summary === "") summary = old.flatMap((message) => (message.role === "user" ? [message.text] : [])).join("\n\n").slice(-Math.floor(keep));
    this.#conversation.shorten({ messages: cut, summary, cleared: [] });
    this.#notice(notice("shortened", { model: by }));
  }

  /** The end of one call, as the model reads it. */
  #answered(read: Read, text: string, failed: boolean): void {
    this.#conversation.add({ role: "tool", call: read.id, name: read.name, text, failed });
  }

  /** One call of the model: judged, done and answered. */
  async #call(read: Read): Promise<Called> {
    const reader = this.#reader();
    if (reader !== null && read.name === reader.tool.name && read.wrong === null) return this.#read(reader, read);
    const { tool, input, refused } = await this.#asking(read);
    this.#report({ type: "tool_call", call: read.id, tool, input: { tool, fields: input } });
    if (refused !== null) {
      this.#report({ type: "tool_blocked", call: read.id, tool, reason: refused });
      this.#answered(read, refused, true);
      return null;
    }
    return this.#judged(read, tool, input);
  }

  /**
   * The page reader's one call (D-798): each address, and a file it saves, is a call of its own at THE door, and the
   * model is answered once. A call that is held or stopped ends the reading there.
   */
  async #read(reader: PageReader, read: Read): Promise<Called> {
    let called: Called = null;
    let number = 0;
    let done: ReaderDone;
    try {
      done = await reader.read(read.input, {
        signal: this.#abort.signal,
        path: (given) => this.#tools.asked(given),
        write: (path, content) => this.#tools.put(path, content),
        judged: async (tool, input, work) => {
          if (called === "stopped" || called === "parked") return { text: ofCall(called === "stopped" ? "stopped" : "parked", { reason: this.#parked ?? "" }), failed: true };
          number += 1;
          const one = { ...read, id: `${read.id}-${String(number)}`, name: tool, input };
          this.#report({ type: "tool_call", call: one.id, tool, input: { tool, fields: input } });
          let answer: ReaderDone = { text: ofCall("stopped"), failed: true };
          const ended = await this.#judged(one, tool, input, work, (text, failed) => (answer = { text, failed }));
          if (ended !== null) called = ended;
          return answer;
        },
      });
    } catch (error: unknown) {
      done = { text: ofCall("failed", { why: error instanceof Error ? error.message : String(error) }), failed: true };
    }
    this.#answered(read, done.text, done.failed);
    return this.#stopping ? "stopped" : called;
  }

  async #asking(read: Read): Promise<{ readonly tool: string; readonly input: Readonly<Record<string, unknown>>; readonly refused: string | null }> {
    if (read.wrong !== null) return { tool: read.name, input: read.input, refused: read.wrong };
    try {
      return { ...this.#tools.asking(read.name, read.input, await this.#toolServer()), refused: null };
    } catch (error: unknown) {
      if (!(error instanceof CallFailed)) throw error;
      return { tool: read.name, input: read.input, refused: error.message };
    }
  }

  /** THE door: nothing of a call is done but what the kernel allowed for it. */
  async #judged(read: Read, tool: string, input: Readonly<Record<string, unknown>>, work?: () => Promise<ReaderDone>, answered: (text: string, failed: boolean) => void = (text, failed) => this.#answered(read, text, failed)): Promise<Called> {
    const { kernel } = this.#options;
    const { signal } = this.#abort;
    const about = { session_id: this.id, tool_name: tool, tool_use_id: read.id, cwd: this.#settings.cwd };
    const asked = { ...about, hook_event_name: "PreToolUse", tool_input: input };
    this.#kernelDenied = false;
    const known = await this.#offered();
    const nobodys = !WORDS.tools.some(({ name }) => name === read.name) && !known.some(({ name }) => name === read.name);
    const judging = kernel.preToolUse(asked, { asker: signal, watched: true });
    const decision = await unlessAborted(signal, judging);
    if (decision === null || this.#stopping) {
      // Stopped: nothing of the call is done, whatever the kernel comes to, and its lock goes once that is known.
      const over = judging.then(({ decision: said }) => void (said === "deny" || kernel.withdraw(asked)), () => undefined);
      this.#ends = Promise.all([this.#ends, over]).then(() => undefined);
      answered(ofCall("stopped"), true);
      return "stopped";
    }
    // The kernel parks a tool nobody knows, and nobody can approve one: the model wrote a wrong name, and is told so.
    if (nobodys) this.#parked = null;
    if (this.#parked !== null) {
      answered(ofCall("parked", { reason: this.#parked }), true);
      return "parked";
    }
    if (decision.decision === "deny") {
      if (!this.#kernelDenied) this.#report({ type: "tool_blocked", call: read.id, tool, reason: decision.reason });
      const unknown = known.some(({ name }) => name === read.name) ? [] : [ofCall("unknown", { tool: read.name, tools: known.map(({ name }) => name).join(", ") })];
      answered([ofCall("denied", { reason: decision.reason }), ...unknown].join("\n"), true);
      return nobodys ? "wrong" : null;
    }
    const judged = decision.decision === "allow" ? decision.updatedInput : input;
    let done: { readonly text: string; readonly failed: boolean; readonly runs?: string };
    try {
      done = work === undefined ? await this.#tools.run(tool, judged, signal, decision.decision === "allow" ? decision.reaches : decision.searches) : await work();
    } catch (error: unknown) {
      done = { text: error instanceof CallFailed ? error.message : ofCall("failed", { why: error instanceof Error ? error.message : String(error) }), failed: true };
    }
    await kernel.postToolUse({ ...about, tool_input: judged, ...(done.failed ? { hook_event_name: "PostToolUseFailure", error: done.text } : { hook_event_name: "PostToolUse", tool_response: done.text }) }, done.runs === undefined ? { ended: true } : { runs: done.runs });
    if (tool === "TodoWrite" && !done.failed) this.#report({ type: "todos", todos: todosOf(judged["todos"]) });
    answered(done.text, done.failed);
    return this.#stopping ? "stopped" : null;
  }

  /** From now on no call is judged, and no result of one lets go of the project (D-669). */
  #over(): void {
    this.#stopping = true;
    this.#options.kernel.stopping(this.id);
  }

  #finish(state: EngineState, reason: string | null): EngineOutcome {
    this.#state = state;
    this.#over();
    // Its calls let go of the project once nothing of them is alive (D-669), which the outcome does not wait for.
    const gone = this.#commands.close().then(() => this.#ends).finally(() => this.#options.kernel.callsGone(this.id));
    gone.catch(() => undefined);
    void this.#server?.then((server) => server?.close(), () => undefined);
    this.#report({ type: "done", state, reason });
    this.#unobserve?.();
    this.#unobserve = null;
    return this.#outcome(state, reason);
  }

  #outcome(state: EngineState, reason: string | null): EngineOutcome {
    return { session: this.id, state, reason };
  }
}

const Todos = z.array(z.object({ content: z.string(), status: z.enum(["pending", "in_progress", "completed", "cancelled"]) }));
const todosOf = (given: unknown): z.output<typeof Todos> => Todos.safeParse(given).data ?? [];
