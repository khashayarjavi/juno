import { dirname, isAbsolute, resolve as resolvePath } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  InternetHost,
  reachOf,
  type DataClass,
  Ref,
  FlagSurface,
  ProgramPath,
  SIDE_EFFECTS,
  Sensitivity as SensitivitySchema,
  type Sensitivity,
  type SideEffect,
  Task,
  WorkPath,
  maxSensitivity,
  pathWithin,
  WorkFolders,
} from "../../contracts/src/index.js";
import { platform } from "../../platform/src/index.js";
import {
  type CanonicalPaths,
  type CheckpointStore,
  type EnforcementBoundary,
  type GovernedSession,
  type RecoveredRecord,
  REFUSED_ADMISSION_CLASS,
  SessionLayer,
  type SessionLimits,
  type Workspace,
  ManifestEntry,
  type SealedWorkspace,
  SealedChanges,
  checkpointId,
  GrantStore,
  type PathResolver,
  type TaskContext,
  type Restriction,
  type Verdict,
  stricter,
  readCommandString,
  readFixedCommand,
  stoppedCallText,
  checkpointIgnore,
  changesKept,
  enforcementDefaults,
  nameRules,
  nameVerdict,
  secretWord,
} from "../../enforcement/src/index.js";
import type { EffectiveParameters } from "../../config/src/index.js";
import { RunTool, type SkillReading } from "../../service/src/index.js";
import { FIXED_COMMAND_CAPABILITY, LockStore, type LockTable, MemoryLockTable, type Resource, admittedMode, lockDeniedText, lockForCall, unlockCall } from "../../enforcement/src/index.js";
import { JournalIntegrityError, canonicalJson, operatorPath, operatorText } from "../../journal/src/index.js";
import { type Adapter, type CapabilityCall, CapabilityRegistry, RegistryEntry, loadRegistryEntry } from "../../registry/src/index.js";
import { DeclaredSource, type ReadTarget, classifyRead } from "./reads.js";
import { type FilesystemIo, caseFoldingRefusals } from "./filesystem.js";
import { windowsFormReason, windowsFormRefusal } from "./paths.js";
import { patchPaths, readPatch, writePatch } from "./patch.js";
import { type Shell, commandStarts, rebuildBashCommand, rebuildFixedCommand, writeSignedCommand } from "./rebuild.js";
import { ASKER_GONE, type HostedConversation, HostedCalls, type HostedJudge, unclearPath } from "./hosted-calls.js";
import { GATEWAY_NAME } from "./install.js";
import { type Change, type ChangeFile, ChangeNote, type PlannedFile, type SinceView, type UndoAsk, type UndoNote, changedLines, foldChange, undoPlan } from "./changes.js";
import { type Before, FilesCheckpointNote, type FilesRoot, filesRoot, ignoredReason, shellChange, trueChange } from "./captures.js";

/** The files of an undo as they stand before it: each path's hash (null: not there), and every content by its hash. */
type Standing = { readonly held: ReadonlyMap<string, string | null>; readonly contents: ReadonlyMap<string, Buffer> };

/**
 * Mediated mode C: a Claude Code session governed through its hooks (spec §4.3, §2.3.2, §2.2.2, §7.8; build plan Slice
 * 1.5 Increment 4; DECISIONS.md D-139 to D-142).
 *
 * The session is a Task (§4.3 V6-6). Every PreToolUse call is mapped to an operator-authored capability and judged by
 * the same enforcement boundary and journal as JUNO's own loop. Every model-written value is `untrusted` (§4.3); values
 * the operator listed are `constant`. Claude Code, not JUNO, performs the effect, so a proceed is reported as no
 * decision and the result arrives later by PostToolUse. A park always denies the call with its reason and is
 * journalled (§4.3 V6-3). The one `allow` is a Bash call JUNO proceeded: it is answered with `updatedInput` whose command
 * is rebuilt from what JUNO judged, so what runs is what was judged (D-152). Nothing here ever answers `ask` or `defer`,
 * or rewrites a result.
 */

/** The actor recorded for the harness's calls and results. */
export const HARNESS_ACTOR = "claude-code";
export const HARNESS_ADAPTER = "harness.claude_code";
const SESSION_ACTOR = "juno.mediated";

const DEFINITIONS_DIR = fileURLToPath(new URL("../definitions/claude-code/", import.meta.url));

/**
 * The side effect each of Claude Code's tool capabilities declares (Slice 2 Increment 2: the decision queue's order and
 * its count of irreversible items, D-316). A capability not listed here, such as `shell.run`, whose effect depends on
 * the program, is unknown to the queue, which then counts it as irreversible.
 */
export function claudeCodeSideEffects(): ReadonlyMap<string, SideEffect> {
  const effects = new Map<string, SideEffect>();
  for (const file of readdirSync(DEFINITIONS_DIR).filter((name) => name.endsWith(".json")).sort()) {
    const entry = loadRegistryEntry(DEFINITIONS_DIR + file);
    effects.set(entry.capability.id, entry.capability.side_effect);
  }
  return effects;
}

/**
 * The harness performs every effect, so the adapter's planned invocation is never run: it only shows, for §2.4, that
 * each data value is one discrete element (D-141).
 */
export const harnessAdapter: Adapter = {
  id: HARNESS_ADAPTER,
  plan: (call: CapabilityCall) => ({
    file: "claude-code",
    args: ["--", ...Object.keys(call).sort().flatMap((name) => {
      const value = call[name];
      if (Array.isArray(value)) return value.map(String);
      if (typeof value === "object" && value !== null) return Object.values(value).map(String);
      return [String(value)];
    })],
  }),
};

/**
 * Programs the Bash name map may never name (D-131): anything that can sign with the operator's key, start a Windows
 * program, or run code. Registration review also refuses interpreters (§2.3), these are refused by name too.
 */
export const BARRED_PROGRAMS: ReadonlySet<string> = new Set(["ssh-keygen", "ssh-add", "ssh", "ssh-agent", "wsl", "wsl.exe", "powershell", "pwsh", "cmd", "cmd.exe", "git", "sh", "bash", "node", "python", "python3", "env", "xargs", "find"]);

/**
 * Programs an operator-fixed command may never run (Phase 1 Increment 1.3, D-521): D-131's signing and Windows-launching
 * programs. Interpreters are allowed here, and only here: spec §2.3 says test runners and build tools run in mediated
 * modes "only when the operator fixes them for the task", and a fixed command is exactly that.
 */
export const FIXED_BARRED_PROGRAMS: ReadonlySet<string> = new Set(["ssh-keygen", "ssh-add", "ssh", "ssh-agent", "wsl", "wsl.exe", "powershell", "pwsh", "cmd", "cmd.exe"]);

export { FIXED_COMMAND_CAPABILITY };

/**
 * A program the operator's fixed commands may run (spec §2.3, §4.3; D-521): the name a command's first word gives, and
 * the absolute program it runs. A Bash command starting with that name maps to `cc.bash.fixed`.
 */
export const FixedProgram = z.strictObject({ name: z.string().regex(/^[a-z0-9][a-z0-9._+-]*$/), program: ProgramPath });

/** One Bash name the operator maps to a program in the workload's program enum, with its declared effect (§2.3.2 V6-10). */
export const NameMapEntry = z.strictObject({ name: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/), program: z.string(), side_effect: z.enum(SIDE_EFFECTS) });

/** The order §2.2.2 ranks effects by, for registration review's "lower than what it can do" (D-146). */
const EFFECT_RANK: Readonly<Record<SideEffect, number>> = { read: 0, write: 1, external: 2, irreversible: 3 };

const ProgramsFile = z.object({
  programs: z.array(z.strictObject({ program: z.string(), /** It is the one that prints a file, whatever a system calls its own. */ prints: z.boolean().default(false), minimum_effect: z.enum(SIDE_EFFECTS), surface: z.union([z.literal("shell.run"), FlagSurface]) })),
});

/** Which commands may reach which hosts: his level's, and those he added (D-769); and which services get the words of a web search (D-771). */
const SessionReach = z.strictObject({ commands: z.array(z.string().min(1).max(256)).max(64), hosts: z.array(InternetHost).max(128), search: z.array(InternetHost).max(16).default([]) });
export type SessionReach = z.infer<typeof SessionReach>;
/** As it is handed in: `search` may be left out. */
export type SessionReachGiven = z.input<typeof SessionReach>;

/** What the operator declares to admit a session (§4.3 V6-6). */
export const SessionRequest = z.strictObject({
  session_id: z.string().min(1).max(128).regex(/^[A-Za-z0-9-]+$/),
  principal: Ref,
  attendance: z.enum(["gated", "autonomous"]),
  ttl: z.int().positive(),
  grants: z.array(Ref),
  /** Tool calls (counted as turns) and wall-clock time are enforced (§4.3). */
  budget: z.strictObject({ tool_calls: z.int().positive(), wall_clock_ms: z.int().positive() }),
  /** §4.3: the operator accepts that the harness's own limits govern tokens and currency, which JUNO cannot measure. */
  unmetered_accepted: z.literal(true),
  /** The session provider's declared sensitivity clearance (§4.3 V6-7). */
  provider_clearance: SensitivitySchema,
  /**
   * D-766: the class of what the model has already heard when the session begins (the conversation it goes on with, or the
   * record it is handed). Every call is judged from there, as if this session had read it.
   */
  already_heard: SensitivitySchema.default("public"),
  /**
   * What the operator declares the session can read, each with its class (§1.5): paths, URL origins, the public internet,
   * and the results of named tools JUNO does not support (D-162, D-164). A read no source positively matches is read at
   * the highest class declared here.
   */
  sources: z.array(DeclaredSource).min(1),
  /** Exact Bash command strings the operator allows as written (§4.3: `constant` at `operator` integrity). */
  commands: z.array(z.string().min(1)).default([]),
  name_map: z.array(NameMapEntry).default([]),
  /**
   * Phase 1 Increment 1.3 (D-521): the programs of the operator's fixed commands, interpreters included (a test runner, a
   * package manager). A command starting with one of these names is judged as `cc.bash.fixed`: it proceeds only as a
   * grant enumerates it, at the cwd the grant enumerates; any other text parks.
   */
  fixed_programs: z.array(FixedProgram).max(64).default([]),
  /**
   * D-769 (B-616): the addresses an allowed command may reach while it runs, and which commands: those that begin with one
   * of these words. What holds a command opens nothing else to it, and nothing to any other.
   */
  reach: SessionReach.default({ commands: [], hosts: [], search: [] }),
  /** §2.7.1 A4: consecutive rejections that park `rejection_limit`; per session in hook mode. */
  rejection_limit: z.int().min(1).max(10).default(3),
  /** §2.2.2 (plan Increment 4 item 9): workspaces checkpointed at admission, before the session's first effect (D-136). */
  reversible_workspaces: z.array(WorkPath).max(16).default([]),
  /**
   * Increment 1.10 (D-558): how the reversible workspaces are kept. `folder` (the default, as before): the whole folder is
   * copied at admission, within the checkpoint's bounds, and `juno checkpoint restore` puts it back. `files`: admission
   * lists the folder outside its ignored paths and keeps nothing; each file is kept before it is first changed (a write,
   * an edit, a shell command's effect), and undone file by file.
   */
  checkpoint: z.enum(["folder", "files"]).default("folder"),
  /**
   * Phase 2 Increment 2.3: the only tools the session may call, by name; every other call is rejected. It is a limit
   * beside the grants, which still judge every call it lets through. Left out, the grants alone decide.
   */
  tools: z.array(z.string().min(1).max(128)).max(100).optional(),
  /**
   * Phase 2 Increment 2.4: the tool servers' tools the operator approved for the session, each with the capability his
   * grant names, its effect, and what its input is to that effect. A call of any other server's tool is unknown.
   */
  server_tools: z.array(RunTool).max(10_000).optional(),
});
export type SessionRequest = z.input<typeof SessionRequest>;

/** One tool server's call, as the kernel judged it and as the door is asked for it: the same words, or no pass. */
function passOf(tool: string, input: Readonly<Record<string, unknown>>): string {
  return `${tool} ${canonicalJson(input)}`;
}

/** Who makes a guest's change (D-692): the Claude Code that ran the hook, by its process, and its agent, "" for the conversation itself. */
const changerOf = (program: number, input: HookInput): string => `${String(program)}/${input.agent_id ?? ""}`;

/** THE rule whether a session's own list of tools lets a call through (D-413); a patch is both a write and an edit. */
export function withinTools(tools: readonly string[] | undefined, tool: string): boolean {
  return tools === undefined || tools.includes(tool) || (tool === "Patch" && tools.includes("Write") && tools.includes("Edit")) || (COMMAND_TOOLS.includes(tool) && tools.includes("Bash"));
}

/** D-757: the calls that look at, or end, a command of the session's own that runs on. */
export const COMMAND_TOOLS: readonly string[] = Object.freeze(["BashOutput", "KillBash"]);

/** What a call that was allowed holds until it ends (§3.3): `holder` is its own, or that of the running command it rides on (D-757). */
type HeldCall = { readonly resources: readonly Resource[]; readonly tool_use_id: string | null; readonly holder: string; after_result?: true; readonly changer?: string };

/** Claude Code's hook input, the fields JUNO reads (hooks reference, read 2026-11-05, D-139). */
export const HookInput = z.object({
  session_id: z.string(),
  hook_event_name: z.enum(["PreToolUse", "PostToolUse", "PostToolUseFailure"]),
  tool_name: z.string(),
  tool_input: z.record(z.string(), z.unknown()),
  tool_use_id: z.string().optional(),
  cwd: z.string().optional(),
  agent_id: z.string().optional(),
  tool_response: z.unknown().optional(),
  error: z.unknown().optional(),
  /** For an MCP tool: the server's name and where its definition came from (hooks reference, read 2026-11-09, D-190). */
  mcp_server: z.object({ name: z.string(), source: z.string() }).optional(),
});
export type HookInput = z.infer<typeof HookInput>;

/**
 * What JUNO answers a PreToolUse: no decision (Claude Code's own rules apply), a denial with its reason, or, for a Bash
 * call JUNO proceeded only, `allow` with the whole tool input replaced by the rebuilt command and the other known fields
 * (D-152; hooks reference: `updatedInput` "replaces the entire input object").
 */
export type HookDecision =
  /** `searches`: the services this web search's words may go to (D-771), for the engine that has none of its own. */
  | { readonly decision: "none"; readonly searches?: readonly string[] }
  | { readonly decision: "deny"; readonly reason: string }
  /** `reaches`: the hosts this one command may reach while it runs (D-769), for the engine that holds it in a box. */
  | { readonly decision: "allow"; readonly updatedInput: Readonly<Record<string, unknown>>; readonly reaches?: readonly string[] };

/** Just enough of a hook input to judge a Bash command before anything else is read (D-151, D-152). */
const BashProbe = z.object({ session_id: z.string(), hook_event_name: z.literal("PreToolUse"), tool_name: z.literal("Bash"), tool_input: z.object({ command: z.string() }), cwd: z.string().optional().catch(undefined) });

/** The Bash tool's input fields, and the types JUNO passes on in `updatedInput` (D-152; hooks reference, D-139). */
const BashFields = z.strictObject({
  command: z.string(),
  description: z.string().optional(),
  timeout: z.int().positive().optional(),
  run_in_background: z.boolean().optional(),
});

/**
 * Maps the operator's workspace root onto the capability namespace (D-141), and beside it each project that stays in a
 * folder of its own (WorkFolders). Absolute paths of this system only (D-173): a root in any other form is refused when
 * the map is built, and a path in another form never maps (the session refuses it first).
 */
export class PathMap {
  readonly folders: WorkFolders;

  constructor(root: string | WorkFolders) {
    const base = typeof root === "string" ? root : root.base;
    const why = platform().files.refusal(base);
    if (why !== null) throw new MediatedError(`workspace root ${why}; JUNO accepts only an absolute path in ${platform().system}'s own form (D-173)`);
    this.folders = WorkFolders.of(typeof root === "string" && root !== "/" ? root.replace(/\/+$/, "") : root);
  }

  /** The path under `/work`, or null when it lies in no folder of the map or is not an absolute path (then it is outside every scope). */
  toWork(path: string): string | null {
    return this.folders.toWork(path);
  }
}

type Session = {
  task: z.infer<typeof Task>;
  readonly request: z.output<typeof SessionRequest>;
  /** The shared session layer's session: its rejection limit, budget and journal (D-194). */
  readonly governed: GovernedSession;
  floor: Sensitivity;
  /** Calls authorized and not yet reported by PostToolUse: tool_use_id → call_seq and the sensitivity of what it reads. */
  readonly pending: Map<string, { readonly call_seq: number | null; readonly reads: Sensitivity; readonly gateway?: true }>;
  /** Phase 2 Increment 2.4: the tool servers' calls allowed and not yet passed on, by call, each as what was judged. */
  readonly passes: Map<string, string>;
  /** What its allowed commands may reach now: as admitted, or as the last approval he brought in says (D-769). */
  reach: SessionReach;
  /** The session's checkpointed workspaces: the only reversible ones (§2.2.2, D-135). */
  reversible: readonly string[];
  /** Each reversible workspace's checkpoint content (hashes): every write checks the store still holds it (D-234 ruling 1). */
  undo: Map<string, readonly string[]>;
  /** Increment 1.7 (D-546, D-547): every change the session's writes and edits made, kept before each ran, by THE fold. */
  readonly changes: Change[];
  /** Increment 1.10 (D-558): the session's files-mode workspaces, by root: their ignore rules and what was last kept. */
  readonly files: Map<string, FilesRoot>;
  /** D-558: each shell command handed out and not yet reported, by its tool_use_id: what each workspace held before it ran. */
  readonly shells: Map<string, { readonly call_seq: number; readonly tool_use_id: string | null; readonly before: ReadonlyMap<string, Before> }>;
  /**
   * D-757: the commands that run on after their result, whose end the engine tells (`commandEnded`), by the id the model
   * has for them. `since`: how many changes the session had made when it started.
   */
  readonly commands: Map<string, { readonly call_seq: number; readonly tool_use_id: string | null; readonly reads: Sensitivity; readonly since: number; running: boolean }>;
};

/**
 * Increment 1.7 (D-546): the tools whose every target file is kept before the call is handed out, so an undo can put it
 * back. A shell command's changes are not known before it runs: in a folder checkpoint the session's folder copy covers
 * them (D-546); in a files checkpoint (D-558) the files it may change are kept before it runs and its change is listed
 * after, file by file.
 */
export const KEPT_TOOLS: ReadonlySet<string> = new Set(["Write", "Edit", "Patch"]);

/**
 * What an undo answers (D-547): the outcome, its reason, and each file put back with what it now holds. `since`: the files
 * somebody else changed after JUNO did, which stopped it (D-685): the operator is shown them and asked.
 */
export type UndoAnswer = {
  readonly outcome: UndoNote["outcome"];
  readonly reason: string | null;
  readonly parts: readonly { readonly session: string; readonly call_seq: number; readonly path: string }[];
  readonly restored: UndoNote["restored"];
  readonly since?: readonly SinceView[];
};

/** Why an undo waits for the operator's word (D-685). */
function sinceText(since: readonly SinceView[]): string {
  const known = since.filter((file) => file.known).map((file) => operatorPath(file.path));
  const unknown = since.filter((file) => !file.known).map((file) => operatorPath(file.path));
  return [...(known.length === 0 ? [] : [`somebody changed ${known.join(", ")} after JUNO did, and an undo would take that change away too`]), ...(unknown.length === 0 ? [] : [`JUNO has no record of what its change left in ${unknown.join(", ")}, so it cannot tell whether somebody changed it since`])].join("; ");
}

/** One change of a session as `changes` lists it: the run it was made in, its call, its tool and its files. */
export type KeptChange = { readonly session: string; readonly call_seq: number; readonly tool: string; readonly files: readonly { readonly path: string; readonly undone: boolean }[] };

export type MediatedOptions = {
  /** The hosted conversations of the service this kernel runs in, when it is not the service's own (a scratch world's, D-667). */
  readonly hosted?: HostedCalls;
  /**
   * The shared session layer (D-193, D-194), opened by the shared start-up check for the hook service: it holds the
   * journal, judged JUNO's state (the journal, the checkpoint store, the trust anchor, the hook's socket and Claude
   * Code's settings files, as the starter declared them) against every workspace root, and owns every session's
   * admission, rejection limit, budget and parks. Every workspace root and the read view's root must be among its
   * workspaces, and the checkpoint store among its state.
   */
  readonly layer: SessionLayer;
  readonly grants: GrantStore;
  readonly paths: PathMap;
  readonly resolver: PathResolver;
  /**
   * The host workspace as the read gate lists it, never following a symlink (D-156): a read of a directory counts every
   * link inside it as a read of that link's target.
   */
  readonly view: Workspace;
  readonly clock?: () => Date;
  /**
   * Where the host workspace is checkpointed and the store for its content (D-136): only through the sealed copy context
   * (D-228), never by this process reading the folder itself.
   */
  readonly checkpoints?: { readonly workspace: SealedWorkspace; readonly store: CheckpointStore };
  /**
   * How admission reads the file systems under the workspace roots and the registered sources (D-178): every admission
   * refuses one that is not a case-sensitive Linux file system or that holds a case-folding folder. Required, so no
   * configuration can leave the check out.
   */
  readonly filesystem: FilesystemIo;
  /** The shell a judged command is written for (D-706): this system's own when left out. */
  readonly commandShell?: Shell;
  /**
   * JUNO's gateway relay, by its managed MCP server name (D-190). Only then does the hook let an MCP call through, and
   * only one whose hook input says it is that server's, defined in the managed MCP file (`source: "enterprise"`): the
   * gateway judges and journals it. Whoever starts the service gives it only after `juno hook check --gateway` holds.
   * Without it, every MCP call is denied.
   */
  readonly gateway?: { readonly server: string };
  /**
   * §3.3, D-289 (D-445): the lock table a call's locks are taken in: the one shared by every mode on the host
   * (`LockStore`), or, when none is given, one in this service's memory, so its own sessions still contend. A call that
   * contends with a lock another task holds is denied at once with its reason, never held.
   */
  readonly locks?: LockTable;
  /**
   * D-445 (review round 4 F2): how often, while any call holds a lock, the service checks for sessions that ended with
   * no call to notice it (a TTL passed, a stop for good from elsewhere), to release their locks. Default 1000 ms.
   */
  readonly lockSweepMs?: number;
  /**
   * The service's effective parameters as each is read (D-485): the checkpoint's ignore list (D-558). The parameters'
   * declared defaults when none is given.
   */
  readonly parameters?: () => EffectiveParameters;
  /**
   * Phase 2 Increment 2.2: what a path is to the skills on in a session's project now: a skill's file, a path of the
   * packages' store the session may not read and why, or null for any other path. None: no path is a skill's.
   */
  readonly skills?: (sessionId: string, path: string) => SkillReading | null;
  /**
   * Phase 2 Increment 2.4: why a session may not call this tool of a tool server now, asked before each call (the server
   * off, the tool changed since he approved it), or null when it may. None: no such call is allowed.
   */
  readonly serverTool?: (sessionId: string, tool: string) => Promise<string | null>;
  /**
   * Phase 2 Increment 2.5: what the operator's plugins say of a call before it is judged, or null when none is asked.
   * `sensitivity` is that of the session's data so far. Whatever it answers can only make the call stricter.
   */
  readonly restrict?: (call: PluginCall) => Promise<Restriction | null>;
  /** Phase 2 Increment 2.5: told of each call parked because a plugin holds it. */
  readonly held?: (call: PluginCall, says: string) => void;
  /** Phase 2 Increment 2.5: told of each result once it is journalled, for how it is shown. It answers nothing. */
  readonly result?: (call: { readonly session: string; readonly tool: string; readonly failed: boolean; readonly result: unknown; readonly sensitivity: Sensitivity }) => void;
};
/** A call as the operator's plugins are asked about it. */
export type PluginCall = { readonly session: string; readonly tool: string; readonly input: Readonly<Record<string, unknown>>; readonly sensitivity: Sensitivity };

export class MediatedError extends Error {
  override readonly name = "MediatedError";
}

/**
 * A Grep's input fields, each with the capability field it is judged as (D-526). Claude Code names its flags after
 * ripgrep's (`-i`, `-A`); a capability's field names are identifiers, so each is renamed. `-C` and `context` are one
 * setting (Claude Code: "Alias for context"); a call naming both is refused.
 */
const GREP_FIELDS: ReadonlyMap<string, string> = new Map([
  ["pattern", "pattern"],
  ["path", "path"],
  ["glob", "glob"],
  ["type", "type"],
  ["output_mode", "output_mode"],
  ["-B", "before"],
  ["-A", "after"],
  ["-C", "context"],
  ["context", "context"],
  ["-n", "line_numbers"],
  ["-i", "ignore_case"],
  ["-o", "only_matching"],
  ["head_limit", "head_limit"],
  ["offset", "offset"],
  ["multiline", "multiline"],
  ["literal", "literal"],
  ["case_sensitive", "case_sensitive"],
]);

/**
 * THE tool table (D-141, D-162): every tool JUNO supports, the capability it maps to, the input fields it knows, and what
 * it reads. A tool with no entry is `unknown_capability` (denied), and any result it produces is classified as an
 * unknown read (the highest declared class). `reads` is given the values JUNO judged (paths already mapped onto `/work`),
 * field by field, and returns every read the call makes; a value it cannot describe is an `unknown` read. What it
 * returns is classified only by `classifyRead` (reads.ts).
 */
const TOOLS: Readonly<Record<string, { readonly capability: string; readonly fields: readonly string[]; readonly reads: (judged: (field: string) => unknown) => readonly ReadTarget[] }>> = {
  // Every path a tool names is read as a tree: a file's tree is the file, and what a tool does with a directory it was
  // handed is not JUNO's to know (restrictive, D-164; found by the D-162 property: a Read naming a directory that holds a
  // hard link was counted at the directory's class).
  // A Read reads the file it names.
  Read: { capability: "cc.read", fields: ["file_path", "offset", "limit"], reads: (judged) => [tree(judged("file_path"))] },
  // A Glob lists every name under its path, and through every link inside it (D-156). `hidden` and `limit` are engine
  // `open`'s (B-56, D-530).
  Glob: { capability: "cc.glob", fields: ["pattern", "path", "hidden", "limit"], reads: (judged) => [tree(judged("path"))] },
  // A Grep reads every file under its path (D-526): Claude Code's fields, and engine `open`'s `literal` and
  // `case_sensitive` (its `include` and `limit` arrive as `glob` and `head_limit`).
  Grep: { capability: "cc.grep", fields: [...GREP_FIELDS.keys()], reads: (judged) => [tree(judged("path"))] },
  // A Write's result may carry the content it replaced; JUNO does not rely on it not doing so (restrictive, D-164).
  Write: { capability: "cc.write", fields: ["file_path", "content"], reads: (judged) => [tree(judged("file_path"))] },
  // An Edit reads the file it edits (D-141).
  Edit: { capability: "cc.edit", fields: ["file_path", "old_string", "new_string", "replace_all"], reads: (judged) => [tree(judged("file_path"))] },
  // A Patch (engine `open`'s, D-527) reads every file it adds, deletes, changes or moves, as an Edit does.
  Patch: { capability: "cc.patch", fields: ["patch_text"], reads: (judged) => { const paths = judged("paths"); return Array.isArray(paths) && paths.length > 0 ? paths.map(tree) : [unknown("paths")]; } },
  // A to-do list is the session's own state: its result holds only the list the call sent (D-528).
  TodoWrite: { capability: "cc.todo", fields: ["todos"], reads: () => [{ kind: "echo" }] },
  // A WebFetch reads the page at its URL; no path source can match it (D-160, D-162). `format` and `timeout` are engine
  // `open`'s, `offset` Claude Code's (B-56, D-530).
  WebFetch: { capability: "cc.webfetch", fields: ["url", "prompt", "format", "timeout", "offset"], reads: (judged) => { const url = judged("url"); return [typeof url === "string" ? { kind: "url", url } : unknown("url")]; } },
  // A WebSearch reads the pages its search service returns (D-529).
  WebSearch: { capability: "cc.websearch", fields: ["query", "allowed_domains", "blocked_domains"], reads: () => [{ kind: "web_search" }] },
  // A Bash program reads every operand, each as a tree (`ls -R` lists a directory's whole tree; a file's tree is the
  // file), and with no operand its working directory's tree (`ls` lists it). Flags are words before `--` that start with
  // `-`; anything else, a flag's separate value included, is an operand (restrictive, D-156).
  Bash: { capability: "cc.bash", fields: ["command", "description", "timeout", "run_in_background"], reads: (judged) => {
    const argv = judged("argv");
    const cwd = judged("cwd");
    // D-521: a fixed program's command runs code the project holds, which can read the whole of its working directory.
    if (typeof judged("command") === "string") return [tree(cwd)];
    if (typeof cwd !== "string" || !Array.isArray(argv) || !argv.every((element) => typeof element === "string")) return [unknown("argv")];
    const operands: string[] = [];
    let flagsEnd = false;
    for (const element of argv as string[]) {
      if (!flagsEnd && element === "--") flagsEnd = true;
      else if (flagsEnd || !element.startsWith("-")) operands.push(element);
    }
    return operands.length === 0 ? [{ kind: "tree", path: cwd }] : operands.map((element) => ({ kind: "tree", path: element.startsWith("/") ? element : `${cwd}/${element}` }));
  } },
};

/** The tools JUNO supports: exactly the tool table's entries (D-162). */
export const SUPPORTED_TOOLS: readonly string[] = Object.keys(TOOLS);

/**
 * The table's tools that are Claude Code's own built-in tools (D-525): every entry but `Patch`, which only engine `open`
 * writes (several edits at once, D-757). Engine `claude-sdk` gives Claude Code exactly these.
 */
export const CLAUDE_CODE_TOOLS: readonly string[] = Object.freeze(SUPPORTED_TOOLS.filter((tool) => tool !== "Patch"));

function tree(path: unknown): ReadTarget {
  return typeof path === "string" ? { kind: "tree", path } : unknown("path");
}
function unknown(field: string): ReadTarget {
  return { kind: "unknown", why: `the table cannot describe what ${field} reads` };
}

export class MediatedSessions {
  readonly #gateway: string | undefined;
  readonly #layer: SessionLayer;
  readonly #grants: GrantStore;
  readonly #paths: PathMap;
  readonly #resolver: PathResolver;
  readonly #clock: () => Date;
  readonly #checkpoints: MediatedOptions["checkpoints"];
  /** D-546: each change's files, kept and put back through the checkpointed workspace's own sealed context. */
  readonly #kept: SealedChanges | undefined;
  readonly #view: Workspace;
  readonly #filesystem: FilesystemIo;
  readonly #commandShell: Shell | undefined;
  /** The conversations JUNO's own engine is running, for the guest hook (D-659). */
  readonly hosted: HostedCalls;
  readonly #sessions = new Map<string, Session>();
  readonly #locks: LockTable;
  readonly #lockSweepMs: number;
  readonly #parameters: () => EffectiveParameters;
  readonly #skills: NonNullable<MediatedOptions["skills"]>;
  readonly #serverTool: NonNullable<MediatedOptions["serverTool"]>;
  readonly #restrict: NonNullable<MediatedOptions["restrict"]>;
  readonly #heldByPlugin: NonNullable<MediatedOptions["held"]>;
  readonly #result: NonNullable<MediatedOptions["result"]>;
  /** The timer that releases ended sessions' locks, running only while a lock is held (D-445). */
  #sweep: ReturnType<typeof setInterval> | null = null;
  #closed = false;
  /** The sessions being stopped whose calls may still have something alive (D-669). */
  readonly #stopping = new Set<string>();
  /**
   * §3.3 (D-445, review rounds 2 and 3): what each session's calls hold locked, by session and call, each call under a
   * holder of its own. A call's locks are released when the end of its effect is seen: its result, whenever it arrives
   * (a result recorded missing and arriving later included, matched by its `tool_use_id`). A call whose result never
   * arrives keeps them until its session ends (§6.4: TTL expiry, or a stop for good, releases all locks), never past it.
   * A write run in the background, whose end JUNO can never see, is denied.
   */
  readonly #held = new Map<string, Map<number, HeldCall>>();
  readonly #registries = new Map<string, { registry: CapabilityRegistry; boundary: EnforcementBoundary }>();
  /** Sessions whose admission was refused and journalled: task id → the refused request's name map (D-152). */
  readonly #refused = new Map<string, ReadonlyMap<string, string>>();
  /** Sessions the journal admitted that could not be rebuilt at start, and why: they stay closed, and are never admitted again (D-201). */
  readonly #unrestored = new Map<string, string>();
  /** Grant files a rebuilt session's admission named that could not be read again at start; those grants are absent. */
  readonly #grantWarnings: string[] = [];
  /** A rebuilt session's workspaces that stay reversible only once the sealed context confirms their checkpoints can still be restored (D-224, D-228). */
  readonly #unconfirmed = new Map<string, { readonly root: string; readonly manifest: readonly ManifestEntry[] }[]>();

  constructor(options: MediatedOptions) {
    if (options.gateway !== undefined && !GATEWAY_NAME.test(options.gateway.server)) throw new MediatedError(`the gateway's server name ${JSON.stringify(options.gateway.server)} must be letters, digits and hyphens only (D-190)`);
    this.#gateway = options.gateway?.server;
    this.hosted = options.hosted ?? new HostedCalls();
    // D-194: only through the shared session layer; what this service touches must be what its start-up check judged.
    this.#layer = SessionLayer.require(options.layer, "hook");
    for (const root of options.paths.folders.roots) this.#layer.requireWorkspace("the workspace root", root.host);
    this.#layer.requireWorkspace("the read view's root", options.view.viewRoot);
    if (options.checkpoints !== undefined) {
      this.#layer.requireWorkspace("the checkpointed workspace", options.checkpoints.workspace.workspace);
      if (options.checkpoints.workspace.workspace !== options.view.viewRoot) throw new MediatedError("the checkpointed workspace must be the read view's folder");
      this.#layer.requireState("the checkpoint store", options.checkpoints.store.root);
    }
    this.#layer.requireGrants(options.grants);
    this.#grants = options.grants;
    this.#paths = options.paths;
    this.#resolver = options.resolver;
    this.#clock = options.clock ?? (() => new Date());
    this.#checkpoints = options.checkpoints;
    this.#kept = options.checkpoints === undefined ? undefined : new SealedChanges(options.checkpoints.workspace);
    this.#view = options.view;
    this.#filesystem = options.filesystem;
    this.#commandShell = options.commandShell;
    // D-445: a shared lock folder is JUNO's state, judged by the start-up check like the rest (outside every workspace).
    if (options.locks instanceof LockStore) this.#layer.requireState("the lock folder", options.locks.folder);
    this.#locks = options.locks ?? new MemoryLockTable("hook");
    this.#lockSweepMs = options.lockSweepMs ?? 1000;
    this.#parameters = options.parameters ?? enforcementDefaults;
    this.#skills = options.skills ?? (() => null);
    this.#serverTool = options.serverTool ?? (() => Promise.resolve("this service has no tool servers"));
    this.#restrict = options.restrict ?? (() => Promise.resolve(null));
    this.#heldByPlugin = options.held ?? (() => undefined);
    this.#result = options.result ?? (() => undefined);
    // D-201: every session the journal admitted is reopened exactly as its journal leaves it, before any call is judged.
    for (const record of this.#layer.recovered()) {
      if (!record.id.startsWith("session-")) continue;
      if (record.admission === null) this.#restoreRefused(record);
      // D-463: the record's mode by THE rule (`admittedMode`).
      else if (admittedMode(record.admission) === "hook") {
        try {
          this.#restore(record);
          this.#retakeLocks(record);
        } catch (error: unknown) {
          this.#unrestored.set(record.id, error instanceof Error ? error.message : String(error));
        }
      }
    }
  }

  /**
   * D-224 with D-228: asks the sealed context, for every rebuilt session's checkpointed workspace, whether the runner
   * could still restore it; only a confirmed one becomes reversible again. The service calls it once, before it serves.
   * Never throws: a workspace that cannot be confirmed stays irreversible.
   */
  async confirmReversible(): Promise<readonly string[]> {
    const notes: string[] = [];
    for (const [id, candidates] of this.#unconfirmed) {
      const session = this.#sessions.get(id);
      if (session === undefined || this.#checkpoints === undefined) continue;
      const confirmed: string[] = [];
      for (const { root, manifest } of candidates) {
        let refusals: readonly string[];
        try {
          refusals = await this.#checkpoints.workspace.check(root, manifest);
        } catch (error: unknown) {
          refusals = [error instanceof Error ? error.message : String(error)];
        }
        if (refusals.length === 0) confirmed.push(root);
        else notes.push(`${id}: ${root} is no longer reversible, so writes there park: ${refusals.join("; ")}`);
      }
      session.reversible = confirmed;
    }
    this.#unconfirmed.clear();
    return notes;
  }

  /** The sessions rebuilt from the journal when this service started, and the ones that could not be (D-201). */
  get rebuilt(): { readonly sessions: readonly string[]; readonly failed: ReadonlyMap<string, string>; readonly grants: readonly string[] } {
    return { sessions: [...this.#sessions.keys()], failed: this.#unrestored, grants: [...this.#grantWarnings] };
  }

  /**
   * Reads one signed grant file into the service's store (D-196): the file must pass the start-up check's own rules, and
   * the grant enters the store only once its operator signature is verified, on a store of its own first, so a forged
   * grant can never take the place of the real one under its id. Answers the grant's id, or every reason why not.
   */
  loadGrant(grantFile: string): { readonly ok: true; readonly id: string } | { readonly ok: false; readonly failures: readonly string[] } {
    const refusals = this.#layer.fileRefusals("the grant file", grantFile);
    if (refusals.length > 0) return { ok: false, failures: refusals };
    try {
      const grant: unknown = JSON.parse(this.#layer.readFile(grantFile));
      const trial = new GrantStore(this.#grants.trustAnchor);
      const id = trial.add(grant).id;
      if (trial.signed(id) === undefined) return { ok: false, failures: [`the grant file ${grantFile} holds grant ${id} without a valid operator signature (§3.2)`] };
      // A grant already held (verified by an earlier admission) is not added twice. One held and refused for the
      // journal's recovery epoch (D-207) stays held and refused; the admission below says why.
      if (this.#grants.signed(id) === undefined && !this.#grants.issuedBeforeRecovery(id)) this.#grants.add(grant);
      return { ok: true, id };
    } catch (error: unknown) {
      return { ok: false, failures: [`the grant file ${grantFile} holds no valid grant: ${error instanceof Error ? error.message : String(error)}`] };
    }
  }

  /**
   * Operator ruling 1 of D-234: before every write is judged, each reversible workspace whose checkpoint content the
   * store no longer holds is one JUNO cannot undo, with the reason; a write there is not reversible. One lstat per
   * content file of the checkpoint (at most its 2,000 entries), never a read.
   */
  async #unrestorable(session: Session): Promise<Record<string, string>> {
    const found: Record<string, string> = {};
    for (const root of session.reversible) {
      // D-240 (review round 14 on PR #62): the very check the restore refuses with (D-237), on the folder holding the
      // session's folder: its file system and its case-folding attribute (read with lsattr), never inferred from a name.
      const holding = dirname(this.#paths.folders.toHost(root) ?? this.#view.viewRoot);
      const folding = await caseFoldingRefusals([{ what: "the folder holding the session's folder", path: holding }], this.#filesystem, { tree: false });
      if (folding.length > 0) {
        found[root] = folding.join("; ");
        continue;
      }
      const hashes = session.undo.get(root);
      if (hashes === undefined) {
        found[root] = "JUNO holds no checkpoint of it";
        continue;
      }
      const missing = this.#checkpoints === undefined ? hashes.length : hashes.filter((hash) => this.#checkpoints?.store.has(hash) !== true).length;
      if (this.#checkpoints === undefined) found[root] = "this service has no checkpoint store";
      else if (missing > 0) found[root] = `${String(missing)} of its checkpoint's files are gone from the checkpoint store`;
    }
    return found;
  }

  /** A refused admission found in the journal at start: its name map judges an injected command from it, as before the restart (D-152, D-201). */
  #restoreRefused(record: RecoveredRecord): void {
    for (const { payload } of record.entries) {
      const note = z.object({ type: z.literal("admission"), outcome: z.literal("rejected"), mode: z.literal("hook"), name_map: z.array(NameMapEntry) }).safeParse(payload);
      if (note.success) this.#refused.set(record.id, new Map(note.data.name_map.map((entry) => [entry.name, entry.program])));
    }
  }

  /**
   * Reopens one admitted session from its journal (operator ruling D-201). The shared layer rebuilds its limits, its
   * spend, its consecutive rejections and a stop; here, what only this mode knows: the session's grants (read again
   * from the grant files its admission names, under the same rules; one that is gone or no longer verifies is absent,
   * so its calls park `awaiting_grant`), its tool registry (with every adapter quarantine the journal records), its
   * state, its floor (the class of every result it received), and the calls authorized whose result has not arrived.
   */
  #restore(record: RecoveredRecord): void {
    const admitted = z.object({ task: Task, request: SessionRequest, grant_files: z.array(z.string()).default([]) }).parse(record.admission);
    const request = admitted.request;
    for (const file of admitted.grant_files) {
      const loaded = this.loadGrant(file);
      if (!loaded.ok) this.#grantWarnings.push(...loaded.failures.map((why) => `${record.id}: ${why}`));
    }
    const built = this.#registryFor(request);
    let task = admitted.task;
    let floor: Sensitivity = request.already_heard;
    let reach = request.reach;
    // D-201, D-266: the calls JUNO allowed whose result has not arrived, by THE replay, which `juno journal report` reads too.
    const malformed = record.replay.malformed[0];
    if (malformed !== undefined) throw new MediatedError(malformed);
    const pending: Session["pending"] = new Map([...record.replay.pending].map(([key, call]) => [key, call.gateway ? { call_seq: null, reads: call.reads, gateway: true as const } : { call_seq: call.call_seq, reads: call.reads }]));
    const checkpointed: Record<string, unknown>[] = [];
    const filesNotes: FilesCheckpointNote[] = [];
    const changes: Change[] = [];
    if (request.reversible_workspaces.length > 0 && this.#checkpoints === undefined) throw new MediatedError("the session has reversible workspaces and this service has no checkpoint store (D-136)");
    for (const { entry, payload } of record.entries) {
      // The floor comes from the chained entry itself, never from its payload (D-204).
      if (entry.kind === "capability_result") floor = maxSensitivity(floor, entry.data_class.sensitivity);
      const body = z.record(z.string(), z.unknown()).safeParse(payload);
      if (!body.success) throw new MediatedError(`entry ${String(entry.seq)} has no readable payload`);
      const type = body.data["type"];
      if (entry.kind === "capability_call") {
        const verdict = z.object({ capability: z.string(), verdict: z.object({ reason: z.literal("adapter_quarantined"), adapter: z.string(), observation: z.unknown() }) }).safeParse(payload);
        // A quarantine is permanent (§2.4, D-064): the ones this session's journal records are applied again.
        if (verdict.success) built.registry.quarantine({ capability: verdict.data.capability, adapter: verdict.data.verdict.adapter, observation: verdict.data.verdict.observation as never });
      } else if (entry.kind === "note" && type === "state" && body.data["to"] === "failed") task = Task.parse({ ...task, state: "failed", runtime_substate: null });
      // D-494: the grants the operator brought in after admission, in the order they were added.
      else if (entry.kind === "note" && type === "grants_added") {
        task = Task.parse({ ...task, grants: [...task.grants, ...z.array(z.string()).parse(body.data["grants"]).filter((grantId) => !task.grants.includes(grantId))] });
        if (body.data["reach"] !== undefined) reach = SessionReach.parse(body.data["reach"]);
      }
      else if (entry.kind === "note" && type === "checkpoint") checkpointed.push(body.data);
      else if (entry.kind === "note" && type === "files_checkpoint") {
        const note = FilesCheckpointNote.safeParse(body.data);
        if (note.success) filesNotes.push(note.data);
      }
      // D-546, D-547: the session's changes and undos, by THE fold.
      else if (entry.kind === "note" && (type === "change" || type === "change_after" || type === "change_undo")) foldChange(changes, body.data);
    }
    // D-224 (review round 2 of PR #60, F1): §2.2.2 counts a workspace reversible only while its checkpoint can be
    // restored. A rebuilt session keeps a workspace reversible only when its journal holds that workspace's checkpoint,
    // taken in this service's own folder by the sealed context (one taken before 1.5-field records no folder, one taken
    // before D-228 is not marked sealed, and the host restore refuses both), and the sealed context confirms the runner
    // could restore it as the folder now stands. Until `confirmReversible` has confirmed it, the session has no
    // reversible workspace: its writes are judged irreversible, so an untrusted target parks (integrity_floor, §8.3).
    const candidates: { root: string; manifest: readonly ManifestEntry[] }[] = [];
    for (const root of request.reversible_workspaces) {
      const note = z.object({ root: z.string(), workspace: z.string(), manifest: z.array(ManifestEntry), taken_by: z.literal("sealed") }).safeParse(checkpointed.findLast((item) => item["root"] === root));
      if (note.success && note.data.workspace === this.#paths.folders.rootOf(root).host) candidates.push({ root, manifest: note.data.manifest });
    }
    if (candidates.length > 0) this.#unconfirmed.set(record.id, candidates);
    // D-558: a files-mode workspace is reversible again when its journal holds its admission's listing, taken in this
    // service's own folder by the sealed context: each change carries its own kept files, so no folder copy is confirmed.
    const files = new Map<string, FilesRoot>();
    if (request.checkpoint === "files") {
      for (const root of request.reversible_workspaces) {
        const note = filesNotes.findLast((item) => item.root === root);
        if (note !== undefined && note.workspace === this.#paths.folders.rootOf(root).host) files.set(root, filesRoot(note.rules));
      }
    }
    const reversible: string[] = [...files.keys()];
    const resumed = this.#layer.resume(record.id, hookLimits(request, task.budget), { now: () => this.#clock().getTime() });
    if (resumed === null) throw new MediatedError(`the journal holds no admission of ${record.id}`);
    this.#registries.set(record.id, built);
    this.#sessions.set(record.id, { task, request, governed: resumed.session, reach, floor, pending, passes: new Map(), reversible, undo: new Map([...candidates.map(({ root, manifest }): [string, readonly string[]] => [root, contentHashes(manifest)]), ...[...files.keys()].map((root): [string, readonly string[]] => [root, []])]), changes, files, shells: new Map(), commands: new Map() });
  }

  /**
   * A session refused before admission was judged (its session file's grant files failed, D-196): journalled as a
   * refused admission at the most restrictive class, and anchored, as every refusal is (§3.2, §3.4.1; D-198 autopilot
   * ruling). A request that does not even name a session cannot be recorded under one, and is only refused.
   */
  async refuse(input: unknown, failures: readonly string[]): Promise<void> {
    const parsed = SessionRequest.safeParse(input);
    if (!parsed.success) return;
    const id = `session-${parsed.data.session_id}`;
    if (this.#layer.admitted(id)) return;
    this.#layer.refuse(id, { mode: "hook", failures, name_map: parsed.data.name_map }, SESSION_ACTOR);
    this.#refused.set(id, new Map(parsed.data.name_map.map((entry) => [entry.name, entry.program])));
    await this.#layer.anchorHead(id, REFUSED_ADMISSION_CLASS);
  }

  /**
   * THE grant rule of a mode C session (§3.2, §5.4 check 4): each grant exists with a valid operator signature, is the
   * session's principal's, and reaches no further than the sources the session declares. Admission applies it to the
   * session's grants, and `addGrants` to each grant the operator brings in later (D-494).
   */
  #grantRefusals(request: z.output<typeof SessionRequest>, grantIds: readonly string[]): string[] {
    const failures: string[] = [];
    for (const grantId of grantIds) {
      const grant = this.#grants.signed(grantId);
      if (grant === undefined) failures.push(this.#grants.issuedBeforeRecovery(grantId) ? `grant ${grantId} was issued before this journal's recovery epoch, so it is refused; sign a new grant (D-206)` : `grant ${grantId} does not exist or has no valid operator signature (§3.2)`);
      else {
        if (grant.principal !== request.principal) failures.push(`grant ${grantId} belongs to another principal`);
        for (const selector of grant.resource_scope) {
          if (!request.sources.some((source) => source.selector.kind === "path" && selector.kind === "path" && pathWithin(selector.prefix, source.selector.prefix))) {
            failures.push(`grant ${grantId} reaches beyond every declared source (§5.4 check 4)`);
          }
        }
      }
    }
    return failures;
  }

  /**
   * The operator brings more grants into an admitted session that is still running (D-494; engine `claude-sdk`'s resume
   * after a park, Phase 0 Increment 0.4). Authority widens only by the operator's signature (architecture §5.4): every
   * grant passes the same rule as admission's (`#grantRefusals`), and one refusal adds none. The grants added are
   * journalled (`grants_added`) before they take effect, and a session rebuilt after a restart takes them again from
   * its journal; a grant the rebuilt store does not hold is absent there, so its calls park (restrictive).
   */
  addGrants(sessionId: string, grantIds: readonly string[], reach?: SessionReachGiven): { readonly ok: true; readonly added: readonly string[] } | { readonly ok: false; readonly failures: readonly string[] } {
    const id = `session-${sessionId}`;
    const session = this.#sessions.get(id);
    if (session === undefined) return { ok: false, failures: [`session ${sessionId} is not admitted`] };
    if (session.task.state !== "running") return { ok: false, failures: [`session ${sessionId} is ${session.task.state}; grants are added only to a running session`] };
    const failures = this.#grantRefusals(session.request, grantIds);
    if (failures.length > 0) return { ok: false, failures };
    const added = [...new Set(grantIds)].filter((grantId) => !session.task.grants.includes(grantId));
    if (added.length === 0) return { ok: true, added };
    this.#append(id, "note", { sensitivity: "internal", integrity: "operator" }, SESSION_ACTOR, { type: "grants_added", grants: added, ...(reach === undefined ? {} : { reach: SessionReach.parse(reach) }) });
    if (reach !== undefined) session.reach = SessionReach.parse(reach);
    session.task = Task.parse({ ...session.task, grants: [...session.task.grants, ...added] });
    return { ok: true, added };
  }

  /** Admits a session as a Task (§4.3 V6-6), or says why not. */
  async admit(input: unknown, origin: { readonly grantFiles?: readonly string[] } = {}): Promise<{ readonly admitted: true; readonly task_id: string } | { readonly admitted: false; readonly failures: readonly string[] }> {
    const parsed = SessionRequest.safeParse(input);
    if (!parsed.success) return { admitted: false, failures: [parsed.error.message] };
    const request = parsed.data;
    const failures: string[] = [];
    const id = `session-${request.session_id}`;
    // D-201: an id is admitted once, and the journal remembers it across restarts. A session admitted before a restart is
    // still open (rebuilt from its journal); it is never admitted again with a fresh budget and time limit.
    if (this.#sessions.has(id)) failures.push(`session ${request.session_id} is already admitted`);
    else if (this.#layer.admitted(id)) failures.push(`session ${request.session_id} is already admitted: the journal holds its admission, and an id is admitted once. A new session needs a new session_id (D-201)`);
    failures.push(...this.#grantRefusals(request, request.grants));
    for (const root of request.reversible_workspaces) {
      const reachable = request.grants.some((grantId) => this.#grants.signed(grantId)?.resource_scope.some((selector) => selector.kind === "path" && pathWithin(root, selector.prefix)) === true);
      if (!reachable || root === "/work") failures.push(`reversible workspace ${root} is the whole namespace or lies within no grant (D-136)`);
    }
    for (const source of request.sources) {
      // D-164: a supported tool's result is classified by what its call read; a result of one with no authorized call
      // bypassed JUNO's decision, so it is never given a lower class by a source (D-150).
      if (source.selector.kind === "tool_result" && Object.hasOwn(TOOLS, source.selector.tool)) {
        failures.push(`source ${source.id} classifies results of ${source.selector.tool}, a tool JUNO judges by what it reads; only a tool outside the table may be declared (D-164)`);
      }
    }
    // D-173: Linux paths only, in the operator's configuration too: a backslash in a source, a reversible workspace or a
    // grant's scope is how a Windows path is spelled (restrictive; mode A's path type is unchanged, D-173).
    const configured = [
      ...request.sources.flatMap((source) => (source.selector.kind === "path" ? [source.selector.prefix] : [])),
      ...request.reversible_workspaces,
      ...request.grants.flatMap((grantId) => this.#grants.signed(grantId)?.resource_scope.flatMap((selector) => (selector.kind === "path" ? [selector.prefix] : [])) ?? []),
    ];
    for (const path of configured) {
      const why = windowsFormReason(path);
      if (why !== null) failures.push(windowsFormRefusal("admission", why));
    }
    // D-178: the workspace and every registered path source must be on a case-sensitive Linux file system with no
    // case-folding folder; a Windows folder mounted into WSL (drvfs, 9p) is refused, fail-closed.
    // Judged where JUNO reads the workspace: the view's directory (D-182 item 8); each source, and each reversible
    // workspace, in the folder it has its place in.
    const viewRoot = this.#view.viewRoot;
    const { folders } = this.#paths;
    const located = [
      { what: "the workspace", path: viewRoot },
      ...request.reversible_workspaces.flatMap((root) => (folders.rootOf(root).host === viewRoot ? [] : [{ what: "the workspace", path: folders.rootOf(root).host }])),
      ...request.sources.flatMap((source) => (source.selector.kind === "path" ? [{ what: `source ${source.id}`, path: folders.toHost(source.selector.prefix) ?? viewRoot }] : [])),
    ];
    failures.push(...(await caseFoldingRefusals(located, this.#filesystem)));
    if (request.reversible_workspaces.length > 0 && this.#checkpoints === undefined) failures.push("no checkpoint store is configured, so no workspace can be reversible (D-136)");
    for (const entry of request.name_map) {
      if (BARRED_PROGRAMS.has(entry.name) || BARRED_PROGRAMS.has(programName(entry.program))) failures.push(`the name map may not name ${entry.name} (D-131)`);
    }
    failures.push(...fixedProgramRefusals(request.fixed_programs, request.name_map, this.#commandShell));
    let built: { registry: CapabilityRegistry; boundary: EnforcementBoundary } | null = null;
    try {
      built = this.#registryFor(request);
    } catch (error: unknown) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
    if (failures.length > 0 || built === null) {
      // Never admitted, never referenced: recorded at the most restrictive class, as mode A records a refused admission.
      if (!this.#layer.admitted(id)) {
        this.#layer.refuse(id, { mode: "hook", failures, name_map: request.name_map }, SESSION_ACTOR);
        this.#refused.set(id, new Map(request.name_map.map((entry) => [entry.name, entry.program])));
        // §3.4.1 (D-198): a refused admission is anchored too; a failure is journalled by the layer.
        await this.#layer.anchorHead(id, REFUSED_ADMISSION_CLASS);
      }
      return { admitted: false, failures };
    }
    const task = Task.parse({
      id,
      principal: request.principal,
      objective: "operator session via claude-code",
      criterion: null,
      criterion_integrity: "operator",
      verification: null,
      closure_mode: "accepted",
      attendance: request.attendance,
      strategy: "hook",
      sensitivity_floor: request.already_heard,
      context_ownership: "native",
      model_policy: { permitted_providers: ["claude-code"], posture: "harness", conversation_state: "any" },
      budget: { tokens: 0, currency: 0, wall_clock_ms: request.budget.wall_clock_ms, turns: request.budget.tool_calls },
      ttl: request.ttl,
      grants: request.grants,
      parent: null,
      state: "running",
      runtime_substate: "active",
      steer_capability: "none",
      trajectory: id,
    });
    // §2.2.2: each reversible workspace is checkpointed now, before the session's first effect; one that cannot be is refused.
    const reversible: string[] = [];
    const checkpoints: { root: string; checkpoint: string; manifest: unknown; workspace: string; taken_by: "sealed" }[] = [];
    // D-558: in files mode each workspace is listed outside its ignored paths, keeping no byte, by the sealed context.
    const listings: FilesCheckpointNote[] = [];
    const files = new Map<string, FilesRoot>();
    for (const root of request.checkpoint === "files" ? request.reversible_workspaces : []) {
      const resolved = (await this.#resolver.resolve([root])).get(root);
      if (resolved?.ok !== true || resolved.canonical !== root || this.#kept === undefined) return { admitted: false, failures: [`reversible workspace ${root} could not be listed: it is not a folder reached without a link, or this service keeps no change`] };
      const ignore = checkpointIgnore(this.#parameters());
      const listed = await this.#kept.scan(root, { ignore: ignore.patterns, gitignore: ignore.gitignore, known: {}, content: false });
      if (!listed.ok) return { admitted: false, failures: [`reversible workspace ${root} could not be listed, so its changes could not be kept: ${listed.reason}`] };
      listings.push({ type: "files_checkpoint", root, workspace: folders.rootOf(root).host, rules: [...listed.rules], entries: listed.files.length, uncaptured: listed.uncaptured.map((item) => ({ path: item.path, why: item.why })), taken_by: "sealed" });
      files.set(root, filesRoot(listed.rules));
      reversible.push(root);
    }
    for (const root of request.checkpoint === "folder" ? request.reversible_workspaces : []) {
      const resolved = (await this.#resolver.resolve([root])).get(root);
      // D-228: the sealed context takes the checkpoint, then judges that the runner could restore it (D-221: §2.2.2
      // counts the workspace reversible only if restoring the checkpoint is possible); one that holds anything but files
      // and folders, or that the runner could not restore, is refused now, before any effect.
      const taken = resolved?.ok === true && resolved.canonical === root && this.#checkpoints !== undefined ? await this.#checkpoints.workspace.checkpoint(root) : null;
      if (taken !== null && !taken.ok && taken.restorable === false) return { admitted: false, failures: [`reversible workspace ${root} could not be restored by the runner, so it is not reversible (§2.2.2, D-221): ${taken.reason}`] };
      if (taken === null || !taken.ok) return { admitted: false, failures: [`reversible workspace ${root} could not be checkpointed${taken === null ? "" : `: ${taken.reason}`}`] };
      for (const bytes of taken.snapshot.contents.values()) this.#checkpoints?.store.put(bytes);
      // `workspace`: the host folder the checkpoint was taken in, which `juno checkpoint restore --workspace` must match
      // (D-221); `taken_by`: the sealed context took it (D-228).
      checkpoints.push({ root, checkpoint: checkpointId(root, taken.snapshot.manifest), manifest: taken.snapshot.manifest, workspace: folders.rootOf(root).host, taken_by: "sealed" });
      reversible.push(root);
    }
    this.#registries.set(id, built);
    this.#refused.delete(id);
    // §2.7.1 A4, §4.3, §6.4: the shared layer owns the session's rejection limit, budget (every tool call, and wall clock
    // from admission), TTL, parks and journal (D-194).
    const governed = this.#layer.admit(id, hookLimits(request, task.budget), {
      dataClass: { sensitivity: "internal", integrity: "operator" },
      now: () => this.#clock().getTime(), actor: SESSION_ACTOR,
      payload: {
        mode: "hook",
        admitted_at: this.#clock().toISOString(),
        task,
        request,
        // §4.3: tokens and currency are not measured by JUNO; the operator accepted the harness's limits.
        unmetered: ["tokens", "currency"],
        // D-201: the signed grant files this admission read; a restarted service reads them again, under the same rules.
        ...(origin.grantFiles === undefined ? {} : { grant_files: [...origin.grantFiles] }),
      },
    });
    const session: Session = { task, request, governed, reach: request.reach, floor: request.already_heard, pending: new Map(), passes: new Map(), reversible, undo: new Map([...checkpoints.map(({ root, manifest }): [string, readonly string[]] => [root, contentHashes(manifest as readonly ManifestEntry[])]), ...[...files.keys()].map((root): [string, readonly string[]] => [root, []])]), changes: [], files, shells: new Map(), commands: new Map() };
    this.#sessions.set(id, session);
    for (const checkpoint of checkpoints) this.#append(id, "note", { sensitivity: "internal", integrity: "derived" }, SESSION_ACTOR, { type: "checkpoint", ...checkpoint });
    for (const listing of listings) this.#append(id, "note", { sensitivity: "internal", integrity: "derived" }, SESSION_ACTOR, listing);
    // §3.4.1 (D-198): the shared layer records the interval and anchors the admitted session's head before its first
    // call; a session whose head cannot be anchored is never run.
    if (!(await governed.anchor(this.#class(session), { force: true }))) {
      // D-418: why, by THE rule: this anchor failed, or the session was already stopped for good.
      const stop = governed.stopped ?? "anchor_unavailable";
      this.#stopForGood(session, stop);
      return { admitted: false, failures: [stop === "anchor_unavailable" ? "the session's journal head could not be anchored, so the session does not start (§3.4.1, D-198)" : `${stoppedCallText(stop)}; the session does not start`] };
    }
    return { admitted: true, task_id: id };
  }

  /** The session's Task, as admitted and as it stands now. */
  task(sessionId: string): z.infer<typeof Task> | undefined {
    return this.#sessions.get(`session-${sessionId}`)?.task;
  }

  /** The engine runs Claude Code's `conversation` for its session `run`, until it says it ended (D-659). */
  host(run: string, conversation: string, judge: HostedJudge): HostedConversation {
    return this.hosted.host(run, conversation, judge);
  }

  /** Judges one PreToolUse (D-141). Never throws on bad input: anything it cannot judge is denied. */
  async preToolUse(raw: unknown, { guest = null, asker, watched = false }: { readonly guest?: number | null; readonly asker?: AbortSignal | undefined; /** D-757: whoever asks sees a command that runs on to its end, and says so (`commandEnded`). */ readonly watched?: boolean } = {}): Promise<HookDecision> {
    const gone = (): boolean => asker?.aborted === true;
    // §2.7.1 D5 (D-151, D-152): a Bash command string is the call's one instruction value, so it is judged first, from
    // the least of the input that names it, before the rest of the input is read and before the session's state, the
    // budget, unknown or malformed fields, the working directory or a missing result can turn its non-overridable park
    // into anything else. A session whose admission was refused records it too, against its refused request's name map.
    const probe = BashProbe.safeParse(raw);
    if (probe.success) {
      const probeId = `session-${probe.data.session_id}`;
      const command = probe.data.tool_input.command;
      const admitted = this.#sessions.get(probeId);
      const nameMap = admitted === undefined ? this.#refused.get(probeId) : new Map(admitted.request.name_map.map((entry) => [entry.name, entry.program]));
      // D-521: a command of one of the operator's fixed programs is read by the fixed-command reading (its later words may
      // be any plain word); its text is then a target the grant must enumerate.
      const fixedProgram = admitted?.request.fixed_programs.find((entry) => entry.name === commandName(command));
      // D-764: a text his signature names exactly is no longer the model's to choose, whatever is in it.
      const signed = admitted !== undefined && this.#signedCommand(admitted, command);
      const reading = signed ? null : fixedProgram !== undefined ? readFixedCommand(command, fixedProgram.program) : nameMap === undefined ? null : readCommandString(command, nameMap);
      if (reading !== null && !reading.ok) {
        const detail = { tool: "Bash", command, why: reading.reason };
        return admitted === undefined ? this.#parkRefused(probeId, detail) : this.#park(admitted, "integrity_floor", { ...detail, ...this.#shownCall(admitted, "Bash", probe.data.tool_input, probe.data.cwd) }, false);
      }
    }
    const parsed = HookInput.safeParse(raw);
    if (!parsed.success || parsed.data.hook_event_name !== "PreToolUse") return deny("JUNO could not read the hook input, so the call is blocked (§4.3 fail-closed)");
    const input = parsed.data;
    const id = `session-${input.session_id}`;
    // §6.4 (D-445): the locks of every session that has ended since the last call are released first.
    this.#releaseEnded();
    const session = this.#sessions.get(id);
    const built = this.#registries.get(id);
    if (session === undefined || built === undefined) {
      const why = this.#unrestored.get(id);
      return deny(why === undefined ? "this Claude Code session is not admitted to JUNO, so no call is allowed (§4.3)" : `JUNO could not rebuild this session from its journal after a restart, so no call is allowed: ${why} (§4.3 fail-closed, D-201)`);
    }
    if (session.task.state !== "running") return deny(`this session is ${session.task.state}; no call is allowed`);
    if (session.governed.expired()) {
      session.task = Task.parse({ ...session.task, state: "failed", runtime_substate: null });
      this.#append(id, "note", this.#class(session), SESSION_ACTOR, { type: "state", to: "failed", reason: "ttl_expired" });
      this.#releaseAll(id, session, "ttl_expired");
      return deny("the session's time to live has expired (§6.4)");
    }
    if (guest !== null) this.#letChangesGo(session, input, guest);
    // A call whose result never arrived is recorded, and this call is denied, so a missing result is never silent (plan item 8).
    if (session.pending.size > 0) {
      const missing = [...session.pending.entries()].map(([toolUseId, call]) => ({ tool_use_id: toolUseId, call_seq: call.call_seq }));
      session.pending.clear();
      session.passes.clear();
      this.#append(id, "note", this.#class(session), SESSION_ACTOR, { type: "result_missing", calls: missing });
      // §3.3 (D-445): a call whose result is missing may still be running (a parallel subagent's call, one awaiting the
      // user): its locks stay until its result arrives.
      return deny("JUNO did not receive the result of an earlier call; that gap is now recorded. Retry this call");
    }
    // §4.3 in the shared layer: the budget is checked and the call counted there; a `budget_exceeded` park is journalled there.
    const started = await session.governed.beginCall(this.#class(session), SESSION_ACTOR, { tool: input.tool_name });
    // D-418: a session stopped for good by THE rule (`stopFor`) starts no call; the denial is journalled with its reason.
    if (!started.ok && started.reason === "stopped") {
      this.#stopForGood(session, started.stop);
      return deny(stoppedCallText(started.stop));
    }
    if (!started.ok && started.reason === "ttl_expired") {
      session.task = Task.parse({ ...session.task, state: "failed", runtime_substate: null });
      this.#append(id, "note", this.#class(session), SESSION_ACTOR, { type: "state", to: "failed", reason: "ttl_expired" });
      this.#releaseAll(id, session, "ttl_expired");
      return deny("the session's time to live has expired (§6.4)");
    }
    if (!started.ok) return deny(parkText("budget_exceeded", "", true));
    if (!withinTools(session.request.tools, input.tool_name)) return this.#reject(session, "this session's agent does not have this tool", input.tool_name, undefined, input.tool_use_id);
    const served = session.request.server_tools?.find((entry) => entry.tool === input.tool_name);
    if (served === undefined && input.tool_name.startsWith("mcp__")) return this.#mcp(session, input);
    // What is judged must be what the program opens (D-659): hosted or guest, whichever tool of the program's own it is.
    const unclear = served === undefined ? unclearPath(input.tool_input) : null;
    if (unclear !== null) return this.#reject(session, unclear, input.tool_name, undefined, input.tool_use_id);
    const skill = await this.#skillCall(session, input);
    if (skill !== null) return skill;
    if (COMMAND_TOOLS.includes(input.tool_name)) return this.#commandCall(session, input);

    const mapped = served === undefined ? await this.#map(session, input) : await this.#serverCall(session, served, input);
    if (mapped.kind === "reject") return this.#reject(session, mapped.reason, input.tool_name, undefined, input.tool_use_id);
    const held = this.#shownCall(session, input.tool_name, input.tool_input, input.cwd);
    if (mapped.kind === "park") return this.#park(session, mapped.reason, { ...mapped.detail, ...held }, mapped.overridable);

    // Phase 2 Increment 2.5: the operator's plugins are asked first, and the boundary joins their answer to its own. They
    // take their time, so whatever the boundary judges by (the session, its class, where each path leads) is read after it.
    const restriction = await this.#askPlugins(session, input);
    if (this.#ended(session) !== null) return deny("this session ended while JUNO asked your plugins about the call, so it does not run");
    // §4.3 V6-7: a read of a source classified above the provider's clearance parks before it runs. The boundary judges it
    // at step 5, after integrity, scope and effects, so a park that cannot be overridden always wins (D-150). What the call
    // reads comes from the tool table, and its class from the one classification function (D-162).
    const reads = served !== undefined ? served.max_sensitivity : await this.#classify(session, TOOLS[input.tool_name]?.reads(judgedValue(mapped.proposal.arguments, mapped.constants)) ?? [unknown(input.tool_name)]);

    const constants = mapped.constants;
    const base: TaskContext = { task: { ...session.task, sensitivity_floor: session.floor }, constants, synthesis: { sensitivity: session.floor }, reversible: session.reversible, unrestorable: await this.#unrestorable(session), readGate: { reads, clearance: session.request.provider_clearance } };
    const canonical: CanonicalPaths = await this.#resolver.resolve(built.boundary.pathsToResolve(base, mapped.proposal));
    const ignored = this.#ignored(session, canonical);
    // D-700: an asker that has gone will not run the call, whatever JUNO answers: nothing is allowed in its name.
    if (gone()) return this.#withdraw(session, { call_seq: null, tool: input.tool_name, tool_use_id: input.tool_use_id ?? null });
    const verdict: Verdict = built.boundary.authorize({ ...base, canonical, ...(Object.keys(ignored).length === 0 ? {} : { ignored }), ...(restriction === null ? {} : { restriction }) }, mapped.proposal);
    if (verdict.outcome === "proceed") {
      // P3A-R3, B-123: what the boundary would let run is still no AI's to have.
      const closed = served === undefined ? this.#closedFile(session, input.tool_name, canonical) : null;
      if (closed !== null) return this.#reject(session, closed, input.tool_name, undefined, input.tool_use_id);
      session.governed.clearRejections();
      // §3.3, D-289 (D-445): the call's resources are locked from its allow until its result; one another task holds
      // denies it at once, with its reason, journalled. It is not held, and it never runs.
      const { resources } = verdict.authorization;
      // §3.3 (D-445, review round 3 F2): a command Claude Code runs in the background has a result when it has started,
      // never when it has ended, so JUNO could not hold its locks for exactly as long as it runs: one that changes
      // anything is denied, with that reason.
      if (!watched && resources.length > 0 && input.tool_name === "Bash" && input.tool_input["run_in_background"] === true) {
        this.#append(id, "note", this.#class(session), SESSION_ACTOR, { type: "lock_denied", call_seq: verdict.call_seq, tool: input.tool_name, resources, held_by: [], why: "runs_in_background" });
        return deny("JUNO denied this command: it would change files while running in the background, and JUNO cannot see when a background command ends, so it cannot hold its locks for as long as it runs (§3.3, D-445). Run it in the foreground");
      }
      const { holder, locked } = this.#lock(session, verdict.call_seq, resources);
      if (!locked.ok) {
        this.#append(id, "note", this.#class(session), SESSION_ACTOR, { type: "lock_denied", call_seq: verdict.call_seq, tool: input.tool_name, resources, held_by: locked.blockers });
        return deny(lockDeniedText(locked.blockers, { prefix: this.#locks.holder(""), ends: this.#ownLockEnds(locked.blockers) }));
      }
      if (resources.length > 0) {
        const calls = this.#held.get(id) ?? new Map<number, HeldCall>();
        calls.set(verdict.call_seq, { resources, tool_use_id: input.tool_use_id ?? null, holder, ...(guest !== null && KEPT_TOOLS.has(input.tool_name) ? { changer: changerOf(guest, input) } : {}) });
        this.#held.set(id, calls);
        this.#sweepWhileHeld();
        this.#append(id, "note", this.#class(session), SESSION_ACTOR, { type: "locked", call_seq: verdict.call_seq, resources });
      }
      // Increment 1.7 (D-546): a write or an edit in a reversible workspace has every file it may change kept, as it is
      // now, before the call is handed out; one whose files cannot be kept is denied, so no change runs that /undo could
      // not put back.
      if (KEPT_TOOLS.has(input.tool_name)) {
        const found = await this.#keep(session, resources);
        const note = { type: "change", call_seq: verdict.call_seq, tool_use_id: input.tool_use_id ?? null, tool: input.tool_name, files: found.ok ? found.files : [] };
        // A note the undo could not read back would leave the change journalled and never undoable: denied instead.
        const kept = !found.ok || found.files.length === 0 || ChangeNote.safeParse(note).success ? found : { ok: false as const, reason: "the change's files cannot be journalled for undo" };
        if (!kept.ok) {
          this.#append(id, "note", this.#class(session), SESSION_ACTOR, { type: "change_refused", call_seq: verdict.call_seq, tool: input.tool_name, why: kept.reason });
          this.#unlock(session, verdict.call_seq, input.tool_use_id ?? null);
          return deny(`JUNO denied this change: the files it would change could not be kept as they are now, so it could not be undone (D-546): ${kept.reason}`);
        }
        if (gone()) return this.#withdraw(session, { call_seq: verdict.call_seq, tool: input.tool_name, tool_use_id: input.tool_use_id ?? null });
        if (note.files.length > 0) this.#noteChange(session, note);
      }
      // Increment 1.10 (D-558): a shell command in a files-mode session has the folder captured before it runs; what it
      // could not capture is said now, before it runs.
      if (input.tool_name === "Bash" && session.files.size > 0) await this.#captureBefore(session, verdict.call_seq, input.tool_use_id ?? null);
      if (gone()) return this.#withdraw(session, { call_seq: verdict.call_seq, tool: input.tool_name, tool_use_id: input.tool_use_id ?? null });
      session.pending.set(input.tool_use_id ?? `call-${String(verdict.call_seq)}`, { call_seq: verdict.call_seq, reads });
      if (served !== undefined) session.passes.set(input.tool_use_id ?? `call-${String(verdict.call_seq)}`, passOf(served.tool, input.tool_input));
      // D-201: the call now waits for its result. What a restarted service needs to match that result to this call (its
      // id and the class of what it reads) is journalled with the decision, before the decision is handed out.
      if (mapped.updated === undefined) {
        const searches = input.tool_name === "WebSearch" ? session.reach.search : [];
        this.#append(id, "note", this.#class(session), SESSION_ACTOR, { type: "authorized", call_seq: verdict.call_seq, tool_use_id: input.tool_use_id ?? null, ...(searches.length === 0 ? {} : { searches }), reads });
        return { decision: "none", ...(searches.length === 0 ? {} : { searches }) };
      }
      // D-152: what runs is what was judged. The command Claude Code runs is the one rebuilt from the judged program and
      // argv (a patch: the one written again with the judged paths, D-527), recorded against the call before it is
      // handed out.
      const { reaches = [] } = mapped.updated;
      this.#append(id, "note", this.#class(session), SESSION_ACTOR, { type: "updated_input", call_seq: verdict.call_seq, tool_use_id: input.tool_use_id ?? null, ...mapped.updated.recorded, ...(reaches.length === 0 ? {} : { reaches }), reads });
      return { decision: "allow", updatedInput: mapped.updated.input, ...(reaches.length === 0 ? {} : { reaches }) };
    }
    if (verdict.outcome === "reject") return this.#reject(session, verdict.detail.reason === "plugin_deny" ? verdict.detail.says : verdict.detail.reason, input.tool_name, verdict.call_seq);
    if (verdict.detail.reason === "plugin_hold") return this.#hold(session, input, verdict.detail, { call_seq: verdict.call_seq });
    const grantOnly = verdict.detail.reason === "scope_violation" && verdict.detail.untrusted.length > 0;
    return this.#park(session, verdict.detail.reason, { call_seq: verdict.call_seq, tool: input.tool_name, ...held, detail: verdict.detail }, !grantOnly);
  }

  /**
   * D-546: keeps every file among `resources` that lies in one of the session's reversible workspaces, as it is now:
   * its bytes into the checkpoint store, read in the sealed context (D-228). Answers the files kept, or why not.
   */
  async #keep(session: Session, resources: readonly Resource[]): Promise<{ readonly ok: true; readonly files: readonly ChangeFile[] } | { readonly ok: false; readonly reason: string }> {
    const byRoot = new Map<string, string[]>();
    for (const resource of resources) {
      if (resource.kind !== "path") continue;
      const root = session.reversible.find((candidate) => pathWithin(resource.path, candidate) && resource.path !== candidate);
      if (root === undefined) continue;
      // D-558: an ignored path is never kept (its write was judged irreversible).
      const files = session.files.get(root);
      if (files !== undefined && ignoredReason(root, files, resource.path) !== null) continue;
      const paths = byRoot.get(root) ?? [];
      if (!paths.includes(resource.path)) paths.push(resource.path);
      byRoot.set(root, paths);
    }
    if (byRoot.size === 0) return { ok: true, files: [] };
    if (this.#kept === undefined || this.#checkpoints === undefined) return { ok: false, reason: "this service has no checkpoint store" };
    const files: ChangeFile[] = [];
    for (const [root, paths] of byRoot) {
      const answer = await this.#kept.files(root, paths.map((path) => path.slice(root.length + 1)));
      if (!answer.ok) return answer;
      for (const bytes of answer.contents.values()) this.#checkpoints.store.put(bytes);
      for (const file of answer.files) files.push({ root, path: `${root}/${file.path}`, before: file.sha256 });
    }
    return { ok: true, files };
  }

  /**
   * Why no AI has a file a call names, whatever its grant says (P3A-R3, B-123): it is named like a secret, or the call
   * changes what the operator's own programs run. Both are read from the path in the project (the session's workspace).
   * A session the operator cleared for secrets, which no project's grant does, may have the first.
   */
  #closedFile(session: Session, tool: string, canonical: CanonicalPaths): string | null {
    const parameters = this.#parameters();
    const rules = nameRules(parameters);
    for (const answer of canonical.values()) {
      if (!answer.ok) continue;
      const root = session.request.reversible_workspaces.find((each) => answer.canonical === each || answer.canonical.startsWith(`${each}/`)) ?? "/work";
      const path = answer.canonical.slice(root.length + 1);
      if (session.request.provider_clearance !== "secret" && nameVerdict(path, rules) === "secret") return `${path} is named like a file that holds secrets, and JUNO gives no AI such a file`;
      if (KEPT_TOOLS.has(tool) && changesKept(path, parameters)) return `${path} names programs the operator's own tools run, so no AI may change it`;
    }
    return null;
  }

  /** Whether a grant of the session's that is good now names this command's text exactly (D-764): then, and only then, it is judged as a fixed command. */
  #signedCommand(session: Session, command: string): boolean {
    if (this.#neverCommand(session, command) !== null) return false;
    return this.#grants.coverage(session.task, FIXED_COMMAND_CAPABILITY, this.#clock()).covering.some(({ enumerated_targets: targets }) => (targets ?? []).some(({ field, value }) => field === "command" && value === command));
  }

  /**
   * THE rule of a command no signature opens (D-413, D-764), or null: one that starts a program no fixed command may run
   * (D-131), or that names a file JUNO gives no AI (P3A-R3). What a command does beside its words is its box's to hold.
   */
  #neverCommand(session: Session, command: string): string | null {
    const barred = commandStarts(command).find((name) => FIXED_BARRED_PROGRAMS.has(name));
    if (barred !== undefined) return `no AI may run ${barred}`;
    if (session.request.provider_clearance === "secret") return null;
    const file = secretWord(command, nameRules(this.#parameters()));
    return file === null ? null : `${file} is named like a file that holds secrets, and JUNO gives no AI such a file`;
  }

  /** What he is shown, and may allow, of a held command or web address (D-764): its whole text, and where a command would run. */
  #shownCall(session: Session, tool: string, input: Readonly<Record<string, unknown>>, folder: string | undefined): Record<string, unknown> {
    if (tool === "WebFetch" && typeof input["url"] === "string") return { url: input["url"] };
    const command = tool === "Bash" ? input["command"] : undefined;
    if (typeof command !== "string") return {};
    const cwd = folder === undefined ? null : this.#paths.toWork(folder);
    const never = this.#neverCommand(session, command);
    return { command, ...(cwd === null ? {} : { cwd }), ...(never === null ? {} : { never }) };
  }

  /**
   * D-558: the paths among `canonical` that a files-mode workspace's checkpoint leaves out, each with why, for the
   * boundary to judge a write there irreversible.
   */
  #ignored(session: Session, canonical: CanonicalPaths): Record<string, string> {
    const found: Record<string, string> = {};
    if (session.files.size === 0) return found;
    for (const answer of canonical.values()) {
      if (!answer.ok) continue;
      for (const [root, files] of session.files) {
        const why = ignoredReason(root, files, answer.canonical);
        if (why !== null) found[answer.canonical] = why;
      }
    }
    return found;
  }

  /**
   * D-558: before a shell command is handed out, each files-mode workspace is captured: every file not ignored whose
   * fingerprint differs from the one last kept is read into the checkpoint store (its bytes kept before the command can
   * change it). Whatever could not be captured (a file JUNO cannot keep, or a whole folder it could not list) is said in
   * a `shell_uncaptured` note now, before the command runs. What each workspace held is kept for its result.
   */
  async #captureBefore(session: Session, callSeq: number, toolUseId: string | null): Promise<void> {
    const before = new Map<string, Before>();
    const uncaptured: { path: string; why: string }[] = [];
    for (const [root, files] of session.files) {
      const known = Object.fromEntries([...files.known].map(([path, kept]) => [path, kept.fp]));
      const scanned = this.#kept === undefined || this.#checkpoints === undefined ? null : await this.#kept.scan(root, { ignore: files.rules, gitignore: false, known, content: true });
      if (scanned === null || !scanned.ok) {
        uncaptured.push({ path: root, why: `JUNO could not capture this folder, so none of the command's changes in it can be undone: ${scanned === null ? "this service keeps no change" : scanned.reason}` });
        continue;
      }
      for (const bytes of scanned.contents.values()) this.#checkpoints?.store.put(bytes);
      const kept = new Map<string, { fp: string; sha256: string }>();
      for (const file of scanned.files) {
        const sha256 = file.sha256 ?? files.known.get(file.path)?.sha256;
        if (sha256 !== undefined) kept.set(file.path, { fp: file.fp, sha256 });
      }
      files.known.clear();
      for (const [path, entry] of kept) files.known.set(path, entry);
      for (const item of scanned.uncaptured) uncaptured.push({ path: `${root}/${item.path}`, why: item.why });
      before.set(root, { files: kept, uncaptured: new Set(scanned.uncaptured.map((item) => item.path)) });
    }
    if (uncaptured.length > 0) this.#append(session.task.id, "note", this.#class(session), SESSION_ACTOR, { type: "shell_uncaptured", call_seq: callSeq, tool_use_id: toolUseId, files: uncaptured });
    session.shells.set(toolUseId ?? `call-${String(callSeq)}`, { call_seq: callSeq, tool_use_id: toolUseId, before });
  }

  /**
   * D-558: after a shell command's result, each workspace captured before it is listed again, the files that moved are read, and THE
   * change (`shellChange`, `trueChange`) is journalled as the command's `change`, undoable file by file like an edit's.
   */
  async #captureAfter(session: Session, shell: { readonly call_seq: number; readonly tool_use_id: string | null; readonly before: ReadonlyMap<string, Before> }, others: ReadonlySet<string> = new Set()): Promise<void> {
    const changed: ChangeFile[] = [];
    const failed: { path: string; why: string }[] = [];
    for (const [root, before] of shell.before) {
      const files = session.files.get(root);
      const listed = files === undefined || this.#kept === undefined ? null : await this.#kept.scan(root, { ignore: files.rules, gitignore: false, known: {}, content: false });
      if (listed === null || !listed.ok) {
        failed.push({ path: root, why: `JUNO could not list this folder after the command, so its changes there are not undoable: ${listed === null ? "this service keeps no change" : listed.reason}` });
        continue;
      }
      const moved = shellChange(root, before, listed.files);
      const there = new Set(listed.files.map(({ path }) => path));
      const read = await this.#kept?.files(root, moved.map(({ path }) => path.slice(root.length + 1)).filter((path) => before.files.has(path) && there.has(path)));
      const change = trueChange(root, moved, read?.ok === true ? read.files : []).filter((file) => !others.has(file.path));
      // A file the command changed is kept again at the next capture: its fingerprint is no longer the one kept.
      for (const file of change) files?.known.delete(file.path.slice(root.length + 1));
      changed.push(...change);
    }
    if (failed.length > 0) this.#append(session.task.id, "note", this.#class(session), SESSION_ACTOR, { type: "shell_uncaptured", call_seq: shell.call_seq, tool_use_id: shell.tool_use_id, files: failed });
    const note = { type: "change", call_seq: shell.call_seq, tool_use_id: shell.tool_use_id, tool: "Bash", files: changed };
    if (changed.length > 0 && ChangeNote.safeParse(note).success) this.#noteChange(session, note);
  }

  /** Journals a change or an undo, and follows it with THE fold (D-546, D-547). */
  #noteChange(session: Session, payload: Record<string, unknown>): void {
    this.#append(session.task.id, "note", this.#class(session), SESSION_ACTOR, payload);
    foldChange(session.changes, payload);
  }

  /**
   * D-793: the runs of conversations he deleted are forgotten, and the file contents kept for them go from the store:
   * what `gone` (the content their records named) and nothing else needs. `idle`: nothing is at work, so whatever no
   * record names goes too, such as copies taken before a command and never changed by it.
   */
  forget(runs: readonly string[], gone: ReadonlySet<string>, idle: boolean): void {
    for (const run of runs) {
      const id = `session-${run}`;
      this.#sessions.delete(id);
      this.#registries.delete(id);
      // Whatever its calls still hold is given back; its record takes no note of it now.
      this.#releaseAll(id, undefined, "deleted");
      this.#refused.delete(id);
      this.#unrestored.delete(id);
      this.#unconfirmed.delete(id);
    }
    this.sweepKept(idle ? null : gone);
  }

  /** D-793: removes kept content no record that stands, and no run under way, names (of `only`, when given). */
  sweepKept(only: ReadonlySet<string> | null = null): void {
    const store = this.#checkpoints?.store;
    if (store === undefined || !this.#layer.hasErased) return;
    const keep = new Set(this.#layer.namedContent());
    for (const session of this.#sessions.values()) {
      for (const files of session.files.values()) for (const { sha256 } of files.known.values()) keep.add(sha256);
      for (const shell of session.shells.values()) for (const before of shell.before.values()) for (const { sha256 } of before.files.values()) keep.add(sha256);
    }
    store.sweep(keep, only);
  }

  /**
   * Increment 1.7 (D-547): the changes the runs `runs` (their session ids, oldest first) made, in order, each file marked
   * when it has been undone. A run this service never admitted has none.
   */
  changes(runs: readonly string[]): readonly KeptChange[] {
    return runs.flatMap((run) => (this.#sessions.get(`session-${run}`)?.changes ?? []).map((change) => ({ session: run, call_seq: change.call_seq, tool: change.tool, files: change.files.map((file) => ({ path: file.path, undone: file.undone })) })));
  }

  /**
   * Increment 1.7 (D-547): the operator undoes changes of the runs `runs` (oldest first), as THE plan (`undoPlan`) reads
   * `ask`. Refused, changing nothing, while any of those runs has a call whose result has not arrived (a change may be
   * running), when a file's kept content is gone from the store, or when another task holds a lock on a file. The files
   * are put back in the sealed context (D-228), each one's content as it stood kept in the store first, so an undo loses
   * nothing. Every undo, whatever its outcome, is journalled (`change_undo`) in each run it undid, or in the newest run.
   */
  async undo(runs: readonly string[], ask: UndoAsk, by: string): Promise<UndoAnswer> {
    const held = runs.flatMap((run) => {
      const session = this.#sessions.get(`session-${run}`);
      return session === undefined ? [] : [{ run, session }];
    });
    const newest = held.at(-1);
    const asked = { count: ask.count, file: ask.file, ...(ask.anyway === undefined ? {} : { anyway: ask.anyway }) };
    const settle = (outcome: UndoNote["outcome"], reason: string | null, parts: readonly { session: string; call_seq: number; path: string }[], restored: UndoNote["restored"], since: readonly SinceView[] = [], kept: NonNullable<UndoNote["kept"]> = []): UndoAnswer => {
      const journalIn = parts.length === 0 ? (newest === undefined ? [] : [newest]) : held.filter(({ run }) => parts.some((part) => part.session === run));
      for (const { session } of journalIn) {
        const own = parts.filter((part) => `session-${part.session}` === session.task.id).map(({ call_seq, path }) => ({ call_seq, path }));
        this.#noteChange(session, { type: "change_undo", by, asked, outcome, reason, parts: own, restored, ...(kept.length === 0 ? {} : { kept }) });
      }
      return { outcome, reason, parts, restored, ...(since.length === 0 ? {} : { since }) };
    };
    if (newest === undefined) return { outcome: "refused", reason: "this session has made no change JUNO kept", parts: [], restored: [] };
    if (this.#kept === undefined || this.#checkpoints === undefined) return settle("refused", "this service has no checkpoint store, so it kept no change", [], []);
    const busy = held.find(({ session }) => session.pending.size > 0 || [...session.commands.values()].some(({ running }) => running));
    if (busy !== undefined) return settle("refused", "a call of this session has not reported its result yet, so a change may still be running; undo once the turn has ended", [], []);
    const plan = undoPlan(held.map(({ run, session }) => ({ session: run, changes: session.changes })), asked);
    if (!plan.ok) return settle("refused", plan.reason, [], []);
    const store = this.#checkpoints.store;
    const gone = plan.files.filter((file) => file.to !== null && !store.has(file.to));
    if (gone.length > 0) return settle("refused", `the kept content of ${gone.map((file) => file.path).join(", ")} is gone from the checkpoint store`, [], []);
    // §3.3 (D-445): the files are locked while they are put back; one another task holds refuses the undo, never waits.
    const holder = this.#locks.holder(`${newest.session.task.id}#undo`);
    const locked = lockForCall(this.#locks, holder, plan.files.map((file) => ({ kind: "path", path: file.path })));
    if (!locked.ok) return settle("refused", lockDeniedText(locked.blockers), [], []);
    const restored: UndoNote["restored"][number][] = [];
    const done: { session: string; call_seq: number; path: string }[] = [];
    try {
      // D-685: a file somebody else changed since is never overwritten unasked. What JUNO left there is the record's; the
      // program that puts the files back compares it once more, in the step that changes them.
      const standing = await this.#standing(plan.files);
      if (typeof standing !== "string" && "inTheWay" in standing) return settle("refused", standing.inTheWay, [], []);
      if (typeof standing === "string") return settle("refused", `JUNO could not read the files as they are now, so it can keep nothing of what they hold, and changed nothing: ${standing}`, [], []);
      const since = ask.anyway === true ? [] : this.#since(plan.files, standing);
      if (since.length > 0) return settle("refused", sinceText(since), [], [], since);
      // B-594: what every file holds is on the disk, in JUNO's store, before the first one is changed; and the program that
      // changes them takes exactly those bytes away and no others.
      try {
        for (const bytes of standing.contents.values()) store.put(bytes, { flushed: true });
      } catch (error: unknown) {
        return settle("refused", `JUNO could not keep what the files hold now, so it changed nothing: ${operatorText(error instanceof Error ? error.message : String(error))}`, [], []);
      }
      const roots = [...new Set(plan.files.map((file) => file.root))];
      for (const root of roots) {
        const files = plan.files.filter((file) => file.root === root);
        const answer = await this.#kept.put(root, files.map((file) => ({ path: file.path.slice(root.length + 1), sha256: file.to, now: standing.held.get(file.path) ?? null })), (hash) => store.get(hash));
        const putBack = new Set<string>();
        for (const entry of answer.put ?? []) {
          const file = files.find((candidate) => candidate.path === `${root}/${entry.path}`);
          if (file === undefined) continue;
          putBack.add(file.path);
          restored.push({ path: file.path, to: file.to, replaced: entry.replaced });
        }
        done.push(...plan.parts.filter((part) => part.root === root && putBack.has(part.path)).map(({ session, call_seq, path }) => ({ session, call_seq, path })));
        if (!answer.ok) {
          const part = answer.changed || done.length > 0;
          const reason = answer.held === undefined ? answer.reason : await this.#inTheWay(root, answer.held, part);
          // What a file moved out of the way and not put back held is in the store: the journal has its name there, and he is told that it is safe (D-767).
          const kept = answer.changed ? files.flatMap((file) => { const held = putBack.has(file.path) ? null : (standing.held.get(file.path) ?? null); return held === null ? [] : [{ path: file.path, held }]; }) : [];
          return settle(part ? "failed" : "refused", kept.length === 0 ? reason : `${reason}. JUNO keeps what ${kept.map(({ path }) => operatorPath(path)).join(", ")} held before`, done, restored, [], kept);
        }
      }
      return settle("undone", null, done, restored);
    } finally {
      unlockCall(this.#locks, holder);
    }
  }

  /**
   * D-700: JUNO allowed the call `raw` names, and whoever asked had stopped waiting before it had the answer: it never
   * ran. Its locks go, no result of it is waited for, and the journal says so. A call JUNO did not allow, or whose
   * result has come, is left as it is.
   */
  withdraw(raw: unknown): void {
    const parsed = HookInput.safeParse(raw);
    if (!parsed.success || parsed.data.tool_use_id === undefined) return;
    const { session_id, tool_name, tool_use_id } = parsed.data;
    const session = this.#sessions.get(`session-${session_id}`);
    const call = session?.pending.get(tool_use_id);
    if (session === undefined || call === undefined) return;
    this.#withdraw(session, { call_seq: call.call_seq, tool: tool_name, tool_use_id });
  }

  #withdraw(session: Session, call: { readonly call_seq: number | null; readonly tool: string; readonly tool_use_id: string | null }): HookDecision {
    const key = call.tool_use_id ?? `call-${String(call.call_seq)}`;
    session.pending.delete(key);
    session.passes.delete(key);
    session.shells.delete(key);
    this.#append(session.task.id, "note", this.#class(session), SESSION_ACTOR, { type: "asker_gone", ...call });
    if (call.call_seq !== null) this.#unlock(session, call.call_seq, call.tool_use_id);
    return deny(ASKER_GONE);
  }

  /** Why the files `held` (below `root`) could not be put back, with the programs that have them open where the system names them (D-767). `part`: others were put back before. */
  async #inTheWay(root: string, held: readonly string[], part: boolean): Promise<string> {
    const names = (await this.#kept?.whoHolds(root, held)) ?? [];
    const files = held.map((path) => operatorPath(path)).join(", ");
    const why = names.length === 0 ? `${files} is open in another program, or you may not change it` : `${files} is open in ${operatorText(names.join(", "))}`;
    return `${why}. ${part ? "" : "JUNO changed no file. "}Close it there, then undo again`;
  }

  /** An undo's files as they stand: each one's hash (null: not there) and every content; or why one cannot be read. */
  async #standing(files: readonly PlannedFile[]): Promise<Standing | { readonly inTheWay: string } | string> {
    const held = new Map<string, string | null>();
    const contents = new Map<string, Buffer>();
    for (const root of new Set(files.map((file) => file.root))) {
      const read = await this.#kept?.files(root, files.filter((file) => file.root === root).map((file) => file.path.slice(root.length + 1)));
      if (read?.ok === false && read.held !== undefined) return { inTheWay: await this.#inTheWay(root, read.held, false) };
      if (read === undefined || !read.ok) return read?.reason ?? "this service keeps no change";
      for (const file of read.files) held.set(`${root}/${file.path}`, file.sha256);
      for (const [hash, bytes] of read.contents) contents.set(hash, bytes);
    }
    return { held, contents };
  }

  /**
   * D-685: which of an undo's files somebody else changed after JUNO did, or between two of its changes, with the lines
   * that differ. Empty: each holds what JUNO's own record says.
   */
  #since(files: readonly PlannedFile[], standing: Standing): readonly SinceView[] {
    const store = this.#checkpoints?.store;
    return files.flatMap((file): SinceView[] => {
      const held = standing.held.get(file.path) ?? null;
      if (file.now !== undefined && held === file.now && !file.between) return [];
      const bytes = (hash: string | null): Buffer | null => (hash === null ? Buffer.alloc(0) : (standing.contents.get(hash) ?? (store?.has(hash) === true ? store.get(hash) : null)));
      const [left, now] = [file.now === undefined ? null : bytes(file.now), bytes(held)];
      return [{ path: file.path, known: file.now !== undefined, removed: held === null, lines: left === null || now === null || held === file.now ? null : changedLines(left, now) }];
    });
  }

  /** D-685: what a change left in its files, kept and journalled once its call has answered, before an undo can start. */
  async #keepAfter(session: Session, callSeq: number): Promise<void> {
    const change = session.changes.find((candidate) => candidate.call_seq === callSeq);
    if (change === undefined || this.#kept === undefined) return;
    const left: { path: string; after: string | null }[] = [];
    for (const root of new Set(change.files.map((file) => file.root))) {
      const read = await this.#kept.files(root, change.files.filter((file) => file.root === root).map((file) => file.path.slice(root.length + 1)));
      // Not known, so an undo asks first: said there.
      if (!read.ok) continue;
      try {
        for (const bytes of read.contents.values()) this.#checkpoints?.store.put(bytes);
      } catch {
        // Not kept (a full disk, say), so not known either: the call's result is still journalled and its files let go.
        continue;
      }
      for (const file of read.files) left.push({ path: `${root}/${file.path}`, after: file.sha256 });
    }
    if (left.length > 0) this.#noteChange(session, { type: "change_after", call_seq: callSeq, files: left });
  }

  /** Journals a PostToolUse or PostToolUseFailure result against the call JUNO authorized (plan item 8). */
  async postToolUse(raw: unknown, { runs = null, ended = false }: { /** D-757: the command runs on, under this id; `commandEnded` says when it is over. */ readonly runs?: string | null; /** D-757: whoever ran the command has seen its end, whatever its words are. */ readonly ended?: boolean } = {}): Promise<{ readonly recorded: boolean }> {
    const parsed = HookInput.safeParse(raw);
    if (!parsed.success || parsed.data.hook_event_name === "PreToolUse") return { recorded: false };
    const input = parsed.data;
    const id = `session-${input.session_id}`;
    const session = this.#sessions.get(id);
    if (session === undefined) return { recorded: false };
    const key = input.tool_use_id ?? "";
    // D-558: a shell command's change is listed before its call stops counting as running, so no undo slips between.
    const shell = session.shells.get(key);
    const started = session.pending.get(key);
    const goesOn = runs !== null && input.tool_name === "Bash" && started?.call_seq != null;
    if (goesOn) session.commands.set(runs, { call_seq: started.call_seq ?? 0, tool_use_id: input.tool_use_id ?? null, reads: started.reads, since: session.changes.length, running: true });
    if (shell !== undefined && !goesOn) {
      session.shells.delete(key);
      await this.#captureAfter(session, shell);
    }
    const answered = session.pending.get(key);
    if (answered?.call_seq != null) await this.#keepAfter(session, answered.call_seq);
    const call = session.pending.get(key);
    session.pending.delete(key);
    session.passes.delete(key);
    // §4.3: a tool result is untrusted content; it raises the session's floor by what it read (§1.2).
    // A result with no call JUNO authorized is classified as that tool's result: the highest declared class unless a
    // declared `tool_result` source names that tool, which admission allows only for a tool outside the table (§1.5;
    // D-150, D-162, D-164).
    const reads = call?.reads ?? (await this.#classify(session, [{ kind: "tool_result", tool: input.tool_name }]));
    session.floor = maxSensitivity(session.floor, reads);
    const dataClass: DataClass = { sensitivity: reads, integrity: "untrusted" };
    this.#append(id, "capability_result", dataClass, HARNESS_ACTOR, {
      call_seq: call?.call_seq ?? null,
      tool_use_id: input.tool_use_id ?? null,
      tool: input.tool_name,
      outcome: input.hook_event_name === "PostToolUse" ? "succeeded" : "failed",
      // A result with no call JUNO authorized is recorded as such: the harness acted without a decision from JUNO.
      ...(call === undefined ? { without_authorized_call: true } : {}),
      // A call the hook passed to JUNO's gateway, which judged it there (D-190).
      ...(call?.gateway === true ? { judged_by: "gateway" } : {}),
      response: input.hook_event_name === "PostToolUse" ? (input.tool_response ?? null) : (input.error ?? null),
    });
    const failed = input.hook_event_name !== "PostToolUse";
    this.#result({ session: input.session_id, tool: input.tool_name, failed, result: (failed ? input.error : input.tool_response) ?? null, sensitivity: session.floor });
    // §3.3 (D-445): the call's result has arrived, so its effect has ended: its locks are released. A result recorded
    // missing before is matched by its tool_use_id. U1 (review round 4, restrictive): a shell command's result that
    // mentions the background anywhere may be one moved to the background while it ran, whose end JUNO cannot see; its
    // locks are kept until its session ends.
    if (goesOn) return { recorded: true };
    if (ended || !(input.tool_name === "Bash" && mentionsBackground(input.tool_response ?? input.error ?? null))) this.#unlock(session, call?.call_seq ?? null, input.tool_use_id ?? null);
    else {
      // Its result has arrived: only its session's end releases it now, and a denial it causes says so (review rounds 5
      // and 6: found as every release finds it, a late result included).
      const kept = this.#heldCall(id, call?.call_seq ?? null, input.tool_use_id ?? null);
      if (kept !== undefined) kept[1].after_result = true;
    }
    return { recorded: true };
  }

  /**
   * D-757: nothing of the command `command` of this session is alive any more: what it changed is journalled, so it can be
   * undone, and it lets go of what it held. A file another call of the session changed meanwhile is that call's.
   */
  async commandEnded(sessionId: string, command: string): Promise<void> {
    const session = this.#sessions.get(`session-${sessionId}`);
    const ran = session?.commands.get(command);
    if (session === undefined || ran?.running !== true) return;
    try {
      const key = ran.tool_use_id ?? `call-${String(ran.call_seq)}`;
      const shell = session.shells.get(key);
      session.shells.delete(key);
      if (shell !== undefined && !this.#closed && this.#layer.writable) {
        await this.#captureAfter(session, shell, new Set(session.changes.slice(ran.since).flatMap((change) => change.files.map((file) => file.path))));
        await this.#keepAfter(session, ran.call_seq);
      }
    } finally {
      ran.running = false;
      this.#unlock(session, ran.call_seq, ran.tool_use_id);
    }
  }

  /**
   * §3.3: one call's locks. Where only a running command of the same session is in the way (D-757), the call rides on that
   * command's lock: the session's own work goes on beside its own command, and to every other session the project stays
   * locked until both have ended.
   */
  #lock(session: Session, callSeq: number, resources: readonly Resource[]): { readonly holder: string; readonly locked: ReturnType<typeof lockForCall> } {
    const own = this.#callHolder(session.task.id, callSeq);
    const locked = lockForCall(this.#locks, own, resources);
    if (locked.ok || locked.blockers.length !== 1) return { holder: own, locked };
    const running = new Set([...session.commands.values()].flatMap((command) => (command.running ? [command.call_seq] : [])));
    const under = [...(this.#held.get(session.task.id) ?? [])].find(([seq, held]) => running.has(seq) && held.holder === locked.blockers[0])?.[1].holder;
    return under === undefined ? { holder: own, locked } : { holder: under, locked: lockForCall(this.#locks, under, resources) };
  }

  /** D-757: a look at a command of the session's own that runs on, or its end: nothing else is read or changed by it. */
  #commandCall(session: Session, input: HookInput): HookDecision {
    const refuse = (reason: string): HookDecision => this.#reject(session, reason, input.tool_name, undefined, input.tool_use_id);
    const { bash_id: id, ...rest } = input.tool_input;
    if (typeof id !== "string" || Object.keys(rest).length > 0) return refuse(`malformed_call: ${input.tool_name} takes bash_id alone`);
    const command = session.commands.get(id);
    if (command === undefined) return refuse("this session has no such command");
    session.governed.clearRejections();
    const seq = this.#append(session.task.id, "note", this.#class(session), SESSION_ACTOR, { type: "command_look", call_seq: null, tool: input.tool_name, tool_use_id: input.tool_use_id ?? null, command: command.call_seq, reads: command.reads });
    session.pending.set(input.tool_use_id ?? `command-${String(seq)}`, { call_seq: null, reads: command.reads });
    return { decision: "none" };
  }

  /**
   * §3.3 (D-445, review round 3): at a start, each call the journal shows locked and not released (allowed before the
   * service stopped, its end never seen) takes its locks again under its own holder, so Claude Code's call does not run
   * on unlocked because JUNO restarted. One another process took meanwhile is journalled (`locks_not_retaken`): the
   * call's end is still awaited, and the other holder now has the resources.
   */
  #retakeLocks(record: RecoveredRecord): void {
    const session = this.#sessions.get(record.id);
    // §6.4: an ended session holds no lock; its calls' locks were released with its end (or are now).
    if (session === undefined || this.#ended(session) !== null) return;
    const open = new Map<number, { resources: Resource[]; tool_use_id: string | null }>();
    const toolUse = new Map<number, string | null>();
    // The results the record holds, by call_seq and by tool_use_id (a late one names no call_seq): a lock still open
    // after its call's result is one kept after it (U1), which only the session's end releases (review round 6).
    const resultSeqs = new Set<number>();
    const resultIds = new Set<string>();
    for (const { entry, payload } of record.entries) {
      if (entry.kind === "capability_result" && typeof payload === "object" && payload !== null) {
        const result = payload as Record<string, unknown>;
        if (typeof result["call_seq"] === "number") resultSeqs.add(result["call_seq"]);
        if (typeof result["tool_use_id"] === "string") resultIds.add(result["tool_use_id"]);
      }
      if (entry.kind !== "note" || typeof payload !== "object" || payload === null) continue;
      const body = payload as Record<string, unknown>;
      const seq = typeof body["call_seq"] === "number" ? body["call_seq"] : null;
      if (seq === null) continue;
      if (body["type"] === "authorized" || body["type"] === "updated_input") toolUse.set(seq, typeof body["tool_use_id"] === "string" ? body["tool_use_id"] : null);
      else if (body["type"] === "locked" && Array.isArray(body["resources"])) open.set(seq, { resources: body["resources"] as Resource[], tool_use_id: null });
      else if (body["type"] === "locks_released") open.delete(seq);
    }
    for (const [seq, call] of open) {
      const locked = lockForCall(this.#locks, this.#callHolder(record.id, seq), call.resources);
      if (!locked.ok) {
        this.#noteUnlessBroken(session, { type: "locks_not_retaken", call_seq: seq, resources: call.resources, held_by: locked.blockers });
        continue;
      }
      const calls = this.#held.get(record.id) ?? new Map<number, HeldCall>();
      const toolUseId = toolUse.get(seq) ?? null;
      const resulted = resultSeqs.has(seq) || (toolUseId !== null && resultIds.has(toolUseId));
      calls.set(seq, { resources: call.resources, tool_use_id: toolUseId, holder: this.#callHolder(record.id, seq), ...(resulted ? { after_result: true as const } : {}) });
      this.#held.set(record.id, calls);
      this.#sweepWhileHeld();
    }
  }

  /** D-445 (review round 6, D-413): THE way a call's held locks are found: by its call_seq, else by its tool_use_id. */
  #heldCall(sessionId: string, callSeq: number | null, toolUseId: string | null): [number, HeldCall] | undefined {
    const calls = this.#held.get(sessionId);
    if (calls === undefined) return undefined;
    return [...calls.entries()].find(([seq, held]) => (callSeq !== null ? seq === callSeq : toolUseId !== null && held.tool_use_id === toolUseId));
  }

  /**
   * D-445 (review round 5): what releases the locks of this service's own earlier calls that a denial names, in true
   * words: a call of a stopped session is released once nothing of it runs (D-669); one whose result has not arrived, by
   * its result or its session's end; one kept after its result (U1) only by its session's end.
   */
  #ownLockEnds(blockers: readonly string[]): string {
    const prefix = this.#locks.holder("");
    if (blockers.some((blocker) => this.#stopping.has(blocker.slice(prefix.length).split("#")[0] ?? ""))) return "nothing that call started is running any more: its session is over";
    const afterResult = blockers.some((blocker) => {
      const [session, seq] = blocker.slice(prefix.length).split("#");
      return session !== undefined && seq !== undefined && this.#held.get(session)?.get(Number(seq))?.after_result === true;
    });
    return afterResult
      ? "its session ends (its time to live or a stop, §6.4): its result said it may still be running in the background"
      : "its result arrives, or its session ends (its time to live or a stop, §6.4)";
  }

  /** §3.3 (D-445): the holder of one call's locks: each call its own, so releasing one never drops another's. */
  #callHolder(sessionId: string, callSeq: number): string {
    return this.#locks.holder(`${sessionId}#${String(callSeq)}`);
  }

  /**
   * §6.4, §3.3 (D-445): a session that has ended (its TTL, a stop for good, any end) holds no lock: every lock its calls
   * still hold is released, each release journalled with why. Run at the end JUNO records, and at every hook call for
   * any session whose end came since (a TTL passes with no call to notice it).
   */
  #releaseEnded(): void {
    for (const id of [...this.#held.keys()]) {
      const session = this.#sessions.get(id);
      const ended = session === undefined ? "unknown" : this.#ended(session);
      if (ended !== null) this.#releaseAll(id, session, ended);
    }
    this.#sweepWhileHeld();
  }

  /**
   * D-669: a hosted session is being stopped. From now on no result releases a lock of its calls: the program that runs
   * them reports a stopped command as ended while what it started may still live. `callsGone` releases them.
   */
  stopping(sessionId: string): void {
    this.#stopping.add(`session-${sessionId}`);
  }

  /**
   * D-669: a hosted session is over and nothing its calls started is alive (the engine has the launcher's word for it), so
   * they can change nothing any more: every lock they still hold is released, each release journalled. A service that is
   * closing, or whose journal takes no more entries, does nothing; its locks end with its process (D-445).
   */
  callsGone(sessionId: string): void {
    const id = `session-${sessionId}`;
    if (this.#closed || !this.#layer.writable) return;
    this.#stopping.delete(id);
    this.#releaseAll(id, this.#sessions.get(id), "calls_gone");
  }

  /**
   * §6.4, §3.3 (D-445, review round 4 F2): how a session has ended, or null while it runs: its TTL passed, it was stopped
   * for good (by THE rule, from wherever the stop came: its own call, a phone decline, a journal-wide stop), or its state
   * left running.
   */
  #ended(session: Session): string | null {
    if (session.governed.expired()) return "ttl_expired";
    const stopped = session.governed.stopped;
    if (stopped !== null) return stopped;
    return session.task.state === "running" ? null : session.task.state;
  }

  /**
   * D-445: this service is stopping: its lock sweep stops. The locks its calls hold stay in the shared table until this
   * process has ended, which the table's liveness judgement sees (a lock never outlives its holder's process).
   */
  close(): void {
    if (this.#sweep !== null) clearInterval(this.#sweep);
    this.#sweep = null;
    this.#closed = true;
  }

  /** The sweep timer runs exactly while some call holds a lock; it never keeps the process alive. */
  #sweepWhileHeld(): void {
    // Only for the shared table: within this process every contending call is a hook call, which sweeps first; the timer
    // serves the other processes (the runner, the gateway) that wait on these locks.
    if (this.#held.size > 0 && this.#sweep === null && !this.#closed && this.#layer.writable && this.#locks instanceof LockStore) {
      this.#sweep = setInterval(() => {
        // The service closed its journal: nothing more is written; the locks end with this process (D-445).
        if (!this.#layer.writable) {
          if (this.#sweep !== null) clearInterval(this.#sweep);
          this.#sweep = null;
          return;
        }
        this.#releaseEnded();
      }, this.#lockSweepMs);
      this.#sweep.unref();
    } else if (this.#held.size === 0 && this.#sweep !== null) {
      clearInterval(this.#sweep);
      this.#sweep = null;
    }
  }

  #releaseAll(id: string, session: Session | undefined, why: string): void {
    const calls = this.#held.get(id);
    this.#held.delete(id);
    this.#sweepWhileHeld();
    for (const [seq, held] of calls ?? []) {
      try {
        if (session !== undefined) this.#noteUnlessBroken(session, { type: "locks_released", call_seq: seq, resources: held.resources, session_ended: why });
      } finally {
        unlockCall(this.#locks, held.holder);
      }
    }
  }


  /**
   * D-692: a guest's question about another call ends the changes of files the same agent of the same Claude Code was
   * allowed before it: Claude Code makes one agent's changes one at a time, and says nothing of
   * one it found invalid or its user refused. A question that names no call ends none.
   */
  #letChangesGo(session: Session, input: HookInput, guest: number): void {
    if (input.tool_use_id === undefined) return;
    for (const [seq, { changer, tool_use_id: made }] of [...(this.#held.get(session.task.id) ?? [])]) if (changer === changerOf(guest, input) && made !== input.tool_use_id) this.#unlock(session, seq, made);
  }

  /**
   * §3.3 (D-445): at a call's result, releases its locks, journalling the release: the call named by `callSeq`, else the
   * one allowed under `toolUseId`. A record that no longer verifies takes no note; the locks are released all the same.
   */
  #unlock(session: Session, callSeq: number | null, toolUseId: string | null): void {
    const id = session.task.id;
    const calls = this.#held.get(id);
    if (calls === undefined || this.#stopping.has(id)) return;
    const found = this.#heldCall(id, callSeq, toolUseId);
    if (found === undefined) return;
    const [seq, held] = found;
    calls.delete(seq);
    if (calls.size === 0) this.#held.delete(id);
    this.#sweepWhileHeld();
    try {
      this.#noteUnlessBroken(session, { type: "locks_released", call_seq: seq, resources: held.resources });
    } finally {
      // The last of those under one lock lets go of it (D-757).
      if (![...calls.values()].some(({ holder }) => holder === held.holder)) unlockCall(this.#locks, held.holder);
    }
  }

  #registryFor(request: z.output<typeof SessionRequest>): { registry: CapabilityRegistry; boundary: EnforcementBoundary } {
    const registry = new CapabilityRegistry();
    for (const file of readdirSync(DEFINITIONS_DIR).filter((name) => name.endsWith(".json")).sort()) {
      const result = registry.register(loadRegistryEntry(DEFINITIONS_DIR + file), [harnessAdapter]);
      if (!result.registered) throw new Error(`${file} did not register: ${JSON.stringify(result.refusals)}`);
    }
    // §2.3.2 V6-10: each member's effect is declared per program; registration review refuses a member declared lower than
    // what its program can do, or a program whose effect is not on the operator's list (D-146).
    const known = ProgramsFile.parse(JSON.parse(readFileSync(fileURLToPath(new URL("../definitions/programs.json", import.meta.url)), "utf8"))).programs;
    const shellRun = JSON.parse(readFileSync(fileURLToPath(new URL("../../registry/definitions/shell.run.json", import.meta.url)), "utf8")) as { program_surfaces: { program: string }[] };
    const byEffect = new Map<SideEffect, Set<string>>();
    // One entry is for the program that prints a file, which each system's driver names (3A.5).
    const listed = (program: string) => known.find((candidate) => candidate.program === program) ?? (program === platform().programs.print ? known.find((candidate) => candidate.prints) : undefined);
    for (const entry of request.name_map) {
      const program = listed(entry.program);
      if (program === undefined) throw new Error(`registration review: ${entry.program} is not on the operator's list of programs and their effects (D-146)`);
      if (EFFECT_RANK[entry.side_effect] < EFFECT_RANK[program.minimum_effect]) {
        throw new Error(`registration review: ${entry.name} is declared ${entry.side_effect}, lower than what ${entry.program} can do (${program.minimum_effect}) (§2.3.2 V6-10)`);
      }
      byEffect.set(entry.side_effect, (byEffect.get(entry.side_effect) ?? new Set()).add(entry.program));
    }
    for (const [effect, members] of byEffect) {
      const programs = [...members].sort();
      const surfaces = programs.map((program) => {
        const its = listed(program);
        const surface = its?.surface === "shell.run" ? shellRun.program_surfaces.find((each) => each.program === its.program) : its?.surface;
        return surface === undefined ? undefined : { ...surface, program };
      });
      // §2.3.2: in hook mode only, a program enum that passes the interpreter test for every member takes floor `untrusted`.
      // One capability per declared effect, so a call takes the effect of the member it runs (V6-10).
      const entry = RegistryEntry.parse({
        capability: {
          id: `cc.bash.${effect}`,
          interface: {
            program: { type: { kind: "enum", values: programs } },
            argv: { type: { kind: "list", items: { kind: "string" } }, role: "data", data_effect: "target" },
            cwd: { type: { kind: "path" }, role: "data", data_effect: "target" },
          },
          providers: [HARNESS_ADAPTER],
          side_effect: effect,
          isolation_tier: 1,
          max_input_sensitivity: "internal",
          min_argument_integrity: "untrusted",
          output_class: { sensitivity: "input", integrity: "untrusted" },
          cost_model: { expected_cost: 0, expected_latency_ms: 1000, cost_of_failure: 0 },
        },
        program_field: "program",
        argv_field: "argv",
        cwd_field: "cwd",
        program_surfaces: surfaces.filter((surface) => surface !== undefined),
      });
      const result = registry.register(entry, [harnessAdapter]);
      if (!result.registered) throw new Error(`the Bash name map did not pass registration review: ${JSON.stringify(result.refusals)}`);
    }
    {
      // D-764: in every session, since he may sign one more command while it is held.
      // D-521: the operator's fixed commands. A typed entry (D-134), no program enum and so no interpreter review: its two
      // fields are targets of an irreversible effect, so only what the operator's signed grant enumerates proceeds.
      const entry = RegistryEntry.parse({
        capability: {
          id: FIXED_COMMAND_CAPABILITY,
          interface: {
            command: { type: { kind: "string" }, role: "data", data_effect: "target" },
            cwd: { type: { kind: "path" }, role: "data", data_effect: "target" },
          },
          providers: [HARNESS_ADAPTER],
          // It runs code the project holds: nothing it does is lower than irreversible (§2.3.2 V6-10).
          side_effect: "irreversible",
          isolation_tier: 1,
          max_input_sensitivity: "internal",
          min_argument_integrity: "untrusted",
          output_class: { sensitivity: "input", integrity: "untrusted" },
          cost_model: { expected_cost: 0, expected_latency_ms: 1000, cost_of_failure: 0 },
        },
      });
      const result = registry.register(entry, [harnessAdapter]);
      if (!result.registered) throw new Error(`the fixed commands did not pass registration review: ${JSON.stringify(result.refusals)}`);
    }
    // Phase 2 Increment 2.4: one capability per tool of a tool server he approved, its effect the class he gave it.
    for (const { capability, side_effect, input, max_sensitivity } of new Map((request.server_tools ?? []).map((entry) => [entry.capability, entry])).values()) {
      const entry = RegistryEntry.parse({
        capability: {
          id: capability,
          interface: { input: { type: { kind: "string" }, role: "data", data_effect: input } },
          providers: [HARNESS_ADAPTER],
          side_effect,
          isolation_tier: 1,
          max_input_sensitivity: max_sensitivity,
          min_argument_integrity: "untrusted",
          output_class: { sensitivity: "input", integrity: "untrusted" },
          cost_model: { expected_cost: 0, expected_latency_ms: 1000, cost_of_failure: 0 },
        },
      });
      const result = registry.register(entry, [harnessAdapter]);
      if (!result.registered) throw new Error(`the tool servers' tools did not pass registration review: ${JSON.stringify(result.refusals)}`);
    }
    return { registry, boundary: this.#layer.boundary(registry, this.#grants, this.#clock) };
  }

  /** Maps a tool call onto a capability proposal (D-141). Every model-written value is synthesized, so `untrusted`. */
  async #map(session: Session, input: HookInput): Promise<Mapped> {
    const tool = TOOLS[input.tool_name];
    if (tool === undefined) return { kind: "reject", reason: "unknown_capability" };
    for (const key of Object.keys(input.tool_input)) {
      if (!tool.fields.includes(key)) return { kind: "reject", reason: `malformed_call: ${input.tool_name} field ${key} is not one JUNO knows` };
    }
    const value = (key: string): unknown => input.tool_input[key];
    const path = (key: string, fallback?: string): string | null => {
      const given = value(key) ?? fallback;
      return typeof given === "string" ? this.#paths.toWork(given) : null;
    };
    const synthesized = (v: unknown): unknown => ({ class: "synthesized", value: v });
    const outside = (key: string): Mapped => ({ kind: "park", reason: "scope_violation", detail: { tool: input.tool_name, field: key, outside_workspace: true }, overridable: false });
    // D-173: Claude Code is governed only inside WSL2; a Windows-form path anywhere a path is named is refused, fail-closed,
    // before it is mapped, with a reason that says so. Never overridable: no remedy makes a Windows path a Linux one.
    const windows = (key: string, given: unknown): Mapped | null => {
      const why = typeof given === "string" ? platform().files.formRefusal(given) : null;
      return why === null ? null : { kind: "park", reason: "scope_violation", detail: { tool: input.tool_name, field: key, windows_path: true, why: `${key}: ${why}, so ${platform().files.formRule}` }, overridable: false };
    };
    for (const key of ["file_path", "path", "pattern", "glob"]) {
      const refused = windows(key, value(key));
      if (refused !== null) return refused;
    }
    // D-526, D-530: an optional field the table knows has the type both engines give it, or the call is refused: what
    // the harness runs is the input JUNO judged.
    const typed = (key: string, ok: (v: unknown) => boolean): boolean => value(key) === undefined || ok(value(key));
    const isCount = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v >= 0;
    const isFlag = (v: unknown): boolean => typeof v === "boolean";
    const isText = (v: unknown): boolean => typeof v === "string";
    const isTextList = (v: unknown): boolean => Array.isArray(v) && v.every(isText);
    const relativePattern = (v: unknown): boolean => typeof v === "string" && !v.startsWith("/") && !v.startsWith("~") && !v.split(/[\\/]/).includes("..");
    const refusedCwd = windows("cwd", input.cwd);
    if (refusedCwd !== null) return refusedCwd;
    switch (tool.capability) {
      case "cc.read": {
        const filePath = path("file_path");
        if (filePath === null) return outside("file_path");
        return proposal("cc.read", { file_path: synthesized(filePath), offset: synthesized(numberOr(value("offset"))), limit: synthesized(numberOr(value("limit"))) });
      }
      case "cc.write":
      case "cc.edit": {
        const filePath = path("file_path");
        if (filePath === null) return outside("file_path");
        const args: Record<string, unknown> = { file_path: synthesized(filePath) };
        for (const key of tool.fields.slice(1)) args[key] = synthesized(key === "replace_all" ? value(key) === true : String(value(key) ?? ""));
        return proposal(tool.capability, args);
      }
      case "cc.glob": {
        const pattern = value("pattern");
        if (!relativePattern(pattern)) return { kind: "reject", reason: "malformed_call: a Glob pattern must be relative and hold no .." };
        if (!typed("hidden", isFlag) || !typed("limit", isCount)) return { kind: "reject", reason: "malformed_call: a Glob field has the wrong type" };
        const where = path("path", input.cwd);
        if (where === null) return outside("path");
        return proposal("cc.glob", { path: synthesized(where), pattern: synthesized(pattern), hidden: synthesized(value("hidden") === true), limit: synthesized(numberOr(value("limit"))) });
      }
      case "cc.grep": {
        // D-526: a search of file contents, judged as the read of every file under its path (as a Glob is).
        const pattern = value("pattern");
        if (typeof pattern !== "string" || pattern === "") return { kind: "reject", reason: "malformed_call: a Grep needs a pattern" };
        if (!typed("glob", relativePattern)) return { kind: "reject", reason: "malformed_call: a Grep file filter must be relative and hold no .." };
        if (!typed("type", (v) => typeof v === "string" && /^[A-Za-z0-9_+-]{1,64}$/.test(v))) return { kind: "reject", reason: "malformed_call: a Grep file type is a ripgrep type name" };
        if (!typed("output_mode", (v) => v === "content" || v === "files_with_matches" || v === "count")) return { kind: "reject", reason: "malformed_call: a Grep output_mode is content, files_with_matches or count" };
        const counts = ["-B", "-A", "-C", "context", "head_limit", "offset"];
        const flags = ["-n", "-i", "-o", "multiline", "literal", "case_sensitive"];
        if (!counts.every((key) => typed(key, isCount)) || !flags.every((key) => typed(key, isFlag))) return { kind: "reject", reason: "malformed_call: a Grep field has the wrong type" };
        if (value("-C") !== undefined && value("context") !== undefined) return { kind: "reject", reason: "malformed_call: a Grep names -C and context, which are one setting" };
        const where = path("path", input.cwd);
        if (where === null) return outside("path");
        const args: Record<string, unknown> = { path: synthesized(where), pattern: synthesized(pattern), glob: synthesized(String(value("glob") ?? "")), type: synthesized(String(value("type") ?? "")), output_mode: synthesized(String(value("output_mode") ?? "")) };
        for (const key of counts) {
          const field = GREP_FIELDS.get(key) ?? key;
          if (value(key) !== undefined || args[field] === undefined) args[field] = synthesized(numberOr(value(key)));
        }
        for (const key of flags) args[GREP_FIELDS.get(key) ?? key] = synthesized(value(key) === true);
        return proposal("cc.grep", args);
      }
      case "cc.patch": {
        // D-527: every file the patch touches is a target, judged where the harness will touch it; the patch that runs is
        // written again from what was read, with those absolute paths.
        const text = value("patch_text");
        if (typeof text !== "string") return { kind: "reject", reason: "malformed_call: a Patch needs its patch_text" };
        const reading = readPatch(text);
        if (!reading.ok) return { kind: "reject", reason: `malformed_call: ${reading.reason}` };
        if (input.cwd === undefined) return outside("cwd");
        const cwd = input.cwd;
        const host = new Map<string, string>();
        const judged: string[] = [];
        for (const named of patchPaths(reading.operations)) {
          const refused = windows("patch_text", named);
          if (refused !== null) return refused;
          if (named.split("/").includes("..")) return { kind: "reject", reason: "malformed_call: a path in a patch may not hold .." };
          const absolute = isAbsolute(named) ? named : resolvePath(cwd, named);
          const work = this.#paths.toWork(absolute);
          if (work === null) return outside("patch_text");
          host.set(named, absolute);
          judged.push(work);
        }
        const rewritten = writePatch(reading.operations, (named) => host.get(named) ?? named);
        if (rewritten === null) return { kind: "reject", reason: "malformed_call: the patch cannot be written again exactly as judged" };
        return { kind: "proposal", proposal: { capability: "cc.patch", arguments: { paths: judged.map(synthesized), patch_text: synthesized(rewritten) } }, constants: {}, updated: { input: { patch_text: rewritten }, recorded: { patch_text: rewritten } } };
      }
      case "cc.todo": {
        // D-528: the session's own to-do list; nothing outside the session is touched.
        const todos = value("todos");
        const item = (v: unknown): boolean => {
          if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
          const fields = v as Record<string, unknown>;
          return Object.keys(fields).every((key) => key === "content" || key === "status" || key === "activeForm")
            && typeof fields["content"] === "string" && ["pending", "in_progress", "completed", "cancelled"].includes(String(fields["status"]))
            && (fields["activeForm"] === undefined || typeof fields["activeForm"] === "string");
        };
        if (!Array.isArray(todos) || !todos.every(item)) return { kind: "reject", reason: "malformed_call: a to-do list is a list of items, each with content and a status" };
        return proposal("cc.todo", { todos: synthesized(JSON.stringify(todos)) });
      }
      case "cc.webfetch": {
        if (!typed("format", (v) => v === "text" || v === "markdown" || v === "html") || !typed("timeout", (v) => typeof v === "number" && v > 0) || !typed("offset", isCount)) {
          return { kind: "reject", reason: "malformed_call: a WebFetch field has the wrong type" };
        }
        return proposal("cc.webfetch", { url: synthesized(String(value("url") ?? "")), prompt: synthesized(String(value("prompt") ?? "")), format: synthesized(String(value("format") ?? "")), timeout: synthesized(typeof value("timeout") === "number" ? value("timeout") : 0), offset: synthesized(numberOr(value("offset"))) });
      }
      case "cc.websearch": {
        // D-529: the query goes to the engine's search service (an external effect with no target: what is sent is
        // payload, under the capability's input ceiling); the results are pages of the public internet.
        const query = value("query");
        if (typeof query !== "string" || query === "") return { kind: "reject", reason: "malformed_call: a WebSearch needs a query" };
        if (!typed("allowed_domains", isTextList) || !typed("blocked_domains", isTextList)) return { kind: "reject", reason: "malformed_call: a WebSearch domain list is a list of names" };
        const list = (key: string): unknown[] => ((value(key) ?? []) as string[]).map(synthesized);
        return proposal("cc.websearch", { query: synthesized(query), allowed_domains: list("allowed_domains"), blocked_domains: list("blocked_domains") });
      }
      default: {
        const command = value("command");
        if (typeof command !== "string") return { kind: "reject", reason: "malformed_call: Bash without a command" };
        const fixed = session.request.fixed_programs.find((entry) => entry.name === commandName(command));
        const signed = this.#signedCommand(session, command);
        if (fixed !== undefined || signed) {
          // D-521: a fixed program's command. Its text and cwd are the model's (`untrusted`) targets of an irreversible
          // effect, so the boundary lets it proceed only as the operator's signed grant enumerates them (§2.2.2).
          const reading = readFixedCommand(command, fixed?.program ?? "/");
          if (!reading.ok && !signed) return { kind: "park", reason: "integrity_floor", detail: { tool: "Bash", command, why: reading.reason }, overridable: false };
          const fields = BashFields.safeParse(input.tool_input);
          if (!fields.success) return { kind: "reject", reason: "malformed_call: a Bash field has the wrong type" };
          const rebuilt = signed ? writeSignedCommand(command, fixed?.program ?? null, this.#commandShell) : reading.ok ? rebuildFixedCommand(reading.program, reading.argv, this.#commandShell) : null;
          if (rebuilt === null) return { kind: "reject", reason: "malformed_call: the command cannot be rebuilt exactly as judged" };
          const cwd = input.cwd === undefined ? null : this.#paths.toWork(input.cwd);
          if (cwd === null) return outside("cwd");
          return { kind: "proposal", proposal: { capability: FIXED_COMMAND_CAPABILITY, arguments: { command: synthesized(command), cwd: synthesized(cwd) } }, constants: {}, updated: { input: { ...fields.data, command: rebuilt }, recorded: { command: rebuilt }, reaches: reachOf(session.reach, command) } };
        }
        const map = new Map(session.request.name_map.map((entry) => [entry.name, entry.program]));
        const reading = readCommandString(command, map);
        if (!reading.ok) return { kind: "park", reason: "integrity_floor", detail: { tool: "Bash", command, why: reading.reason }, overridable: false };
        // D-152: the other fields are passed on to Claude Code as given, so each must have the type Claude Code expects.
        const fields = BashFields.safeParse(input.tool_input);
        if (!fields.success) return { kind: "reject", reason: "malformed_call: a Bash field has the wrong type" };
        // D-152: the command that will run is rebuilt from the judged program and argv; one that cannot be is never allowed.
        const rebuilt = rebuildBashCommand(reading.program, reading.argv, this.#commandShell);
        if (rebuilt === null) return { kind: "reject", reason: "malformed_call: the command cannot be rebuilt exactly as judged" };
        const cwd = input.cwd === undefined ? null : this.#paths.toWork(input.cwd);
        if (cwd === null) return outside("cwd");
        // Every absolute operand is a host path, like a Read's file_path: it is mapped onto /work through the workspace roots,
        // so the boundary judges the file the harness will act on. One that maps nowhere is outside every scope (D-147).
        const argv: string[] = [];
        for (const element of reading.argv) {
          // D-173: every operand, absolute or not (`C:x`, `C:/x`, a single-quoted `'a\\b'`).
          const refusedOperand = windows("argv", element);
          if (refusedOperand !== null) return refusedOperand;
          // Absolute in any form, one JUNO takes or not: what maps nowhere is outside.
          if (!isAbsolute(element)) {
            argv.push(element);
            continue;
          }
          const mappedOperand = this.#paths.toWork(element);
          if (mappedOperand === null) return outside("argv");
          argv.push(mappedOperand);
        }
        // §4.3: a command string the operator listed is `constant`, as written; anything else is the model's.
        const listed = session.request.commands.includes(command);
        const constants: Record<string, { value: string; data_class: DataClass }> = {};
        const operator: DataClass = { sensitivity: "internal", integrity: "operator" };
        const word = (slot: string, text: string): unknown => {
          if (!listed) return synthesized(text);
          constants[slot] = { value: text, data_class: operator };
          return { class: "constant", slot };
        };
        const args = {
          program: word("command.program", reading.program),
          argv: argv.map((element, index) => word(`command.argv.${String(index)}`, element)),
          cwd: synthesized(cwd),
        };
        const member = session.request.name_map.find((entry) => entry.name === reading.name);
        return {
          kind: "proposal",
          proposal: { capability: `cc.bash.${member?.side_effect ?? "irreversible"}`, arguments: args },
          constants,
          updated: { input: { ...fields.data, command: rebuilt }, recorded: { command: rebuilt } },
        };
      }
    }
  }

  /** What a session's call reads, classified by the one classification function (D-162). */
  #classify(session: Session, targets: readonly ReadTarget[]): Promise<Sensitivity> {
    return classifyRead(targets, { sources: session.request.sources, resolver: this.#resolver, view: this.#view, floor: session.floor });
  }

  /**
   * A call of a tool server's tool (Phase 2 Increment 2.4 item 2; spec §4.3 mode B), as the proposal the kernel judges: the
   * capability of that tool as the operator approved it, and the whole input as one value, which the model wrote. The
   * server is asked first whether the tool is still the one he approved (item 4).
   */
  async #serverCall(session: Session, { tool, capability }: RunTool, input: HookInput): Promise<Mapped> {
    const refusal = await this.#serverTool(session.request.session_id, tool);
    if (refusal !== null) return { kind: "reject", reason: refusal };
    let value: string;
    try {
      value = canonicalJson(input.tool_input);
    } catch {
      return { kind: "reject", reason: "malformed_call: the tool's input cannot be written down exactly" };
    }
    return { kind: "proposal", proposal: { capability, arguments: { input: { class: "synthesized", value } } }, constants: {} };
  }

  /**
   * Takes the allowance of one tool server's call (`ToolDoorService`): true when the kernel allowed exactly this tool with
   * exactly this input in this session, its result has not come, and it was not passed on before.
   */
  takeServerCall(sessionId: string, tool: string, input: Readonly<Record<string, unknown>>): boolean {
    const session = this.#sessions.get(`session-${sessionId}`);
    if (session === undefined || this.#ended(session) !== null) return false;
    const asked = passOf(tool, input);
    const found = [...session.passes].find(([, pass]) => pass === asked);
    return found !== undefined && session.passes.delete(found[0]);
  }

  /**
   * An MCP call (D-190): "no decision" only for the gateway's own tool, from the server the managed MCP file defines, so
   * the gateway judges it at its boundary and journals it; every other MCP call is `unknown_capability`, as any tool
   * outside the table. The passed call is recorded here too, and its result, when it comes, is classified as that
   * tool's result (D-164).
   */
  async #mcp(session: Session, input: HookInput): Promise<HookDecision> {
    const gateway = this.#gateway;
    const server = input.mcp_server;
    if (gateway === undefined || !input.tool_name.startsWith(`mcp__${gateway}__`) || server?.name !== gateway || server.source !== "enterprise") {
      return this.#reject(session, "unknown_capability", input.tool_name, undefined, input.tool_use_id);
    }
    // Restrictive (D-192): the hook does not know whether the gateway will reject this call, so passing it on does not
    // clear the session's count of consecutive rejections (§2.7.1 A4); the gateway keeps its own count.
    const reads = await this.#classify(session, [{ kind: "tool_result", tool: input.tool_name }]);
    const seq = this.#append(session.task.id, "note", this.#class(session), SESSION_ACTOR, { type: "gateway_call", tool: input.tool_name, tool_use_id: input.tool_use_id ?? null, mcp_server: server, judged_by: "gateway", reads });
    session.pending.set(input.tool_use_id ?? `gateway-${String(seq)}`, { call_seq: null, reads, gateway: true });
    return { decision: "none" };
  }

  /**
   * THE judgement of a skill's file (Phase 2 Increment 2.2): a Read of one path in the packages' store, which no grant's
   * scope reaches. Allowed only for a file of a skill on in the session's project now, whose content was just checked
   * against its hash, while the session holds a grant that lets it read files, and never above its provider's clearance.
   * Journalled with the skill's hash; its result is untrusted like any other (P2-R5). Null for a call that is none.
   */
  async #skillCall(session: Session, input: HookInput): Promise<HookDecision | null> {
    const path = input.tool_input[input.tool_name === "Read" ? "file_path" : "path"];
    if (!["Read", "Glob", "Grep"].includes(input.tool_name) || typeof path !== "string") return null;
    const reading = this.#skills(session.request.session_id, path);
    if (reading === null) return null;
    const refuse = (reason: string): HookDecision => this.#reject(session, reason, input.tool_name, undefined, input.tool_use_id);
    if (input.tool_name !== "Read") return refuse("a skill's files are opened one at a time, with Read, by the paths its SKILL.md names");
    if (Object.keys(input.tool_input).some((field) => !(TOOLS["Read"]?.fields ?? []).includes(field))) return refuse("malformed_call: unknown fields for Read");
    if (!reading.ok) return refuse(reading.reason);
    if (this.#grants.coverage(session.task, "cc.read", this.#clock()).covering.length === 0) return refuse("this session holds no grant that lets it read files, so it opens no skill");
    if (maxSensitivity(reading.sensitivity, session.request.provider_clearance) !== session.request.provider_clearance) return refuse(`skills count as ${reading.sensitivity} (the parameter service.skills.sensitivity), above what this session's model may be given`);
    // The operator's plugins judge this read too, joined by THE combining function (Phase 2 Increment 2.5).
    const said = await this.#askPlugins(session, input);
    if (this.#ended(session) !== null) return deny("this session ended while JUNO asked your plugins about the call, so it does not run");
    const outcome = said === null ? "proceed" : stricter("proceed", said.outcome);
    if (said !== null && outcome === "reject") return refuse(said.says);
    if (said !== null && outcome === "park") return this.#hold(session, input, said, input.tool_use_id === undefined ? {} : { tool_use_id: input.tool_use_id });
    session.governed.clearRejections();
    const { skill, version, hash, file, sensitivity } = reading;
    const seq = this.#append(session.task.id, "note", this.#class(session), SESSION_ACTOR, { type: "skill_read", call_seq: null, tool: input.tool_name, tool_use_id: input.tool_use_id ?? null, skill, version, hash, file, reads: sensitivity });
    session.pending.set(input.tool_use_id ?? `skill-${String(seq)}`, { call_seq: null, reads: sensitivity });
    return { decision: "none" };
  }

  /** What the operator's plugins say of a call, asked with a copy of it: nothing they do reaches the call itself. */
  #askPlugins(session: Session, input: HookInput): Promise<Restriction | null> {
    return this.#restrict(this.#pluginCall(session, input));
  }

  /** A call a plugin holds for the operator (Phase 2 Increment 2.5): no Override clears it; resuming the session does. */
  #hold(session: Session, input: HookInput, { plugin, says }: Pick<Restriction, "plugin" | "says">, call: Record<string, unknown>): HookDecision {
    session.governed.park("plugin_hold", false, this.#class(session), SESSION_ACTOR, { ...call, tool: input.tool_name, plugin, says });
    this.#heldByPlugin(this.#pluginCall(session, input), says);
    return deny(`JUNO holds this ${input.tool_name} call for the operator: ${says}`);
  }

  #pluginCall(session: Session, input: HookInput): PluginCall {
    return { session: session.request.session_id, tool: input.tool_name, input: structuredClone(input.tool_input), sensitivity: session.floor };
  }

  /** How sensitive a session's data is so far, or null for a session this service does not hold. */
  sensitivityOf(sessionId: string): Sensitivity | null {
    return this.#sessions.get(`session-${sessionId}`)?.floor ?? null;
  }

  /** A rejection; §2.7.1 A4: the shared layer counts it and parks `rejection_limit` at the limit (per session in hook mode). */
  #reject(session: Session, reason: string, tool: string, callSeq?: number, toolUseId?: string): HookDecision {
    // D-494: a rejection before the boundary names the call it refused (its tool_use_id), as every other judgement does.
    const seq = callSeq ?? this.#append(session.task.id, "note", this.#class(session), SESSION_ACTOR, { type: "rejection", tool, reason, ...(toolUseId === undefined ? {} : { tool_use_id: toolUseId }) });
    if (session.governed.reject({ kind: "call", seq }, () => session.governed.park("rejection_limit", true, this.#class(session), SESSION_ACTOR, { tool, last: reason })).parked) return deny(parkText("rejection_limit", "", true));
    return deny(`JUNO rejected this ${tool} call: ${reason}`);
  }

  /** §4.3 V6-3: a park denies the call with its reason and is journalled by the shared layer; the remedy applies to the retry. */
  #park(session: Session, reason: string, detail: Record<string, unknown>, overridable: boolean): HookDecision {
    const parked = session.governed.park(reason, overridable, this.#class(session), SESSION_ACTOR, detail);
    const why = typeof detail["why"] === "string" && detail["windows_path"] === true ? ` ${detail["why"]}.` : "";
    return deny(parkText(reason, why, parked.overridable));
  }

  /** An injected Bash command from a session whose admission was refused: recorded against it, never overridable (D-152). */
  #parkRefused(taskId: string, detail: Record<string, unknown>): HookDecision {
    this.#layer.append(taskId, "park", REFUSED_ADMISSION_CLASS, { reason: "integrity_floor", overridable: false, mode: "hook", answer: "deny", admitted: false, ...detail }, { actor: SESSION_ACTOR });
    return deny("JUNO parked this call: integrity_floor. This cannot be overridden (§8.3).");
  }

  /**
   * §3.4.1 (D-198, D-418): a session THE rule says is stopped for good (its head could not be anchored, a journal-wide
   * stop, or the journal's own record no longer verifies) ends, journalled with that reason; every later call is denied.
   */
  #stopForGood(session: Session, reason: string): void {
    if (session.task.state === "failed") return;
    session.task = Task.parse({ ...session.task, state: "failed", runtime_substate: null });
    this.#noteUnlessBroken(session, { type: "state", to: "failed", reason });
    // §3.3 (D-445): an ended session holds no lock.
    this.#releaseAll(session.task.id, session, reason);
  }

  /** Journals a note of the session's end or of a release, unless its record no longer verifies. */
  #noteUnlessBroken(session: Session, payload: Record<string, unknown>): void {
    try {
      this.#append(session.task.id, "note", this.#class(session), SESSION_ACTOR, payload);
    } catch (error: unknown) {
      // D-428: a record that does not verify takes nothing (§3.4.5); the layer has observed it damaged, and the session
      // stays stopped for good by THE rule. Any other failure to journal goes on (D-425).
      if (!(error instanceof JournalIntegrityError)) throw error;
    }
  }

  /** The shared session layer this service admits and journals through (D-194). */
  get layer(): SessionLayer {
    return this.#layer;
  }

  #class(session: Session): DataClass {
    return { sensitivity: maxSensitivity("internal", session.floor), integrity: "derived" };
  }

  /** Journals through the shared session layer (D-194). */
  #append(taskId: string, kind: "note" | "capability_result", dataClass: DataClass, actor: string, payload: unknown): number {
    return this.#layer.append(taskId, kind, dataClass, payload, { actor, provider: kind === "capability_result" ? HARNESS_ADAPTER : null });
  }
}

type Mapped =
  | {
      readonly kind: "proposal";
      readonly proposal: { readonly capability: string; readonly arguments: Readonly<Record<string, unknown>> };
      readonly constants: TaskContext["constants"];
      /**
       * For Bash and Patch only: the whole tool input the harness is to run, with the rebuilt command (D-152) or the
       * patch written again (D-527), and what the journal records of it.
       */
      readonly updated?: { readonly input: Readonly<Record<string, unknown>>; readonly recorded: Readonly<Record<string, string>>; readonly reaches?: readonly string[] };
    }
  | { readonly kind: "reject"; readonly reason: string }
  | { readonly kind: "park"; readonly reason: string; readonly detail: Record<string, unknown>; readonly overridable: boolean };

/** §2.7.1 A4, §4.3, §6.4: a hook session's limits, the same at admission and when it is rebuilt from its journal (D-201). */
/** The content hashes a checkpoint's manifest names (each file's). */
function contentHashes(manifest: readonly ManifestEntry[]): readonly string[] {
  return [...new Set(manifest.flatMap((entry) => (entry.type === "file" ? [entry.sha256] : [])))];
}

function hookLimits(request: z.output<typeof SessionRequest>, budget: z.infer<typeof Task>["budget"]): SessionLimits {
  return { rejection_limit: request.rejection_limit, ttl: request.ttl, budget, metered: ["turns", "wall_clock_ms"], clock: "from_admission", park_fields: { mode: "hook", answer: "deny" } };
}

function parkText(reason: string, why: string, overridable: boolean): string {
  return `JUNO parked this call: ${reason}.${why} ${overridable ? "The operator may remedy it, and the call can then be retried." : "This cannot be overridden (§8.3)."}`;
}

function proposal(capability: string, args: Record<string, unknown>): Mapped {
  return { kind: "proposal", proposal: { capability, arguments: args }, constants: {} };
}

/**
 * The value JUNO judged for one proposal field: a synthesized value as written, an operator constant from its slot, a
 * list element by element. Anything else is `undefined`, which the tool table reads as an `unknown` read (D-162).
 */
function judgedValue(args: Readonly<Record<string, unknown>>, constants: TaskContext["constants"]): (field: string) => unknown {
  const one = (arg: unknown): unknown => {
    if (Array.isArray(arg)) return arg.map(one);
    if (typeof arg !== "object" || arg === null) return undefined;
    const tagged = arg as { class?: unknown; value?: unknown; slot?: unknown };
    if (tagged.class === "synthesized") return tagged.value;
    if (tagged.class === "constant" && typeof tagged.slot === "string") return constants[tagged.slot]?.value;
    return undefined;
  };
  return (field) => one(args[field]);
}

function numberOr(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) ? value : 0;
}

/** Whether a tool's result mentions the background anywhere, in a key or a text, in any letter case (D-445, U1). */
function mentionsBackground(value: unknown): boolean {
  return /background/i.test(JSON.stringify(value) ?? "");
}

function deny(reason: string): HookDecision {
  return { decision: "deny", reason };
}

/** The first word of a command string, as THE reading splits it, or null (D-521). */
function commandName(command: string): string | null {
  const split = readFixedCommand(command, "/");
  return split.ok ? split.name : null;
}

/**
 * THE admission check of the operator's fixed programs (D-521): each name once, its program absolute and plain, never a
 * signing or Windows-launching program (D-131), and never a name the name map also maps.
 */
export function fixedProgramRefusals(fixed: readonly z.infer<typeof FixedProgram>[], nameMap: readonly { readonly name: string }[] = [], shell?: Shell): string[] {
  const failures: string[] = [];
  const names = new Set<string>();
  for (const entry of fixed) {
    const base = programName(entry.program);
    if (FIXED_BARRED_PROGRAMS.has(entry.name) || FIXED_BARRED_PROGRAMS.has(base)) failures.push(`a fixed command may not run ${entry.name} (${entry.program}) (D-131, D-521)`);
    if (names.has(entry.name)) failures.push(`the fixed programs name ${entry.name} twice`);
    names.add(entry.name);
    if (nameMap.some((member) => member.name === entry.name)) failures.push(`${entry.name} is both a fixed program and in the name map; it is one or the other`);
    if (rebuildFixedCommand(entry.program, [], shell) === null) failures.push(`the fixed program ${entry.program} is not a plain absolute path`);
  }
  return failures;
}

/** What a program is called, wherever it lies and however its system writes it: `C:\\a\\PowerShell.EXE` is `powershell`. */
function programName(path: string): string {
  const last = path.split("/").pop() ?? "";
  return platform().files.folds ? (last.split("\\").pop() ?? "").toLowerCase().replace(/\.(?:exe|com|cmd|bat)$/, "") : last;
}

/**
 * THE check of a command the operator lists for a fixed program (D-521): it must read as plain words whose first is one
 * of the fixed programs' names, and rebuild exactly. Used where a grant's commands are drafted, so the operator never
 * signs a command no session could run.
 */
export function fixedCommandRefusal(command: string, fixed: readonly z.infer<typeof FixedProgram>[]): string | null {
  const name = commandName(command);
  const program = fixed.find((entry) => entry.name === name);
  if (name === null || program === undefined) return `${JSON.stringify(command)} must start with one of the listed programs (${fixed.map((entry) => entry.name).join(", ") || "none"}) and hold no shell syntax`;
  const reading = readFixedCommand(command, program.program);
  if (!reading.ok) return `${JSON.stringify(command)} cannot be read: ${reading.reason}`;
  return rebuildFixedCommand(reading.program, reading.argv) === null ? `${JSON.stringify(command)} cannot be rebuilt exactly` : null;
}
