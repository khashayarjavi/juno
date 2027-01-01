import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ParameterRegistry, ParameterStore, defineParameter } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import type { EngineDescription, EngineEvent, EngineOutcome, EngineSession, EngineSessionSpec } from "../../engine/src/index.js";
import { ROUTER_DEFAULT_ENGINE, ROUTER_DEFAULT_MODEL, ROUTER_PARAMETERS, readModelCatalogue } from "../../router/src/index.js";
import { type ChangeKeeper, type DraftAnswer, type ExtensionControl, type Found, type InstallFrom, type InstallResult, type LoadedServer, type PackageView, type ServerTool, type ManagerOptions, type ProjectServerView, type ProjectServers, type CustomProvider, type ProviderControl, type ProviderOffer, type ProviderView, type ServedProject, SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, type ServiceClient, SessionManager, connectService, layerJournal, readTrustLevels, sessionAccess } from "../../service/src/index.js";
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
  readonly steer?: (input: string) => boolean;

  constructor(
    readonly id: string,
    engine: StageEngine,
  ) {
    this.#engine = engine;
    if (engine.hears) this.steer = (input) => engine.steered.push(input) > 0;
    engine.written.add(() => {
      for (const listener of this.#listeners) listener();
    });
  }

  async send(input: string, files: readonly string[] = []): Promise<EngineOutcome> {
    this.#engine.carried.push(files);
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

  partial(): string {
    return this.#engine.writing;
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
  /** Whether it takes his words while it works, and what it took. */
  hears = false;
  readonly steered: string[] = [];
  /** The words so far of the answer it is writing. */
  writing = "";
  readonly written = new Set<() => void>();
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

  /** Its answer is this far. */
  writes(text: string): void {
    this.writing = text;
    for (const tell of this.written) tell();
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
    return { name, title, key_page: `https://${name}.example/keys`, added: this.kept.has(name), models: (this.kept.get(name) ?? []).map((model) => ({ engine: "open", model: `${name}/${model}`, ceiling: "internal" })), cost: "free", note: "", needs: ["key"], keys: this.kept.has(name) ? (this.keys.get(name) ?? [{ id: 1, name: "1", end: "0001", using: true, limit: null }]) : [], own: null };
  }

  /** His keys of a provider, where a test sets more than the first. */
  readonly keys = new Map<string, ProviderView["keys"]>();

  #keys(provider: string, change: (keys: ProviderView["keys"]) => ProviderView["keys"]): ProviderView {
    this.keys.set(provider, change(this.#view(provider, provider).keys));
    return this.list().find(({ name }) => name === provider) ?? this.#view(provider, provider);
  }

  addKey(provider: string, name: string, key: string): Promise<ProviderView> {
    this.given.push(key);
    if (key === "wrong") return Promise.reject(new Error("nothing was saved: Groq: it refused your key (HTTP 401)"));
    return Promise.resolve(this.#keys(provider, (keys) => [...keys, { id: keys.length + 1, name, end: key.slice(-4), using: false, limit: null }]));
  }

  useKey(provider: string, id: number): ProviderView {
    return this.#keys(provider, (keys) => keys.map((key) => ({ ...key, using: key.id === id })));
  }

  renameKey(provider: string, id: number, name: string): ProviderView {
    return this.#keys(provider, (keys) => keys.map((key) => (key.id === id ? { ...key, name } : key)));
  }

  removeKey(provider: string, id: number): ProviderView {
    return this.#keys(provider, (keys) => keys.filter((key) => key.id !== id));
  }

  list(): readonly ProviderView[] {
    return [this.#view("openrouter", "OpenRouter"), this.#view("groq", "Groq"), ...[...this.described].map(([name, { title, address }]): ProviderView => ({ ...this.#view(name, title), key_page: "", cost: "unknown", needs: [], own: { address, form: "openai", keyed: true } }))];
  }

  /** The providers he described himself. */
  readonly described = new Map<string, CustomProvider>();
  #offered: CustomProvider | null = null;

  custom(input: CustomProvider): Promise<ProviderOffer> {
    this.given.push(input.key ?? null);
    this.#offered = input;
    if (input.address.startsWith("http://") && !input.address.startsWith("http://localhost")) return Promise.reject(new Error("nothing was saved: it is not an https address, so JUNO sends it nothing"));
    const typed = input.address.includes("nolist") && input.model === undefined;
    const models = typed ? [] : input.model === undefined ? ["own-large", "own-small"] : [input.model];
    return Promise.resolve({ offer: "mine", provider: "mine", title: input.title, typed: typed || input.model !== undefined, models: models.map((model) => ({ model, chosen: false, paid: false })) });
  }

  offer(provider: string, key: string | null): Promise<ProviderOffer> {
    this.given.push(key);
    if (key === "wrong") return Promise.reject(new Error("nothing was saved: Groq: it refused your key (HTTP 401)"));
    return Promise.resolve({ offer: provider, provider, models: (this.offers[provider] ?? []).map((model) => ({ model, chosen: this.kept.get(provider)?.includes(model) ?? false, paid: this.paid(model) })) });
  }

  add(offer: string, models: readonly string[]): ProviderView {
    if (offer === "mine" && this.#offered !== null) this.described.set(offer, this.#offered);
    this.kept.set(offer, models);
    return this.list().find(({ name }) => name === offer) ?? this.#view(offer, offer);
  }

  test(): Promise<{ ok: boolean; detail: string }> {
    return Promise.resolve(this.works ? { ok: true, detail: "its address answered your key" } : { ok: false, detail: "it refused your key (HTTP 401)" });
  }

  remove(provider: string): void {
    this.kept.delete(provider);
    this.described.delete(provider);
  }
}

const HASH = (digit: string): string => digit.repeat(64);
export const packageView = (over: Partial<PackageView> = {}): PackageView => ({ name: "tidy-notes", title: "Tidy notes", description: "Keeps notes in order.", kind: "skill", version: "1.0.0", hash: HASH("a"), source: { kind: "git", place: "https://example.com/tidy-notes", commit: null }, asks: [], asks_grouped: over.asks ?? [], on: { here: null, anywhere: false, everywhere: false, projects: [], except: [] }, damaged: null, not_yet: null, order: null, parts: [], documents: [], later: [], waiting: null, before: null, before_was_on: null, before_stays: false, holds: [], files: ["SKILL.md"], ...over });

/** The packages part, scripted (the real one is proven in packages/extensions): what is installed, what an install comes to, and all that was asked. */
export class ScriptedExtensions implements ExtensionControl {
  readonly asked: unknown[] = [];
  readonly packages = new Map<string, PackageView>();
  /** What each address, or a choice's path, comes to; nothing scripted is a refusal. */
  readonly comes = new Map<string, InstallResult>();
  readonly skills = new Map<string, Found>();
  /** The servers of the packages, by package, and what each lists. */
  readonly programs = new Map<string, { readonly server: LoadedServer; readonly tools: readonly ServerTool[] }>();
  readonly given = new Map<string, string>();

  put(...views: readonly PackageView[]): void {
    for (const view of views) this.packages.set(view.name, view);
  }

  #isOn({ on }: PackageView, project: string): boolean {
    return on.everywhere ? !on.except.includes(project) : on.projects.includes(project);
  }

  list(project: string | null): readonly PackageView[] {
    return [...this.packages.values()].map((view) => ({ ...view, on: { ...view.on, here: project === null ? null : this.#isOn(view, project) } }));
  }

  show(name: string, project: string | null): PackageView {
    const view = this.list(project).find((each) => each.name === name);
    if (view === undefined) throw new Error(`no package named ${name} is installed`);
    return view;
  }

  #change(name: string, over: Partial<PackageView>): Promise<PackageView> {
    this.put({ ...this.show(name, null), ...over });
    return Promise.resolve(this.show(name, null));
  }

  install(from: InstallFrom): Promise<InstallResult> {
    this.asked.push("project" in from ? { project: from.project.id, path: from.path, hash: from.hash } : from);
    const result = this.comes.get("address" in from ? from.address : "path" in from ? from.path : from.upload);
    if (result === undefined) return Promise.reject(new Error("nothing was installed: there is no package at that address"));
    if (result.outcome !== "choose") this.put(result.package);
    return Promise.resolve(result);
  }

  enable(name: string, hash: string, project: string | null): Promise<PackageView> {
    this.asked.push({ enable: name, hash, project });
    const { on } = this.show(name, null);
    return this.#change(name, { on: project === null ? { here: null, anywhere: true, everywhere: true, projects: [], except: [] } : { ...on, anywhere: true, projects: on.everywhere ? [] : [...on.projects, project], except: on.except.filter((each) => each !== project) } });
  }

  disable(name: string, project: string | null): Promise<PackageView> {
    this.asked.push({ disable: name, project });
    const { on } = this.show(name, null);
    const projects = on.projects.filter((each) => each !== project);
    return this.#change(name, { on: project === null ? { here: null, anywhere: false, everywhere: false, projects: [], except: [] } : on.everywhere ? { ...on, except: [...on.except, project] } : { ...on, projects, anywhere: projects.length > 0 } });
  }

  disableFailing(): Promise<boolean> {
    return Promise.resolve(false);
  }

  decide(name: string, hash: string, accept: boolean): Promise<PackageView> {
    this.asked.push({ decide: name, hash, accept });
    const { waiting, version } = this.show(name, null);
    return this.#change(name, { waiting: null, ...(accept && waiting !== null ? { version: waiting.version, hash, before: version, before_was_on: true } : {}) });
  }

  back(name: string): Promise<PackageView> {
    this.asked.push({ back: name });
    return this.#change(name, { version: this.show(name, null).before ?? "", before: null, before_was_on: null });
  }

  remove(name: string): Promise<void> {
    this.asked.push({ remove: name });
    this.packages.delete(name);
    return Promise.resolve();
  }

  found(project: { readonly id: string }): Promise<Found> {
    return Promise.resolve(this.skills.get(project.id) ?? { skills: [], refused: [] });
  }

  servers(project: string): readonly LoadedServer[] {
    return [...this.programs.values()].map(({ server }) => server).filter(({ name }) => this.list(project).some((view) => (view.name === name || view.parts.some((part) => part.name === name)) && view.on.here === true));
  }

  connect({ name }: LoadedServer): ReturnType<ExtensionControl["connect"]> {
    return { tools: () => Promise.resolve({ tools: this.programs.get(name)?.tools ?? [], refused: [] }), call: () => Promise.reject(new Error("no call is scripted")), close: () => undefined };
  }

  keys(name: string): ReturnType<ExtensionControl["keys"]> {
    return (this.programs.get(name)?.server.server.keys ?? []).map((key) => ({ name: key.name, says: key.says ?? "", set: this.given.has(key.name) }));
  }

  setKey(_name: string, key: string, value: string | null): void {
    if (value === null) this.given.delete(key);
    else this.given.set(key, value);
  }

  readonly names = (name: string): readonly string[] => [name];
  readonly documents = (): readonly [] => [];
  readonly documentText = (): null => null;
  readonly loaded = (): readonly [] => [];
  readonly agents = (): readonly [] => [];
  readonly profiles = (): readonly [] => [];
  readonly plugins = (): readonly [] => [];
  readonly skillAt = (): null => null;
  readonly connectPlugin = (): never => {
    throw new Error("no plugin is scripted");
  };
  readonly close = (): Promise<void> => Promise.resolve();
}

/** The kernel's record of changes, scripted: each undo marks the newest not undone (the kernel's own is proven in packages/mediated). */
export class ScriptedChanges implements ChangeKeeper {
  /** The runs of deleted conversations it was told to forget (D-794). */
  readonly forgotten: string[] = [];
  forget(runs: readonly string[]): void {
    this.forgotten.push(...runs);
  }
  /** What somebody changed since; his `anyway` passes it. */
  since: NonNullable<Awaited<ReturnType<ChangeKeeper["undo"]>>["since"]> = [];
  /** What an undo that could not be finished says, once. */
  stops: { readonly outcome: "refused" | "failed"; readonly reason: string } | null = null;
  readonly kept: { session: string; call_seq: number; tool: string; files: { path: string; undone: boolean; made: boolean }[] }[] = [];

  changes(): ReturnType<ChangeKeeper["changes"]> {
    return this.kept.map((change) => ({ ...change, files: change.files.map(({ path, undone }) => ({ path, undone })) }));
  }

  undo(_runs: readonly string[], ask: { readonly count: number; readonly file: string | null; readonly anyway?: true }): ReturnType<ChangeKeeper["undo"]> {
    const { stops } = this;
    this.stops = null;
    if (stops !== null) return Promise.resolve({ ...stops, restored: [] });
    if (this.since.length > 0 && ask.anyway !== true) return Promise.resolve({ outcome: "refused", reason: "somebody changed it after JUNO did", restored: [], since: this.since });
    const left = this.kept.toReversed().flatMap(({ files }) => files.filter((file) => !file.undone && (ask.file === null || file.path === ask.file)));
    const restored = left.slice(0, ask.count).map((file) => {
      file.undone = true;
      return { path: file.path, to: file.made ? null : "0".repeat(64) };
    });
    return Promise.resolve(restored.length === 0 ? { outcome: "refused", reason: "there is no change left to undo", restored } : { outcome: "undone", reason: null, restored });
  }
}

/** A project's own web server, scripted (the real one is proven in packages/runner): it listens as soon as it starts, with the files it was given. */
class ScriptedServers implements ProjectServers {
  readonly served: (readonly string[])[] = [];
  readonly #running = new Map<string, ProjectServerView>();

  start({ id, files }: ServedProject, script: string): Promise<ProjectServerView> {
    this.served.push(files);
    const view = { project: id, script, alive: true, address: "http://127.0.0.1:4173", says: [], files };
    this.#running.set(id, view);
    return Promise.resolve(view);
  }

  only(id: string, files: readonly string[]): Promise<void> {
    return this.show(id)?.files.some((file) => !files.includes(file)) === true ? this.stop(id) : Promise.resolve();
  }

  stop(id: string): Promise<void> {
    this.#running.delete(id);
    return Promise.resolve();
  }

  readonly show = (id: string): ProjectServerView | null => this.#running.get(id) ?? null;
  readonly close = (): void => undefined;
}

export type StageOptions = { /** His usual model is Claude, as on his own computer. */ readonly claude?: boolean; readonly models?: readonly string[]; readonly parameters?: Readonly<Record<string, unknown>>; readonly manager?: Partial<ManagerOptions>; readonly engines?: readonly ScriptEngine[]; /** The engine takes files (D-783): which of its models see pictures. */ readonly sees?: Readonly<Record<string, boolean>> };

export class Stage {
  readonly dir = mkdtempSync(join(tmpdir(), "juno-app-"));
  readonly work = join(this.dir, "work");
  readonly engine: StageEngine;
  readonly keeper = new ScriptedChanges();
  readonly providers = new ScriptedProviders();
  readonly extensions = new ScriptedExtensions();
  readonly servers = new ScriptedServers();
  readonly #usual: { readonly engine: string; readonly model: string };
  readonly #options: StageOptions;
  readonly #socket = join(this.dir, "sock", "api.sock");
  #layer: SessionLayer | null = null;
  #server: ServiceApiServer | null = null;
  readonly #turns: Promise<unknown>[] = [];
  #begun = 0;

  constructor(options: StageOptions = {}) {
    this.#options = options;
    this.engine = new StageEngine("script", { models: ["script-model", ...(options.models ?? [])], ...(options.sees === undefined ? {} : { files: { sees: options.sees } }) });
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
      ...(this.#options.sees === undefined ? {} : { attachments: join(this.dir, "attachments") }),
      registry,
      base: () => base,
      trust: { levels: () => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]), grants: new GrantStore(TEST_ANCHOR), workspace: this.work, checkCommand: () => null },
      models: () => readModelCatalogue([{ source: "the stage's models", text: JSON.stringify({ schema: 1, models: Object.fromEntries(listed().map((key) => [key, { says: "Scripted.", ceiling: "confidential" }])) }) }]),
      changes: this.keeper,
      // No run here is offered a tool; what he approved is judged all the same.
      doors: { open: () => Promise.reject(new Error("no door is scripted")) },
      extensions: this.extensions,
      ...this.#options.manager,
    });
    registered = true;
    this.#server = new ServiceApiServer(layer, { manager, parameters: () => store.current, providers: this.providers, extensions: this.extensions, servers: this.servers });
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
