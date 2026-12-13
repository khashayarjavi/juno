import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { type LayerInput, type Parameter, type ParameterRegistry, type SourceLayer, layerRefusal, refusalText, resolveParameters } from "../../config/src/index.js";
import type { EngineEvent, EngineOutcome, EngineRegistry, EngineSession } from "../../engine/src/index.js";
import type { ServiceJournal } from "./journal.js";
import { ID, LIVE_STATES, type NoteEntry, PROJECTS_RECORD, type ParkOffer, type ProjectView, SESSION_RECORD_PREFIX, type ServiceNote, type SessionView, continuation, parkOffer, projectsOf, sessionRecord, sessionView } from "./records.js";

/**
 * The session manager (layer L6; Phase 1 Increment 1.2; D-516): JUNO's projects and its sessions on the registered
 * engines, journalled so that a restart of the service loses nothing. Every answer is derived from the journal by the
 * replay in `records.ts`; the manager holds only the journal's notes and each live session's engine run.
 */

/** Why the service refused a request: the code a client acts on, and the plain reason. */
export const ERROR_CODES = ["bad_request", "not_found", "refused", "beyond_authority"] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export class ServiceError extends Error {
  override readonly name = "ServiceError";
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * The layers the Service API writes (D-517): a project's and a session's. The operator layer is the operator's own
 * configuration file, and a kernel parameter is set only by the kernel's own configuration (architecture §5.2); no
 * client of the API reaches either.
 */
export const API_LAYERS = ["project", "session"] as const satisfies readonly SourceLayer[];
export type ApiLayer = (typeof API_LAYERS)[number];

/**
 * What an engine needs to start one run of a session, beyond its model (its workspace, its kernel request): the
 * hosting service's to build (each engine reads its own settings; architecture §4.1 `start(session, config)`).
 */
export type SessionSettings = (engine: string, run: { readonly id: string; readonly project: ProjectView; readonly session: SessionView }) => Readonly<Record<string, unknown>>;

export type ManagerOptions = {
  readonly journal: ServiceJournal;
  readonly engines: EngineRegistry;
  readonly settings: SessionSettings;
  /** The service's registry, and the configuration below the project layer (the operator's files and options). */
  readonly registry: ParameterRegistry;
  readonly base: () => readonly LayerInput[];
  /** A new session's id; random unless a test gives its own. */
  readonly newId?: () => string;
};

/** A parameter, as the API describes it (the future control plane renders this; architecture §5.2). */
export function describeParameter(parameter: Parameter): Record<string, unknown> {
  const { id, type, default: fallback, scope, governance, hot, owner, doc } = parameter;
  return { id, type, default: fallback, scope, governance, hot, owner, doc, ...("unit" in parameter && parameter.unit !== undefined ? { unit: parameter.unit } : {}), ...("range" in parameter ? { range: parameter.range } : {}), ...("values" in parameter ? { values: parameter.values } : {}) };
}

export type Watcher = (entry: NoteEntry) => void;

export class SessionManager {
  readonly #options: ManagerOptions;
  readonly #projects: NoteEntry[];
  readonly #sessions = new Map<string, NoteEntry[]>();
  readonly #live = new Map<string, EngineSession>();
  readonly #stopAsked = new Set<string>();
  readonly #watchers = new Map<string, Set<Watcher>>();

  private constructor(options: ManagerOptions) {
    this.#options = options;
    this.#projects = [...options.journal.read(PROJECTS_RECORD)];
    for (const record of options.journal.records()) {
      if (record.startsWith(SESSION_RECORD_PREFIX)) this.#sessions.set(record.slice(SESSION_RECORD_PREFIX.length), [...options.journal.read(record)]);
    }
  }

  /**
   * Opens the manager on its journal: every project and session is read back. A session the replay finds live had an
   * engine run in the service that stopped; that run is gone, so the session is journalled interrupted, and waits for a
   * resume (D-516). Nothing else changes.
   */
  static open(options: ManagerOptions): SessionManager {
    const manager = new SessionManager(options);
    for (const id of manager.#sessions.keys()) {
      const view = manager.#view(id);
      if (LIVE_STATES.includes(view.state)) manager.#write(id, { type: "service_interrupted", reason: "the service started again, and the session's engine run did not survive it" });
    }
    return manager;
  }

  // Projects.

  addProject(name: string, path: string): ProjectView {
    const id = name.toLowerCase();
    if (!ID.test(id)) throw new ServiceError("bad_request", "a project's name is lower-case letters, digits and -, starting with a letter");
    if (this.projects().some((project) => project.id === id)) throw new ServiceError("refused", `a project named ${id} already exists`);
    let folder: boolean;
    try {
      folder = path.startsWith("/") && statSync(path).isDirectory();
    } catch {
      folder = false;
    }
    if (!folder) throw new ServiceError("refused", `${path} is not a folder this service can see (an absolute path to an existing folder)`);
    this.#writeProjects({ type: "service_project", id, name, path });
    return this.project(id);
  }

  projects(): ProjectView[] {
    return projectsOf(this.#projects);
  }

  project(id: string): ProjectView {
    const project = this.projects().find((candidate) => candidate.id === id);
    if (project === undefined) throw new ServiceError("not_found", `no project named ${id}`);
    return project;
  }

  // Engines and parameters.

  engines(): Record<string, unknown>[] {
    return this.#options.engines.names().map((name) => {
      const description = this.#options.engines.engine(name)?.describe();
      if (description === undefined) throw new ServiceError("not_found", `no engine named ${name}`);
      return { name: description.name, version: description.version, contract: description.contract, models: description.models, parameters: description.parameters.map(describeParameter) };
    });
  }

  schema(): Record<string, unknown>[] {
    return this.#options.registry.all().map(describeParameter);
  }

  /** The configuration of one scope: the service's own, a project's (its layer on top), or a session's (its too). */
  #inputs(scope: { readonly project?: ProjectView; readonly session?: { readonly values: Readonly<Record<string, unknown>>; readonly profile: string | null } }): LayerInput[] {
    const { project, session } = scope;
    return [
      ...this.#options.base(),
      ...(project === undefined ? [] : [{ layer: "project" as const, source: `project ${project.id}`, values: project.values }]),
      ...(session === undefined ? [] : [{ layer: "session" as const, source: "the session", values: session.values, ...(session.profile === null ? {} : { profile: session.profile }) }]),
    ];
  }

  #resolve(inputs: readonly LayerInput[]): Readonly<Record<string, unknown>> {
    const resolution = resolveParameters(this.#options.registry, inputs);
    if (!resolution.ok) throw new ServiceError("refused", `the configuration is refused (fail closed): ${resolution.refusals.map(refusalText).join("; ")}`);
    return resolution.parameters.snapshot();
  }

  effective(scope: "service" | ApiLayer, target: string | null): Readonly<Record<string, unknown>> {
    if (scope === "service") return this.#resolve(this.#inputs({}));
    if (target === null) throw new ServiceError("bad_request", `the ${scope} scope needs a target`);
    if (scope === "project") return this.#resolve(this.#inputs({ project: this.project(target) }));
    const view = this.session(target);
    return this.#resolve(this.#inputs({ project: this.project(view.project), session: view }));
  }

  /**
   * Sets one parameter at a project's or a session's layer, within the caller's authority (D-517): the API writes only
   * those two layers, and a parameter whose governance keeps it from that layer is refused as beyond the caller's
   * authority, by THE rule (`layerRefusal`). The value must leave the whole configuration valid (fail closed).
   */
  setParameter(scope: string, target: string, id: string, value: unknown): Readonly<Record<string, unknown>> {
    if (!(API_LAYERS as readonly string[]).includes(scope)) throw new ServiceError("beyond_authority", `the Service API sets parameters at the project and session layers only, not ${scope}: the operator layer is the operator's own configuration file, and kernel parameters only the kernel's (architecture §5.2)`);
    const layer = scope as ApiLayer;
    const parameter = this.#options.registry.get(id);
    if (parameter === undefined) throw new ServiceError("not_found", `no parameter has the id ${id}`);
    const why = layerRefusal(parameter, layer);
    if (why !== null) throw new ServiceError("beyond_authority", `${id} cannot be set at the ${layer} layer: ${why}`);
    if (layer === "project") {
      const project = this.project(target);
      this.#resolve(this.#inputs({ project: { ...project, values: { ...project.values, [id]: value } } }));
      this.#writeProjects({ type: "service_values", scope: "project", target, values: { [id]: value } });
      return this.effective("project", target);
    }
    const view = this.session(target);
    const effective = this.#resolve(this.#inputs({ project: this.project(view.project), session: { values: { ...view.values, [id]: value }, profile: view.profile } }));
    this.#write(target, { type: "service_values", scope: "session", target, values: { [id]: value }, effective });
    return effective;
  }

  // Sessions.

  sessions(): SessionView[] {
    return [...this.#sessions.keys()].sort().map((id) => this.#view(id));
  }

  session(id: string): SessionView {
    if (!this.#sessions.has(id)) throw new ServiceError("not_found", `no session ${id}`);
    return this.#view(id);
  }

  #view(id: string): SessionView {
    const view = sessionView(this.#sessions.get(id) ?? []);
    if (view === null) return { id, project: "", engine: "", model: "", profile: null, state: "damaged", reason: "its record does not begin with its creation", runs: [], values: {}, effective: {}, seq: 0 };
    return view;
  }

  /** Creates a session on a project, an engine and a model, with an optional profile, and starts its first run. */
  async create(request: { readonly project: string; readonly engine: string; readonly model: string; readonly profile?: string }): Promise<SessionView> {
    const project = this.project(request.project);
    const engine = this.#options.engines.engine(request.engine);
    if (engine === undefined) throw new ServiceError("not_found", `no engine named ${request.engine} is registered (registered: ${this.#options.engines.names().join(", ") || "none"})`);
    if (!engine.describe().models.includes(request.model)) throw new ServiceError("refused", `engine ${request.engine} has no model ${request.model} (it has ${engine.describe().models.join(", ")})`);
    const profile = request.profile ?? null;
    const effective = this.#resolve(this.#inputs({ project, session: { values: {}, profile } }));
    const id = this.#options.newId?.() ?? `s${randomBytes(6).toString("hex")}`;
    if (!ID.test(id) || this.#sessions.has(id)) throw new ServiceError("refused", `the session id ${id} is taken or not valid`);
    this.#sessions.set(id, []);
    this.#write(id, { type: "service_session", id, project: project.id, engine: request.engine, model: request.model, profile, effective });
    await this.#startRun(id, "created");
    return this.#view(id);
  }

  async #startRun(id: string, cause: "created" | "resumed"): Promise<void> {
    const view = this.#view(id);
    const run = `${id}-r${String(view.runs.length + 1)}`;
    const engine = this.#options.engines.engine(view.engine);
    try {
      if (engine === undefined) throw new Error(`the engine ${view.engine} is no longer registered`);
      const settings = this.#options.settings(view.engine, { id: run, project: this.project(view.project), session: view });
      const started = await engine.start({ id: run, model: view.model, settings });
      this.#live.set(id, started);
      this.#write(id, { type: "service_run", run, cause, refused: null });
    } catch (error: unknown) {
      this.#write(id, { type: "service_run", run, cause, refused: `the engine did not start the run: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  #live_(id: string): EngineSession {
    const live = this.#live.get(id);
    // By D-516 a session in a live state holds its run; one that does not is a fault, refused rather than guessed at.
    if (live === undefined) throw new ServiceError("refused", `session ${id} holds no engine run`);
    return live;
  }

  /** Sends the operator's input; answers once the engine's turn ends (it parks, ends, stops or fails). */
  async send(id: string, text: string): Promise<SessionView> {
    const allowed = continuation(this.session(id));
    if (!allowed.send) throw new ServiceError("refused", `the input is refused: ${allowed.why}`);
    const live = this.#live_(id);
    this.#write(id, { type: "service_input", text });
    await this.#drive(id, live, () => live.send(text));
    return this.#view(id);
  }

  /**
   * Stops a session with a live run. A running one is told to stop and ends at its next safe point (its send answers
   * then); any other is stopped now.
   */
  async stop(id: string): Promise<SessionView> {
    const view = this.session(id);
    const allowed = continuation(view);
    if (!allowed.stop) throw new ServiceError("refused", `the stop is refused: ${allowed.why}`);
    const live = this.#live_(id);
    this.#write(id, { type: "service_decision", decision: "stop", grants: [] });
    if (view.state === "running") {
      this.#stopAsked.add(id);
      await live.stop();
      return this.#view(id);
    }
    await this.#drive(id, live, () => live.stop());
    this.#settleStopped(id);
    return this.#view(id);
  }

  /**
   * Resumes a session: a park goes on with the operator's decision (the grants he brings in); an interrupted, stopped,
   * failed or refused session starts a new engine run, and takes input again (D-516).
   */
  async resume(id: string, grants: readonly string[]): Promise<SessionView> {
    const view = this.session(id);
    const allowed = continuation(view);
    if (!allowed.resume) throw new ServiceError("refused", `the resume is refused: ${allowed.why}`);
    if (view.state === "parked") {
      const live = this.#live_(id);
      this.#write(id, { type: "service_decision", decision: "resume", grants: [...grants] });
      await this.#drive(id, live, () => live.resume(grants.length === 0 ? {} : { grants: [...grants] }));
      return this.#view(id);
    }
    if (grants.length > 0) throw new ServiceError("bad_request", "grants are brought in only on resuming a park");
    await this.#startRun(id, "resumed");
    return this.#view(id);
  }

  /** Runs one engine call to its outcome, journalling every event the engine reported, then the outcome. */
  async #drive(id: string, live: EngineSession, call: () => Promise<EngineOutcome>): Promise<void> {
    const seen = live.events().length;
    let outcome: Pick<EngineOutcome, "state" | "reason">;
    try {
      outcome = await call();
    } catch (error: unknown) {
      outcome = { state: "failed", reason: `the engine failed: ${error instanceof Error ? error.message : String(error)}` };
    }
    for (const event of live.events().slice(seen)) this.#write(id, { type: "service_event", event: event as EngineEvent & { readonly type: string } });
    this.#write(id, { type: "service_outcome", state: outcome.state, reason: outcome.reason });
    if (this.#stopAsked.delete(id)) this.#settleStopped(id);
    if (!LIVE_STATES.includes(this.#view(id).state)) this.#live.delete(id);
  }

  /** After a stop: a session the engine left in a live state is stopped by the service's own note, so its run ends. */
  #settleStopped(id: string): void {
    const view = this.#view(id);
    if (LIVE_STATES.includes(view.state)) this.#write(id, { type: "service_outcome", state: "stopped", reason: "the operator stopped it" });
    this.#live.delete(id);
  }

  /** A session's history: its record's notes from `from`, at most `limit`. */
  history(id: string, from: number, limit: number): readonly NoteEntry[] {
    this.session(id);
    return (this.#sessions.get(id) ?? []).filter((entry) => entry.seq >= from).slice(0, limit);
  }

  /** Tells `watcher` of every note written to the session from now on; returns its removal. */
  watch(id: string, watcher: Watcher): () => void {
    this.session(id);
    const set = this.#watchers.get(id) ?? new Set<Watcher>();
    set.add(watcher);
    this.#watchers.set(id, set);
    return () => {
      set.delete(watcher);
    };
  }

  // The queue.

  /** The parks waiting for the operator, each with what it offers. */
  queue(): ParkOffer[] {
    return this.sessions().map(parkOffer).filter((offer): offer is ParkOffer => offer !== null);
  }

  /** The operator's decision on a park: resume (with grants) or stop; refused for a session that is not parked. */
  decide(id: string, decision: "resume" | "stop", grants: readonly string[]): Promise<SessionView> {
    const offer = parkOffer(this.session(id));
    if (offer === null) return Promise.reject(new ServiceError("refused", `session ${id} is not parked, so there is nothing to decide`));
    if (!offer.decisions.includes(decision)) return Promise.reject(new ServiceError("refused", `the park does not offer ${decision}`));
    return decision === "resume" ? this.resume(id, grants) : this.stop(id);
  }

  // Writes.

  #writeProjects(note: ServiceNote): void {
    const seq = this.#options.journal.append(PROJECTS_RECORD, note);
    this.#projects.push({ seq, note });
  }

  /** Every session note: journalled first, then applied through the replay's input, then told to watchers. */
  #write(id: string, note: ServiceNote): void {
    const seq = this.#options.journal.append(sessionRecord(id), note);
    const entry = { seq, note };
    const entries = this.#sessions.get(id) ?? [];
    entries.push(entry);
    this.#sessions.set(id, entries);
    for (const watcher of this.#watchers.get(id) ?? []) {
      try {
        watcher(entry);
      } catch {
        // A watcher's failure is its own.
      }
    }
  }
}
