import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ParameterRegistry, ParameterStore, defineParameter } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import type { EngineDescription, EngineEvent, EngineOutcome, EngineSession, EngineSessionSpec } from "../../engine/src/index.js";
import { ROUTER_DEFAULT_ENGINE, ROUTER_DEFAULT_MODEL, ROUTER_PARAMETERS, readModelCatalogue } from "../../router/src/index.js";
import { type ChangeKeeper, type DraftAnswer, type ManagerOptions, type ProviderControl, type ProviderOffer, type ProviderView, SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, type ServiceClient, SessionManager, connectService, layerJournal, readTrustLevels, sessionAccess } from "../../service/src/index.js";
import { ScriptEngine, scriptRegistry } from "../../service/test/index.js";

/**
 * The stage the app's tests play on: JUNO's real service (the session manager on a test journal, the Service API over
 * its own socket) and an engine that plays a written part (D-002). A test says what the engine does for each message,
 * and lets it go on step by step, so nothing here waits for a clock (D-465).
 */
export type Say = (event: EngineEvent) => void;
/** One turn: what the engine says, `next()` waiting for the test to let it go on. */
export type Part = (say: Say, next: () => Promise<void>) => Promise<EngineOutcome["state"]> | EngineOutcome["state"];

class StageSession implements EngineSession {
  readonly #events: EngineEvent[] = [];
  readonly #listeners = new Set<() => void>();
  readonly #engine: StageEngine;
  #stopped = false;

  constructor(
    readonly id: string,
    engine: StageEngine,
  ) {
    this.#engine = engine;
  }

  async send(input: string): Promise<EngineOutcome> {
    const say: Say = (event) => {
      this.#events.push(event);
      for (const listener of this.#listeners) listener();
    };
    const part = this.#engine.parts.get(input) ?? this.#engine.otherwise;
    const state = await part(say, () => (this.#stopped ? Promise.resolve() : this.#engine.pause()));
    const reason = state === "parked" ? (this.#events.findLast((event) => event.type === "parked")?.reason ?? "awaiting_grant") : state === "failed" ? "the model did not answer" : null;
    if (state !== "parked") say({ type: "done", state: this.#stopped ? "stopped" : state, reason });
    return { session: this.id, state: this.#stopped ? "stopped" : state, reason };
  }

  observe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  events(): readonly EngineEvent[] {
    return [...this.#events];
  }

  stop(): Promise<EngineOutcome> {
    this.#stopped = true;
    this.#engine.go();
    return Promise.resolve({ session: this.id, state: "stopped", reason: "stopped" });
  }

  resume(): Promise<EngineOutcome> {
    return this.send("resumed");
  }

  usage() {
    return { tokens: 0, currency: 0, turns: 1 };
  }
}

export class StageEngine extends ScriptEngine {
  readonly parts = new Map<string, Part>();
  otherwise: Part = (say) => {
    say({ type: "text", text: "Done." });
    return "ended";
  };
  #waiting: (() => void)[] = [];
  #over = false;
  #arrived: (() => void)[] = [];

  override start(spec: EngineSessionSpec): Promise<EngineSession> {
    this.started.push(spec);
    return Promise.resolve(new StageSession(spec.id, this));
  }

  /** From now on nothing waits: the test is over. */
  end(): void {
    this.#over = true;
    this.go();
  }

  pause(): Promise<void> {
    if (this.#over) return Promise.resolve();
    return new Promise((resolve) => {
      this.#waiting.push(resolve);
      for (const arrived of this.#arrived.splice(0)) arrived();
    });
  }

  /** Settles once `count` turns wait at a `next()`. */
  async paused(count = 1): Promise<void> {
    while (this.#waiting.length < count) await new Promise<void>((resolve) => this.#arrived.push(resolve));
  }

  /** Lets every waiting turn go on, to its next `next()`. */
  go(): void {
    for (const waiting of this.#waiting.splice(0)) waiting();
  }
}

/** Another engine of the stage: it plays the same parts, and names models of its own. */
class SideEngine extends ScriptEngine {
  readonly #plays: StageEngine;
  readonly #more: () => Partial<EngineDescription>;

  constructor(name: string, plays: StageEngine, more: () => Partial<EngineDescription>) {
    super(name);
    this.#plays = plays;
    this.#more = more;
  }

  override describe(): EngineDescription {
    return { ...super.describe(), ...this.#more() };
  }

  override start(spec: EngineSessionSpec): Promise<EngineSession> {
    this.started.push(spec);
    return this.#plays.start(spec);
  }
}

/** The pick behind the name `claude`, as the engine `claude-sdk` declares it (D-543). */
export const CLAUDE_PICK = defineParameter({ id: "engine.claude_sdk.model", type: "enum", values: ["sonnet", "opus", "haiku"], default: "sonnet", scope: ["operator", "project", "session"], governance: "free", hot: false, owner: "claude-sdk", doc: "Which Claude model the engine asks for." });

/** Two providers of free models, scripted: what each offers, and every key it was given (none is real). */
export class ScriptedProviders implements ProviderControl {
  readonly given: (string | null)[] = [];
  readonly offers: Readonly<Record<string, readonly string[]>> = {
    openrouter: ["deep-reasoner:free", "swift-mini:free", "world-writer:free"],
    groq: ["llama-versatile", "llama-instant", "qwen-coder", "gemma-small", "kimi-long", "mistral-saba", "compound", "compound-mini", "big-paid-model"],
  };
  /** The models he uses, by provider; a provider that is here has a key. */
  readonly kept = new Map<string, readonly string[]>();
  works = true;

  readonly paid = (model: string): boolean => model.includes("paid");

  #view(name: string, title: string): ProviderView {
    return { name, title, key_page: `https://${name}.example/keys`, added: this.kept.has(name), models: (this.kept.get(name) ?? []).map((model) => ({ engine: "open", model: `${name}/${model}`, ceiling: "internal" })) };
  }

  list(): readonly ProviderView[] {
    return [this.#view("openrouter", "OpenRouter"), this.#view("groq", "Groq")];
  }

  offer(provider: string, key: string | null): Promise<ProviderOffer> {
    this.given.push(key);
    if (key === "wrong") return Promise.reject(new Error("nothing was saved: Groq: it refused your key (HTTP 401)"));
    return Promise.resolve({ offer: provider, provider, models: (this.offers[provider] ?? []).map((model) => ({ model, chosen: this.kept.get(provider)?.includes(model) ?? false, paid: this.paid(model) })) });
  }

  add(offer: string, models: readonly string[]): ProviderView {
    this.kept.set(offer, models);
    return this.list().find(({ name }) => name === offer) ?? this.#view(offer, offer);
  }

  test(): Promise<{ ok: boolean; detail: string }> {
    return Promise.resolve(this.works ? { ok: true, detail: "its address answered your key" } : { ok: false, detail: "it refused your key (HTTP 401)" });
  }

  remove(provider: string): void {
    this.kept.delete(provider);
  }
}

/** The kernel's record of changes, scripted: each undo marks the newest not undone (the kernel's own is proven in packages/mediated). */
export class ScriptedChanges implements ChangeKeeper {
  /** What somebody changed since; his `anyway` passes it. */
  since: NonNullable<Awaited<ReturnType<ChangeKeeper["undo"]>>["since"]> = [];
  readonly kept: { session: string; call_seq: number; tool: string; files: { path: string; undone: boolean; made: boolean }[] }[] = [];

  changes(): ReturnType<ChangeKeeper["changes"]> {
    return this.kept.map((change) => ({ ...change, files: change.files.map(({ path, undone }) => ({ path, undone })) }));
  }

  undo(_runs: readonly string[], ask: { readonly count: number; readonly file: string | null; readonly anyway?: true }): ReturnType<ChangeKeeper["undo"]> {
    if (this.since.length > 0 && ask.anyway !== true) return Promise.resolve({ outcome: "refused", reason: "somebody changed it after JUNO did", restored: [], since: this.since });
    const left = this.kept.toReversed().flatMap(({ files }) => files.filter((file) => !file.undone && (ask.file === null || file.path === ask.file)));
    const restored = left.slice(0, ask.count).map((file) => {
      file.undone = true;
      return { path: file.path, to: file.made ? null : "0".repeat(64) };
    });
    return Promise.resolve(restored.length === 0 ? { outcome: "refused", reason: "there is no change left to undo", restored } : { outcome: "undone", reason: null, restored });
  }
}

export type StageOptions = { /** His usual model is Claude, as on his own computer. */ readonly claude?: boolean; readonly models?: readonly string[]; readonly parameters?: Readonly<Record<string, unknown>>; readonly manager?: Partial<ManagerOptions>; readonly engines?: readonly ScriptEngine[] };

export class Stage {
  readonly dir = mkdtempSync(join(tmpdir(), "juno-app-"));
  readonly work = join(this.dir, "work");
  readonly engine: StageEngine;
  readonly keeper = new ScriptedChanges();
  readonly providers = new ScriptedProviders();
  readonly #usual: { readonly engine: string; readonly model: string };
  readonly #options: StageOptions;
  readonly #socket = join(this.dir, "sock", "api.sock");
  #layer: SessionLayer | null = null;
  #server: ServiceApiServer | null = null;
  readonly #turns: Promise<unknown>[] = [];
  #begun = 0;

  constructor(options: StageOptions = {}) {
    this.#options = options;
    this.engine = new StageEngine("script", { models: ["script-model", ...(options.models ?? [])] });
    this.#usual = options.claude === true ? { engine: "claude-sdk", model: "claude" } : { engine: "script", model: "script-model" };
    mkdirSync(this.work, { recursive: true });
    mkdirSync(join(this.dir, "sock"), { mode: 0o700 });
  }

  readonly connect = (): Promise<ServiceClient> => connectService(this.#socket);

  /** Starts the service; after `down`, again on the same journal. */
  async up(): Promise<void> {
    const layer = await openTestLayer("hook", { journal: join(this.dir, "journal"), workspaces: [this.work], state: [{ what: "the Service API socket", path: this.#socket, kind: "socket" }] });
    this.#layer = layer;
    const registry = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS, CLAUDE_PICK]);
    const base = [{ layer: "operator" as const, source: "operator.jsonc", values: { [ROUTER_DEFAULT_ENGINE.id]: this.#usual.engine, [ROUTER_DEFAULT_MODEL.id]: this.#usual.model, ...this.#options.parameters } }];
    const store = new ParameterStore(registry, base);
    // An engine is registered while it names a model; which ones his keys give it is read anew each time after that.
    let registered = false;
    const open = (): string[] => !registered ? ["any/model"] : [...this.providers.kept].flatMap(([name, models]) => models.map((model) => `${name}/${model}`));
    const sides = [new SideEngine("claude-sdk", this.engine, () => ({ models: ["claude"], parameters: [CLAUDE_PICK] })), new SideEngine("open", this.engine, () => ({ models: open(), paid: open().filter(this.providers.paid) }))];
    const listed = (): string[] => ["claude-sdk/claude", ...open().map((model) => `open/${model}`), ...["script-model", ...(this.#options.models ?? [])].map((model) => `script/${model}`)];
    const manager = SessionManager.open({
      journal: layerJournal(layer),
      engines: await scriptRegistry(...(this.#options.claude === true ? [] : [this.engine]), ...sides, ...(this.#options.engines ?? [])),
      settings: (name, run) => ({ cwd: run.project.path, engine: name, access: sessionAccess(run.project) }),
      registry,
      base: () => base,
      trust: { levels: () => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]), grants: new GrantStore(TEST_ANCHOR), workspace: this.work, checkCommand: () => null },
      models: () => readModelCatalogue([{ source: "the stage's models", text: JSON.stringify({ schema: 1, models: Object.fromEntries(listed().map((key) => [key, { says: "Scripted.", ceiling: "confidential" }])) }) }]),
      changes: this.keeper,
      ...this.#options.manager,
    });
    registered = true;
    this.#server = new ServiceApiServer(layer, { manager, parameters: () => store.current, providers: this.providers });
    await this.#server.listen(this.#socket);
  }

  async down(): Promise<void> {
    await this.#server?.close();
    await this.#layer?.close();
    this.#server = null;
    this.#layer = null;
  }

  async close(): Promise<void> {
    this.engine.end();
    await Promise.all(this.#turns);
    await this.down();
    rmSync(this.dir, { recursive: true, force: true });
  }

  /** What the platform's own approval does once he agrees: the test operator's signature. */
  readonly sign = (draft: DraftAnswer): string => sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY);

  /** Does things as another surface would, on a connection of its own. */
  async as<T>(doing: (ask: <R = Record<string, unknown>>(op: string, args?: Record<string, unknown>) => Promise<R>) => Promise<T>): Promise<T> {
    const client = await this.connect();
    try {
      return await doing(async <R>(op: string, args: Record<string, unknown> = {}) => {
        const answer = await client.request(op, args);
        if (answer["ok"] !== true) throw new Error(`${op}: ${JSON.stringify(answer["error"])}`);
        return answer["result"] as R;
      });
    } finally {
      client.close();
    }
  }

  /** A folder on the test's disk, and a project he approved for it. */
  folder(name: string): string {
    const path = join(this.work, name);
    mkdirSync(path, { recursive: true });
    return path;
  }

  project(name: string, trust = "edit"): Promise<string> {
    return this.as(async (ask) => {
      const draft = await ask<DraftAnswer>("grants.draft", { name, path: this.folder(name), trust });
      await ask("grants.sign", { draft: draft.draft, signature: this.sign(draft) });
      return draft.project.id;
    });
  }

  /** A conversation whose turn goes on: the engine waits in it for `go()`. */
  async begin(project: string, text: string): Promise<string> {
    const id = await this.conversation(project);
    const turn = this.as((ask) => ask("sessions.send", { session: id, text })).catch(() => undefined);
    this.#turns.push(turn);
    await this.engine.paused(++this.#begun);
    return id;
  }

  conversation(project: string, ...messages: readonly string[]): Promise<string> {
    return this.as(async (ask) => {
      const { id } = await ask<{ id: string }>("sessions.create", { project, ...this.#usual });
      for (const text of messages) await ask("sessions.send", { session: id, text });
      return id;
    });
  }
}
