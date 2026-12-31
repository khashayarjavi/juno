import { isAbsolute, normalize } from "node:path";
import { z } from "zod";
import { GRANT_TARGET_CHARACTERS, Grant, InternetHost, SIDE_EFFECTS, type Sensitivity, instant, isHostPath, hostPathWithin, maxSensitivity } from "../../contracts/src/index.js";
import { SessionAgent, SessionProfile } from "./agents.js";
import { APPROVAL_METHODS, type ApprovalMethod } from "./approval.js";
import { PACKAGE_KINDS, PACKAGE_SOURCES } from "./extensions.js";
import { ID, PACKAGE_HASH } from "./ids.js";
import { PLUGIN_POINTS } from "./plugins.js";
import { PROTECTION_LEVELS, type ProtectionLevel } from "../../platform/src/index.js";
import { ENGINE_STATES, type ParkTarget } from "../../engine/src/index.js";
import { type ProjectTools, ToolsApproval, approvalHash } from "./tools.js";

/**
 * The session manager's journal records and THE replay of them (Phase 1 Increment 1.2 items 2 and 3; D-516).
 *
 * Every fact the Service API answers about a project or a session is derived here, from the journal's notes, by one
 * function each (D-413): a project's settings (`projectsOf`), a session's state (`sessionView`), what it may do next
 * (`continuation`), and what a park offers (`parkOffer`). The manager applies each note it writes through the same
 * replay a restart uses, and keeps no state the replay does not derive (spec §0.7, "live state is replay").
 */

/**
 * JUNO's own records (their names start with `juno.`, D-202): the service's index (its projects, and the name of every
 * session), and one per session.
 */
export const INDEX_RECORD = "juno.service.index";
export const SESSION_RECORD_PREFIX = "juno.service.session.";
/** The installed packages' own record (Phase 2 Increment 2.1): their state is its replay (`packages/extensions`). */
export const EXTENSIONS_RECORD = "juno.service.extensions";

/** The record of a session. */
export function sessionRecord(id: string): string {
  return `${SESSION_RECORD_PREFIX}${id}`;
}

export { ID, PACKAGE_HASH };

const Package = z.string().regex(ID);
const PackageHash = z.string().regex(PACKAGE_HASH);
const SkillNamed = z.strictObject({ name: Package, version: z.string().min(1).max(100), hash: PackageHash });
/** One note of the packages' record. */
const packageNote = <T extends string, F extends z.ZodRawShape>({ type }: { readonly type: T }, fields: F) => z.strictObject({ type: z.literal(type), ...fields });

/** A file of an input, as the journal keeps it; `secret`: he said yes to sending one in which JUNO saw a secret. */
export const SentFile = z.strictObject({ id: z.string(), name: z.string(), size: z.int().min(0), secret: z.literal(true).optional() });
export type SentFile = z.infer<typeof SentFile>;

/** THE ids of the files some entries' inputs carried, each once, in order (D-413). */
export function filesSent(entries: readonly NoteEntry[]): readonly string[] {
  return [...new Set(entries.flatMap(({ note }) => (note.type === "service_input" ? (note.files ?? []).map(({ id }) => id) : [])))];
}

const Values = z.record(z.string(), z.unknown());
const EngineEventNote = z.record(z.string(), z.unknown()).and(z.object({ type: z.string() }));

/** What he may decide on a park. */
export const PARK_DECISIONS = ["resume", "decline", "stop"] as const;
export type ParkDecision = (typeof PARK_DECISIONS)[number];

/** What a session can be in: the engine's states, and the service's own two. */
export const SESSION_STATES = [...ENGINE_STATES, "interrupted", "damaged"] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/** Which commands reach which hosts while they run (D-769): a command by the words it begins with. */
export const Reach = z.strictObject({ commands: z.array(z.string().regex(/^\S+(?: \S+)*$/).max(256)).max(64), hosts: z.array(InternetHost).max(64) });
export type Reach = z.infer<typeof Reach>;

/** The services a web search's words may go to, where the model's own provider has none (D-771). */
export const SearchHosts = z.array(InternetHost).max(16);

/** A file of a project by its path in it, with `/` between its folders. */
export const ProjectFile = z.string().min(1).max(1024).refine((path) => !path.includes("\\") && path.split("/").every((part) => part !== "" && part !== "." && part !== ".."), "the path of a file in the project, such as .env or config/.env");

/**
 * What he always allows in one project beside its level: commands and web addresses, each exactly as written (D-764), and
 * the hosts he added to those its level's commands may reach (D-769), and the secret files its own web server may read (D-770).
 */
const OwnAllowed = z.strictObject({ commands: z.array(z.string().min(1).max(GRANT_TARGET_CHARACTERS)), web: z.array(z.string().min(1).max(GRANT_TARGET_CHARACTERS)), hosts: z.array(InternetHost).max(64).optional(), server_files: z.array(ProjectFile).max(16).optional() });
export type OwnAllowed = z.infer<typeof OwnAllowed>;

/** The notes the service writes (each a journal note's payload; their types are placed in `ENTRY_PLACEMENT`). */
export const ServiceNote = z.discriminatedUnion("type", [
  /** In the index (D-793): conversations he deleted, written before anything of theirs is destroyed. */
  z.strictObject({ type: z.literal("service_deleted"), sessions: z.array(z.string().regex(ID)).min(1) }),
  /** The name he gave a conversation (D-795). */
  z.strictObject({ type: z.literal("service_renamed"), title: z.string().min(1).max(500) }),
  /** In the index: a session's record named, before its first note is written. */
  z.strictObject({ type: z.literal("service_listed"), id: z.string().regex(ID) }),
  /**
   * A project added: its id, name and workspace folder. Read as leniently as it was ever written: a note that no longer
   * reads would stop the whole service, while a folder JUNO no longer takes only has its own calls refused (`projectAt`).
   */
  z.strictObject({ type: z.literal("service_project"), id: z.string().regex(ID), name: z.string().min(1).max(200), path: z.string().refine((path) => isAbsolute(path) || path.startsWith("/"), "must be an absolute path") }),
  /** Parameter values set at a project's or a session's layer through the API, and the session's effective set after. */
  z.strictObject({ type: z.literal("service_values"), scope: z.enum(["project", "session"]), target: z.string().regex(ID), values: Values, effective: Values.optional() }),
  /**
   * In the index (Phase 1 Increment 1.3; D-520): the operator signed a project's grant at a trust level. The access is
   * what the level gives beyond the grant (its hash is in the grant's id). A later grant for the project supersedes it.
   * `method` (D-586): how he approved it, read from the key that signed; a record from before then has none.
   */
  z.strictObject({
    type: z.literal("service_grant"),
    project: z.string().regex(ID),
    grant: z.record(z.string(), z.unknown()),
    access: z.strictObject({
      level: z.string().min(1),
      names: z.array(z.strictObject({ name: z.string(), program: z.string(), side_effect: z.enum(SIDE_EFFECTS) })),
      fixed_programs: z.array(z.strictObject({ name: z.string(), program: z.string() })),
      reversible: z.boolean(),
      /** What its level lets commands reach (D-769); none in a record from before. */
      reach: Reach.optional(),
      /** The services its level lets a web search's words go to (D-771); none in a record from before. */
      search: SearchHosts.optional(),
      /** What he always allows in this project beside its level, word for word (D-764); none in a record from before. */
      own: OwnAllowed.optional(),
    }),
    method: z.enum(APPROVAL_METHODS).optional(),
    /** How strongly the machine held an AI's program when he approved it (Phase 3A Increment 3A.4). */
    protection: z.enum(PROTECTION_LEVELS).optional(),
  }),
  /**
   * A session created, with its effective parameters (architecture §5.2: every session journals them). `attended`
   * (Increment 1.6, R3): whether the operator attends it; a record from before 1.6 has none, and was attended. `agent`
   * (Phase 2 Increment 2.3): the one it works as, whole, and `packaged`: its profile, when a package brought it.
   */
  z.strictObject({ type: z.literal("service_session"), id: z.string().regex(ID), project: z.string().regex(ID), engine: z.string().min(1), model: z.string().min(1), profile: z.string().nullable(), effective: Values, attended: z.boolean().optional(), agent: SessionAgent.optional(), packaged: SessionProfile.optional() }),
  /**
   * A routing decision (Increment 1.6 item 3; architecture §6: every one is journalled): in a session's record, the route
   * that made, switched or restarted it; in the index, a refused creation's (`project` names its project then).
   */
  z.strictObject({ type: z.literal("service_route"), cause: z.enum(["create", "switch", "run"]), project: z.string().regex(ID).optional(), route: Values }),
  /** The session's model changed in place (Increment 1.6 item 2; D-542): its engine stays, its model is this. */
  z.strictObject({ type: z.literal("service_switched"), model: z.string().min(1), live: z.boolean() }),
  /**
   * A switch across engines (Increment 1.6 item 2; D-544): in the new session, the session it continues and the
   * transcript summary it was seeded with; in the earlier session, the session that continues it.
   */
  z.strictObject({ type: z.literal("service_handoff"), from: z.string().regex(ID).optional(), to: z.string().regex(ID).optional(), /** The words handed over, in a record from before D-766. */ summary: z.string().optional(), /** The conversation it goes on with (D-766): the first session's that ran on the same engine. */ conversation: z.string().regex(ID).optional() }),
  /** An engine run started for the session (at its creation, or on a resume), or refused by the engine. */
  z.strictObject({ type: z.literal("service_run"), run: z.string().min(1), cause: z.enum(["created", "resumed"]), refused: z.string().nullable() }),
  /** The operator's input, sent to the engine; `skill` (Phase 2 Increment 2.2): the one he named for it. */
  z.strictObject({ type: z.literal("service_input"), text: z.string(), skill: SkillNamed.optional(), /** The files attached to it (D-783): each one's name and size, never its content. */ files: z.array(SentFile).optional() }),
  /**
   * The skills a run's model is told of (Phase 2 Increment 2.2), and those left off because the list would pass `bytes`;
   * written as the engine takes them for an input, when they differ from the last ones.
   */
  z.strictObject({ type: z.literal("service_skills"), run: z.string().min(1), listed: z.array(SkillNamed), left_off: z.array(SkillNamed), bytes: z.number().int() }),
  /**
   * A plugin that failed (Phase 2 Increment 2.5 item 4), and what JUNO did about it: skipped its other points, turned it
   * off, or withheld the session's data from it. `point`: where, or null when it was asked nothing.
   */
  z.strictObject({ type: z.literal("service_plugin"), plugin: Package, version: z.string(), hash: PackageHash, point: z.enum(PLUGIN_POINTS).nullable(), outcome: z.enum(["failed", "skipped", "turned_off", "withheld"]), why: z.string() }),
  /** A plugin's own words: what it adds to the model's instructions, or shows for a tool's result. */
  z.strictObject({ type: z.literal("service_plugin_words"), plugin: Package, version: z.string(), hash: PackageHash, point: z.enum(["prompt.system", "tool.result.display"]), tool: z.string().nullable(), text: z.string() }),
  /**
   * A system's reference document in a run (Phase 2 Increment 2.6 item 2): the model opened it; the whole of it was given;
   * it did not fit, so none of it was (`fits`: the models it does fit); or it is not on any more as it was. `need` and
   * `context`: the tokens wanted and the tokens `model` takes, at the check that decided.
   */
  z.strictObject({ type: z.literal("service_document"), run: z.string().min(1), system: Package, name: Package, title: z.string(), version: z.string(), hash: PackageHash, bytes: z.number().int(), outcome: z.enum(["opened", "given", "no_room", "taken_back", "dropped"]), model: z.string(), need: z.number().int(), context: z.number().int(), fits: z.array(z.string()) }),
  /** JUNO had the model go on by itself, in these words: what it was given, or why it was not. */
  z.strictObject({ type: z.literal("service_continued"), run: z.string().min(1), text: z.string() }),
  /** One event the engine reported (the contract's `EngineEvent`), in order. */
  z.strictObject({ type: z.literal("service_event"), event: EngineEventNote }),
  /** Where the engine's send, resume or stop ended. */
  z.strictObject({ type: z.literal("service_outcome"), state: z.enum(ENGINE_STATES), reason: z.string().nullable(), goes_on: z.literal(true).optional() }),
  /** The operator's decision on the session: resume a park (with grants), decline its call and let the work go on (D-764), or stop. */
  z.strictObject({ type: z.literal("service_decision"), decision: z.enum(PARK_DECISIONS), grants: z.array(z.string().min(1)) }),
  /**
   * The operator's undo of the session's changes (Phase 1 Increment 1.7; D-547): what was asked, the outcome and its
   * reason, and each file put back (relative to the project's folder when it lies there), removed when the change had
   * made it. The kernel journals the same undo in the run whose change it undid, with every content hash.
   */
  z.strictObject({ type: z.literal("service_undo"), asked: z.strictObject({ count: z.number().int().min(1), file: z.string().nullable() }), outcome: z.enum(["undone", "refused", "failed"]), reason: z.string().nullable(), files: z.array(z.strictObject({ path: z.string(), removed: z.boolean() })) }),
  /** The service started again while the session had an engine run: the run is gone, and the session waits for a resume. */
  z.strictObject({ type: z.literal("service_interrupted"), reason: z.string() }),
  /**
   * In the packages' record (Phase 2 Increment 2.1): a package installed, or a new version of one, with where it came
   * from and its content hash. `waits`: it asks for more than the operator turned on, so the version before stays.
   */
  packageNote({ type: "service_package_installed" }, {
    package: Package,
    kind: z.enum(PACKAGE_KINDS),
    version: z.string().min(1).max(100),
    hash: PackageHash,
    source: z.strictObject({ kind: z.enum(PACKAGE_SOURCES), place: z.string().max(4096), commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/).nullable() }),
    asks: z.array(z.string().min(1).max(2000)),
    waits: z.boolean(),
    /** The packages a system brings (Phase 2 Increment 2.6), as its content names them. */
    parts: z.array(z.strictObject({ name: Package, kind: z.enum(PACKAGE_KINDS) })).optional(),
  }),
  /** The operator's decision on a version that waited. */
  packageNote({ type: "service_package_decided" }, { package: Package, hash: PackageHash, accepted: z.boolean() }),
  /** He went back to the version before. */
  packageNote({ type: "service_package_back" }, { package: Package, hash: PackageHash }),
  /** He turned a version on, having seen what it asks for: in one project, or (null) in every project. */
  packageNote({ type: "service_package_enabled" }, { package: Package, hash: PackageHash, project: z.string().regex(ID).nullable(), asks: z.array(z.string().min(1).max(2000)) }),
  packageNote({ type: "service_package_disabled" }, { package: Package, project: z.string().regex(ID).nullable(), /** One part of a system, when only that was turned off. */ part: Package.optional(), /** Set when JUNO turned it off itself, after repeated failures. */ why: z.string().optional() }),
  /** Its stored content is not what was installed: it is not loaded, and the operator is told. */
  packageNote({ type: "service_package_damaged" }, { package: Package, hash: PackageHash, reason: z.string() }),
  packageNote({ type: "service_package_removed" }, { package: Package }),
  /**
   * In the index (Phase 2 Increment 2.4): the operator approved a tool server's tools in a project, each at the class he
   * gave it. The grant's id carries the approval's hash. A later approval for the same server supersedes it.
   */
  packageNote({ type: "service_tools" }, { project: z.string().regex(ID), approval: ToolsApproval, grant: z.record(z.string(), z.unknown()), method: z.enum(APPROVAL_METHODS) }),
  /** In the index: every approval of a server's tools, in every project, ended with its package. */
  packageNote({ type: "service_tools_ended" }, { package: Package }),
]);
export type ServiceNote = z.infer<typeof ServiceNote>;

/** One note as the journal holds it: its sequence number in its record, and its payload. */
export type NoteEntry = { readonly seq: number; readonly note: ServiceNote };

/** What a project's trust level gives beyond its grant (D-520). */
export type ProjectAccess = Extract<ServiceNote, { type: "service_grant" }>["access"];

/** A project's signed grant, as the replay derives it: the grant, its access, how it was approved (null when its record is from before D-586), and every grant it superseded. */
export type ProjectGrant = { readonly grant: Grant; readonly access: ProjectAccess; readonly method: ApprovalMethod | null; /** The protection level he approved it at; Medium for a record from before 3A.4, all of them made on Linux. */ readonly protection: ProtectionLevel; readonly superseded: readonly string[] };

/** A project, as the replay of the projects record derives it. */
export type ProjectView = { readonly id: string; readonly name: string; readonly path: string; readonly values: Readonly<Record<string, unknown>>; readonly trust: string | null; readonly grant: ProjectGrant | null; /** The tool servers' tools he approved here, by package (Phase 2 Increment 2.4). */ readonly tools: readonly ProjectTools[] };

/** THE sessions the index names (D-413), in the order they were created. */
export function sessionsOf(entries: readonly NoteEntry[]): string[] {
  const deleted = new Set(deletedOf(entries));
  return [...new Set(entries.flatMap(({ note }) => (note.type === "service_listed" && !deleted.has(note.id) ? [note.id] : [])))];
}

/** THE sessions he deleted (D-413, D-793). */
export function deletedOf(entries: readonly NoteEntry[]): string[] {
  return [...new Set(entries.flatMap(({ note }) => (note.type === "service_deleted" ? note.sessions : [])))];
}

/** THE projects (D-413): the replay of the index, in the order they were added. */
export function projectsOf(entries: readonly NoteEntry[]): ProjectView[] {
  const projects = new Map<string, { id: string; name: string; path: string; values: Record<string, unknown>; trust: string | null; grant: ProjectGrant | null; tools: ProjectTools[] }>();
  for (const { note } of entries) {
    if (note.type === "service_project" && !projects.has(note.id)) projects.set(note.id, { id: note.id, name: note.name, path: note.path, values: {}, trust: null, grant: null, tools: [] });
    if (note.type === "service_tools") {
      const project = projects.get(note.project);
      const grant = Grant.safeParse(note.grant);
      // The approval is what he signed only when the grant's id carries its hash (as D-520); otherwise it is none.
      if (project !== undefined && grant.success && grant.data.id.endsWith(`.${approvalHash(note.approval)}`)) {
        const had = project.tools.find((tools) => tools.package === note.approval.package);
        project.tools = [...project.tools.filter((tools) => tools !== had), { ...note.approval, grant: grant.data, superseded: had === undefined ? [] : [...had.superseded, had.grant.id] }];
      }
    }
    if (note.type === "service_tools_ended") for (const project of projects.values()) project.tools = project.tools.filter((tools) => tools.package !== note.package);
    if (note.type === "service_grant") {
      const project = projects.get(note.project);
      const grant = Grant.safeParse(note.grant);
      // A grant that does not parse is no grant (fail closed); the project keeps the one before it.
      if (project !== undefined && grant.success) {
        project.grant = { grant: grant.data, access: note.access, method: note.method ?? null, protection: note.protection ?? "medium", superseded: project.grant === null ? [] : [...project.grant.superseded, project.grant.grant.id] };
        project.trust = note.access.level;
      }
    }
    if (note.type === "service_values" && note.scope === "project") {
      const project = projects.get(note.target);
      if (project !== undefined) project.values = { ...project.values, ...note.values };
    }
  }
  return [...projects.values()];
}

/**
 * THE project a folder belongs to (D-413; Phase 1 Increment 1.5 item 1, D-535): the project whose folder is `path` or
 * holds it, the deepest when projects nest; null when none does. `path` is absolute and normalised, or nothing matches.
 */
export function projectAt(projects: readonly ProjectView[], path: string): ProjectView | null {
  if (!isHostPath(path) || normalize(path) !== path) return null;
  const holds = (folder: string): boolean => hostPathWithin(path, folder);
  return projects.filter((project) => holds(project.path)).sort((a, b) => b.path.length - a.path.length)[0] ?? null;
}

/** A session, as the replay of its record derives it. */
export type SessionView = {
  readonly id: string;
  readonly project: string;
  readonly engine: string;
  /** The model it runs on now: its creation's, or its last switch's (D-542). */
  readonly model: string;
  readonly profile: string | null;
  /** Its profile when a package brought it, at the version it was started with; null for the operator's own or none. */
  readonly packaged: SessionProfile | null;
  /** The agent it works as, at the version it was started with; null for none. */
  readonly agent: SessionAgent | null;
  /** Whether the operator attends it (R3); true for a record from before Increment 1.6. */
  readonly attended: boolean;
  /** The session it continues (a switch across engines, D-544), and the one that continues it, if any. */
  readonly handoff: { readonly from: string | null; readonly to: string | null };
  /** The conversation its engine goes on with (D-766), by the id of the session it began in: its own, or an earlier one's on the same engine. */
  readonly conversation: string;
  readonly state: SessionState;
  /** Why it is in that state (a park's, an end's, a stop's or a failure's reason), when there is one. */
  readonly reason: string | null;
  /** Its last turn failed and its run did not (D-663): it is `failed`, and takes input all the same. */
  readonly goes_on: boolean;
  /** The engine runs started for it; the last is the live one while the session is live. */
  readonly runs: readonly string[];
  /** The session layer's own parameter values, set through the API. */
  readonly values: Readonly<Record<string, unknown>>;
  /** Its effective parameters, as last journalled. */
  readonly effective: Readonly<Record<string, unknown>>;
  /** While parked: the tool or capability the kernel parked, and the exact target value it would need allowed (D-522). */
  readonly park: { readonly tool: string | null; readonly target: ParkTarget | null } | null;
  /** The last entry's sequence number in its record. */
  readonly seq: number;
};

/**
 * THE state of a session (D-413): the replay of its record. Its first note must create it; a record that does not
 * replay (unreadable, or out of order) is `damaged`, and a damaged session may do nothing (fail closed).
 */
export function sessionView(entries: readonly NoteEntry[]): SessionView | null {
  const first = entries[0]?.note;
  if (first?.type !== "service_session") return null;
  let state: SessionState = "ready";
  let reason: string | null = null;
  let goesOn = false;
  const runs: string[] = [];
  let values: Record<string, unknown> = {};
  let effective: Readonly<Record<string, unknown>> = first.effective;
  let parkedTool: string | null = null;
  let parkedTarget: ParkTarget | null = null;
  let model = first.model;
  const handoff = { from: null as string | null, to: null as string | null };
  let conversation = first.id;
  for (const { note } of entries.slice(1)) {
    // Only the last outcome says whether the run goes on: any later change of state is a new one.
    if (["service_input", "service_continued", "service_decision", "service_run", "service_interrupted"].includes(note.type)) goesOn = false;
    if (note.type === "service_input" || note.type === "service_decision" || note.type === "service_run") [parkedTool, parkedTarget] = [null, null];
    switch (note.type) {
      case "service_run":
        if (note.refused === null) runs.push(note.run);
        [state, reason] = note.refused === null ? ["ready", null] : ["failed", note.refused];
        break;
      case "service_input":
      case "service_continued":
        state = "running";
        reason = null;
        break;
      case "service_decision":
        if (note.decision !== "stop") [state, reason] = ["running", null];
        break;
      case "service_outcome":
        [state, reason] = [note.state, note.reason];
        goesOn = note.goes_on === true;
        break;
      case "service_interrupted":
        [state, reason] = ["interrupted", note.reason];
        break;
      case "service_values":
        values = { ...values, ...note.values };
        if (note.effective !== undefined) effective = note.effective;
        break;
      case "service_route":
      case "service_renamed":
      case "service_undo":
      case "service_skills":
      case "service_document":
      case "service_plugin":
      case "service_plugin_words":
        break;
      case "service_switched":
        model = note.model;
        break;
      case "service_handoff":
        if (note.from !== undefined) handoff.from = note.from;
        if (note.to !== undefined) handoff.to = note.to;
        if (note.conversation !== undefined) conversation = note.conversation;
        break;
      case "service_event": {
        const event = note.event;
        if (event.type === "tool_decision" && event["decision"] === "park" && typeof event["tool"] === "string") parkedTool = event["tool"];
        const target = event["target"];
        if (event.type === "parked" && typeof target === "object" && target !== null && typeof (target as Record<string, unknown>)["field"] === "string" && typeof (target as Record<string, unknown>)["value"] === "string") {
          const { cwd, never } = target as Record<string, unknown>;
          parkedTarget = { field: (target as Record<string, string>)["field"] ?? "", value: (target as Record<string, string>)["value"] ?? "", ...(typeof cwd === "string" ? { cwd } : {}), ...(typeof never === "string" ? { never } : {}) };
        }
        break;
      }
      default:
        // A note that belongs to no session's record (a project's, or a second creation).
        [state, reason] = ["damaged", `the session's record holds a ${note.type} note out of place`];
    }
    if (state === "damaged") break;
  }
  const park = state === "parked" ? { tool: parkedTool, target: parkedTarget } : null;
  return { id: first.id, project: first.project, engine: first.engine, model, profile: first.profile, packaged: first.packaged ?? null, agent: first.agent ?? null, attended: first.attended ?? true, handoff, conversation, state, reason, goes_on: goesOn, runs, values, effective, park, seq: entries.at(-1)?.seq ?? 0 };
}

/**
 * THE sensitivity of a session's data (D-413; Increment 1.6 item 3, spec §10; D-540): the most sensitive data its
 * project's signed grant admits (`data_class_bounds.max_sensitivity`), which is everything its tools may bring into the
 * model's context. With no signed grant a session's tools admit nothing of the project, so its data is the operator's
 * own words to the model he chose: `public`, the floor.
 */
export function sessionSensitivity(project: ProjectView): Sensitivity {
  return project.grant?.grant.data_class_bounds.max_sensitivity ?? "public";
}

/** The most sensitive data any approval of a project ever admitted, today's among them: no more reached what worked there. */
export function everAdmitted(index: readonly NoteEntry[], project: string): Sensitivity {
  return index.reduce<Sensitivity>((most, { note }) => {
    const grant = note.type === "service_grant" && note.project === project ? Grant.safeParse(note.grant) : null;
    return grant?.success === true ? maxSensitivity(most, grant.data.data_class_bounds.max_sensitivity) : most;
  }, "public");
}

/**
 * THE work a session's record holds so far (Phase 2 Increment 2.5): the session it goes on from, whose words it was seeded
 * with, and each engine run that was sent input. `admitted`: false when the run's first input was refused, so the kernel
 * admitted no session for it and it read nothing.
 */
export function earlierWork(entries: readonly NoteEntry[]): { readonly from: string | null; readonly runs: readonly { readonly run: string; readonly admitted: boolean }[] } {
  let from: string | null = null;
  let run: string | null = null;
  const inputs = new Map<string, number>();
  const unread = new Set<string>();
  for (const { note } of entries) {
    if (note.type === "service_handoff" && note.from !== undefined) from = note.from;
    if (note.type === "service_run") run = note.run;
    if (run === null) continue;
    // JUNO's own word to go on (a document it gave) follows an input of his, so a refusal of it is never of the run's first.
    if (note.type === "service_input" || note.type === "service_continued") {
      inputs.set(run, (inputs.get(run) ?? 0) + 1);
      unread.delete(run);
    }
    if (note.type === "service_outcome" && note.state === "refused" && inputs.get(run) === 1) unread.add(run);
  }
  return { from, runs: [...inputs.keys()].map((name) => ({ run: name, admitted: !unread.has(name) })) };
}

/** The states in which a session holds a live engine run (D-516: after a start of the service, none does). */
export const LIVE_STATES: readonly SessionState[] = ["ready", "running", "parked", "ended"];

/** What a session he did not end may want of him when it holds nothing for his decision: a look, for it stopped by itself. */
const STOPPED_BY_ITSELF: readonly SessionState[] = ["failed", "interrupted", "refused", "damaged"];

/**
 * THE rule of what a session wants of the operator (D-413; D-1013): his answer to what it holds, a look at why it
 * stopped, or nothing. One that goes on in another wants nothing: the other does.
 */
export function wants(view: SessionView): "answer" | "look" | null {
  if (view.handoff.to !== null) return null;
  if (continuation(view).resume === "park") return "answer";
  return STOPPED_BY_ITSELF.includes(view.state) ? "look" : null;
}

/** THE rule whether a session holds a live engine run (D-413, D-516). */
export function holdsRun(view: SessionView): boolean {
  return LIVE_STATES.includes(view.state) || (view.state === "failed" && view.goes_on);
}

/**
 * What a session may do next, with the reason for each "no": `send` input; `steer`, write while its model works; `stop` now, or at the running turn's next
 * safe point; `resume` a park with the operator's decision, or by a new engine run.
 */
export type Continuation = { readonly send: boolean; readonly steer: boolean; readonly stop: "now" | "at_safe_point" | false; readonly resume: "park" | "new_run" | false; readonly switch: boolean; readonly undo: boolean; readonly why: string };

/**
 * THE rule of what a session may do next (D-413; plan item 3, "whether it can continue"): send input when it is ready
 * or has ended its last turn; stop while it has a live run; resume a park (with the operator's decision), or start a new
 * run after an interruption, a stop, a failure or a refusal. A running session takes no input until its turn ends, unless
 * its engine hears him while its model works (`hears`; `steer`, contract 1.6, D-757), and a damaged one does nothing. Its model may be switched (Increment 1.6 item 2), and its changes undone (Increment 1.7,
 * D-547), whenever it is not running and not damaged: no change of its can be under way then. One that goes on in another
 * (`handoff.to`) says no more to a model: the other has its conversation, and may have read more in it (D-766 item 8).
 */
export function continuation(view: SessionView, hears = false): Continuation {
  const alone = aloneContinuation(view, hears);
  if (view.handoff.to === null) return alone;
  return { ...alone, send: false, steer: false, resume: false, switch: false, why: `session ${view.id} goes on as ${view.handoff.to}: go on there` };
}

function aloneContinuation(view: SessionView, hears: boolean): Continuation {
  switch (view.state) {
    case "ready":
    case "ended":
      return { send: true, steer: false, stop: "now", resume: false, switch: true, undo: true, why: `the session is ${view.state}: it takes input` };
    case "running":
      return { send: false, steer: hears, stop: "at_safe_point", resume: false, switch: false, undo: false, why: `the session is running: it takes input ${hears ? "for the model's next turn" : "once its turn ends"}` };
    case "parked":
      return { send: false, steer: false, stop: "now", resume: "park", switch: true, undo: true, why: `the session is parked (${view.reason ?? "no reason given"}): the operator resumes it or stops it` };
    case "interrupted":
    case "stopped":
    case "failed":
    case "refused":
      if (holdsRun(view)) return { send: true, steer: false, stop: "now", resume: false, switch: true, undo: true, why: "its last turn failed: it takes input" };
      return { send: false, steer: false, stop: false, resume: "new_run", switch: true, undo: true, why: `the session is ${view.state}${view.reason === null ? "" : ` (${view.reason})`}: resume starts a new engine run` };
    case "damaged":
      return { send: false, steer: false, stop: false, resume: false, switch: false, undo: false, why: `the session's record does not replay (${view.reason ?? "unknown"}), so it does nothing (fail closed)` };
  }
}

/** What the operator may decide on a park, and what would allow its call (Increment 1.3 item 4, D-522). */
export type ParkOffer = { readonly session: string; readonly project: string; readonly reason: string; readonly decisions: readonly ParkDecision[]; readonly resume_takes: string; readonly remedy: string | null };

/**
 * THE offer of a park (D-413; plan item 3, "what a park offers"): null for a session that is not parked. `remedy` is
 * THE remedy (`parkRemedy`) the caller found for it.
 */
export function parkOffer(view: SessionView, remedy: string | null = null): ParkOffer | null {
  const allowed = continuation(view);
  if (allowed.resume !== "park") return null;
  return {
    session: view.id,
    project: view.project,
    reason: view.reason ?? "no reason given",
    decisions: ["resume", ...(view.park?.tool == null ? [] : (["decline"] as const)), ...(allowed.stop === false ? [] : (["stop"] as const))],
    resume_takes: "the ids of the operator-signed grants to bring in, if any",
    remedy,
  };
}

/** The state of a project's grant: none signed, valid, expiring within the warning days, or expired (plan item 3). */
export type GrantStatus = {
  readonly state: "none" | "valid" | "expiring" | "expired";
  readonly trust: string | null;
  readonly grant: string | null;
  readonly expires_at: string | null;
  /** Whole days left, rounded down; null with no grant. */
  readonly days_left: number | null;
  /** A plain warning when it is expiring or expired, with the one-step renewal. */
  readonly warning: string | null;
  /** Whether his approval is from before its level let a command reach an address (D-769): a renewal gives that. */
  readonly older: boolean;
};

/**
 * THE words naming where a project's grant is approved (D-413, D-568, D-732): JUNO's own window. Every message that tells
 * the operator to approve a grant names it through this function.
 */
export function grantCommand(words: string): string {
  const [command, project, level] = words.split(" ");
  if (command === "add") return "type /add in JUNO";
  if (command === "trust") return `in JUNO, on project ${project ?? "<project>"}, type /trust ${level ?? "<level>"}`;
  return `in JUNO, on project ${project ?? "<project>"}, type /renew`;
}

/** The secret files a project's own web server may read (D-770): those he named, while the approval that names them stands. */
export function filesForServer({ grant }: ProjectView, now: Date): readonly string[] {
  return grant === null || instant(grant.grant.expires_at) <= now.getTime() ? [] : (grant.access.own?.server_files ?? []);
}

/** THE status of a project's grant at `now` (D-413; plan item 3): expiring once fewer than `warnDays` days are left. */
export function grantStatus(project: ProjectView, now: Date, warnDays: number): GrantStatus {
  if (project.grant === null) return { state: "none", trust: null, grant: null, expires_at: null, days_left: null, warning: `Project ${project.id} has no signed grant, so every call its sessions make waits for you. Sign one: ${grantCommand(`trust ${project.id} <level>`)}`, older: false };
  const { grant } = project.grant;
  const left = instant(grant.expires_at) - now.getTime();
  const days = Math.max(0, Math.floor(left / 86_400_000));
  const renew = grantCommand(`renew ${project.id}`);
  if (left <= 0) return { state: "expired", trust: project.trust, grant: grant.id, expires_at: grant.expires_at, days_left: 0, warning: `Project ${project.id}'s grant (${project.trust ?? "?"}) expired at ${grant.expires_at}; its sessions can do nothing until you renew it: ${renew}`, older: false };
  if (left <= warnDays * 86_400_000) return { state: "expiring", trust: project.trust, grant: grant.id, expires_at: grant.expires_at, days_left: days, warning: `Project ${project.id}'s grant (${project.trust ?? "?"}) expires at ${grant.expires_at}, in ${String(days)} day(s). Renew it in one step: ${renew}`, older: false };
  return { state: "valid", trust: project.trust, grant: grant.id, expires_at: grant.expires_at, days_left: days, warning: null, older: false };
}
