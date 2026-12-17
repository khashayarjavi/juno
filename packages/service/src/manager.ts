import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { type EffectiveParameters, type LayerInput, type Parameter, type ParameterRegistry, type SourceLayer, layerRefusal, refusalText, resolveParameters } from "../../config/src/index.js";
import type { Grant } from "../../contracts/src/index.js";
import type { EngineEvent, EngineOutcome, EngineRegistry, EngineSession } from "../../engine/src/index.js";
import { type GrantStore, grantSignatureValid, grantSigningBytes } from "../../enforcement/src/index.js";
import type { ServiceJournal } from "./journal.js";
import { PROJECT_GRANT_DAYS, PROJECT_GRANT_WARN_DAYS, SERVICE_EVENT_INPUT_BYTES, SERVICE_VIEW_DIFF_LINES } from "./parameters.js";
import { ID, holdsRun, type Continuation, type GrantStatus, type NoteEntry, INDEX_RECORD, type ParkOffer, type ProjectView, type ServiceNote, type SessionView, continuation, grantStatus, parkOffer, projectAt, projectsOf, sessionRecord, sessionView, sessionsOf } from "./records.js";
import { type EntryView, entryView } from "./view.js";
import { type TrustAccess, type TrustLevel, draftGrant, grantPlainWords, parkRemedy, workPathOf } from "./trust.js";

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
  /**
   * Projects' grants (Phase 1 Increment 1.3; D-519, D-520): the trust levels (read on every use), the service's one grant
   * store (its trust anchor verifies every signature), the host folder mounted at `/work`, and the kernel's check of an
   * allowlisted command (`fixedCommandRefusal`). Without it the service drafts and signs no grant.
   */
  readonly trust?: {
    readonly levels: () => readonly TrustLevel[];
    readonly grants: GrantStore;
    readonly workspace: string;
    readonly checkCommand: (command: string, programs: TrustAccess["fixed_programs"]) => string | null;
  };
  /** The time now; the system clock unless a test gives its own. */
  readonly clock?: () => Date;
};

/** A grant drafted for the operator to sign (D-519): its project (new or existing), the unsigned grant and its access. */
type Draft = { readonly project: { readonly id: string; readonly name: string; readonly path: string }; readonly isNew: boolean; readonly grant: Omit<Grant, "signature">; readonly access: TrustAccess };

/** What `grants.draft` answers: the draft's id, what it is for, the grant to sign and the plain words to show first. */
export type DraftAnswer = { readonly draft: string; readonly project: Draft["project"]; readonly trust: string; readonly grant: Omit<Grant, "signature">; readonly says: readonly string[]; readonly signing_bytes: string };

/** A parameter, as the API describes it (the future control plane renders this; architecture §5.2). */
export function describeParameter(parameter: Parameter): Record<string, unknown> {
  const { id, type, default: fallback, scope, governance, hot, owner, doc } = parameter;
  return { id, type, default: fallback, scope, governance, hot, owner, doc, ...("unit" in parameter && parameter.unit !== undefined ? { unit: parameter.unit } : {}), ...("range" in parameter ? { range: parameter.range } : {}), ...("values" in parameter ? { values: parameter.values } : {}) };
}

export type Watcher = (entry: NoteEntry) => void;

export class SessionManager {
  readonly #options: ManagerOptions;
  readonly #index: NoteEntry[];
  readonly #sessions = new Map<string, NoteEntry[]>();
  readonly #live = new Map<string, EngineSession>();
  readonly #stopAsked = new Set<string>();
  readonly #watchers = new Map<string, Set<Watcher>>();
  /** Drafts waiting for the operator's signature, one per project id; held in memory only (sign again after a restart). */
  readonly #drafts = new Map<string, Draft & { readonly id: string }>();

  private constructor(options: ManagerOptions) {
    this.#options = options;
    this.#index = [...options.journal.read(INDEX_RECORD)];
    for (const id of sessionsOf(this.#index)) this.#sessions.set(id, [...options.journal.read(sessionRecord(id))]);
    // D-520: every project's current signed grant joins the service's grant store again (a restart loses nothing); a
    // superseded one does not, so a session still naming it is refused (`unknown_grant`).
    const store = options.trust?.grants;
    if (store !== undefined) for (const project of projectsOf(this.#index)) if (project.grant !== null && store.get(project.grant.grant.id) === undefined) store.add(project.grant.grant);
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
      if (holdsRun(view)) manager.#write(id, { type: "service_interrupted", reason: "the service started again, and the session's engine run did not survive it" });
    }
    return manager;
  }

  // Projects.

  addProject(name: string, path: string): ProjectView {
    const id = this.#newProjectId(name);
    this.#folder(path);
    this.#writeIndex({ type: "service_project", id, name, path });
    return this.project(id);
  }

  #newProjectId(name: string): string {
    const id = name.toLowerCase();
    if (!ID.test(id)) throw new ServiceError("bad_request", "a project's name is lower-case letters, digits and -, starting with a letter");
    if (this.projects().some((project) => project.id === id)) throw new ServiceError("refused", `a project named ${id} already exists`);
    return id;
  }

  /**
   * THE check of a project's folder (review of 1.2, note 7): an absolute, normalised path to an existing folder, never
   * the root, and, where the service drafts grants, inside its workspace (the folder mounted at `/work`).
   */
  #folder(path: string): string | null {
    let folder: boolean;
    try {
      folder = path.startsWith("/") && resolvePath(path) === path && path !== "/" && statSync(path).isDirectory();
    } catch {
      folder = false;
    }
    if (!folder) throw new ServiceError("refused", `${path} is not a folder this service can see (an absolute, normalised path to an existing folder, not /)`);
    const workspace = this.#options.trust?.workspace;
    if (workspace === undefined) return null;
    const work = workPathOf(workspace, path);
    if (work === null) throw new ServiceError("refused", `${path} is outside the service's workspace (${workspace}); a project lives inside it`);
    return work;
  }

  projects(): ProjectView[] {
    return projectsOf(this.#index);
  }

  project(id: string): ProjectView {
    const project = this.projects().find((candidate) => candidate.id === id);
    if (project === undefined) throw new ServiceError("not_found", `no project named ${id}`);
    return project;
  }

  /** The project whose folder holds `path` (Phase 1 Increment 1.5 item 1; D-535), or null: THE rule is `projectAt`. */
  projectFor(path: string): ProjectView | null {
    return projectAt(this.projects(), path);
  }

  /** The profiles the operator's configuration defines (architecture §5.2), by name, each with the values it sets. */
  profiles(): { readonly name: string; readonly values: Readonly<Record<string, unknown>> }[] {
    return this.#options
      .base()
      .flatMap((input) => Object.entries(input.profiles ?? {}).map(([name, values]) => ({ name, values })))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * What a project's signed grant allows, in the plain words the operator read before he signed it (Increment 1.5 item 3,
   * `/grant`), or null with no grant or no trust levels.
   */
  grantWords(id: string): readonly string[] | null {
    const project = this.project(id);
    const levels = this.#options.trust?.levels();
    const level = levels?.find((candidate) => candidate.name === project.trust);
    if (project.grant === null || level === undefined) return null;
    return grantPlainWords(project.grant.grant, level, project.path);
  }

  // Grants (Phase 1 Increment 1.3; D-519, D-520).

  #trust(): NonNullable<ManagerOptions["trust"]> {
    const trust = this.#options.trust;
    if (trust === undefined) throw new ServiceError("refused", "this service drafts no grants: it was started without a workspace and trust levels");
    return trust;
  }

  #now(): Date {
    return this.#options.clock?.() ?? new Date();
  }

  /** The trust levels, as configured now. */
  trustLevels(): readonly TrustLevel[] {
    return this.#trust().levels();
  }

  /**
   * Drafts a project's grant at a trust level for the operator to sign (plan items 1 to 3): for a new project (its name
   * and folder), or an existing one (a changed level, or the same level renewed). Nothing is journalled or granted until
   * the operator's signature verifies (`signGrant`).
   */
  draftGrant(request: { readonly project?: string; readonly name?: string; readonly path?: string; readonly trust?: string }): DraftAnswer {
    const trust = this.#trust();
    let target: Draft["project"];
    let isNew: boolean;
    let levelName: string | undefined = request.trust;
    if (request.project !== undefined) {
      if (request.name !== undefined || request.path !== undefined) throw new ServiceError("bad_request", "a draft names an existing project, or a new project's name and folder, not both");
      const project = this.project(request.project);
      target = { id: project.id, name: project.name, path: project.path };
      isNew = false;
      levelName ??= project.trust ?? undefined;
      if (levelName === undefined) throw new ServiceError("bad_request", `project ${project.id} has no trust level yet; name one`);
    } else {
      if (request.name === undefined || request.path === undefined || levelName === undefined) throw new ServiceError("bad_request", "a new project's draft names its name, its folder and its trust level");
      target = { id: this.#newProjectId(request.name), name: request.name, path: request.path };
      isNew = true;
    }
    const work = this.#folder(target.path);
    if (work === null) throw new ServiceError("refused", "this service has no workspace, so it drafts no grant");
    const levels = trust.levels();
    const level = levels.find((candidate) => candidate.name === levelName);
    if (level === undefined) throw new ServiceError("not_found", `no trust level named ${String(levelName)} (the levels are: ${levels.map((candidate) => candidate.name).join(", ")})`);
    const { grant, access } = draftGrant({ project: target.id, work, level, now: this.#now(), days: this.#parameters().read(PROJECT_GRANT_DAYS) });
    // The kernel's own check of every allowlisted command, so the operator never signs one no session could run.
    const refusals = level.commands.map((command) => trust.checkCommand(command, access.fixed_programs)).filter((why): why is string => why !== null);
    if (refusals.length > 0) throw new ServiceError("refused", `trust level ${level.name} lists commands no session could run: ${refusals.join("; ")}`);
    const id = `d${randomBytes(8).toString("hex")}`;
    this.#drafts.set(target.id, { id, project: target, isNew, grant, access });
    return { draft: id, project: target, trust: level.name, grant, says: grantPlainWords(grant, level, target.path), signing_bytes: Buffer.from(grantSigningBytes(grant)).toString("base64") };
  }

  /**
   * Installs a drafted grant with the operator's signature (plan item 2): refused unless the signature verifies against
   * the service's trust anchor. A new project is journalled with it; an existing project's earlier grant is revoked, so a
   * changed trust level takes effect at once. Journalled first, then granted.
   */
  signGrant(draftId: string, signature: string): { readonly project: ProjectView; readonly status: GrantStatus } {
    const trust = this.#trust();
    const draft = [...this.#drafts.values()].find((candidate) => candidate.id === draftId);
    if (draft === undefined) throw new ServiceError("not_found", `no draft ${draftId} is waiting (a draft lasts until the service restarts or the project is drafted again)`);
    const grant = { ...draft.grant, signature };
    if (!grantSignatureValid(grant, trust.grants.trustAnchor)) throw new ServiceError("refused", "the signature does not verify against the operator's key that this service trusts, so nothing was changed");
    if (trust.grants.get(grant.id) !== undefined) throw new ServiceError("refused", `a grant ${grant.id} is already held, so nothing was changed; draft again`);
    if (draft.isNew) this.#writeIndex({ type: "service_project", id: this.#newProjectId(draft.project.name), name: draft.project.name, path: draft.project.path });
    const previous = this.project(draft.project.id).grant;
    this.#writeIndex({ type: "service_grant", project: draft.project.id, grant, access: { ...draft.access, names: [...draft.access.names], fixed_programs: [...draft.access.fixed_programs] } });
    this.#drafts.delete(draft.project.id);
    trust.grants.add(grant);
    if (previous !== null && trust.grants.get(previous.grant.id)?.revoked_at === null) trust.grants.revoke(previous.grant.id, this.#now());
    return { project: this.project(draft.project.id), status: this.grantStatus(draft.project.id) };
  }

  /** THE status of a project's grant now (plan item 3), with the warning days the operator configured. */
  grantStatus(id: string): GrantStatus {
    this.#trust();
    return grantStatus(this.project(id), this.#now(), this.#parameters().read(PROJECT_GRANT_WARN_DAYS));
  }

  /** The service's own effective parameters now (below any project), read through the registry. */
  #parameters(): EffectiveParameters {
    const resolution = resolveParameters(this.#options.registry, this.#inputs({}));
    if (!resolution.ok) throw new ServiceError("refused", `the configuration is refused (fail closed): ${resolution.refusals.map(refusalText).join("; ")}`);
    return resolution.parameters;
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
      this.#writeIndex({ type: "service_values", scope: "project", target, values: { [id]: value } });
      return this.effective("project", target);
    }
    const view = this.session(target);
    const effective = this.#resolve(this.#inputs({ project: this.project(view.project), session: { values: { ...view.values, [id]: value }, profile: view.profile } }));
    this.#write(target, { type: "service_values", scope: "session", target, values: { [id]: value }, effective });
    return effective;
  }

  // Sessions.

  /** Every session, or a project's (Increment 1.5 item 3, `/sessions`). */
  sessions(project?: string): SessionView[] {
    if (project !== undefined) this.project(project);
    return [...this.#sessions.keys()]
      .sort()
      .map((id) => this.#view(id))
      .filter((view) => project === undefined || view.project === project);
  }

  /**
   * A session with what it may do next and, while parked, what its park offers (Increment 1.5 item 2): THE rules
   * (`continuation`, `parkOffer`), so a surface shows the operator's choices without deciding them.
   */
  detail(id: string): SessionView & { readonly next: Continuation; readonly offer: ParkOffer | null } {
    const view = this.session(id);
    return { ...view, next: continuation(view), offer: parkOffer(view, this.#remedy(view)) };
  }

  /** THE view of a session's entries (D-534), with the diff lines its effective parameters allow. */
  views(id: string, entries: readonly NoteEntry[]): (EntryView | null)[] {
    const view = this.session(id);
    const resolution = resolveParameters(this.#options.registry, this.#inputs({ project: this.project(view.project), session: view }));
    const lines = resolution.ok ? resolution.parameters.read(SERVICE_VIEW_DIFF_LINES) : 0;
    return entries.map((entry) => entryView(entry, lines));
  }

  session(id: string): SessionView {
    if (!this.#sessions.has(id)) throw new ServiceError("not_found", `no session ${id}`);
    return this.#view(id);
  }

  #view(id: string): SessionView {
    const view = sessionView(this.#sessions.get(id) ?? []);
    if (view === null) return { id, project: "", engine: "", model: "", profile: null, state: "damaged", reason: "its record does not begin with its creation", runs: [], values: {}, effective: {}, park: null, seq: 0 };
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
    this.#writeIndex({ type: "service_listed", id });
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
  stop(id: string): Promise<SessionView> {
    return this.#stopSession(id);
  }

  async #stopSession(id: string): Promise<SessionView> {
    const view = this.session(id);
    const allowed = continuation(view);
    if (!allowed.stop) throw new ServiceError("refused", `the stop is refused: ${allowed.why}`);
    const live = this.#live_(id);
    this.#write(id, { type: "service_decision", decision: "stop", grants: [] });
    if (allowed.stop === "at_safe_point") {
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
    if (allowed.resume === "park") {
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
    let written = live.events().length;
    // D-533: an engine that reports events as they happen has each journalled (and so streamed to every watcher) at once;
    // whatever it has not reported by the call's end is journalled then, in order, as for an engine without `observe`.
    const flush = (): void => {
      const events = live.events();
      for (const event of events.slice(written)) this.#write(id, { type: "service_event", event: this.#kept(event) });
      written = Math.max(written, events.length);
    };
    const unobserve = live.observe?.(flush) ?? null;
    let outcome: Pick<EngineOutcome, "state" | "reason">;
    try {
      outcome = await call();
    } catch (error: unknown) {
      outcome = { state: "failed", reason: `the engine failed: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      unobserve?.();
    }
    flush();
    this.#write(id, { type: "service_outcome", state: outcome.state, reason: outcome.reason });
    if (this.#stopAsked.delete(id)) this.#settleStopped(id);
    if (!holdsRun(this.#view(id))) this.#live.delete(id);
  }

  /**
   * An event as it is journalled (D-534): a tool call's proposed input is kept only up to the operator's
   * `service.event.input_bytes`; a larger one is journalled without it, marked `input_omitted`.
   */
  #kept(event: EngineEvent): EngineEvent & { readonly type: string } {
    if (event.type !== "tool_call" || event.input === undefined) return event;
    const limit = this.#parameters().read(SERVICE_EVENT_INPUT_BYTES);
    if (Buffer.byteLength(JSON.stringify(event.input), "utf8") <= limit) return event;
    return { type: event.type, call: event.call, tool: event.tool, input_omitted: true } as EngineEvent & { readonly type: string };
  }

  /** After a stop: a session the engine left in a live state is stopped by the service's own note, so its run ends. */
  #settleStopped(id: string): void {
    if (holdsRun(this.#view(id))) this.#write(id, { type: "service_outcome", state: "stopped", reason: "the operator stopped it" });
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
    return this.sessions().map((view) => parkOffer(view, this.#remedy(view))).filter((offer): offer is ParkOffer => offer !== null);
  }

  /** THE remedy of a session's park (plan item 4), where the service knows the trust levels. */
  #remedy(view: SessionView): string | null {
    const trust = this.#options.trust;
    const project = this.projects().find((candidate) => candidate.id === view.project);
    return trust === undefined || project === undefined ? null : parkRemedy(view, project, trust.levels());
  }

  /** The operator's decision on a park: resume (with grants) or stop; refused for a session that is not parked. */
  decide(id: string, decision: "resume" | "stop", grants: readonly string[]): Promise<SessionView> {
    const offer = parkOffer(this.session(id));
    if (offer === null) return Promise.reject(new ServiceError("refused", `session ${id} is not parked, so there is nothing to decide`));
    if (!offer.decisions.includes(decision)) return Promise.reject(new ServiceError("refused", `the park does not offer ${decision}`));
    return decision === "resume" ? this.resume(id, grants) : this.#stopSession(id);
  }

  // Writes.

  #writeIndex(note: ServiceNote): void {
    const seq = this.#options.journal.record(INDEX_RECORD, note);
    this.#index.push({ seq, note });
  }

  /** Every session note: journalled first, then applied through the replay's input, then told to watchers. */
  #write(id: string, note: ServiceNote): void {
    const seq = this.#options.journal.record(sessionRecord(id), note);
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
