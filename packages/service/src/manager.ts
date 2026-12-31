import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { type EffectiveParameters, type LayerInput, type Parameter, type ParameterRegistry, type SourceLayer, layerRefusal, refusalText, resolveParameters } from "../../config/src/index.js";
import { z } from "zod";
import { reachOf, GRANT_TARGETS, GRANT_TARGET_CHARACTERS, type Grant, SENSITIVITY_LEVELS, Sensitivity, WorkFolders, maxSensitivity, parseAtBoundary, isHostPath } from "../../contracts/src/index.js";
import { type ModelCatalogue, type ModelChoice, ROUTER_DEFAULT_ENGINE, ROUTER_DEFAULT_MODEL, ROUTER_DEFAULT_PROFILE, type Route, ceilingOf, contextOf, keyOf, loadModelCatalogue, modelRefusal, route, routeRefusalText } from "../../router/src/index.js";
import { type EngineEvent, type EngineOutcome, type EngineRegistry, type EngineSession, type HeldAnswer, NeedsNewRun, destinationOf } from "../../engine/src/index.js";
import { ContentScanner, FIXED_COMMAND_CAPABILITY, type GrantStore, type Restriction, checkpointIgnore, grantSignatureValid, grantSigningBytes, isOwnFile, loadSecretPatterns, lookedThrough } from "../../enforcement/src/index.js";
import type { ConversationJournal, ServiceJournal } from "./journal.js";
import { type Protection, protectionRefusal, protectionWords } from "./protection.js";
import { type ProtectionLevel, platform, roomText } from "../../platform/src/index.js";
import { PROJECT_DRAFT_MINUTES, PROJECT_GRANT_DAYS, PROJECT_SERVER_SCRIPT, SERVICE_DOCUMENTS_BYTES_PER_TOKEN, SERVICE_DOCUMENTS_WORKING_TOKENS, SERVICE_TOOLS_CALL_MINUTES, SERVICE_TOOLS_SENSITIVITY, PROJECT_GRANT_WARN_DAYS, SERVICE_EVENT_INPUT_BYTES, SERVICE_HANDOFF_CONTEXT_PERCENT, SERVICE_HANDOFF_SUMMARY_BYTES, SERVICE_PLUGINS_MAX_FAILURES, SERVICE_PLUGINS_SENSITIVITY, SERVICE_SKILLS_LIST_BYTES, SERVICE_SKILLS_SENSITIVITY, SERVICE_VIEW_DIFF_LINES, SERVICE_ROOM_STOP_MB, SERVICE_ROOM_WARN_MB, SERVICE_VIEW_PARTIAL_MS, SERVICE_VIEW_TITLE_CHARACTERS } from "./parameters.js";
import { EXTENSIONS_RECORD, ID, earlierWork, holdsRun, type Continuation, type GrantStatus, type NoteEntry, INDEX_RECORD, grantCommand, type OwnAllowed, type ParkDecision, type ParkOffer, type ProjectView, type ServiceNote, type SessionView, type SentFile, continuation, filesForServer, filesSent, grantStatus, parkOffer, projectAt, projectsOf, sessionRecord, everAdmitted, sessionSensitivity, sessionView, sessionsOf, wants, deletedOf } from "./records.js";
import { type EntryView, entryView, toolTarget, SCREENS, type Screen } from "./view.js";
import type { AgentView, LoadedAgent, ProfileView, SessionAgent, SessionProfile } from "./agents.js";
import { type DocumentNote, documentKey, documentsNow, roomFor, takenBy } from "./documents.js";
import type { ExtensionControl, FolderReading, Found, LoadedDocument, LoadedPackage, ProjectFolder } from "./extensions.js";
import { transcript } from "./transcript.js";
import { type AttachedFile, AttachmentRefusal, Attachments } from "./attachments.js";
import { type SkillList, type SkillReading, skillFile, skillList } from "./skills.js";
import { type JudgedCall, PluginRuns, type Shown } from "./plugin-runs.js";
import { type OfferedTool, type ToolDoors, ToolRuns } from "./tool-runs.js";
import { ApprovedTool, CLASS_WORDS, DOOR_TOOL_PREFIX, type LoadedServer, type ProjectTools, type RunTool, type ServerTool, TOOL_DOOR, type ToolClass, type ToolsApproval, approvedTools, draftCallGrant, draftToolsGrant, isApproved, runTool, seenHash, serverWords, takenTools, shownInput, toolsWords } from "./tools.js";
import { type ApprovalMethod, approvalWords, approvedWith, currentApproval } from "./approval.js";
import { type TrustAccess, type TrustLevel, GRANT_PRINCIPAL, WEB_CAPABILITY, draftGrant, grantPlainWords, type ParkFix, parkFix, parkRemedy, sessionAccess } from "./trust.js";
import { isAbsolute, join as joinPath, relative as relativePath, sep } from "node:path";

/**
 * The session manager (layer L6; Phase 1 Increment 1.2; D-516): JUNO's projects and its sessions on the registered
 * engines, journalled so that a restart of the service loses nothing. Every answer is derived from the journal by the
 * replay in `records.ts`; the manager holds only the journal's notes and each live session's engine run.
 */

/** The service's words to a model, as data (North Star §4 rule 6; architecture §5.5): the handoff of a switch (D-544), and the skills'. */
export const SERVICE_PROMPTS_FILE = new URL("../prompts/service.json", import.meta.url);
const Prompts = z.strictObject({ handoff: z.string().min(1), skills: z.string().min(1), skill: z.string().min(1), use_skill: z.string().min(1), begin_skill: z.string().min(1), agent: z.string().min(1), agent_tools: z.string().min(1), agent_no_tools: z.string().min(1), plugin: z.string().min(1), documents: z.string().min(1), document: z.string().min(1), document_text: z.string().min(1), document_given: z.string().min(1), document_opened: z.string().min(1), document_here: z.string().min(1), document_no_room: z.string().min(1), document_taken_back: z.string().min(1), document_fits: z.string().min(1), document_fits_none: z.string().min(1), document_dropped: z.string().min(1) });
const PROMPTS = parseAtBoundary(`the service's prompts ${fileURLToPath(SERVICE_PROMPTS_FILE)}`, Prompts, JSON.parse(readFileSync(SERVICE_PROMPTS_FILE, "utf8")));

/** A prompt's `{name}` places filled once each, left to right (a value's own braces are never read again). */
function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([a-z_]+)\}/g, (whole, name: string) => values[name] ?? whole);
}

/** Why the service refused a request: the code a client acts on, and the plain reason. */
export const ERROR_CODES = ["bad_request", "not_found", "refused", "beyond_authority", "ending"] as const;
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
export type SessionSettings = (engine: string, run: { readonly id: string; readonly project: ProjectView; readonly session: SessionView; /** How strongly this machine holds an AI's program now. */ readonly protection: ProtectionLevel; /** The class of the work its conversation brings along (D-766). */ readonly heard: Sensitivity; readonly tools: { readonly grants: readonly string[]; readonly offered: readonly RunTool[] } }) => Readonly<Record<string, unknown>>;

export type ManagerOptions = {
  readonly journal: ConversationJournal;
  readonly engines: EngineRegistry;
  readonly settings: SessionSettings;
  /** The service's registry, and the configuration below the project layer (the operator's files and options). */
  readonly registry: ParameterRegistry;
  readonly base: () => readonly LayerInput[];
  /** How strongly this machine holds an AI's program, as found at this start (Phase 3A Increment 3A.4); without it, what the platform gives before it is asked to try. */
  readonly protection?: Protection;
  /** How many bytes are free where the journal is, and where that is; without it, JUNO warns of nothing. */
  readonly room?: () => { readonly free: number; readonly path: string };
  /** The service's own folder for the files he attaches (D-783); without it, none may be attached. */
  readonly attachments?: string;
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
    readonly workspace: string | WorkFolders;
    readonly checkCommand: (command: string, programs: TrustAccess["fixed_programs"]) => string | null;
    /** Brings a project's new grant into a run of it that is under way (D-764). */
    readonly bring?: (run: string, grant: string, /** What its commands may reach from now on (D-769), and where its searches go (D-771). */ reach: ReturnType<typeof sessionAccess>["reach"]) => void;
    /** The trust anchor's own text, as the grant store's anchor was read from it: it names each key's approval method (D-586). */
    readonly anchorText?: string;
  };
  /** The time now; the system clock unless a test gives its own. */
  readonly clock?: () => Date;
  /**
   * The router's model catalogue (Phase 1 Increment 1.6; D-540), read on every routing decision; the shipped file unless
   * the hosting service gives the operator's over it.
   */
  readonly models?: () => ModelCatalogue;
  /**
   * Increment 1.7 (D-547): the kernel's changes of each engine run, and the undo of them; with `trust`'s workspace, which
   * maps a project's files to /work. Without it, the service keeps no change and refuses every undo.
   */
  readonly changes?: ChangeKeeper;
  /**
   * Phase 2 Increment 2.2: the installed packages, whose skills each session's model is offered, and the reading of a
   * folder of a project (its absolute path; null when it is not there). Without them a session has no skills.
   */
  readonly extensions?: ExtensionControl;
  /** Phase 2 Increment 2.4: opens an engine run's way to the tool servers, with `extensions` and `trust`. Without it a session has none. */
  readonly doors?: ToolDoors;
  readonly readFolder?: (path: string) => Promise<FolderReading | null>;
  /** Phase 2 Increment 2.5: how sensitive an engine run's data is so far, as the kernel holds it; a plugin is told nothing without it. */
  readonly sensitivityOf?: (run: string) => Sensitivity | null;
  /** Why the packages could not be opened at this start, when they should have been: a plugin that checks calls may be among them. */
  readonly packagesOff?: string;
};

/** A skill on in a project, as `skills.list` shows it; `listed`: whether the model is told of it by itself. */
export type SkillView = { readonly package: string; readonly title: string; readonly description: string; readonly version: string; readonly hash: string; readonly listed: boolean };

/**
 * Increment 1.7 (D-547): the kernel's record of what each engine run of a session changed, and the operator's undo of it.
 * Runs are named by their ids, oldest first; paths are under /work. Mode C's sessions (`MediatedSessions`) keep it.
 */
export type ChangeKeeper = {
  changes(runs: readonly string[]): readonly { readonly session: string; readonly call_seq: number; readonly tool: string; readonly files: readonly { readonly path: string; readonly undone: boolean }[] }[];
  /** D-793: forgets the runs of deleted conversations, and removes the content kept for them (`gone`; all unnamed when `idle`). */
  forget(runs: readonly string[], gone: ReadonlySet<string>, idle: boolean): void;
  undo(runs: readonly string[], ask: { readonly count: number; readonly file: string | null; readonly anyway?: true }, by: string): Promise<{ readonly outcome: "undone" | "refused" | "failed"; readonly reason: string | null; readonly restored: readonly { readonly path: string; readonly to: string | null }[]; readonly since?: readonly SinceView[] }>;
};

/** A change, as the Service API shows it (D-547): its run and call, its tool, and its files with whether each is undone. */
export type ChangeView = { readonly run: string; readonly call: number; readonly tool: string; readonly files: readonly { readonly path: string; readonly undone: boolean; readonly shown?: string }[] };

/**
 * A file somebody else changed after JUNO did, which an undo asks about first (D-685): whether JUNO knows what its own
 * change left there, whether the file is gone, and the lines that differ, as JUNO left them and as they are now.
 */
export type SinceView = { readonly path: string; readonly shown?: string; readonly known: boolean; readonly removed: boolean; readonly lines: { readonly from: number; readonly left: readonly string[]; readonly now: readonly string[] } | null };

/** An undo's answer (D-547): the outcome, its reason, each file put back or removed, what it asks about first, and the session as it is now. */
export type UndoView = { readonly outcome: "undone" | "refused" | "failed"; readonly reason: string | null; readonly files: readonly { readonly path: string; readonly removed: boolean; readonly shown?: string }[]; readonly since: readonly SinceView[]; /** The mark of what this answer shows, for an undo anyway to name (D-1013). */ readonly seen: string; readonly session: SessionView };

/** What a new session is asked for: the operator's own choices; what he left out is the agent's or the project's. */
type StartRequest = { readonly engine?: string; readonly model?: string; readonly profile?: string; readonly agent?: string };
/** Values of the session's own layer a session starts with (D-1009). */
type SessionValues = { readonly values?: Readonly<Record<string, unknown>> };
/** A grant drafted for the operator to sign (D-519): its project (new or existing), the unsigned grant and its access. */
type Drafted = { readonly project: { readonly id: string; readonly name: string; readonly path: string }; readonly grant: Omit<Grant, "signature"> };
type Draft = Drafted & { readonly isNew: boolean; readonly access: TrustAccess; readonly answer: DraftAnswer };
/** A grant drafted for a tool server's tools, or for one call of one (Phase 2 Increment 2.4). */
type ToolDraft = Drafted & { readonly approval: ToolsApproval | null };

/**
 * What `grants.draft` answers: the draft's id, what it is for, the grant to sign, the plain words to show first, and the
 * method the operator approves with now (D-586), which the Windows side signs with.
 */
export type DraftAnswer = { readonly draft: string; readonly project: Draft["project"]; readonly trust: string; readonly grant: Omit<Grant, "signature">; readonly says: readonly string[]; readonly signing_bytes: string; readonly expires_at: string; readonly approval: ApprovalMethod | null };

/** A tool server on in a project, as `tools.list` shows it; nothing of it is started to answer. */
export type ServerView = { readonly package: string; readonly title: string; readonly description: string; readonly version: string; readonly hash: string; readonly says: readonly string[]; readonly keys: readonly { readonly name: string; readonly says: string; readonly set: boolean }[]; readonly tools: number; readonly expires_at: string | null };

/** What a tool server lists now, held against what he approved (`tools.look`). */
export type ToolLook = ServerView & {
  /** What the list is, for `tools.draft` to name: he approves the tools he was shown. */
  readonly seen: string;
  readonly listed: readonly { readonly name: string; readonly description: string; readonly input_schema: Readonly<Record<string, unknown>>; readonly proposed: ToolClass; readonly class: ToolClass | "off"; readonly state: "on" | "changed" | "new" | "off" }[];
  readonly refused: readonly { readonly name: string; readonly reason: string }[];
  readonly gone: readonly string[];
  /** What each class means, in the words his approval carries. */
  readonly classes: Readonly<Record<ToolClass, string>>;
};

/** A parameter, as the API describes it (the future control plane renders this; architecture §5.2). */
export function describeParameter(parameter: Parameter): Record<string, unknown> {
  const { id, type, default: fallback, scope, governance, hot, owner, doc } = parameter;
  return { id, type, default: fallback, scope, governance, hot, owner, doc, ...("unit" in parameter && parameter.unit !== undefined ? { unit: parameter.unit } : {}), ...("range" in parameter ? { range: parameter.range } : {}), ...("values" in parameter ? { values: parameter.values } : {}), ...("pattern" in parameter ? { pattern: parameter.pattern, max_length: parameter.max_length } : {}) };
}

/** An agent as a session's record keeps it. */
function asSessionAgent({ name, title, version, hash, agent }: LoadedAgent): SessionAgent {
  const { role, prompt, tools, skills, parameters } = agent;
  return { name, title, version, hash, role, prompt, tools, skills, parameters };
}

/** A package's profile as the registry knows it: no package's name holds `_`, so it is never one of the operator's own. */
function packagedName({ name }: SessionProfile): string {
  return `package_${name}`;
}

/**
 * Whether the packages' record says a plugin may be on: turned on, and not since turned off everywhere or removed. A
 * record that does not read may say so.
 */
function pluginMayBeOn(journal: ServiceJournal): boolean {
  try {
    // Kept apart: an upgrade can bring a system that is on its first plugin.
    const plugins = new Set<string>();
    const on = new Set<string>();
    for (const { note } of journal.read(EXTENSIONS_RECORD)) {
      if (note.type === "service_package_installed" && (note.kind === "plugin" || note.parts?.some(({ kind }) => kind === "plugin") === true)) plugins.add(note.package);
      if (note.type === "service_package_enabled") on.add(note.package);
      if ((note.type === "service_package_disabled" && note.project === null && note.part === undefined) || note.type === "service_package_removed") on.delete(note.package);
    }
    return [...on].some((name) => plugins.has(name));
  } catch {
    return true;
  }
}

/** What data whose class is not known counts as. */
const HIGHEST = SENSITIVITY_LEVELS.reduce(maxSensitivity);

/**
 * THE choice behind an engine's one model (D-1009): the engine's own parameter that picks which model it asks
 * for, with every value it takes and the one in force. Null where the engine names its models itself.
 */
export type ModelPicks = { readonly parameter: string; readonly values: readonly string[]; readonly now: string };
function picksOf(declared: readonly Parameter[], effective: EffectiveParameters): ModelPicks | null {
  const parameter = declared.find((each) => each.type === "enum" && /^engine\..+\.model$/.test(each.id));
  return parameter?.type !== "enum" ? null : { parameter: parameter.id, values: parameter.values, now: String(effective.read(parameter)) };
}

/** A text without the blanks and joiners at its two ends: each end is walked once, so a long run inside costs nothing. */
function bare(text: string): string {
  const blank = (at: number): boolean => /[\s\u200c\u200d]/u.test(text.charAt(at));
  let [from, to] = [0, text.length];
  while (from < to && blank(from)) from += 1;
  while (to > from && blank(to - 1)) to -= 1;
  return text.slice(from, to);
}

/** What a list says of a session beyond its state (D-1003); `title` is null until he has written in it. */
export type SessionBrief = { readonly title: string | null; /** Its place in the order he started them, from 0: a list sorts by it, for an id says nothing of time. */ readonly place: number; readonly used: { readonly tokens_in: number; readonly tokens_out: number; readonly tokens_cached: number };
  /** What it wants of him, whether it is at work, and the last thing it set out to do in this turn, as a page may show it (D-1013). */
  readonly wants: ReturnType<typeof wants>; readonly at_work: boolean; readonly doing: { readonly tool: string; readonly target: string | null } | null };

export type Watcher = (entry: NoteEntry) => void;
/** Hears the words so far of an answer that is still being written; "" once it stands in the conversation, or is gone. */
export type PartialWatcher = (text: string) => void;

export class SessionManager {
  readonly #options: ManagerOptions;
  readonly #index: NoteEntry[];
  readonly #sessions = new Map<string, NoteEntry[]>();
  readonly #live = new Map<string, EngineSession>();
  readonly #stopAsked = new Set<string>();
  /** The sessions he deleted (D-793): nothing is written of them again. */
  readonly #gone: Set<string>;
  /** The undos under way: while one is, no copy kept for undo is removed but what a deleted conversation named. */
  #undoing = 0;
  /** What a start found half deleted, and is finishing. */
  deletions: Promise<readonly string[]> = Promise.resolve([]);
  readonly #starting = new Set<string>();
  readonly #watchers = new Map<string, Set<Watcher>>();
  readonly #partials = new Map<string, Set<PartialWatcher>>();
  /** What those watchers were told last of an answer that is still being written. */
  readonly #growing = new Map<string, string>();
  /** Drafts waiting for the operator's signature, one per project id; held in memory only (sign again after a restart). */
  readonly #drafts = new Map<string, Draft & { readonly id: string; readonly expiresAt: Date }>();

  readonly #toolDrafts = new Map<string, ToolDraft & { readonly answer: DraftAnswer; readonly expiresAt: Date }>();
  readonly #tools: ToolRuns | null;
  readonly #plugins: PluginRuns | null;
  /** Why no call may run: the packages could not be opened, and a plugin may be on among them (Phase 2 Increment 2.5 item 4). */
  readonly #pluginsLost: string | null;

  /** The files he attaches, where the service keeps any. */
  readonly #files: Attachments | null;

  /** Where each project's folder stands under `/work`; null for a service that drafts no grant. */
  readonly #folders: WorkFolders | null;

  private constructor(options: ManagerOptions) {
    this.#options = options;
    this.#folders = options.trust === undefined ? null : WorkFolders.of(options.trust.workspace);
    this.#tools = options.doors === undefined || options.extensions === undefined || options.trust === undefined ? null : new ToolRuns({ extensions: options.extensions, grants: options.trust.grants, doors: options.doors, project: (id) => this.project(id), now: () => this.#now() });
    this.#plugins = options.extensions === undefined ? null : new PluginRuns({ extensions: options.extensions, limits: () => ({ sensitivity: Sensitivity.parse(this.#parameters().read(SERVICE_PLUGINS_SENSITIVITY)), maxFailures: this.#parameters().read(SERVICE_PLUGINS_MAX_FAILURES) }) });
    this.#pluginsLost = options.packagesOff === undefined || !pluginMayBeOn(options.journal) ? null : `JUNO could not open your packages at this start (${options.packagesOff}), and a plugin that is on may check calls, so no call runs. Start JUNO again; if this stays, run JUNO Setup again`;
    this.#index = [...options.journal.read(INDEX_RECORD)];
    this.#gone = new Set(deletedOf(this.#index));
    for (const id of sessionsOf(this.#index)) this.#sessions.set(id, [...options.journal.read(sessionRecord(id))]);
    this.#files = options.attachments === undefined ? null : new Attachments(options.attachments, () => this.#parameters());
    // A file no conversation holds was never sent, or its conversation is gone.
    this.#files?.sweep(new Set(filesSent([...this.#sessions.values()].flat())));
    // D-520: every project's current signed grant joins the service's grant store again (a restart loses nothing); a
    // superseded one does not, so a session still naming it is refused (`unknown_grant`).
    const store = options.trust?.grants;
    if (store !== undefined) for (const project of projectsOf(this.#index)) for (const { grant } of [...(project.grant === null ? [] : [project.grant]), ...project.tools]) if (store.get(grant.id) === undefined) store.add(grant);
  }

  /**
   * Opens the manager on its journal: every project and session is read back. A session the replay finds live had an
   * engine run in the service that stopped; that run is gone, so the session is journalled interrupted, and waits for a
   * resume (D-516). Nothing else changes.
   */
  static open(options: ManagerOptions): SessionManager {
    const manager = new SessionManager(options);
    // D-793: a deletion a stop of the service cut short is finished.
    const unfinished = [...manager.#gone].filter((id) => !options.journal.erased(id));
    if (unfinished.length > 0) {
      // What still cannot go is said, never thrown away (D-794): the next start tries again.
      manager.deletions = manager.#purge(new Map(unfinished.map((id) => [id, options.journal.read(sessionRecord(id))]))).catch((error: unknown) => [`a deletion could not be finished: ${error instanceof Error ? error.message : String(error)}`]);
    }
    for (const id of manager.#sessions.keys()) {
      const view = manager.#view(id);
      if (holdsRun(view)) manager.#write(id, { type: "service_interrupted", reason: "the service started again, and the session's engine run did not survive it" });
    }
    return manager;
  }

  // Projects.

  addProject(name: string, path: string): ProjectView {
    const id = this.#newProjectId(name);
    this.#folder(id, path);
    this.#newProject(id, name, path);
    return this.project(id);
  }

  #newProject(id: string, name: string, path: string): void {
    // Judged again here: another project may have taken the folder since this one was drafted.
    this.#folder(id, path);
    this.#writeIndex({ type: "service_project", id, name, path });
    this.#folders?.place(id, path);
  }

  #newProjectId(name: string): string {
    const id = name.toLowerCase();
    if (!ID.test(id)) throw new ServiceError("bad_request", "a project's name is lower-case letters, digits and -, starting with a letter");
    if (this.projects().some((project) => project.id === id)) throw new ServiceError("refused", `a project named ${id} already exists`);
    return id;
  }

  /**
   * THE check of a project's folder (review of 1.2, note 7): an absolute, normalised path to an existing folder, never
   * the root, and, where the service drafts grants, one it can give a place under `/work` (WorkFolders): that place.
   */
  #folder(id: string, path: string): string | null {
    let folder: boolean;
    try {
      folder = isHostPath(path) && resolvePath(path) === path && dirname(path) !== path && statSync(path).isDirectory();
    } catch {
      folder = false;
    }
    if (!folder) throw new ServiceError("refused", `${path} is not a folder this service can see (an absolute, normalised path to an existing folder, not /)`);
    const folders = this.#folders;
    if (folders === null) return null;
    const refusals = folders.refusals(id, path);
    if (refusals.length > 0) throw new ServiceError("refused", refusals.join("; "));
    return folders.placeOf(id, path);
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

  /**
   * THE profiles a session may name (D-413), by name, each with the values it sets: the operator's own (architecture
   * §5.2), and, for a project, those of the packages on there (Phase 2 Increment 2.3). His own keeps its name.
   */
  profiles(projectId?: string): ProfileView[] {
    const own = this.#options.base().flatMap((input) => Object.entries(input.profiles ?? {}).map(([name, values]): ProfileView => ({ name, values, title: name, package: null })));
    const brought = projectId === undefined ? [] : (this.#options.extensions?.profiles(this.project(projectId).id) ?? []);
    const added = brought.filter(({ name }) => !own.some((profile) => profile.name === name)).map(({ name, values, title, version, hash }): ProfileView => ({ name, values, title, package: { version, hash } }));
    return [...own, ...added].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The profile a session names, as its record keeps it when a package brought it. */
  #packaged(project: ProjectView, name: string | null): SessionProfile | null {
    const found = name === null ? undefined : this.profiles(project.id).find((profile) => profile.name === name);
    return found?.package == null ? null : { name: found.name, title: found.title, ...found.package, values: { ...found.values } };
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
    const own = project.grant.access.own;
    return grantPlainWords(project.grant.grant, level, project.path, checkpointIgnore(this.#parameters()), own === undefined ? undefined : { now: own, before: own });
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

  /** How strongly this machine holds an AI's program now. */
  get protection(): Protection {
    return this.#options.protection ?? { ...platform().confinement, why: null };
  }

  /** The level in force for a project, in plain words, and why none of its sessions may run at it, if so (architecture §5.6). */
  protectionOf(id: string): Pick<Protection, "level"> & { readonly says: readonly string[]; readonly refusal: string | null } {
    return { level: this.protection.level, says: protectionWords(this.protection), refusal: protectionRefusal(this.project(id), true, this.protection) };
  }

  /** The script that runs a project's own web server when he names none: the project's own setting, else his (3A.5). */
  serverScript(id: string): string {
    return this.#resolution(this.#inputs({ project: this.project(id) })).read(PROJECT_SERVER_SCRIPT);
  }

  /** The files of a project no AI may open, because they are named like a secret or hold one (P3A-R3), by their paths in it. */
  async closedFiles(id: string): Promise<readonly string[]> {
    const parameters = this.#parameters();
    return (await lookedThrough(this.project(id).path, new ContentScanner(loadSecretPatterns(), { parameters }), parameters)).secrets;
  }

  /** How the operator approves now, and how this project's grant was approved, in plain words (D-586); null when unknown. */
  approval(id: string): { readonly now: string | null; readonly grant: string | null } {
    const words = (method: ApprovalMethod | null): string | null => (method === null ? null : approvalWords(method));
    return { now: words(currentApproval(this.#options.trust?.anchorText ?? "")), grant: words(this.project(id).grant?.method ?? null) };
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
  draftGrant(request: { readonly project?: string; readonly name?: string; readonly path?: string; readonly trust?: string; /** The whole list of hosts he adds for this project's commands (D-769). */ readonly hosts?: readonly string[]; /** The whole list of secret files its own web server may read (D-770); `draftServerFiles` looks at them first. */ readonly server_files?: readonly string[] }, more: OwnAllowed = { commands: [], web: [] }): DraftAnswer {
    const trust = this.#trust();
    let target: Draft["project"];
    let isNew: boolean;
    // D-764: what he always allows here stays until he picks a trust level again, which then holds alone.
    let [own, before]: [OwnAllowed, OwnAllowed] = [more, more];
    let levelName: string | undefined = request.trust;
    if (request.project !== undefined) {
      if (request.name !== undefined || request.path !== undefined) throw new ServiceError("bad_request", "a draft names an existing project, or a new project's name and folder, not both");
      const project = this.project(request.project);
      target = { id: project.id, name: project.name, path: project.path };
      isNew = false;
      before = project.grant?.access.own ?? { commands: [], web: [] };
      if (levelName === undefined) own = { commands: [...new Set([...before.commands, ...more.commands])], web: [...new Set([...before.web, ...more.web])], ...((request.hosts ?? before.hosts ?? []).length === 0 ? {} : { hosts: [...new Set(request.hosts ?? before.hosts)] }), ...((request.server_files ?? before.server_files ?? []).length === 0 ? {} : { server_files: [...new Set(request.server_files ?? before.server_files)] }) };
      levelName ??= project.trust ?? undefined;
      if (levelName === undefined) throw new ServiceError("bad_request", `project ${project.id} has no trust level yet; name one`);
    } else {
      if (request.name === undefined || request.path === undefined || levelName === undefined) throw new ServiceError("bad_request", "a new project's draft names its name, its folder and its trust level");
      target = { id: this.#newProjectId(request.name), name: request.name, path: request.path };
      isNew = true;
    }
    const work = this.#folder(target.id, target.path);
    if (work === null) throw new ServiceError("refused", "this service has no workspace, so it drafts no grant");
    const levels = trust.levels();
    const level = levels.find((candidate) => candidate.name === levelName);
    if (level === undefined) throw new ServiceError("not_found", `no trust level named ${String(levelName)} (the levels are: ${levels.map((candidate) => candidate.name).join(", ")})`);
    if ((own.hosts?.length ?? 0) > 0 && level.reach.commands.length === 0) throw new ServiceError("refused", `at trust level "${level.name}" no command reaches the internet, so there is no address to add`);
    const targets = new Set([...level.commands, ...own.commands]).size + new Set([...level.web, ...own.web]).size;
    if (targets > GRANT_TARGETS) throw new ServiceError("refused", `project ${target.id} would always allow ${String(targets)} commands and addresses, and one approval holds ${String(GRANT_TARGETS)}; allow this one once, or pick the trust level again to begin anew`);
    const { grant, access } = draftGrant({ project: target.id, work, level, own, now: this.#now(), days: this.#parameters().read(PROJECT_GRANT_DAYS) });
    // The kernel's own check of every allowlisted command, so the operator never signs one no session could run.
    const refusals = level.commands.map((command) => trust.checkCommand(command, access.fixed_programs)).filter((why): why is string => why !== null);
    if (refusals.length > 0) throw new ServiceError("refused", `trust level ${level.name} lists commands no session could run: ${refusals.join("; ")}`);
    const id = `d${randomBytes(8).toString("hex")}`;
    // D-568: a draft waits `project.draft.minutes` for its signature, then a signature for it is refused.
    const expiresAt = new Date(this.#now().getTime() + this.#parameters().read(PROJECT_DRAFT_MINUTES) * 60_000);
    const answer: DraftAnswer = { draft: id, project: target, trust: level.name, grant, says: [...grantPlainWords(grant, level, target.path, checkpointIgnore(this.#parameters()), { now: own, before }), ...protectionWords(this.protection)], signing_bytes: Buffer.from(grantSigningBytes(grant)).toString("base64"), expires_at: expiresAt.toISOString(), approval: currentApproval(trust.anchorText ?? "") };
    this.#drafts.set(target.id, { id, project: target, isNew, grant, access, expiresAt, answer });
    return answer;
  }

  /**
   * Drafts the project's grant with these as the secret files its own web server may read (D-770). One he adds is a file
   * JUNO keeps from every AI, and no link: what an AI may open needs no right, and a link could lead to another later.
   */
  async draftServerFiles(id: string, files: readonly string[]): Promise<DraftAnswer> {
    const project = this.project(id);
    const had = project.grant?.access.own?.server_files ?? [];
    const closed = await this.closedFiles(id);
    for (const file of files.filter((each) => !had.includes(each))) {
      if (!isOwnFile(project.path, file)) throw new ServiceError("refused", `${shownInput(file)} is no file of this project; name one by its path in the project, such as .env`);
      if (!closed.includes(file)) throw new ServiceError("refused", `JUNO does not keep ${shownInput(file)} from anyone, so the project's server reads it already`);
    }
    return this.draftGrant({ project: id, server_files: files });
  }

  /** The secret files a project's own web server may read now (D-770): none once the approval has ended. */
  serverFiles(id: string): readonly string[] {
    return filesForServer(this.project(id), this.#now());
  }

  /**
   * Installs a drafted grant with the operator's signature (plan item 2): refused unless the signature verifies against
   * the service's trust anchor. A new project is journalled with it; an existing project's earlier grant is revoked, so a
   * changed trust level takes effect at once. Journalled first, then granted.
   */
  signGrant(draftId: string, signature: string): { readonly project: ProjectView; readonly status: GrantStatus } {
    const trust = this.#trust();
    const toolDraft = this.#toolDrafts.get(draftId);
    if (toolDraft !== undefined) return this.#signTools(draftId, toolDraft, signature);
    const draft = [...this.#drafts.values()].find((candidate) => candidate.id === draftId);
    if (draft === undefined) throw new ServiceError("not_found", `no draft ${draftId} is waiting (a draft lasts until it expires, the service restarts or the project is drafted again)`);
    if (this.#now().getTime() >= draft.expiresAt.getTime()) {
      this.#drafts.delete(draft.project.id);
      throw new ServiceError("refused", `draft ${draftId} expired at ${draft.expiresAt.toISOString()}, before its signature came back, so nothing was signed or changed; draft it again`);
    }
    const grant = this.#signed(draft.grant, signature);
    if (draft.isNew) this.#newProject(this.#newProjectId(draft.project.name), draft.project.name, draft.project.path);
    const previous = this.project(draft.project.id).grant;
    const { search, ...access } = draft.access;
    this.#writeIndex({ type: "service_grant", project: draft.project.id, grant, access: { ...access, names: [...access.names], fixed_programs: [...access.fixed_programs], ...(search === undefined ? {} : { search: [...search] }) }, method: approvedWith(signature, trust.anchorText ?? ""), protection: this.protection.level });
    this.#drafts.delete(draft.project.id);
    trust.grants.add(grant);
    if (previous !== null && trust.grants.get(previous.grant.id)?.revoked_at === null) trust.grants.revoke(previous.grant.id, this.#now());
    // His other conversations of the project go on under what he just signed: what it replaced opens nothing any more.
    for (const view of this.sessions()) if (view.project === draft.project.id && holdsRun(view)) trust.bring?.(view.runs.at(-1) ?? "", grant.id, sessionAccess(this.project(draft.project.id)).reach);
    return { project: this.project(draft.project.id), status: this.grantStatus(draft.project.id) };
  }

  /** THE check of a drafted grant's signature (D-413): the grant with it, or a refusal. */
  #signed(drafted: Omit<Grant, "signature">, signature: string): Grant {
    const { grants } = this.#trust();
    // A signature over any other draft's bytes does not verify over this draft's: it is refused here (D-568).
    const grant = { ...drafted, signature };
    if (!grantSignatureValid(grant, grants.trustAnchor)) throw new ServiceError("refused", "the signature does not verify against the operator's key that this service trusts, so nothing was changed");
    if (grants.get(grant.id) !== undefined) throw new ServiceError("refused", `a grant ${grant.id} is already held, so nothing was changed; draft again`);
    return grant;
  }

  // Tool servers (Phase 2 Increment 2.4).

  #server(project: ProjectView, name: string): LoadedServer {
    const server = this.#options.extensions?.servers(project.id).find((candidate) => candidate.name === name);
    if (server === undefined) throw new ServiceError("not_found", `no tool server named ${name} is on in ${project.id}; turn it on first`);
    return server;
  }

  #approvedOf(project: ProjectView, server: string): ProjectTools | null {
    const offered = this.#tools?.approved(project.id) ?? [];
    return project.tools.find((tools) => tools.package === server && offered.some(({ grant }) => grant === tools.grant.id)) ?? null;
  }

  #serverView(project: ProjectView, loaded: LoadedServer): ServerView {
    const approved = this.#approvedOf(project, loaded.name);
    const { name, title, description, version, hash } = loaded;
    return { package: name, title, description, version, hash, says: serverWords(loaded), keys: this.#options.extensions?.keys(name) ?? [], tools: approved?.tools.length ?? 0, expires_at: approved?.grant.expires_at ?? null };
  }

  /** The tool servers on in a project, each with what it is, its keys and how many of its tools he approved. */
  servers(projectId: string): ServerView[] {
    const project = this.project(projectId);
    return (this.#options.extensions?.servers(project.id) ?? []).map((loaded) => this.#serverView(project, loaded));
  }

  /** What a server lists now; this starts it, once, to ask. */
  async #listed(loaded: LoadedServer): Promise<{ readonly tools: readonly ServerTool[]; readonly refused: ToolLook["refused"] }> {
    const connection = this.#options.extensions?.connect(loaded);
    if (connection === undefined) throw new ServiceError("refused", "this service has no tool servers");
    try {
      return takenTools(await connection.tools());
    } catch (error: unknown) {
      throw new ServiceError("refused", `${loaded.title} did not answer: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      connection.close();
    }
  }

  /** A server's tools as they are now, each held against what he approved (plan items 3 and 4). */
  async lookAtTools(projectId: string, server: string): Promise<ToolLook> {
    const project = this.project(projectId);
    const loaded = this.#server(project, server);
    const { tools, refused } = await this.#listed(loaded);
    const approved = this.#approvedOf(project, server);
    const listed = tools.map((tool): ToolLook["listed"][number] => {
      const had = approved?.tools.find(({ name }) => name === tool.name);
      const stands = approved === null ? "new" : had === undefined ? "off" : isApproved(loaded, had, tool) ? "on" : "changed";
      return { name: tool.name, description: tool.description, input_schema: tool.input_schema, proposed: tool.proposed, class: stands === "on" && had !== undefined ? had.class : stands === "off" ? "off" : tool.proposed, state: stands };
    });
    return { ...this.#serverView(project, loaded), seen: seenHash(tools), listed, refused, gone: (approved?.tools ?? []).filter(({ name }) => !tools.some((tool) => tool.name === name)).map(({ name }) => name), classes: CLASS_WORDS };
  }

  /** Keeps a key for a server that is on in a project, or deletes it (null). The key is in no note and no answer. */
  setToolKey(projectId: string, server: string, key: string, value: string | null): ServerView {
    const project = this.project(projectId);
    const loaded = this.#server(project, server);
    if (!loaded.server.keys.some(({ name }) => name === key)) throw new ServiceError("not_found", `${loaded.title} asks for no key named ${key}`);
    this.#options.extensions?.setKey(server, key, value);
    return this.#serverView(project, loaded);
  }

  /**
   * Drafts the operator's approval of a server's tools in a project (plan item 3): each tool as the server lists it now,
   * at the class he gave it, else the one proposed. `seen`: the list he was
   * shown (`tools.look`); one that changed since then stops the draft.
   */
  async draftTools(projectId: string, server: string, classes: Readonly<Record<string, ToolClass | "off">>, seen: string): Promise<DraftAnswer> {
    const project = this.project(projectId);
    const work = this.#folder(project.id, project.path);
    if (work === null) throw new ServiceError("refused", "this service has no workspace, so it drafts no grant");
    const loaded = this.#server(project, server);
    const { tools } = await this.#listed(loaded);
    if (seenHash(tools) !== seen) throw new ServiceError("refused", `the tools of ${loaded.title} changed since you were shown them; look at them again`);
    const unknown = Object.keys(classes).find((name) => !tools.some((tool) => tool.name === name));
    if (unknown !== undefined) throw new ServiceError("bad_request", `${loaded.title} has no tool ${unknown}`);
    const approved = approvedTools(loaded, tools, classes);
    if (approved.length === 0) throw new ServiceError("refused", `none of the tools of ${loaded.title} would be on; to use none, turn it off`);
    if (new Set(approved.map(({ offered }) => offered)).size !== approved.length) throw new ServiceError("refused", `${loaded.title} has two tools JUNO cannot tell apart by name`);
    const parameters = this.#parameters();
    const approval: ToolsApproval = { package: server, hash: loaded.hash, tools: approved.map((tool) => ApprovedTool.parse(tool)) };
    const grant = draftToolsGrant({ principal: GRANT_PRINCIPAL, project: project.id, work, now: this.#now(), sensitivity: this.#toolSensitivity(), approval, days: parameters.read(PROJECT_GRANT_DAYS) });
    return this.#keepToolDraft(project, grant, approval, toolsWords(grant, loaded.title, project.path, approval, loaded));
  }

  /**
   * Drafts his approval of what a session is parked on, exactly as it is (D-764): once, for a tool's call that cannot be
   * undone, a command or a web address; or `always`, as a renewal of the project's own grant with this command or address in it.
   */
  draftToolCall(sessionId: string, always = false): DraftAnswer {
    const view = this.session(sessionId);
    const project = this.project(view.project);
    const fix = this.#fix(view);
    if (fix?.why !== undefined) throw new ServiceError("refused", `JUNO never allows that: ${fix.why}`);
    if (always) {
      if (fix?.always !== true || fix.value === null) throw new ServiceError("refused", `what session ${sessionId} waits for cannot be allowed always in ${project.id}`);
      return this.draftGrant({ project: project.id }, fix.what === "command" ? { commands: [fix.value], web: [] } : { commands: [], web: [fix.value] });
    }
    const target = view.park?.target ?? null;
    const work = this.#folder(project.id, project.path);
    const held = target?.field === "input" ? (this.#tools?.approved(project.id) ?? []).find(({ tool }) => tool.capability === view.park?.tool || `${DOOR_TOOL_PREFIX}${tool.offered}` === view.park?.tool) : undefined;
    const own = fix?.once === true && fix.what !== "call" ? fix.what : null;
    if (target === null || (held === undefined && own === null) || work === null) throw new ServiceError("refused", `session ${sessionId} is not waiting for one call he can approve by itself`);
    if (target.value.length > GRANT_TARGET_CHARACTERS) throw new ServiceError("refused", `what that call was given is longer than ${String(GRANT_TARGET_CHARACTERS)} characters, which is more than one approval can hold`);
    const parameters = this.#parameters();
    const made = { principal: GRANT_PRINCIPAL, project: project.id, work, now: this.#now(), minutes: parameters.read(SERVICE_TOOLS_CALL_MINUTES) };
    const grant = draftCallGrant(held === undefined ? { ...made, sensitivity: sessionSensitivity(project), ...(own === "command" ? { capability: FIXED_COMMAND_CAPABILITY, exactly: [{ field: "command", value: target.value }, { field: "cwd", value: target.cwd ?? work }] } : { capability: WEB_CAPABILITY, exactly: [{ field: "url", value: target.value }] }) } : { ...made, sensitivity: this.#toolSensitivity(), capability: held.tool.capability, exactly: [target] });
    const reaches = own === "command" && this.protection.level !== "basic" ? reachOf(sessionAccess(project).reach, target.value) : [];
    const says = held === undefined
      ? own === "address"
        ? ["One web address, to be opened.", `Exactly this one: ${shownInput(target.value)}`, "Whoever runs that address learns that it was opened."]
        : ["One command, which cannot be undone as a whole.", `Exactly this one: ${shownInput(target.value)}`, `It runs in ${shownInput(target.cwd === undefined || target.cwd === work ? project.path : joinPath(project.path, relativePath(work, target.cwd)))}`, ...(reaches.length === 0 ? [] : [`While it runs it may reach ${reaches.join(" ")} on the internet, and nothing else.`]), ...(this.protection.level === "basic" ? protectionWords(this.protection) : [])]
      : [`One call of the tool ${held.tool.name} of ${held.server}, which cannot be undone.`, `With exactly this input: ${shownInput(target.value)}`];
    return this.#keepToolDraft(project, grant, null, [...says, `Once, until ${grant.expires_at}.`]);
  }

  #keepToolDraft({ id, name, path }: ProjectView, grant: Omit<Grant, "signature">, approval: ToolsApproval | null, says: readonly string[]): DraftAnswer {
    const now = this.#now().getTime();
    for (const [old, draft] of this.#toolDrafts) if (draft.expiresAt.getTime() <= now) this.#toolDrafts.delete(old);
    const draft = `d${randomBytes(8).toString("hex")}`;
    const expiresAt = new Date(now + this.#parameters().read(PROJECT_DRAFT_MINUTES) * 60_000);
    const project = { id, name, path };
    const answer: DraftAnswer = { draft, project, trust: approval === null ? "one call" : "tools", grant, says, signing_bytes: Buffer.from(grantSigningBytes(grant)).toString("base64"), expires_at: expiresAt.toISOString(), approval: currentApproval(this.#trust().anchorText ?? "") };
    this.#toolDrafts.set(draft, { project, grant, approval, answer, expiresAt });
    return answer;
  }

  /** A draft that waits for its signature, of a project's grant or of one call or tool, for JUNO's own window to show and have signed. */
  heldDraft(draftId: string): DraftAnswer {
    const draft = this.#toolDrafts.get(draftId) ?? [...this.#drafts.values()].find(({ id }) => id === draftId);
    if (draft === undefined || draft.expiresAt.getTime() <= this.#now().getTime()) throw new ServiceError("not_found", `no draft ${draftId} is waiting; ask for it again`);
    return draft.answer;
  }

  #signTools(draftId: string, draft: ToolDraft & { readonly expiresAt: Date }, signature: string): { readonly project: ProjectView; readonly status: GrantStatus } {
    const trust = this.#trust();
    const { project: { id }, approval } = draft;
    if (this.#now().getTime() >= draft.expiresAt.getTime()) {
      this.#toolDrafts.delete(draftId);
      throw new ServiceError("refused", `draft ${draftId} expired before its signature came back, so nothing was signed or changed; ask for it again`);
    }
    const drawn = approval === null ? null : this.#options.extensions?.servers(id).find(({ name }) => name === approval.package);
    if (approval !== null && drawn?.hash !== approval.hash) {
      this.#toolDrafts.delete(draftId);
      throw new ServiceError("refused", `${approval.package} is not on in ${id} as it was when you were asked, so nothing was approved; look at its tools again`);
    }
    const grant = this.#signed(draft.grant, signature);
    if (approval !== null) {
      const previous = this.project(id).tools.find((tools) => tools.package === approval.package);
      this.#writeIndex({ type: "service_tools", project: id, approval, grant, method: approvedWith(signature, trust.anchorText ?? "") });
      if (previous !== undefined && trust.grants.get(previous.grant.id)?.revoked_at === null) trust.grants.revoke(previous.grant.id, this.#now());
    }
    this.#toolDrafts.delete(draftId);
    trust.grants.add(grant);
    return { project: this.project(id), status: this.grantStatus(id) };
  }

  /** Ends every approval of a server's tools: its package is being removed, and another of its name starts with none. */
  endTools(server: string): void {
    const ended = this.projects().flatMap(({ tools }) => tools.filter((approved) => approved.package === server));
    if (ended.length === 0) return;
    this.#writeIndex({ type: "service_tools_ended", package: server });
    const { grants } = this.#trust();
    for (const { grant } of ended) if (grants.get(grant.id)?.revoked_at === null) grants.revoke(grant.id, this.#now());
  }

  /** The most sensitive session a tool server may be used from, as the operator set it. */
  #toolSensitivity(): Sensitivity {
    return Sensitivity.parse(this.#parameters().read(SERVICE_TOOLS_SENSITIVITY));
  }

  /** The tools a run of this session is offered: what he approved, within its agent's own limit. */
  #toolsFor(project: ProjectView, agent: SessionAgent | null): readonly OfferedTool[] {
    const sensitivity = this.#toolSensitivity();
    return (this.#tools?.approved(project.id) ?? []).filter(({ tool }) => agent?.tools == null || agent.tools.includes(runTool(tool, sensitivity).tool));
  }

  /** Why a run may not call a tool of a server now, or null when it may: the kernel asks before each call (plan item 4). */
  async toolRefusal(run: string, tool: string): Promise<string | null> {
    return this.#tools === null ? "this service has no tool servers" : this.#tools.refusal(run, tool);
  }

  /** Stops, in every run, what the operator just turned off: its program ends now, not at the run's end (D-696). */
  stopOff(): void {
    this.#tools?.stopOff();
    this.#plugins?.stopOff();
  }

  /** Stops every tool server; the service's own stop. */
  closeTools(): void {
    this.#tools?.closeAll();
    this.#plugins?.closeAll();
  }

  /** THE status of a project's grant now (plan item 3), with the warning days the operator configured. */
  grantStatus(id: string): GrantStatus {
    this.#trust();
    const status = grantStatus(this.project(id), this.#now(), this.#parameters().read(PROJECT_GRANT_WARN_DAYS));
    const older = this.#olderThanLevel(id);
    const warnings = [this.#roomLeft()?.says, status.warning, older].filter((each) => typeof each === "string");
    return { ...status, older: older !== null, warning: warnings.length === 0 ? null : warnings.join(" ") };
  }

  /** What to say of an approval from before its level opened an address to a command (D-769) or a web search (D-771): what he signed stands until he renews it. */
  #olderThanLevel(id: string): string | null {
    const { grant, trust } = this.project(id);
    const level = this.#trust().levels().find(({ name }) => name === trust);
    if (grant === null || level === undefined) return null;
    const more = [
      ...(grant.access.reach === undefined && level.reach.commands.length > 0 ? [`let ${level.reach.commands[0] ?? ""} reach ${level.reach.hosts.join(" ")}`] : []),
      ...(grant.access.search === undefined && level.search.length > 0 ? [`let every model search the web, through ${level.search.join(" or ")}`] : []),
    ];
    return more.length === 0 ? null : `Project ${id}'s approval is from before JUNO could ${more.join(", and ")}. Renew it to allow that: ${grantCommand(`renew ${id}`)}.`;
  }

  /** THE judgement of the free space on the journal's drive (D-750): null while there is enough; else what to say, and whether new work still starts. */
  #roomLeft(): { readonly says: string; readonly stops: boolean } | null {
    if (this.#options.room === undefined) return null;
    const { free, path } = this.#options.room();
    const parameters = this.#parameters();
    const stops = free < parameters.read(SERVICE_ROOM_STOP_MB) * 1e6;
    if (!stops && free >= parameters.read(SERVICE_ROOM_WARN_MB) * 1e6) return null;
    return { stops, says: `Only ${roomText(free)} is free on the drive that holds JUNO's journal (${path}). ${stops ? "JUNO starts nothing new until there is more" : "When it is full, JUNO can do nothing"}: make room there.` };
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
  #inputs(scope: { readonly project?: ProjectView; readonly session?: Pick<SessionView, "values" | "profile" | "packaged" | "agent"> }): LayerInput[] {
    const { project, session } = scope;
    return [
      ...this.#options.base(),
      ...(project === undefined ? [] : [{ layer: "project" as const, source: `project ${project.id}`, values: project.values }]),
      ...(session?.agent == null ? [] : [{ layer: "agent" as const, source: `the agent ${session.agent.name} ${session.agent.version}`, values: session.agent.parameters }]),
      // A package's profile is known only to the session that names it, and applies with the session's authority (§5.4).
      ...(session?.packaged == null ? [] : [{ layer: "operator" as const, source: `the profile package ${session.packaged.name} ${session.packaged.version}`, profiles: { [packagedName(session.packaged)]: session.packaged.values } }]),
      ...(session === undefined ? [] : [{ layer: "session" as const, source: "the session", values: session.values, ...(session.profile === null ? {} : { profile: session.packaged === null ? session.profile : packagedName(session.packaged) }) }]),
    ];
  }

  #resolution(inputs: readonly LayerInput[]): EffectiveParameters {
    const resolution = resolveParameters(this.#options.registry, inputs);
    if (!resolution.ok) throw new ServiceError("refused", `the configuration is refused (fail closed): ${resolution.refusals.map(refusalText).join("; ")}`);
    return resolution.parameters;
  }

  #resolve(inputs: readonly LayerInput[]): Readonly<Record<string, unknown>> {
    return this.#resolution(inputs).snapshot();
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
    const effective = this.#resolve(this.#inputs({ project: this.project(view.project), session: { ...view, values: { ...view.values, [id]: value } } }));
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
  detail(id: string, screen?: Screen): SessionView & { readonly next: Continuation; readonly offer: ParkOffer | null; readonly fix: ParkFix | null } & SessionBrief {
    const view = this.session(id);
    const fix = this.#fix(view);
    return { ...view, ...this.#brief(view, sessionsOf(this.#index)), next: continuation(view, this.#hears(id)), offer: parkOffer(view, this.#remedy(view)), fix: fix === null || fix.value === null || screen === undefined ? fix : { ...fix, shown: SCREENS[screen].one(fix.value) } };
  }

  /** Whether the session's engine takes his words while its model works (contract 1.6). */
  #hears(id: string): boolean {
    return this.#live.get(id)?.steer !== undefined;
  }

  /** Every session, or a project's, as a list shows it (D-1003): with its title and what it used. */
  listed(project?: string): (SessionView & SessionBrief)[] {
    const order = sessionsOf(this.#index);
    return this.sessions(project).map((view) => ({ ...view, ...this.#brief(view, order) }));
  }

  /** THE title of a session (D-413), and THE sum of what its runs reported. */
  #brief(view: SessionView, order: readonly string[]): SessionBrief {
    const used = { tokens_in: 0, tokens_out: 0, tokens_cached: 0 };
    const { stop } = continuation(view);
    const working = stop === "at_safe_point";
    let doing: SessionBrief["doing"] = null;
    for (const entry of this.#sessions.get(view.id) ?? []) {
      const { note } = entry;
      if (note.type === "service_input") doing = null;
      if (working && note.type === "service_event" && note.event.type === "tool_call") {
        const call = entryView(entry, 0, SCREENS.page);
        if (call?.kind === "tool_call") doing = { tool: call.tool, target: call.target };
      }
      if (note.type === "service_event" && note.event.type === "usage") for (const key of ["tokens_in", "tokens_out", "tokens_cached"] as const) used[key] += typeof note.event[key] === "number" ? note.event[key] : 0;
    }
    return { title: this.#title(view.id), place: order.indexOf(view.id), used, wants: wants(view), at_work: working, doing };
  }

  /**
   * THE title of a session (D-413): the first line he wrote in it, or in the one it continues, as a page may show it, and
   * no longer than the parameter allows. A joiner is never its first or last character: there it is no spelling.
   */
  #title(id: string): string | null {
    const entries = this.#sessions.get(id) ?? [];
    const line = this.#named(id) ?? this.#begun(entries);
    if (line === null) return null;
    const most = this.#parameters().read(SERVICE_VIEW_TITLE_CHARACTERS);
    const letters = [...line].slice(0, most);
    const shown = (): string => SCREENS.page.one(bare(letters.join("")));
    while ([...shown()].length > most) letters.pop();
    return shown();
  }

  /** The name he gave this session, or one it goes on from: the latest (D-795). */
  #named(id: string): string | null {
    const entries = this.#sessions.get(id) ?? [];
    for (const { note } of entries.toReversed()) if (note.type === "service_renamed") return note.title;
    const from = this.#from(entries);
    return from === null ? null : this.#named(from);
  }

  #from(entries: readonly NoteEntry[]): string | null {
    for (const { note } of entries) if (note.type === "service_handoff" && note.from !== undefined) return note.from;
    return null;
  }

  /** The first line he wrote, in the first of the sessions this one goes on from that holds one. */
  #begun(entries: readonly NoteEntry[]): string | null {
    const from = this.#from(entries);
    const before = from === null ? null : this.#begun(this.#sessions.get(from) ?? []);
    if (before !== null) return before;
    const first = entries.map(({ note }) => note).find((note) => note.type === "service_input");
    if (first?.type !== "service_input") return null;
    const written = bare(first.text);
    return written === "" ? (first.skill?.name ?? first.files?.[0]?.name ?? null) : bare(written.split("\n", 1)[0] ?? "");
  }

  /** THE view of a session's entries (D-534), with the diff lines its effective parameters allow. */
  views(id: string, entries: readonly NoteEntry[], screen: Screen = "terminal"): (EntryView | null)[] {
    const view = this.session(id);
    const resolution = resolveParameters(this.#options.registry, this.#inputs({ project: this.project(view.project), session: view }));
    const lines = resolution.ok ? resolution.parameters.read(SERVICE_VIEW_DIFF_LINES) : 0;
    return entries.map((entry) => entryView(entry, lines, SCREENS[screen]));
  }

  session(id: string): SessionView {
    if (!this.#sessions.has(id)) throw new ServiceError("not_found", `no session ${id}`);
    return this.#view(id);
  }

  #view(id: string): SessionView {
    const view = sessionView(this.#sessions.get(id) ?? []);
    if (view === null) return { id, project: "", engine: "", model: "", profile: null, packaged: null, agent: null, attended: true, handoff: { from: null, to: null }, conversation: id, state: "damaged", goes_on: false, reason: "its record does not begin with its creation", runs: [], values: {}, effective: {}, park: null, seq: 0 };
    return view;
  }

  // Models and routing (Phase 1 Increment 1.6; D-539 to D-544).

  #catalogue(): ModelCatalogue {
    try {
      return (this.#options.models ?? loadModelCatalogue)();
    } catch (error: unknown) {
      throw new ServiceError("refused", `the model catalogue is refused (fail closed): ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * What the router reads for a session of `project`: the registered engines' models, the catalogue, its parameters. A model
   * that goes on with the work of `session` is given what it heard, which an approval for less since does not take back
   * (D-766 item 6); a run the kernel no longer holds heard no more than an approval of the project ever admitted.
   */
  #routing(project: ProjectView, attended: boolean, parameters: EffectiveParameters, session: string | null = null): Parameters<typeof route>[1] {
    return { offered: (name) => this.#options.engines.engine(name)?.describe().models ?? null, catalogue: this.#catalogue(), parameters, attended, sensitivity: session === null ? sessionSensitivity(project) : maxSensitivity(sessionSensitivity(project), this.#workOf(session, everAdmitted(this.#index, project.id))) };
  }

  /**
   * Every model the registered engines offer, with what the catalogue says of it, its ceiling, and, for a project, why
   * the router would refuse it to an attended session there (null: it may serve one). THE rule is the router's.
   */
  models(projectId?: string): Record<string, unknown>[] {
    const project = projectId === undefined ? null : this.project(projectId);
    const parameters = this.#resolution(this.#inputs(project === null ? {} : { project }));
    const catalogue = this.#catalogue();
    const routing = project === null ? null : this.#routing(project, true, parameters);
    const described = (engine: string) => this.#options.engines.engine(engine)?.describe();
    return this.#options.engines.names().flatMap((engine) =>
      (described(engine)?.models ?? []).map((model) => {
        const choice = { engine, model };
        const listed = catalogue.get(keyOf(choice));
        return { engine, model, picks: picksOf(described(engine)?.parameters ?? [], parameters), says: listed?.says ?? null, listed: listed !== undefined, paid: described(engine)?.paid?.includes(model) ?? false, files: described(engine)?.files === true, sees: described(engine)?.sees?.[model] ?? null, takes_pdf: described(engine)?.takes_pdf?.includes(model) === true, ceiling: ceilingOf(choice, catalogue, parameters), refusal: routing === null ? null : modelRefusal(choice, routing) };
      }),
    );
  }

  /** The model an engine's real task is asked of (D-667): the operator's default there, else its first not known to need payment. */
  taskModel(engine: string): string | null {
    const defaults = this.#resolution(this.#inputs({}));
    const { models = [], paid = [] } = this.#options.engines.engine(engine)?.describe() ?? {};
    const chosen = defaults.read(ROUTER_DEFAULT_ENGINE) === engine ? defaults.read(ROUTER_DEFAULT_MODEL) : "";
    return models.includes(chosen) ? chosen : (models.find((model) => !paid.includes(model)) ?? models[0] ?? null);
  }

  /**
   * Creates a session and starts its first run (plan items 1 and 3). The engine, model and profile are the operator's
   * choice, or else the project's defaults (`router.default.*`, at the project layer over the operator's); the router
   * then applies the choice, refusing a model the session may not use and falling back only by the operator's policy.
   * Every route is journalled: a refused one in the index, a taken one in the new session's record. `agent` (Phase 2
   * Increment 2.3): the one it works as; the engine and model that agent prefers come after the operator's choice and
   * before the project's defaults.
   */
  async create(request: { readonly project: string; readonly attended?: boolean } & StartRequest & SessionValues): Promise<SessionView> {
    const project = this.project(request.project);
    const { asked, profile, works } = this.#startsOn(project, request);
    const agent = works === null ? null : asSessionAgent(works);
    if (asked.engine === "" || asked.model === "") throw new ServiceError("refused", `no engine and model were named, and project ${project.id} has no default (set ${ROUTER_DEFAULT_ENGINE.id} and ${ROUTER_DEFAULT_MODEL.id})`);
    const attended = request.attended ?? true;
    const unheld = protectionRefusal(project, attended, this.protection);
    if (unheld !== null) throw new ServiceError("refused", unheld);
    const packaged = this.#packaged(project, profile);
    const values = request.values ?? {};
    const parameters = this.#resolution(this.#inputs({ project, session: { values, profile, packaged, agent } }));
    const decided = route(asked, this.#routing(project, attended, parameters));
    if (decided.chosen === null) {
      this.#writeIndex({ type: "service_route", cause: "create", project: project.id, route: { ...decided } });
      throw new ServiceError("refused", `no model may serve this session: ${routeRefusalText(decided)}`);
    }
    this.#carries(decided.chosen.engine, agent);
    const id = this.#newSession({ project, chosen: decided.chosen, profile, packaged, agent, attended, values, effective: parameters.snapshot(), decided });
    await this.#startRun(id, "created");
    return this.#view(id);
  }

  /** THE engine, model and profile a new session asks for (D-413, D-665): the operator's choice, the agent's, the defaults. */
  #startsOn(project: ProjectView, request: StartRequest): { readonly asked: ModelChoice; readonly profile: string | null; readonly works: LoadedAgent | null } {
    if ((request.engine === undefined) !== (request.model === undefined)) throw new ServiceError("bad_request", "a session names both its engine and its model, or neither (the project's defaults are used)");
    const defaults = this.#resolution(this.#inputs({ project }));
    const works = request.agent === undefined ? null : this.#agentToStart(project, request.agent);
    const fallbackProfile = defaults.read(ROUTER_DEFAULT_PROFILE);
    return {
      asked: { engine: request.engine ?? works?.agent.prefers?.engine ?? defaults.read(ROUTER_DEFAULT_ENGINE), model: request.model ?? works?.agent.prefers?.model ?? defaults.read(ROUTER_DEFAULT_MODEL) },
      profile: request.profile ?? (fallbackProfile === "" ? null : fallbackProfile),
      works,
    };
  }

  /**
   * What a new session with this request would start on, by the router's own answer, so a surface shows the real names;
   * `refusal`: why none would start. Null names: nothing is set.
   */
  next(request: { readonly project: string } & StartRequest): { readonly engine: string | null; readonly model: string | null; readonly profile: string | null; readonly refusal: string | null } {
    const project = this.project(request.project);
    const { asked, profile } = this.#startsOn(project, request);
    if (asked.engine === "" || asked.model === "") return { engine: null, model: null, profile, refusal: "no model is set" };
    const unheld = protectionRefusal(project, true, this.protection);
    const decided = route(asked, this.#routing(project, true, this.#resolution(this.#inputs({ project }))));
    const { engine, model } = decided.chosen ?? asked;
    return { engine, model, profile, refusal: unheld ?? (decided.chosen === null ? routeRefusalText(decided) : null) };
  }

  /** Journals a new session: named in the index, created on its route's model, and its route. */
  #newSession(made: { readonly project: ProjectView; readonly chosen: ModelChoice; readonly profile: string | null; readonly packaged: SessionProfile | null; readonly agent: SessionAgent | null; readonly attended: boolean; readonly values: Readonly<Record<string, unknown>>; readonly effective: Readonly<Record<string, unknown>>; readonly decided: Route; readonly cause?: "create" | "switch" }): string {
    const id = this.#options.newId?.() ?? `s${randomBytes(6).toString("hex")}`;
    if (!ID.test(id) || this.#sessions.has(id)) throw new ServiceError("refused", `the session id ${id} is taken or not valid`);
    this.#writeIndex({ type: "service_listed", id });
    this.#sessions.set(id, []);
    this.#write(id, { type: "service_session", id, project: made.project.id, engine: made.chosen.engine, model: made.chosen.model, profile: made.profile, effective: made.effective, attended: made.attended, ...(made.agent === null ? {} : { agent: made.agent }), ...(made.packaged === null ? {} : { packaged: made.packaged }) });
    if (Object.keys(made.values).length > 0) this.#write(id, { type: "service_values", scope: "session", target: id, values: { ...made.values }, effective: made.effective });
    this.#write(id, { type: "service_route", cause: made.cause ?? "create", route: { ...made.decided } });
    return id;
  }

  /**
   * Switches a session's model (plan item 2). The router judges the new choice as it judges a new session's. Within the
   * same engine the model changes in place: the live run takes it from its next model call (an engine that can,
   * contract 1.2), or the next run starts on it. Across engines (or on an engine that cannot switch a live run), a new
   * session in the same project continues this one, and its model is handed what it has not heard (D-544, D-766), while this one is stopped and names its successor. Answers the session that runs on.
   */
  async switchModel(id: string, request: { readonly engine?: string; readonly model: string } & SessionValues): Promise<SessionView> {
    const view = this.session(id);
    const allowed = continuation(view);
    if (!allowed.switch) throw new ServiceError("refused", `the switch is refused: ${allowed.why}`);
    const asked = { engine: request.engine ?? view.engine, model: request.model };
    const project = this.project(view.project);
    const named = request.values ?? {};
    const changed = Object.keys(named).length > 0 && this.#changes(view, project, named);
    if (asked.engine === view.engine && asked.model === view.model && !changed) throw new ServiceError("bad_request", `session ${id} already runs on ${keyOf(asked)}`);
    this.#agentStillOn(view);
    const parameters = this.#resolution(this.#inputs({ project, session: { ...view, values: { ...view.values, ...named } } }));
    const decided = route(asked, this.#routing(project, view.attended, parameters, id));
    if (decided.chosen === null) {
      this.#write(id, { type: "service_route", cause: "switch", route: { ...decided } });
      throw new ServiceError("refused", `no model may serve this session: ${routeRefusalText(decided)}`);
    }
    const chosen = decided.chosen;
    this.#carries(chosen.engine, view.agent);
    const live = this.#live.get(id);
    const running = live !== undefined && holdsRun(view);
    if (!changed && chosen.engine === view.engine && (!running || live.switchModel !== undefined)) {
      if (running) {
        // The documents in use stay whole, so a model without the room for them does not take the session on (Phase 2 Increment 2.6).
        const inUse = documentsNow(this.#sessions.get(id) ?? []).filter(({ outcome }) => outcome === "given");
        const room = this.#room(view, 0, chosen);
        if (inUse.length > 0 && !room.fits) throw new ServiceError("refused", `${inUse.map(({ title }) => title).join(", ")} is in use here and does not fit ${room.model}: it needs about ${String(room.need)} tokens and that model takes ${String(room.context)}. Start a new session on it, or pick another model`);
        try {
          await live.switchModel?.(chosen.model);
        } catch (error: unknown) {
          if (error instanceof NeedsNewRun) return this.#handoff(view, project, decided, chosen, named);
          throw new ServiceError("refused", `the engine did not switch the model: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      this.#write(id, { type: "service_route", cause: "switch", route: { ...decided } });
      this.#write(id, { type: "service_switched", model: chosen.model, live: running });
      return this.#view(id);
    }
    return this.#handoff(view, project, decided, chosen, named);
  }

  /** Whether any of `named` is another value than the session was last given, or than a run of it would start with now. */
  #changes(view: SessionView, project: ProjectView, named: Readonly<Record<string, unknown>>): boolean {
    const now = this.#resolution(this.#inputs({ project, session: view })).snapshot();
    const holds = (effective: Readonly<Record<string, unknown>>, key: string): unknown => (effective[key] as { readonly value?: unknown } | undefined)?.value;
    return Object.entries(named).some(([key, value]) => holds(view.effective, key) !== value || holds(now, key) !== value);
  }

  // Undo (Phase 1 Increment 1.7; D-547).

  /** A path under /work as the operator reads it: relative to the project's folder when it lies there, else the host's. */
  #shown(project: ProjectView, work: string): string {
    const host = this.#folders?.toHost(work) ?? null;
    if (host === null) return work;
    const rel = relativePath(project.path, host);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) ? rel : host;
  }

  /** The kernel's changes of every run of session `id`, oldest first (`/undo` lists them). */
  changes(id: string): readonly ChangeView[] {
    const view = this.session(id);
    const project = this.project(view.project);
    return (this.#options.changes?.changes(view.runs) ?? []).map((change) => ({ run: change.session, call: change.call_seq, tool: change.tool, files: change.files.map((file) => ({ path: this.#shown(project, file.path), undone: file.undone })) }));
  }

  /** The changes as one kind of screen may show them, and THE mark of them (D-1013). */
  shownChanges(id: string, screen?: Screen): { readonly changes: readonly ChangeView[]; readonly seen: string } {
    const changes = this.changes(id);
    return { changes: screen === undefined ? changes : changes.map((change) => ({ ...change, files: change.files.map((file) => ({ ...file, shown: SCREENS[screen].one(file.path) })) })), seen: seenHash(changes) };
  }

  /**
   * The operator undoes the session's changes (plan item 2): the last one, the last `count`, or only those to one file
   * (relative to the project's folder, or absolute). Refused while the session is running or damaged (THE rule,
   * `continuation`), so no change of its is under way. The kernel decides what is undone (THE plan) and journals it in
   * the run whose change it undid; the service journals the outcome in the session's record (`service_undo`), whatever
   * it is, so every undo, refused ones included, is in its history. `by`: the principal who asked (the API's). `seen`:
   * the mark of what he was shown; when that is no longer what stands there, nothing is undone.
   */
  async undo(...of: Parameters<SessionManager["undone"]>): Promise<UndoView> {
    this.#undoing += 1;
    try {
      return await this.undone(...of);
    } finally {
      this.#undoing -= 1;
    }
  }

  /** `undo`, which holds the deleting of kept copies off while it runs (D-793). */
  private async undone(id: string, ask: { readonly count?: number; readonly file?: string; readonly anyway?: true; readonly seen?: string }, by: string, screen?: Screen): Promise<UndoView> {
    const view = this.session(id);
    const allowed = continuation(view);
    if (!allowed.undo) throw new ServiceError("refused", `the undo is refused: ${allowed.why}`);
    const project = this.project(view.project);
    const count = ask.count ?? 1;
    let file: string | null = null;
    if (ask.file !== undefined) {
      const host = isAbsolute(ask.file) ? ask.file : joinPath(project.path, ask.file);
      file = this.#folders?.toWork(host) ?? null;
      if (file === null) throw new ServiceError("bad_request", `${ask.file} is not a file of this service's workspace`);
    }
    const { changes } = this.#options;
    const sinceOf = (settled: { readonly since?: readonly SinceView[] }): SinceView[] => (settled.since ?? []).map((each) => ({ ...each, path: this.#shown(project, each.path) }));
    /** THE mark in two halves: what JUNO changed, as `shownChanges` gives it, and what this undo asked about. */
    const [made, asks] = [this.shownChanges(id).seen, (since: readonly SinceView[]): string => seenHash({ count, file, since })];
    if (ask.seen !== undefined && ask.seen.slice(0, made.length) !== made) throw new ServiceError("refused", "what JUNO changed here is not as you were shown it, so nothing was undone; look at it again");
    const undo = (anyway: boolean): ReturnType<ChangeKeeper["undo"]> => (changes === undefined ? Promise.resolve({ outcome: "refused", reason: "this service keeps no change, so there is nothing to undo", restored: [] }) : changes.undo(view.runs, { count, file, ...(anyway ? { anyway: true } : {}) }, by));
    // "Anyway" is for what he was shown: it is asked again first, and stands only when the answer is the same one.
    const again = ask.anyway === true && ask.seen !== undefined ? await undo(false) : null;
    const settled = again !== null && ((again.since ?? []).length === 0 || ask.seen !== `${made}${asks(sinceOf(again))}`) ? again : await undo(ask.anyway === true);
    const files = settled.restored.map((entry) => ({ path: this.#shown(project, entry.path), removed: entry.to === null }));
    const since = sinceOf(settled);
    // The kernel names files under /work; the operator reads them as his project's.
    const reason = since.reduce((text, file, index) => text?.replaceAll(settled.since?.[index]?.path ?? file.path, () => file.path) ?? null, settled.reason);
    this.#write(id, { type: "service_undo", asked: { count, file: ask.file ?? null }, outcome: settled.outcome, reason, files });
    const seen = `${this.shownChanges(id).seen}${asks(since)}`;
    if (screen === undefined) return { outcome: settled.outcome, reason, files, since, seen, session: this.#view(id) };
    const { one } = SCREENS[screen];
    return {
      outcome: settled.outcome,
      reason: reason === null ? null : one(reason),
      files: files.map((each) => ({ ...each, shown: one(each.path) })),
      since: since.map((each) => ({ ...each, shown: one(each.path), lines: each.lines === null ? null : { ...each.lines, left: each.lines.left.map(one), now: each.lines.now.map(one) } })),
      seen,
      session: this.#view(id),
    };
  }

  /** A switch across engines (D-544): a new session continues `view`, and its model is handed what it has not heard (`#seeded`). */
  async #handoff(view: SessionView, project: ProjectView, decided: Route, chosen: ModelChoice, more: Readonly<Record<string, unknown>> = {}): Promise<SessionView> {
    const values = { ...view.values, ...more };
    const effective = this.#resolution(this.#inputs({ project, session: { ...view, values } })).snapshot();
    const next = this.#newSession({ project, chosen, profile: view.profile, packaged: view.packaged, agent: view.agent, attended: view.attended, values, effective, decided, cause: "switch" });
    // It goes on with the first session's conversation on that engine, so a switch back finds what was said there (D-766).
    const conversation = [...this.#chain(view.id)].find(({ engine }) => engine === chosen.engine)?.conversation;
    this.#write(next, { type: "service_handoff", from: view.id, ...(conversation === undefined ? {} : { conversation }) });
    this.#write(view.id, { type: "service_handoff", to: next });
    // The earlier session's run is no longer needed: it stops, which the handoff says; the operator decided no stop (D-665).
    if (holdsRun(view) && this.#live.has(view.id)) await this.#stopSession(view.id, null);
    await this.#startRun(next, "created");
    return this.#view(next);
  }

  // Deleting and renaming (Phase 3A, the director's point 4; D-793 to D-795).

  /**
   * Deletes whole conversations, for good: one or several (`sessions`), or all of a project's. A conversation is every
   * session that goes on from another, so naming any one of them takes them all. Their words, attached files, the engines'
   * own records and the file contents kept for undo go from the disk; the journal's chains stand and verify. Undo of what
   * they changed ends; the project's files stay as they are. Refused whole, deleting nothing, while any of them works.
   */
  async delete(ask: { readonly sessions: readonly string[] } | { readonly project: string }): Promise<{ readonly deleted: readonly string[]; readonly left: readonly string[] }> {
    const named = (): readonly string[] => {
      if ("project" in ask) return this.sessions(ask.project).map(({ id }) => id);
      const all = new Set(ask.sessions);
      for (const id of all) {
        const { handoff } = this.session(id);
        for (const other of [handoff.from, handoff.to]) if (other !== null && this.#sessions.has(other)) all.add(other);
      }
      return [...all];
    };
    const refuseWorking = (ids: readonly string[]): void => {
      const working = ids.filter((id) => this.#working(id));
      if (working.length === 0) return;
      const titles = working.map((id) => this.#title(id) ?? "a conversation with no name");
      throw new ServiceError("refused", `still working: ${titles.join(", ")}. Stop it first, then delete it; nothing was deleted`);
    };
    refuseWorking(named());
    // One that waits, or has ended its turn, still holds a run: it is stopped first.
    for (const id of named()) if (this.#live.has(id) && holdsRun(this.#view(id))) await this.#stopSession(id, null);
    // He may have written to one while another stopped: from here to the note nothing waits, so nothing comes between.
    const ids = named();
    refuseWorking(ids);
    if (ids.length === 0) return { deleted: [], left: [] };
    // Asked before anything is written down or destroyed: a deletion is whole or does not begin.
    const damaged = this.#options.journal.unverified();
    if (damaged !== null) throw new ServiceError("refused", `JUNO's journal record ${damaged} is damaged, so nothing was deleted`);
    const gone = new Map(ids.map((id) => [id, this.#sessions.get(id) ?? []]));
    this.#writeIndex({ type: "service_deleted", sessions: [...ids] });
    for (const id of ids) {
      this.#gone.add(id);
      this.#sessions.delete(id);
    }
    return { deleted: ids, left: await this.#purge(gone) };
  }

  /** Whether a model is at work in this session now: THE view's rule of what a stop would reach (`continuation`). */
  #working(id: string): boolean {
    const { stop } = continuation(this.#view(id));
    return this.#starting.has(id) || stop === "at_safe_point";
  }

  /**
   * Destroys what is kept of these deleted sessions, whose records are `gone`. Answers what of it could not be destroyed,
   * in words. The journal goes last: until then a start reads the records again and finishes the rest.
   */
  async #purge(gone: ReadonlyMap<string, readonly NoteEntry[]>): Promise<readonly string[]> {
    const left: string[] = [];
    const runs: string[] = [];
    const held = new Set(filesSent([...this.#sessions.values()].flat()));
    for (const file of filesSent([...gone.values()].flat())) if (!held.has(file)) this.#files?.drop(file);
    /** What each engine calls its records of these conversations. */
    const kept = new Map<string, Set<string>>();
    for (const [id, entries] of gone) {
      const view = sessionView(entries);
      this.#live.delete(id);
      this.#stopAsked.delete(id);
      this.#watchers.delete(id);
      this.#partials.delete(id);
      this.#growing.delete(id);
      if (view === null) continue;
      for (const run of view.runs) {
        runs.push(run);
        this.#tools?.close(run);
        this.#plugins?.close(run);
      }
      const names = kept.get(view.engine) ?? new Set<string>();
      names.add(view.conversation);
      for (const { note } of entries) if (note.type === "service_event" && note.event.type === "kept" && typeof note.event["as"] === "string") names.add(note.event["as"]);
      kept.set(view.engine, names);
    }
    for (const [name, names] of kept) {
      const engine = this.#options.engines.engine(name);
      try {
        if (engine === undefined) throw new Error("that engine is not part of this JUNO now");
        await engine.forget?.([...names]);
      } catch (error: unknown) {
        left.push(`the engine ${name}'s own record of it may remain: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const named = this.#options.journal.erase([...gone.keys()]);
    const idle = this.#undoing === 0 && ![...this.#sessions.keys()].some((id) => this.#working(id));
    this.#options.changes?.forget(runs, named, idle);
    return left;
  }

  /** Names a conversation as he wishes (D-795). The name is his words, so it is kept in the conversation and goes with it. */
  rename(id: string, title: string): SessionView & SessionBrief {
    this.session(id);
    const line = bare(title.split("\n", 1)[0] ?? "").trim();
    if (line === "") throw new ServiceError("bad_request", "a conversation's name cannot be empty");
    this.#write(id, { type: "service_renamed", title: [...line].slice(0, 500).join("") });
    return { ...this.#view(id), ...this.#brief(this.#view(id), sessionsOf(this.#index)) };
  }

  /** The session and those it goes on from, the first one first. */
  #chain(id: string): readonly SessionView[] {
    const view = this.#view(id);
    return [...(view.handoff.from === null ? [] : this.#chain(view.handoff.from)), view];
  }

  /**
   * THE part of a session's chain its engine's model has not heard (D-413, D-766): the sessions after the last one of the
   * same conversation whose model took an input, on an engine that goes on with one; else all the earlier ones.
   */
  #unheard(id: string): { readonly heard: readonly SessionView[]; readonly unheard: readonly SessionView[] } {
    const before = this.#chain(id).slice(0, -1);
    const { conversation, engine } = this.#view(id);
    const keeps = this.#options.engines.engine(engine)?.describe().conversations === true;
    const last = keeps ? before.findLastIndex((view) => view.conversation === conversation && this.#took(this.#sessions.get(view.id) ?? [])) : -1;
    return { heard: before.slice(0, last + 1), unheard: before.slice(last + 1) };
  }

  /** THE rule of whether a session's model has heard an input (D-413, D-766): it said or did something after one. */
  #took(entries: readonly NoteEntry[]): boolean {
    const asked = entries.findIndex(({ note }) => note.type === "service_input");
    return asked !== -1 && entries.slice(asked).some(({ note }) => note.type === "service_event" && (note.event.type === "text" || note.event.type === "tool_call"));
  }

  /** Entries of a conversation as words for this session's model, as far as they fit it (D-766). */
  #words(id: string, entries: readonly NoteEntry[]): string {
    const view = this.#view(id);
    const parameters = this.#resolution(this.#inputs({ project: this.project(view.project), session: view }));
    const room = Math.floor((contextOf(view, this.#catalogue(), parameters) * parameters.read(SERVICE_HANDOFF_CONTEXT_PERCENT) * parameters.read(SERVICE_DOCUMENTS_BYTES_PER_TOKEN)) / 100);
    return transcript(entries, Math.min(room, parameters.read(SERVICE_HANDOFF_SUMMARY_BYTES)));
  }

  /** The sessions whose words and files the next input hands over: those this session's model has not heard, until it has taken one. */
  #toHand(id: string): readonly SessionView[] {
    return this.#took(this.#sessions.get(id) ?? []) ? [] : this.#unheard(id).unheard;
  }

  /**
   * What the engine is sent for the operator's input (D-544, D-766): the input itself, or, until the model of a session
   * that continues others has taken an input, the handoff prompt before it, with what was said in them that its model has not heard.
   */
  #seeded(id: string, text: string): string {
    const earlier = this.#toHand(id);
    const last = earlier.at(-1);
    const said = this.#words(id, earlier.flatMap((view) => this.#sessions.get(view.id) ?? []));
    if (last === undefined || said === "") return text;
    return fill(PROMPTS.handoff, { session: last.id, engine: last.engine, model: last.model, summary: said, input: text });
  }

  /** Contract 1.8 (D-766): what the model of a session's engine said and heard before the input under way, as JUNO's record has it. */
  #earlier(id: string): string {
    return this.#words(id, this.#before(id));
  }

  /** The entries of the conversation before the input under way that the model has to be handed. */
  #before(id: string): readonly NoteEntry[] {
    const own = this.#sessions.get(id) ?? [];
    const under = own.findLastIndex(({ note }) => note.type === "service_input" || note.type === "service_decision");
    const before = own.slice(0, own[under]?.note.type === "service_input" ? under : own.length);
    const views = !this.#took(before) ? this.#unheard(id).heard : this.#chain(id).slice(0, -1);
    return [...views.flatMap((view) => this.#sessions.get(view.id) ?? []), ...before];
  }

  /** The name an engine gave its own record of a session's conversation, by its last `kept` event in it. */
  #keptAs(id: string): string | null {
    const { conversation } = this.#view(id);
    const events = this.#chain(id).filter((view) => view.conversation === conversation).flatMap((view) => this.#sessions.get(view.id) ?? []);
    for (const { note } of events.toReversed()) if (note.type === "service_event" && note.event.type === "kept" && typeof note.event["as"] === "string") return note.event["as"];
    return null;
  }

  async #startRun(id: string, cause: "created" | "resumed"): Promise<void> {
    // A run that is starting counts as work under way (D-793): no deletion takes its session from under it.
    this.#starting.add(id);
    try {
      await this.#started(id, cause);
    } finally {
      this.#starting.delete(id);
    }
  }

  async #started(id: string, cause: "created" | "resumed"): Promise<void> {
    const view = this.#view(id);
    const run = `${id}-r${String(view.runs.length + 1)}`;
    const engine = this.#options.engines.engine(view.engine);
    try {
      if (engine === undefined) throw new Error(`the engine ${view.engine} is no longer registered`);
      const project = this.project(view.project);
      const unheld = protectionRefusal(project, view.attended, this.protection);
      if (unheld !== null) throw new Error(unheld);
      // Contract 1.2 (D-541): the run reads the session's own effective parameters (its project's and its own layers).
      const parameters = this.#resolution(this.#inputs({ project, session: view }));
      // D-539: a new run is judged again (a project's grant, the catalogue or the operator's parameters may have changed
      // since the route); a model that may no longer serve the session does not start.
      // D-766: the model goes on with, or is handed, the conversation's earlier work, so the kernel counts from it.
      const heard = this.#workOf(id);
      const refusal = modelRefusal({ engine: view.engine, model: view.model }, this.#routing(project, view.attended, parameters, id));
      if (refusal !== null) throw new Error(`the router refuses ${keyOf({ engine: view.engine, model: view.model })} now: ${refusal}`);
      const offered = engine.describe().tools === true ? this.#toolsFor(project, view.agent) : [];
      const sensitivity = this.#toolSensitivity();
      const settings = this.#options.settings(view.engine, { id: run, project, session: view, protection: this.protection.level, heard, tools: { grants: [...new Set(offered.map(({ grant }) => grant))], offered: offered.map(({ tool }) => runTool(tool, sensitivity)) } });
      this.#plugins?.open(run, { project: project.id, given: heard, write: (note) => this.#write(id, note) });
      const door = offered.length === 0 ? undefined : await this.#tools?.open(run, project.id, offered);
      const kept = this.#keptAs(id);
      const started = await engine.start({ id: run, conversation: view.conversation, ...(engine.describe().conversations === true ? { ...(kept === null ? {} : { kept }), earlier: () => this.#earlier(id) } : {}), ...(engine.describe().files === true && this.#files !== null ? { file: (file: string) => this.#givenFile(id, file), earlierFiles: () => filesSent(this.#before(id)) } : {}), model: view.model, settings, parameters, ...(door === undefined ? {} : { tools: { name: TOOL_DOOR, command: door.command, args: door.args, ...(door.connect === undefined ? {} : { connect: door.connect }) } }), ...(engine.describe().instructions === true ? { instructions: () => this.#instructionsText(id, run) } : {}) });
      this.#live.set(id, started);
      this.#write(id, { type: "service_run", run, cause, refused: null });
    } catch (error: unknown) {
      this.#tools?.close(run);
      this.#plugins?.close(run);
      this.#write(id, { type: "service_run", run, cause, refused: `the engine did not start the run: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  #live_(id: string): EngineSession {
    const live = this.#live.get(id);
    // By D-516 a session in a live state holds its run; one that does not is a fault, refused rather than guessed at.
    if (live === undefined) throw new ServiceError("refused", `session ${id} holds no engine run`);
    return live;
  }

  // Agents (Phase 2 Increment 2.3).

  /** The agents on in a project, for the operator to pick one, each with why it cannot be started there now. */
  agents(projectId: string): AgentView[] {
    const project = this.project(projectId);
    return (this.#options.extensions?.agents(project.id) ?? [])
      .map((loaded): AgentView => ({ package: loaded.name, title: loaded.title, description: loaded.description, version: loaded.version, hash: loaded.hash, role: loaded.agent.role, prefers: loaded.agent.prefers, tools: loaded.agent.tools, skills: loaded.agent.skills, refusal: this.#agentRefusal(project, loaded.name) }))
      .sort((a, b) => (a.package < b.package ? -1 : 1));
  }

  /**
   * THE judgement whether a session of `project` may work as an agent now (D-413): it is on there, and its own words,
   * which count as sensitive as a skill's files, may go to the project's models. Null when it may.
   */
  #agentRefusal(project: ProjectView, name: string, starts = true): string | null {
    const found = this.#options.extensions?.agents(project.id).find((agent) => agent.name === name);
    if (found === undefined) return `no agent named ${name} is on in this project; turn it on first`;
    const counts = Sensitivity.parse(this.#parameters().read(SERVICE_SKILLS_SENSITIVITY));
    const most = sessionSensitivity(project);
    if (maxSensitivity(counts, most) !== most) return `an agent's words count as ${counts} (the parameter ${SERVICE_SKILLS_SENSITIVITY.id}), above what this project's models may be given (${most})`;
    const missing = starts ? (found.agent.skills ?? []).filter((skill) => this.#options.extensions?.loaded(project.id).some((loaded) => loaded.kind === "skill" && loaded.name === skill) !== true) : [];
    return missing.length === 0 ? null : `the agent ${name} works with skills that are not on in this project (${missing.join(", ")}); turn them on first`;
  }

  #agentToStart(project: ProjectView, name: string): LoadedAgent {
    const why = this.#agentRefusal(project, name);
    const found = this.#options.extensions?.agents(project.id).find((agent) => agent.name === name);
    if (why !== null || found === undefined) throw new ServiceError("refused", why ?? `no agent named ${name} is on in this project`);
    return found;
  }

  /** A session goes on as its agent only while that agent is on in its project; an upgrade leaves it at its version. */
  #agentStillOn(view: SessionView): void {
    const why = view.agent === null ? null : this.#agentRefusal(this.project(view.project), view.agent.name, false);
    if (why !== null) throw new ServiceError("refused", `the session works as an agent it may not be now: ${why}, or start a new session`);
  }

  /** An agent runs only on an engine that gives its words to the model. */
  #carries(engine: string, agent: SessionAgent | null): void {
    if (agent !== null && this.#options.engines.engine(engine)?.describe().instructions !== true) throw new ServiceError("refused", `the engine ${engine} does not run agents; pick another model`);
  }

  /** What an engine gives its model before each input: JUNO's own text, the documents in use, then what each plugin adds, in their order. */
  #instructionsText(id: string, run: string): string {
    const added = (this.#plugins?.additions(run) ?? []).map(({ title, text }) => fill(PROMPTS.plugin, { title, text }));
    return [this.#ownInstructions(id, run), ...this.#documentTexts(id), ...added].filter((text) => text !== "").join("\n\n");
  }

  /** JUNO's own part of it: the session's agent, then the skills, then the names of the reference documents. */
  #ownInstructions(id: string, run: string): string {
    const { agent } = this.#view(id);
    const words = agent === null ? [] : [fill(PROMPTS.agent, { title: agent.title, role: agent.role, prompt: agent.prompt.trim() }), ...(agent.tools === null ? [] : [agent.tools.length === 0 ? PROMPTS.agent_no_tools : fill(PROMPTS.agent_tools, { tools: agent.tools.join(", ") })])];
    return [...words, this.#skillsText(id, run), this.#documentsText(id)].filter((text) => text !== "").join("\n\n");
  }

  // Skills (Phase 2 Increment 2.2).

  /** THE skills of a session's project that are its own: all that are on there, or those of them its agent names. */
  #skillsOf(project: string, agent: SessionAgent | null): readonly LoadedPackage[] {
    return (this.#options.extensions?.loaded(project) ?? []).filter(({ kind, name }) => kind === "skill" && (agent?.skills == null || agent.skills.includes(name)));
  }

  /** THE skills a session's model is told of now (plan item 2), within the bound its own parameters set. */
  #skills(project: ProjectView, agent: SessionAgent | null, parameters: EffectiveParameters): SkillList {
    return skillList(this.#skillsOf(project.id, agent), parameters.read(SERVICE_SKILLS_LIST_BYTES), (skill) => fill(PROMPTS.skill, skill));
  }

  /** What an engine gives its model of the skills, before each input; journalled when it is not what it was. */
  #skillsText(id: string, run: string): string {
    const view = this.#view(id);
    const project = this.project(view.project);
    const parameters = this.#resolution(this.#inputs({ project, session: view }));
    const { lines, listed, left_off } = this.#skills(project, view.agent, parameters);
    const named = ({ name, version, hash }: LoadedPackage): { name: string; version: string; hash: string } => ({ name, version, hash });
    const told = { listed: listed.map(named), left_off: left_off.map(named), bytes: parameters.read(SERVICE_SKILLS_LIST_BYTES) };
    const last = this.#sessions.get(id)?.findLast(({ note }) => note.type === "service_skills")?.note;
    const before = last?.type === "service_skills" ? last : { listed: [], left_off: [] };
    if (JSON.stringify([before.listed, before.left_off]) !== JSON.stringify([told.listed, told.left_off])) this.#write(id, { type: "service_skills", run, ...told });
    return lines.length === 0 ? "" : fill(PROMPTS.skills, { list: lines.join("\n") });
  }

  /** The skills on in a project, for the operator to name one. */
  skills(projectId: string): SkillView[] {
    const project = this.project(projectId);
    const { listed, left_off } = this.#skills(project, null, this.#resolution(this.#inputs({ project })));
    const view = (told: boolean) => ({ name, title, description, version, hash }: LoadedPackage): SkillView => ({ package: name, title, description, version, hash, listed: told });
    return [...listed.map(view(true)), ...left_off.map(view(false))].sort((a, b) => (a.package < b.package ? -1 : 1));
  }

  /** A project, for the packages' part to read a folder of it. */
  projectFolder(id: string): ProjectFolder {
    const { path } = this.project(id);
    return { id, read: (folder) => this.#options.readFolder?.(joinPath(path, folder)) ?? Promise.resolve(null) };
  }

  /** The skills in a project's own folder that he has not turned on as they are now. */
  foundSkills(id: string): Promise<Found> {
    return this.#options.extensions?.found(this.projectFolder(id)) ?? Promise.resolve({ skills: [], refused: [] });
  }

  /** What a path is to the skills of an engine run's session now, for the kernel to judge a read of it; null: none of theirs. */
  skillRead(run: string, path: string): SkillReading | null {
    const view = [...this.#sessions.keys()].filter((id) => run.startsWith(`${id}-r`)).map((id) => this.#view(id)).find(({ runs }) => runs.includes(run));
    if (view === undefined) return null;
    const reading = this.#options.extensions?.skillAt(view.project, path) ?? null;
    if (reading?.ok === true && reading.document !== undefined) {
      const refusal = this.#documentRefusal(view, reading.skill, reading.document);
      if (refusal !== null) return { ok: false, reason: refusal };
    } else if (reading?.ok === true && !this.#skillsOf(view.project, view.agent).some(({ name }) => name === reading.skill)) return { ok: false, reason: `the skill ${reading.skill} is not one this session's agent works with` };
    return reading?.ok === true ? { ok: true, skill: reading.skill, version: reading.version, hash: reading.hash, file: reading.file, sensitivity: Sensitivity.parse(this.#parameters().read(SERVICE_SKILLS_SENSITIVITY)) } : reading;
  }

  /** A skill the operator named, which must be on in the session's project and used by its engine. */
  #namedSkill(view: SessionView, name: string): LoadedPackage {
    const skill = this.#skillsOf(view.project, view.agent).find((loaded) => loaded.name === name);
    if (skill === undefined && view.agent?.skills?.includes(name) === false) throw new ServiceError("refused", `this session's agent, ${view.agent.title}, does not work with the skill ${name}; start a session without the agent to use it`);
    if (skill === undefined) throw new ServiceError("refused", `no skill named ${name} is on in this project; turn it on first`);
    if (this.#options.engines.engine(view.engine)?.describe().instructions !== true) throw new ServiceError("refused", `the engine ${view.engine} does not use skills; pick another model`);
    return skill;
  }

  /**
   * Sends the operator's input; answers once the engine's turn ends (it parks, ends, stops or fails). `skill`: the one he
   * named, which the model is asked to open itself, so its reading is judged and journalled like any other.
   */
  async send(id: string, text: string, skill: string | null = null, attached: readonly string[] = [], secrets: readonly string[] = []): Promise<SessionView> {
    const view = this.session(id);
    const allowed = continuation(view, this.#hears(id));
    // Contract 1.6 (D-757): what he writes while the model works reaches it with its next turn, where its engine can.
    if (allowed.steer && skill === null && attached.length === 0 && text.trim() !== "" && this.#live.get(id)?.steer?.(text) === true) {
      this.#write(id, { type: "service_input", text });
      return this.#view(id);
    }
    if (attached.length > 0 && allowed.steer) throw new ServiceError("refused", "files can be sent once the model has ended its turn; wait, or stop it");
    if (!allowed.send) throw new ServiceError("refused", `the input is refused: ${allowed.why}`);
    const room = this.#roomLeft();
    if (room?.stops === true) throw new ServiceError("refused", room.says);
    this.#agentStillOn(view);
    const live = this.#live_(id);
    const named = skill === null ? null : this.#namedSkill(view, skill);
    const files = this.#filesToSend(view, attached, secrets);
    // Files said before that this model has not heard go along, with the words they were said in.
    const along = this.#files === null || this.#options.engines.engine(view.engine)?.describe().files !== true ? [] : [...new Set([...filesSent(this.#toHand(id).flatMap((each) => this.#sessions.get(each.id) ?? [])), ...files.map((file) => file.id)])];
    const sent = this.#seeded(id, named === null ? text : fill(text === "" ? PROMPTS.begin_skill : PROMPTS.use_skill, { name: named.name, file: skillFile(named), input: text }));
    this.#write(id, { type: "service_input", text, ...(named === null ? {} : { skill: { name: named.name, version: named.version, hash: named.hash } }), ...(files.length === 0 ? {} : { files: [...files] }) });
    await this.#drive(id, live, async () => {
      if (this.#plugins?.adds(live.id) === true) {
        await this.#plugins.prompt(live.id, this.#ownInstructions(id, live.id), this.#wordsAs(this.#dataOf(live.id)), this.#mayTell(this.project(view.project)));
        if (this.#stopAsked.has(id)) return { session: live.id, state: "stopped", reason: "the operator stopped it" };
      }
      return along.length === 0 ? live.send(sent) : live.send(sent, along);
    });
    await this.#giveDocuments(id, live);
    return this.#view(id);
  }

  // Attached files (D-783).

  #attached(): Attachments {
    if (this.#files === null) throw new ServiceError("refused", "this JUNO keeps no attached files");
    return this.#files;
  }

  /** Whether a session's engine may be given a file: only one its own conversation holds. */
  #givenFile(id: string, file: string): ReturnType<Attachments["given"]> {
    return filesSent(this.#chain(id).flatMap((view) => this.#sessions.get(view.id) ?? [])).includes(file) ? (this.#files?.given(file) ?? null) : null;
  }

  #asRefused<T>(act: () => T): T {
    try {
      return act();
    } catch (error: unknown) {
      if (error instanceof AttachmentRefusal) throw new ServiceError("refused", error.message);
      throw error;
    }
  }

  /** Begins to take a file he attaches in a project; `piece`: the most bytes of it one request may carry. */
  startFile(projectId: string, name: string, size: number, piece: number): { readonly file: string; readonly piece_bytes: number } {
    const project = this.project(projectId);
    const room = this.#roomLeft();
    if (room?.stops === true) throw new ServiceError("refused", room.says);
    return this.#asRefused(() => ({ file: this.#attached().start(project.id, name, size), piece_bytes: piece }));
  }

  addToFile(file: string, data: string): void {
    this.#asRefused(() => this.#attached().add(file, data));
  }

  async finishFile(file: string): Promise<AttachedFile> {
    try {
      return await this.#attached().finish(file);
    } catch (error: unknown) {
      if (error instanceof AttachmentRefusal) throw new ServiceError("refused", error.message);
      throw error;
    }
  }

  /** A file he took away again before he sent it. */
  dropFile(file: string): void {
    if (!filesSent([...this.#sessions.values()].flat()).includes(file)) this.#attached().drop(file);
  }

  /**
   * THE check of the files of an input (D-413, D-783): each is here, of this project, and one its model takes; and one in
   * which JUNO saw a secret is named in `secrets`, by which he says it may go to this model's provider, and to no other.
   */
  #filesToSend(view: SessionView, attached: readonly string[], secrets: readonly string[]): readonly SentFile[] {
    if (attached.length === 0) return [];
    const store = this.#attached();
    const description = this.#options.engines.engine(view.engine)?.describe();
    if (description?.files !== true) throw new ServiceError("refused", `the engine ${view.engine} takes no files; pick another model`);
    if (attached.length > store.most) throw new ServiceError("refused", `one message takes at most ${String(store.most)} files (service.attachments.most)`);
    const place = destinationOf(view.engine, view.model);
    const checked = [...new Set(attached)].map((id) => {
      const file = this.#asRefused(() => store.view(id));
      if (this.#asRefused(() => store.projectOf(id)) !== view.project) throw new ServiceError("refused", `${file.name} was attached in another project; attach it here again`);
      if (file.kind === "picture" && description.sees?.[view.model] === false) throw new ServiceError("refused", `${view.model} does not see pictures; pick a model that does, or take ${file.name} away`);
      if (file.kind === "pdf" && !file.has_text && description.takes_pdf?.includes(view.model) !== true) throw new ServiceError("refused", `${view.model} does not read a PDF itself, and no text could be taken from ${file.name}: ${file.why ?? "it holds none"}. Pick a model that does, or take it away`);
      const bound = store.only(id);
      if (file.secrets.length > 0 && !secrets.includes(id) && bound !== place) throw new ServiceError("refused", `${file.name} seems to hold a password or a key (${file.secrets.join("; ")}); say that it may go to ${view.model}, or take it away`);
      return file;
    });
    return checked.map(({ id, name, size, secrets: seen }): SentFile => {
      if (seen.length === 0) return { id, name, size };
      store.bind(id, place);
      return { id, name, size, secret: true };
    });
  }

  // Reference documents (Phase 2 Increment 2.6).

  /** THE documents a session may be given: those of the systems on in its project, or, where its agent names its skills, of the ones that bring that agent or one of those skills. */
  #documentsOf(view: SessionView): readonly LoadedDocument[] {
    const { extensions } = this.#options;
    if (extensions === undefined || this.#options.engines.engine(view.engine)?.describe().instructions !== true) return [];
    const documents = extensions.documents(view.project);
    if (documents.length === 0 || view.agent?.skills == null) return documents;
    const own = new Set([view.agent.name, ...view.agent.skills]);
    const systems = new Set(extensions.loaded(view.project).filter(({ name }) => own.has(name)).map(({ system }) => system));
    return documents.filter(({ system }) => systems.has(system));
  }

  /** What the model is told of the documents: a line each, never their text. */
  #documentsText(id: string): string {
    const lines = this.#documentsOf(this.#view(id)).map(({ title, version, description, file }) => fill(PROMPTS.document, { title, version, description, file }));
    return lines.length === 0 ? "" : fill(PROMPTS.documents, { list: lines.join("\n") });
  }

  /** The whole text of each document this run was given, while its system is on as it was. */
  #documentTexts(id: string): string[] {
    const { project } = this.#view(id);
    return documentsNow(this.#sessions.get(id) ?? []).flatMap((note) => {
      if (note.outcome !== "given") return [];
      const text = this.#options.extensions?.documentText(project, note) ?? null;
      if (text !== null) return [fill(PROMPTS.document_text, { title: note.title, version: note.version, text })];
      this.#write(id, { ...note, outcome: "dropped" });
      return [fill(PROMPTS.document_dropped, { title: note.title })];
    });
  }

  /** The check of the room for documents of `bytes` on a model of this session (`roomFor`), before any of them is given. */
  #room(view: SessionView, bytes: number, choice: ModelChoice = view): Pick<DocumentNote, "model" | "need" | "context"> & { readonly fits: boolean } {
    const entries = this.#sessions.get(view.id) ?? [];
    const parameters = this.#resolution(this.#inputs({ project: this.project(view.project), session: view }));
    const { need, context, fits } = roomFor({ ...takenBy(entries), wanted: bytes, bytesPerToken: parameters.read(SERVICE_DOCUMENTS_BYTES_PER_TOKEN), working: parameters.read(SERVICE_DOCUMENTS_WORKING_TOKENS), context: contextOf(choice, this.#catalogue(), parameters) });
    return { model: keyOf(choice), need, context, fits };
  }

  /** The models that may serve this session and have that much room, by their names. */
  #modelsWithRoom(view: SessionView, need: number): string[] {
    const project = this.project(view.project);
    const parameters = this.#resolution(this.#inputs({ project, session: view }));
    const routing = this.#routing(project, view.attended, parameters, view.id);
    return this.#options.engines.names().flatMap((engine) => (this.#options.engines.engine(engine)?.describe().models ?? []).map((model) => ({ engine, model }))).filter((choice) => modelRefusal(choice, routing) === null && contextOf(choice, routing.catalogue, parameters) >= need).map(keyOf);
  }

  #documentNote(view: SessionView, { system, name, title, version, hash, bytes }: LoadedDocument, outcome: DocumentNote["outcome"], { model, need, context }: Pick<DocumentNote, "model" | "need" | "context">): DocumentNote {
    const note: DocumentNote = { type: "service_document", run: view.runs.at(-1) ?? "", system, name, title, version, hash, bytes, outcome, model, need, context, fits: outcome === "no_room" || outcome === "taken_back" ? this.#modelsWithRoom(view, need) : [] };
    this.#write(view.id, note);
    return note;
  }

  #noRoomWords({ outcome, title, version, need, model, context, fits }: DocumentNote): string {
    return fill(outcome === "taken_back" ? PROMPTS.document_taken_back : PROMPTS.document_no_room, { title, version, need: String(need), model, context: String(context), fits: fits.length === 0 ? PROMPTS.document_fits_none : fill(PROMPTS.document_fits, { models: fits.join(", ") }) });
  }

  /** Why the model may not open a document now, or null when it may, once: whatever does not fit whole is not read at all. */
  #documentRefusal(view: SessionView, system: string, name: string): string | null {
    const document = this.#documentsOf(view).find((loaded) => loaded.system === system && loaded.name === name);
    if (document === undefined) return `the document ${name} of ${system} is not one this session works with`;
    const { title } = document;
    const now = documentsNow(this.#sessions.get(view.id) ?? []);
    const had = now.find((note) => documentKey(note) === documentKey(document));
    if (had?.outcome === "opened") return fill(PROMPTS.document_opened, { title });
    if (had?.outcome === "given") return fill(PROMPTS.document_here, { title });
    const waiting = now.filter(({ outcome }) => outcome === "opened").reduce((sum, note) => sum + note.bytes, 0);
    const room = this.#room(view, waiting + document.bytes);
    return room.fits ? null : this.#noRoomWords(this.#documentNote(view, document, "no_room", room));
  }

  /** The kernel let the model open a file: when it is a document's, the whole of it is given once the turn ends. */
  #documentOpened(id: string, { hash, file }: { readonly hash: string; readonly file: string }): void {
    const view = this.#view(id);
    const document = this.#documentsOf(view).find((loaded) => loaded.hash === hash && loaded.file.endsWith(joinPath(sep, hash, "files", file)));
    if (document === undefined || documentsNow(this.#sessions.get(id) ?? []).some((note) => documentKey(note) === documentKey(document) && (note.outcome === "opened" || note.outcome === "given"))) return;
    this.#documentNote(view, document, "opened", this.#room(view, document.bytes));
  }

  /**
   * Gives the model the documents it opened, each whole or not at all, and has it go on. Checked again here: what it was
   * told and did since it opened one takes room too. A document is opened once, so this ends.
   */
  async #giveDocuments(id: string, live: EngineSession): Promise<void> {
    for (;;) {
      const view = this.#view(id);
      const opened = documentsNow(this.#sessions.get(id) ?? []).filter(({ outcome }) => outcome === "opened");
      if (opened.length === 0 || !continuation(view).send || this.#live.get(id) !== live) return;
      // As for any input of his: a session goes on as its agent only while that agent is on.
      if (view.agent !== null && this.#agentRefusal(this.project(view.project), view.agent.name, false) !== null) return;
      const given: string[] = [];
      const words: string[] = [];
      for (const note of opened) {
        const document = this.#documentsOf(view).find((loaded) => documentKey(loaded) === documentKey(note));
        if (document === undefined) {
          this.#write(id, { ...note, outcome: "dropped" });
          words.push(fill(PROMPTS.document_dropped, { title: note.title }));
          continue;
        }
        const room = this.#room(view, document.bytes);
        const settled = this.#documentNote(view, document, room.fits ? "given" : "taken_back", room);
        if (room.fits) given.push(`${note.title} ${note.version}`);
        else words.push(this.#noRoomWords(settled));
      }
      const text = [...(given.length === 0 ? [] : [fill(PROMPTS.document_given, { titles: given.join(", ") })]), ...words].join("\n\n");
      this.#write(id, { type: "service_continued", run: live.id, text });
      await this.#drive(id, live, () => live.send(text));
    }
  }

  // Plugins (Phase 2 Increment 2.5).

  /**
   * How sensitive the data a run itself read is so far, as the kernel holds it: nothing read before the kernel admits the
   * run's session. Null: not known. What the run was given of earlier work is `#workOf`.
   */
  #dataOf(run: string): Sensitivity | null {
    return this.#options.sensitivityOf === undefined ? null : (this.#options.sensitivityOf(run) ?? "public");
  }

  /**
   * How sensitive the data in a session's work so far may be: the kernel counts each run from nothing, so this is the most
   * it holds of any run of the session, and of the session it goes on from, whose words it was seeded with. A run that
   * worked and that the kernel no longer holds counts as `lost`: the highest class, unless the asker knows a lower bound.
   */
  #workOf(id: string, lost: Sensitivity = HIGHEST): Sensitivity {
    const { from, runs } = earlierWork(this.#sessions.get(id) ?? []);
    return runs.reduce<Sensitivity>((held, { run, admitted }) => maxSensitivity(held, this.#options.sensitivityOf?.(run) ?? (admitted ? lost : "public")), from === null ? "public" : this.#workOf(from, lost));
  }

  /** The same, with the words of the skills and the agent, which JUNO's own instructions hold. */
  #wordsAs(data: Sensitivity | null): Sensitivity | null {
    return data === null ? null : maxSensitivity(data, Sensitivity.parse(this.#parameters().read(SERVICE_SKILLS_SENSITIVITY)));
  }

  /** Whether a model of this project may be given a plugin's words: they count as sensitive as what a plugin may be sent. */
  #mayTell(project: ProjectView): boolean {
    const most = sessionSensitivity(project);
    return maxSensitivity(Sensitivity.parse(this.#parameters().read(SERVICE_PLUGINS_SENSITIVITY)), most) === most;
  }

  /** The session an engine run is of, or null for a run that is none of JUNO's. */
  #sessionOf(run: string): string | null {
    return [...this.#sessions.keys()].find((id) => run.startsWith(`${id}-r`) && /^[0-9]+$/.test(run.slice(id.length + 2))) ?? null;
  }

  /** What the plugins say of a call of an engine run, for the kernel to join to its own answer; null: none is asked. */
  async restrict(run: string, call: JudgedCall): Promise<Restriction | null> {
    const id = this.#sessionOf(run);
    if (id === null) return null;
    if (this.#pluginsLost !== null) return { outcome: "reject", plugin: "", says: this.#pluginsLost };
    return this.#plugins?.before(run, call, this.#mayTell(this.project(this.#view(id).project))) ?? null;
  }

  /** The kernel parked a call because a plugin holds it. */
  pluginHeld(run: string, call: Pick<JudgedCall, "tool" | "input">, says: string): void {
    this.#plugins?.held(run, call, says);
  }

  /** The kernel journalled a tool's result: the plugins may say how it is shown. One too long to journal with its event is not sent. */
  toolResult(run: string, result: Shown): void {
    if (Buffer.byteLength(JSON.stringify(result.result) ?? "", "utf8") <= this.#parameters().read(SERVICE_EVENT_INPUT_BYTES)) void this.#plugins?.result(run, result);
  }

  /**
   * Stops a session with a live run. A running one is told to stop and ends at its next safe point (its send answers
   * then); any other is stopped now.
   */
  stop(id: string): Promise<SessionView> {
    return this.#stopSession(id, "stop");
  }

  /** `decision`: the operator's own, journalled; null when a switch ends the run. */
  async #stopSession(id: string, decision: "stop" | null): Promise<SessionView> {
    const view = this.session(id);
    const allowed = continuation(view);
    if (!allowed.stop) throw new ServiceError("refused", `the stop is refused: ${allowed.why}`);
    const live = this.#live_(id);
    if (decision !== null) this.#write(id, { type: "service_decision", decision, grants: [] });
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
  async resume(id: string, grants: readonly string[], declined = false): Promise<SessionView> {
    const view = this.session(id);
    const allowed = continuation(view);
    if (!allowed.resume) throw new ServiceError("refused", `the resume is refused: ${allowed.why}`);
    this.#agentStillOn(view);
    if (allowed.resume === "park") {
      const live = this.#live_(id);
      this.#write(id, { type: "service_decision", decision: declined ? "decline" : "resume", grants: [...grants] });
      this.#plugins?.release(live.id, !declined);
      const call = ["command", "url"].includes(view.park?.target?.field ?? "") ? (view.park?.target?.value ?? null) : null;
      const answered: HeldAnswer = { answer: declined ? "declined" : "allowed", call };
      await this.#drive(id, live, () => live.resume({ ...(grants.length === 0 ? {} : { grants: [...grants] }), ...(declined || grants.length > 0 ? { answered } : {}) }));
      await this.#giveDocuments(id, live);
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
      for (const event of events.slice(written)) {
        const kept = this.#kept(event);
        this.#write(id, { type: "service_event", event: kept });
        if (event.type === "skill") this.#documentOpened(id, event);
        this.#plugins?.event(live.id, kept, this.#dataOf(live.id));
      }
      written = Math.max(written, events.length);
    };
    const partial = this.#partial(id, live);
    const unobserve = live.observe?.(() => {
      flush();
      partial.look();
    }) ?? null;
    let outcome: Pick<EngineOutcome, "state" | "reason" | "goes_on">;
    try {
      outcome = await call();
    } catch (error: unknown) {
      outcome = { state: "failed", reason: `the engine failed: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      unobserve?.();
      partial.end();
    }
    flush();
    this.#write(id, { type: "service_outcome", state: outcome.state, reason: outcome.reason, ...(outcome.goes_on === true ? { goes_on: true as const } : {}) });
    if (this.#stopAsked.delete(id)) this.#settleStopped(id);
    if (!holdsRun(this.#view(id))) this.#endRun(id);
  }

  /**
   * The words of an answer that is being written, for whoever watches the session now (D-757): never journalled, for the
   * whole text is; told at most once in `service.view.partial_ms`, the newest words last.
   */
  #partial(id: string, live: EngineSession): { readonly look: () => void; readonly end: () => void } {
    let timer: NodeJS.Timeout | null = null;
    const tell = (text: string): void => {
      if (text === (this.#growing.get(id) ?? "")) return;
      if (text === "") this.#growing.delete(id);
      else this.#growing.set(id, text);
      for (const watcher of this.#partials.get(id) ?? []) watcher(text);
    };
    const now = (): string => live.partial?.() ?? "";
    return {
      look: () => {
        // The text stands in the conversation now, so its beginnings go at once.
        if (now() === "") return tell("");
        timer ??= setTimeout(() => {
          timer = null;
          tell(now());
        }, this.#parameters().read(SERVICE_VIEW_PARTIAL_MS));
      },
      end: () => {
        if (timer !== null) clearTimeout(timer);
        tell("");
      },
    };
  }

  /**
   * An event as it is journalled (D-534): a tool call's proposed input is kept only up to the operator's
   * `service.event.input_bytes`; a larger one is journalled without it, marked `input_omitted`, with its file or command alone.
   */
  #kept(event: EngineEvent): EngineEvent & { readonly type: string } {
    if (event.type !== "tool_call" || event.input === undefined) return event;
    const limit = this.#parameters().read(SERVICE_EVENT_INPUT_BYTES);
    if (Buffer.byteLength(JSON.stringify(event.input), "utf8") <= limit) return event;
    const target = toolTarget(event.input);
    return { type: event.type, call: event.call, tool: event.tool, input_omitted: true, ...(target === null ? {} : { target: target.slice(0, limit) }) } as EngineEvent & { readonly type: string };
  }

  /** After a stop: a session the engine left in a live state is stopped by the service's own note, so its run ends. */
  #settleStopped(id: string): void {
    if (holdsRun(this.#view(id))) this.#write(id, { type: "service_outcome", state: "stopped", reason: "the operator stopped it" });
    this.#endRun(id);
  }

  /** A session's run is over: the service lets it go, and stops the tool servers and plugins it used. */
  #endRun(id: string): void {
    const run = this.#live.get(id)?.id;
    this.#live.delete(id);
    if (run === undefined) return;
    this.#tools?.close(run);
    this.#plugins?.close(run);
  }

  /** A session's history: its record's notes from `from`, at most `limit`. */
  history(id: string, from: number, limit: number): readonly NoteEntry[] {
    this.session(id);
    return (this.#sessions.get(id) ?? []).filter((entry) => entry.seq >= from).slice(0, limit);
  }

  /** Tells `watcher` of every note written to the session from now on, and `partial` of an answer that is being written now; returns its removal. */
  watch(id: string, watcher: Watcher, partial?: PartialWatcher): () => void {
    this.session(id);
    const partials = this.#partials.get(id) ?? new Set<PartialWatcher>();
    if (partial !== undefined) {
      partials.add(partial);
      const growing = this.#growing.get(id);
      if (growing !== undefined) partial(growing);
    }
    this.#partials.set(id, partials);
    const set = this.#watchers.get(id) ?? new Set<Watcher>();
    set.add(watcher);
    this.#watchers.set(id, set);
    return () => {
      set.delete(watcher);
      if (partial !== undefined) partials.delete(partial);
    };
  }

  // The queue.

  /** The parks waiting for the operator, each with what it offers. */
  queue(): ParkOffer[] {
    return this.sessions().map((view) => parkOffer(view, this.#remedy(view))).filter((offer): offer is ParkOffer => offer !== null);
  }

  /** THE remedy of a session's park (plan item 4), where the service knows the trust levels. */
  #remedy(view: SessionView): string | null {
    const held = view.reason === "plugin_hold" ? (this.#plugins?.holds(view.runs.at(-1) ?? "") ?? null) : null;
    if (held !== null) return held;
    const trust = this.#options.trust;
    const project = this.projects().find((candidate) => candidate.id === view.project);
    return trust === undefined || project === undefined ? null : parkRemedy(view, project, trust.levels());
  }

  /** THE fix of a session's park, as facts (D-1003); null when a plugin holds it, or JUNO knows none. */
  #fix(view: SessionView): ParkFix | null {
    const trust = this.#options.trust;
    const project = this.projects().find((candidate) => candidate.id === view.project);
    return trust === undefined || project === undefined || view.reason === "plugin_hold" ? null : parkFix(view, project, trust.levels());
  }

  /** The operator's decision on a park: resume (with grants), decline its call and go on, or stop; refused for a session that is not parked. */
  decide(id: string, decision: ParkDecision, grants: readonly string[]): Promise<SessionView> {
    const offer = parkOffer(this.session(id));
    if (offer === null) return Promise.reject(new ServiceError("refused", `session ${id} is not parked, so there is nothing to decide`));
    if (!offer.decisions.includes(decision)) return Promise.reject(new ServiceError("refused", `the park does not offer ${decision}`));
    if (decision === "decline" && grants.length > 0) return Promise.reject(new ServiceError("bad_request", "a call he declined brings no grant in"));
    return decision === "stop" ? this.#stopSession(id, decision) : this.resume(id, grants, decision === "decline");
  }

  // Writes.

  #writeIndex(note: ServiceNote): void {
    const seq = this.#options.journal.record(INDEX_RECORD, note);
    this.#index.push({ seq, note });
  }

  /** Every session note: journalled first, then applied through the replay's input, then told to watchers. */
  #write(id: string, note: ServiceNote): void {
    // D-793: a run that ends late says nothing into a conversation that is gone.
    if (this.#gone.has(id)) return;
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
