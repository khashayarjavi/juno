import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  DataClass as DataClassSchema,
  ResourceSelector,
  Sensitivity as SensitivitySchema,
  type TrajectoryEntry,
  type DataClass,
  type FieldType,
  type Integrity,
  type Sensitivity,
  type Task,
  Task as TaskSchema,
  type TaskState,
  TaskState as TaskStateSchema,
  closureSchemaFor,
  compareIntegrity,
  compareSensitivity,
  join,
  maxSensitivity,
  minIntegrity,
  parseAtBoundary,
  pathWithin,
  raiseSensitivityFloor,
  Override as OverrideRecord,
  STEER_MIN_INTEGRITY,
  STEER_TIMING_DEFAULTS,
  Steer as SteerSchema,
  type Steer,
  SteerRequest,
  type Surface,
  steerIntegrityAllows,
} from "../../contracts/src/index.js";
import {
  type Authorization,
  ENFORCEMENT_ACTOR,
  EnforcementBoundary,
  type GrantStore,
  type ParkDetail,
  type PathResolver,
  type RejectDetail,
  type TaskContext,
  type Verdict,
} from "../../enforcement/src/index.js";
import { type EntryDraft, JournalIntegrityError, canonicalJson, contentAddress, readPayload, readTrajectory } from "../../journal/src/index.js";
import { sameKey } from "../../journal/src/index.js";
import { type CapabilityRegistry, type InvocationResult, type RegistryEntry, programShape } from "../../registry/src/index.js";
import {
  type AdmissionResult,
  type AdmittedConstant,
  type AdmittedTask,
  type ConstantActor,
  ConstantActors,
  CriterionStatement,
  DEFAULT_REJECTION_LIMIT,
  RESERVED_ID_PREFIX,
  RejectionLimit,
  type SourceRegistration,
  admit,
  PROTECTED_LISTING,
  criterionSlots,
  grantChecks,
  hashSlots,
  pinFileSlot,
  protectedSlots,
  routable,
  verificationScope,
} from "./admission.js";
import { anchorKeys, ContentScanner, ESTATE_RECOVERY_FRACTION, type ScanTimer, type ScannedClass, type SecretPattern, loadSecretPatterns } from "../../enforcement/src/index.js";
import type { EffectiveParameters } from "../../config/src/index.js";
import { OWN_LOOP_MAX_TASKS, runnerDefaults } from "./parameters.js";
import { ESTATE_AXES, type EstateAxis, type EstateConfig, type EstateSpend, automaticallyLiftable, estateExhausted, estateRemaining, estateSpent, parkFacts, queueOrder } from "../../enforcement/src/index.js";
import { type Acquired, LockStore, type LockTable, LockStoreError, MemoryLockTable, type Resource, acquire as acquireLocks, backoffMs, release as releaseLocks, starved, withdraw } from "../../enforcement/src/index.js";
import { layerNote, RUNNER_RECORD_ID, BUDGET_AXES, type ResumePlan, planResume, type ParkPresentation, type Surfaces, ADMISSION_OVERRIDE_REFUSED, acceptOverride, callDigest, presentPark, runnerHolder, scopeKey, unverifiedPresentation, type CheckpointStore, type ContainerRuntime, type GovernedSession, ManifestEntry, SessionLayer, type SessionLimits, type Workspace, checkpointId, runtimeRefusal } from "../../enforcement/src/index.js";
import { type RestoreOutcome, restoreCheckpoint } from "./restore.js";
import { MAX_PINNED_FILES, PIN_HASH_BATCH, type Pin, changedPins, filesToHash, parseHashes, parseListing, pinsOf, within } from "./pins.js";
import { type BudgetAxis, NO_SPEND, type Spend } from "./budget.js";
import { type RunnerLock, acquireRunnerLock } from "./lock.js";
import { ProviderProfile } from "./profile.js";
import { type ContextItem, type Provider, type ProviderRequest, ProviderResponse, type ToolDefinition } from "./provider.js";
import { toProposal } from "./translate.js";

/**
 * The runner (spec §5, §6.1–6.2, §3.4.4; build plan Increment 5;
 * DECISIONS.md D-059 to D-064). It admits a task, then runs its turn loop:
 * assemble the context, call the provider, hand every capability call the
 * model proposes to the enforcement boundary, journal everything, repeat.
 *
 * The runner causes an effect only through the boundary: `authorize`, then
 * `perform` on the Authorization it returns. It never invokes or plans a
 * capability itself, so every effect passes the checks of §2.7.
 *
 * It parks on `awaiting_grant`, `integrity_floor`, `scope_violation`,
 * `sensitivity_ceiling`, `adapter_quarantined` (from the boundary),
 * `budget_exceeded` (any of the four axes) and `routing_unavailable`. TTL
 * expiry moves the task to `failed` with `ttl_expired` (§6.4, D-063).
 *
 * The model may claim the task is done; it cannot confer it (§6.1). On that
 * claim the runner runs the criterion's command and writes the closure
 * itself. The closure's `verifier_identity` must be none of the actors that
 * took part in executing the task, checked by the schema at write time.
 */

export const RUNNER_ACTOR = "juno.runner";
export const VERIFIER_ACTOR = "juno.verifier";
/** The runner's own record of adapter quarantines, so they survive a restart (D-064). */
export const REGISTRY_RECORD = `${RESERVED_ID_PREFIX}registry`;
/** The runner's own record of grant charges and of tasks it failed because their journal does not verify (D-066). */
/**
 * Every point at which the runner makes a call through the boundary (D-347): the executing model's call, and the
 * verifier's own calls, which check the task's closure: the criterion's command, and the protected-path listing and the
 * pin hashing, each at the baseline and at the check. A park records the point its call was made at.
 */
export const CALL_POINTS = ["executing", "verification", "protected_baseline", "protected_check", "pin_baseline", "pin_check"] as const;
export type CallPoint = (typeof CALL_POINTS)[number];

/** The runner's own record (D-056); the shared layer names the same id `RUNNER_RECORD_ID` (D-428). */
export const RUNNER_RECORD = RUNNER_RECORD_ID;

/** Parks the boundary produces and the runner adds (§6.2). */
export type ParkReason = ParkDetail["reason"] | "budget_exceeded" | "routing_unavailable" | "rejection_limit" | "steer_routing_violation" | "steer_conflict" | "resource_deadlock" | "resource_starved" | "estate_budget_exceeded";

/** §8.3: a park is not overridable when the operator cannot observe the consequence of proceeding. */
export const NON_OVERRIDABLE: ReadonlySet<ParkReason> = new Set<ParkReason>(["integrity_floor", "adapter_quarantined", "steer_routing_violation"]);

export type RunOutcome = {
  readonly task_id: string;
  readonly state: TaskState;
  /** The park reason, or why the task ended. */
  readonly reason: string | null;
};

export type RunnerOptions = {
  /**
   * The shared session layer (D-193, D-194), opened by the shared start-up check for the runner service: it holds the
   * journal, and every admission, budget, rejection limit, park and journal record of every task goes through it. A
   * host resolver's root must be one of its workspaces.
   */
  readonly layer: SessionLayer;
  readonly registry: CapabilityRegistry;
  readonly grants: GrantStore;
  readonly providers: readonly Provider[];
  readonly sources: readonly SourceRegistration[];
  readonly clock?: () => Date;
  /**
   * D-485: the effective parameters this runner reads: its task limit (`orchestration.own_loop.max_tasks`, D-305), the
   * estate's recovery fraction (§9.1) and the content scan's deadline (D-456). Their declared defaults when absent.
   */
  readonly parameters?: EffectiveParameters;
  /** Who verifies. Defaults to `juno.verifier`; a closure naming an executing actor is refused (§3.4.4). */
  readonly verifierIdentity?: string;
  /**
   * §3.3 (D-442, D-444): the lock table the runner's `write` and `irreversible` calls lock their resources in: the one
   * shared by every mode on the host (`LockStore`), or, when none is given, one held in this runner's memory, so its own
   * tasks still contend.
   */
  readonly locks?: LockTable;
  /** D-444: how a blocked task waits before its next try (injected, so tests pass time). Defaults to a timer. */
  readonly wait?: (ms: number) => Promise<void>;
  /** D-442: the jitter of the backoff, a number in [0, 1). Defaults to `Math.random`. */
  readonly random?: () => number;
  /**
   * §9, §9.1 (D-290, D-448): the estate's daily budget (currency and tokens) across every task the journal admitted, and
   * how recovery is metered. Without it, no estate ceiling applies.
   */
  readonly estate?: EstateConfig;
  /**
   * §1.4 C2 (D-291, D-450): the secret patterns every context entry is inspected with. Defaults to the operator's list
   * (`packages/registry/secrets/patterns.json`), read when the runner starts; a list that cannot be read stops it.
   */
  readonly secretPatterns?: readonly SecretPattern[];
  /**
   * D-456 item 7: the clock each content scan's deadline (`kernel.content_scan.deadline_ms`) runs on. The real timer when absent; a test
   * may inject its own, so a deadline is reached without a slow pattern in the shipped list.
   */
  readonly scanTimer?: ScanTimer;
  /** Resolves the paths a call names to their canonical forms where the effect will run (§2.7.1 C4, D-113). */
  readonly resolver: PathResolver;
  /**
   * Reversible workspaces (§2.2.2, D-136): where checkpoints are taken and restored (the workload, by the fixed scripts),
   * and the store outside every mount that keeps their content. Without them a task naming a reversible workspace fails
   * before its first turn.
   */
  readonly checkpoints?: { readonly workspace: Workspace; readonly store: CheckpointStore };
  /**
   * The container runtime the workloads run on, as `probeContainerRuntime` reports it (D-131, D-149). When given, a
   * runtime that would ignore the workload's limits stops the runner from starting. Every runner that starts real
   * workloads passes it.
   */
  readonly containerRuntime?: ContainerRuntime;
};

/** How the runner anchors journal heads off the host: its session layer's anchoring (§3.4.1, D-122, D-198). */
export type { Anchoring } from "../../enforcement/src/index.js";

/** §9.1 (D-448): what one estate recovery did: tasks resumed (each began), deferred, refused at resume, and their runs. */
export type EstateRecovery = { readonly resumed: readonly string[]; readonly deferred: readonly string[]; readonly refused: readonly string[]; readonly runs: readonly Promise<RunOutcome>[] };

export class RunnerError extends Error {
  override readonly name = "RunnerError";
}

/**
 * D-380: the writes into a task's record the runner makes after its stop for good. What already happened is always
 * journalled: a model turn already taken, a call's result (its effect ran), and what that result changed (the context
 * item recording it, the sensitivity floor it raised, §1.2). Then the task's failure, and the record that an Override
 * was not applied (a refusal is written by `#appendRefusal`). Every other write starts something new (a resume, a park,
 * a verifier step, a checkpoint, a closure), and is refused for a stopped task.
 */
function writableWhenStopped(kind: EntryDraft["kind"], payload: unknown): boolean {
  // §1.4 C2 (D-450): the detector's record of a result already in, raised to secret, is what that result was.
  if (kind === "turn" || kind === "capability_result" || kind === "classification_contradiction") return true;
  if (kind !== "note" || typeof payload !== "object" || payload === null) return false;
  const body = payload as Record<string, unknown>;
  if (body["type"] === "state") return body["to"] === "failed";
  // D-444: a release of locks the task held is what already happened when its run ended, written whatever stopped it.
  return body["type"] === "locks_released" || body["type"] === "context" || body["type"] === "sensitivity_floor" || body["type"] === "override_not_applied";
}

/** D-372: a task's session was found stopped for good before a model turn or a call; `#continue` fails the task. */
class NeverRunsAgain extends Error {
  override readonly name = "NeverRunsAgain";
  readonly reason: string;
  constructor(reason: string) {
    super(`the task is stopped for good (${reason})`);
    this.reason = reason;
  }
}

/** D-444: a deadlock or starvation found while a call waited for its locks parked the task; `#continue` ends the run there. */
class LockPark extends Error {
  override readonly name = "LockPark";
  readonly outcome: RunOutcome;
  constructor(outcome: RunOutcome) {
    super(`the task parked waiting for its locks (${outcome.reason ?? "parked"})`);
    this.outcome = outcome;
  }
}

/** A call's result, as the runner journalled it (§2.1 `output_class`). */
type Performed = { readonly seq: number; readonly dataClass: DataClass; readonly exitCode: number | null; readonly payload: Record<string, unknown> };

/**
 * §7.2 (D-445): a next_turn steer arrived while a call waited for its locks. The call has not been made, so it is
 * abandoned like any call of the step not yet made, and the steer lands at the next turn.
 */
class StepInterrupted extends Error {
  override readonly name = "StepInterrupted";
}

/** A context item, its class, and the `seq` of the journal note that recorded it (§11.1 "possible sources"). */
type Contextual = { readonly item: ContextItem; readonly data_class: DataClass; readonly seq: number };

/**
 * A task this runner holds. D-364: every field that changes is derived from the task's journal by `#reduce`, applied to
 * each entry as it is written (live) and to each entry read (a rebuild, or a fresh replay): the running loop never sets
 * one itself, so the running task and a replay of its journal cannot disagree.
 */
type TaskRun = {
  task: Task;
  /**
   * D-326: the one check an Override clears for the next call only, when that call is the one the operator was shown.
   * D-364: it is carried by the `resume` entry the Override's resume writes, and ends at the next call, park, state
   * change, abandoned step, landed steer or resume, or when the Override is recorded not applied.
   */
  waiver: TaskContext["waiver"] | undefined;
  readonly admission: AdmittedTask;
  /** `null` when a rebuilt task names a provider this runner does not serve; it cannot run until one does. */
  readonly provider: Provider | null;
  readonly admissionClass: DataClass;
  /** The shared session layer's session: its spend, budget, rejection count and journal (D-194). */
  readonly session: GovernedSession;
  readonly context: Contextual[];
  /** Every actor that took part in executing the task; none may verify it (§3.4.4, invariant 3). */
  readonly executingActors: Set<string>;
  turns: number;
  /**
   * The files the verifier hashes, found by the admission listing and fixed then as verifier constants, one slot each
   * (§2.6 "a template slot filled by the runtime", §5.1, D-112), with the listing result's class. `null` until taken.
   */
  pinFiles: { readonly files: readonly string[]; readonly data_class: DataClass } | null;
  /** The checkpoints of the task's reversible workspaces (§2.2.2, D-136), by root; empty until taken. */
  readonly checkpoints: Map<string, string>;
  /** Steers received and not yet applied, in the order they arrived, each with its entry's seq (§7, Increment 4). */
  steers: { readonly steer: Steer; readonly seq: number }[];
  /**
   * The seq of the last safe checkpoint: a journalled capability result, or a turn that claimed done (§7.2, D-284,
   * D-362); -1 before any.
   */
  lastResultSeq: number;
  /**
   * The task's closure is being decided (the verifier's `verification` start note is written, and no park or state
   * change has followed it): no steer is accepted (D-360).
   */
  closing: boolean;
  /** The last park entry of the task, as resume reads it, or null when it never parked. */
  park: LastPark | null;
  /** §3.3 (D-444): the resources the task holds locked (its `locked` notes since its last `locks_released`). */
  locks: Resource[];
  /** §6.3 step 4 (D-444): what its last `locks_released` note released: what a resume re-acquires. */
  released: Resource[];
  /** §3.3 (D-444): when the task became `blocked` (its `blocked` note), or null while it is not. */
  blockedSince: number | null;
};

/** What resuming a task takes: grants added and dropped; and, for an Override's resume only, its waiver (D-326, D-364). */
type ResumeOptions = {
  readonly grants?: readonly string[] | undefined;
  readonly remove_grants?: readonly string[] | undefined;
  readonly waiver?: TaskContext["waiver"] | undefined;
  /**
   * §9.1 (D-448, D-449): estate recovery's precondition: the task's last park must still be this one (at this seq), and
   * one an automatic restart may lift (`automaticallyLiftable`, the one fact); anything else is refused before any
   * resume entry is written. Never set by the public resume.
   */
  readonly automaticOf?: { readonly seq: number } | undefined;
};

/** The states a task does not leave: no steer reaches it. */
const ENDED_STATES: ReadonlySet<TaskState> = new Set<TaskState>(["complete_unverified", "verified", "failed", "aborted", "accepted"]);

const QuarantineRecord = z.strictObject({ type: z.literal("quarantine"), capability: z.string(), adapter: z.string(), observation: z.string() });

const SpendRecord = z.strictObject({ tokens: z.number(), currency: z.number(), wall_clock_ms: z.number(), turns: z.number() });

/** What a rebuild reads from the runner's own notes, park and resume entries. Unknown fields are ignored. */
const Replayed = z.object({
  type: z.string().optional(),
  to: z.string().optional(),
  spent: SpendRecord.optional(),
  item: z.object({ role: z.enum(["system", "user", "assistant", "tool"]), content: z.unknown() }).optional(),
  data_class: DataClassSchema.optional(),
  added_grants: z.array(z.string()).optional(),
  removed_grants: z.array(z.string()).optional(),
});

const ParkRecord = z
  .object({
    reason: z.string(),
    tool_call: z.string().optional(),
    overridable: z.boolean().optional(),
    remedy: z.string().optional(),
    capability: z.string().optional(),
    // A scope park's grants name what is outside; a sensitivity park's name their limits (D-330): `outside` is optional.
    detail: z.object({ grants: z.array(z.object({ outside: z.array(z.object({ path: z.string(), unresolved: z.string().optional() })).optional() })).optional() }).optional(),
  })
  .transform((park) => ({ ...park, reason: park.reason as ParkReason }));

/** The park as resume reads it (§6.3, §8.2). */
type LastPark = {
  readonly seq: number;
  readonly reason: ParkReason;
  readonly tool_call: string | null;
  /** As recorded; `true` for a journal written before v0.6 that did not record it and whose reason is overridable. */
  readonly overridable: boolean;
  /** §8.2 (A2): `grant` when the park is cleared only by a grant covering the out-of-scope values, never by a plain resume. */
  readonly remedy: string | null;
  readonly capability: string | null;
  /** The out-of-scope paths of a `scope_violation`, over every candidate grant. */
  readonly outside: readonly { readonly path: string; readonly unresolved: boolean }[];
};

const AdmissionRecord = z.object({
  type: z.literal("admission"),
  outcome: z.literal("admitted"),
  admitted_at: z.iso.datetime(),
  task: TaskSchema,
  // A journal written before v0.6 records no actors: a criterion slot was the verifier's, every other constant the
  // executing actor's (§2.6 B1, D-111). Recorded actors are read as written.
  constants: z
    .record(z.string(), z.strictObject({ value: z.union([z.string(), z.number(), z.boolean()]), data_class: DataClassSchema, actors: ConstantActors.optional() }))
    .transform((constants) =>
      Object.fromEntries(
        Object.entries(constants).map(([slot, constant]) => [
          slot,
          { ...constant, actors: constant.actors ?? (slot.startsWith(VERIFIER_SLOT_PREFIX) ? (["verifier"] as const) : (["executing"] as const)) },
        ]),
      ),
    ),
  criterion: CriterionStatement.nullable(),
  provider: z.string(),
  provider_profile: ProviderProfile,
  sources: z.array(z.strictObject({ id: z.string(), selector: ResourceSelector, data_class: DataClassSchema })),
  warnings: z.array(z.string()),
  // A journal written before v0.6 has no limit recorded; it gets the default (§2.7.1).
  rejection_limit: RejectionLimit.default(DEFAULT_REJECTION_LIMIT),
  // A journal written before Slice 1.5 Increment 3 names no reversible workspace (D-136).
  reversible_workspaces: z.array(z.string()).default([]),
});

const CheckpointNote = z.object({ type: z.literal("checkpoint"), root: z.string(), checkpoint: z.string(), manifest: z.array(ManifestEntry) });

const RunnerRecordEntry = z.discriminatedUnion("type", [
  z.object({ type: z.literal("grant_charge"), grant: z.string(), task: z.string(), call_seq: z.number() }),
  z.object({ type: z.literal("task_failed"), task: z.string(), reason: z.string() }),
  z.object({ type: z.literal("stale_lock_cleared"), reason: z.string(), holder: z.record(z.string(), z.unknown()) }),
  // D-353: an admission Override, refused whatever surface sent it.
  z.object({ type: z.literal("override_refused"), task: z.string(), surface: z.string(), why: z.string() }),
  // Slice 2 Increment 4: a steer refused for a task the journal does not hold.
  z.object({ type: z.literal("steer_refused"), task: z.string(), surface: z.string(), why: z.string() }),
  // D-305: an admission refused because the own loop's task limit was reached; the task's id stays free.
  z.object({ type: z.literal("admission_deferred"), task: z.string(), live: z.number(), limit: z.number() }),
]);

const PinFilesNote = z.object({ type: z.literal("pin_files"), files: z.array(z.string()), data_class: DataClassSchema });
const PinsNote = z.object({
  type: z.literal("verification_pins"),
  phase: z.enum(["baseline", "check"]),
  pins: z.record(z.string(), z.object({ type: z.enum(["file", "directory", "symlink", "other"]), mode: z.string(), size: z.string(), target: z.string().nullable(), sha256: z.string().nullable() })),
});

const NO_COST = { tokens_in: 0, tokens_out: 0, tokens_cached: 0, currency: 0, duration_ms: 0 };

/**
 * What the model is told about the runner, sent first on every turn: fixed, operator-authored text, kept as data in
 * `packages/runner/prompts/own-loop-preamble.json` (North Star §4 rule 6, architecture §5.5; D-492), read once when
 * this module loads; a file that cannot be read or is not the preamble's shape stops it.
 */
export const PREAMBLE_FILE = new URL("../prompts/own-loop-preamble.json", import.meta.url);
const Preamble = z.strictObject({ runner: z.string().min(1), arguments: z.string().min(1), references: z.string().min(1), done: z.string().min(1) });
const PREAMBLE = parseAtBoundary(`the own loop's preamble ${fileURLToPath(PREAMBLE_FILE)}`, Preamble, JSON.parse(readFileSync(PREAMBLE_FILE, "utf8")));

/**
 * Slots admission fixed from the criterion, for the verifier (D-061). Operator slot names cannot contain a dot
 * (`SlotName`), so the prefix names exactly these. They are never offered to the executing model (Slice 1.2, D-075).
 */
export const VERIFIER_SLOT_PREFIX = "criterion.";

/**
 * The criterion in plain words: what the runner will check when the model says it is done (Slice 1.3, D-087). No
 * capability id, function name or field name, no JSON object, and no instruction-field value: the command itself is
 * only said to be fixed by the operator. Data-field values are quoted as admitted. The caller hides instruction values
 * from the result as well (D-075).
 */
export function describeCriterion(criterion: CriterionStatement, entry: RegistryEntry | undefined, hidden: readonly string[] = []): string {
  const fields = entry?.capability.interface ?? {};
  // A value carrying a hidden one is not quoted at all: it is named in words, so there is nothing to copy (D-087).
  const quote = (value: unknown): string => {
    const text = JSON.stringify(value) ?? String(value);
    return hidden.some((item) => text.includes(item)) ? CRITERION_HIDDEN_WORDS : text;
  };
  const words = [
    "When you answer with no capability calls, the runner checks the work itself by running a check command that the operator fixed for this task.",
    "You do not run the check yourself, and you cannot see or change its command.",
  ];
  for (const [field, value] of Object.entries(criterion.command.arguments)) {
    if (fields[field]?.role !== "data") continue;
    if (entry !== undefined && field === programShape(entry)?.argv && Array.isArray(value)) {
      words.push(value.length === 0 ? "The check is given no arguments." : `The check is given ${value.length === 1 ? "the argument" : "the arguments"} ${value.map(quote).join(", ")}.`);
    } else if (entry !== undefined && field === programShape(entry)?.cwd) {
      words.push(`It runs in the folder ${quote(value)}.`);
    } else {
      words.push(`It is also given the value ${quote(value)}.`);
    }
  }
  words.push(`It passes when that command exits with code ${String(criterion.expect_exit_code)}.`);
  if (criterion.protected_paths.length > 0) {
    words.push(`These paths must be left exactly as they were when the task started, or the check fails: ${criterion.protected_paths.map(quote).join(", ")}.`);
  }
  // Fail-closed: anything hidden that is still in the text (a value in a sentence of its own) is replaced in words too.
  return hidden.reduce((text, item) => text.split(item).join(CRITERION_HIDDEN_WORDS), words.join(" "));
}

/** How the plain-words criterion names a hidden value: words, never a quoted placeholder that could be copied (D-087). */
export const CRITERION_HIDDEN_WORDS = "a value the operator fixed, which you are not shown";

const decoder = new TextDecoder("utf-8", { fatal: true });

function decodeOutput(bytes: Buffer): { text: string | null; base64: string | null } {
  try {
    return { text: decoder.decode(bytes), base64: null };
  } catch {
    return { text: null, base64: bytes.toString("base64") };
  }
}

function linesOf(text: string | null): string[] | null {
  if (text === null) return null;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export class Runner {
  readonly #layer: SessionLayer;
  readonly #registry: CapabilityRegistry;
  readonly #grants: GrantStore;
  readonly #providers: readonly Provider[];
  readonly #sources: readonly SourceRegistration[];
  readonly #clock: () => Date;
  readonly #verifier: string;
  readonly #boundary: EnforcementBoundary;
  readonly #resolver: PathResolver;
  readonly #checkpoints: RunnerOptions["checkpoints"];
  readonly #lock: RunnerLock;
  /** D-458: set by `close`: the journal's lock is released, so nothing more is written. */
  #closed = false;
  readonly #runs = new Map<string, TaskRun>();
  readonly #recordedQuarantines = new Set<string>();
  /** Tasks failed because their journal does not verify; never resumed (D-056). */
  /**
   * D-056, D-432: the tasks this runner's own record says it failed because their journal did not verify (its
   * `task_failed` notes), so each is noted once. Never read to judge a task: whether a record was found damaged is the
   * shared layer's one memory (`foundDamaged`), and THE rule reads it.
   */
  readonly #failedNoted = new Set<string>();
  /** D-305: the tasks running now (several at once, at most `#maxTasks` not ended). */
  readonly #active = new Set<string>();
  readonly #maxTasks: number;
  /** §9.1 step 3 (D-485): recovery halts once this share of the daily budget is committed. */
  readonly #recoveryFraction: number;
  /** §3.3 (D-442, D-444): where the tasks' locks are taken, and how a blocked task waits. */
  readonly #locks: LockTable;
  readonly #wait: (ms: number) => Promise<void>;
  readonly #random: () => number;
  readonly #estate: EstateConfig | undefined;
  /** D-456: THE classifier, asked in its worker thread with a hard deadline; the runner holds no copy of it. */
  readonly #scanner: ContentScanner;
  /** §9.1 (D-448, review round 2 F4): the recovery running now, if any: one at a time. */
  #recovering: Promise<EstateRecovery> | null = null;
  /** §9.1 (D-448): who waits for a task's first model turn after recovery resumed it. */
  readonly #firstTurn = new Map<string, () => void>();
  /** The deferred set last journalled, so the note is written only when it changes. */
  #lastDeferred = "";
  /** Stops this runner's observing of the journal (D-364). */
  readonly #unobserve: () => void;

  /** Takes the journal's runner lock (one runner per journal) and reapplies the recorded quarantines. */
  constructor(options: RunnerOptions) {
    // D-194: only through the shared session layer, opened by the shared start-up check for the runner, or (D-454,
    // operator ruling) for the hook service, which hosts the own loop on its own journal. Never the gateway's.
    this.#layer = SessionLayer.genuine(options.layer) && options.layer.service === "hook" ? SessionLayer.require(options.layer, "hook") : SessionLayer.require(options.layer, "runner");
    // D-485: each read once, through the registry; their ranges were checked when they resolved.
    const parameters = options.parameters ?? runnerDefaults();
    this.#maxTasks = parameters.read(OWN_LOOP_MAX_TASKS);
    this.#recoveryFraction = parameters.read(ESTATE_RECOVERY_FRACTION);
    this.#layer.requireGrants(options.grants);
    if (typeof options.resolver.hostRoot === "string") this.#layer.requireWorkspace("the resolver's host root", options.resolver.hostRoot);
    if (options.checkpoints !== undefined) {
      if (options.checkpoints.workspace.viewRoot !== "/work") this.#layer.requireWorkspace("the checkpointed workspace", options.checkpoints.workspace.viewRoot);
      this.#layer.requireState("the checkpoint store", options.checkpoints.store.root);
    }
    this.#registry = options.registry;
    this.#grants = options.grants;
    this.#providers = options.providers;
    this.#sources = options.sources;
    this.#clock = options.clock ?? (() => new Date());
    // D-445: a shared lock folder is JUNO's state, judged by the start-up check like the rest (outside every workspace).
    if (options.locks instanceof LockStore) this.#layer.requireState("the lock folder", options.locks.folder);
    this.#locks = options.locks ?? new MemoryLockTable("runner");
    this.#wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#random = options.random ?? Math.random;
    this.#estate = options.estate;
    this.#scanner = new ContentScanner(options.secretPatterns ?? loadSecretPatterns(), { parameters, ...(options.scanTimer === undefined ? {} : { timer: options.scanTimer }) });
    if (this.#estate !== undefined) {
      const { currency, tokens } = this.#estate;
      if (!(currency >= 0 && tokens >= 0 && Number.isFinite(currency) && Number.isFinite(tokens))) throw new RunnerError("the estate's daily budget must be finite and not negative (§9)");
    }
    this.#verifier = options.verifierIdentity ?? VERIFIER_ACTOR;
    if (options.containerRuntime !== undefined) {
      const refusal = runtimeRefusal(options.containerRuntime);
      if (refusal !== null) throw new RunnerError(`the runner will not start: ${refusal}`);
    }
    this.#resolver = options.resolver;
    this.#checkpoints = options.checkpoints;
    // §3.4.1 V6-4: the operator key never enters the runner, so the journal key can never be it. The layer's anchoring
    // was checked when it opened (D-198); the grant store's key is checked here too.
    if (anchorKeys(options.grants.trustAnchor).some((key) => sameKey(this.#layer.anchoring.journalKey.publicKey, key))) throw new RunnerError("the journal key is the operator's grant-signing key; the runner must hold its own (§3.4.1)");
    this.#lock = acquireRunnerLock(this.#layer.root, this.#clock, undefined, { shown: this.#layer.path });
    try {
      this.#reapplyQuarantines();
      this.#rebuildRunnerRecord();
      // A lock cleared because its owner was provably dead is on the record (D-069).
      const cleared = this.#lock.cleared;
      if (cleared !== null) this.#append(RUNNER_RECORD, "note", { sensitivity: "internal", integrity: "derived" }, { type: "stale_lock_cleared", reason: cleared.reason, holder: { ...cleared.holder } });
    } catch (error: unknown) {
      this.#lock.release();
      throw error;
    }
    // The runner reaches capabilities only through this boundary.
    this.#boundary = this.#layer.boundary(this.#registry, this.#grants, this.#clock);
    // D-364: the state of every task this runner holds follows its journal, entry by entry, whoever writes the entry.
    this.#unobserve = this.#layer.observeEntries((entry, bytes) => this.#observe(entry, bytes));
  }

  /** Releases the journal's runner lock. */
  /**
   * D-458 (D-221's class): THE check that this runner may still write: false once it has released the journal's lock,
   * which another runner may hold now. Asked by the runner's one write function, and after every content scan, the wait
   * D-456 added, before anything the scan's caller writes (through this runner or the session layer) or decides.
   */
  #requireOpen(): void {
    if (this.#closed) throw new RunnerError("this runner was closed and released the journal's lock, so nothing more is written or decided by it (D-221, D-458)");
  }

  /** D-456, D-458: THE way this runner asks the content scanner: the worker's class, and then only while it is open. */
  async #scan(declared: DataClass, value: unknown): Promise<ScannedClass> {
    const classified = await this.#scanner.scan(declared, value);
    this.#requireOpen();
    return classified;
  }

  close(): void {
    // D-458: once this runner has released the journal's lock it writes nothing more: a run still in flight (waiting on
    // a content scan, a provider or an adapter) ends at its next write, refused, as the session layer's own does (D-445).
    this.#closed = true;
    this.#unobserve();
    this.#lock.release();
  }

  /** The providers this runner routes to, by profile id (the native engine's models, D-493). */
  models(): readonly string[] {
    return this.#providers.map((provider) => provider.profile.id);
  }

  task(id: string): Task | undefined {
    return this.#held(id)?.task;
  }

  /** Spend so far, with the running time up to now. */
  spent(id: string): Spend | undefined {
    return this.#held(id)?.session.spent();
  }


  /** Admission (§5). Every outcome is journalled under the task's id; a rejected task can never be admitted again under it. */
  /**
   * Admits a task. `override` is an admission Override sent from a surface. No admission check is overridable in Slice 2
   * (D-353, amending D-283; §5.3's Override is deferred, not rejected): whatever surface sent it, it is refused and the
   * refusal journalled in the runner's own record, and the task is admitted or refused exactly as without it.
   */
  async admit(input: unknown, override?: { readonly surfaces: Surfaces; readonly surfaceId: string; readonly risk_hash: string; readonly justification: string }): Promise<AdmissionResult> {
    const id = typeof input === "object" && input !== null && "id" in input && typeof input.id === "string" ? input.id : null;
    // D-458 (review round 1): what admission judges by the time or the estate is read when it is judged, after the
    // scans it waits for, never before them; and the task's admission time is read once admission has answered.
    const clock = this.#clock;
    const estateNow = (): { readonly currency: number; readonly tokens: number } | undefined => this.#estateNow()?.remaining;
    const env = {
      registry: this.#registry,
      grants: this.#grants,
      providers: this.#providers.map((p) => p.profile),
      sources: this.#sources,
      get now(): Date {
        return clock();
      },
      get estateRemaining(): { readonly currency: number; readonly tokens: number } | undefined {
        return estateNow();
      },
      scan: (declared: DataClass, value: unknown) => this.#scan(declared, value),
    };
    const result = await admit(input, env);
    const now = this.#clock();
    if (override !== undefined) {
      // D-353: the one decision for an admission Override in Slice 2 is a refusal, journalled.
      const decision = ADMISSION_OVERRIDE_REFUSED;
      this.#append(RUNNER_RECORD, "note", { sensitivity: "internal", integrity: "derived" }, { type: "override_refused", task: id ?? "(no id)", surface: override.surfaceId, why: decision.why });
    }
    if (id === null || id.startsWith(RESERVED_ID_PREFIX)) return result;
    let existing: boolean;
    try {
      existing = this.#runs.has(id) || readTrajectory(this.#layer.root, id).length > 0;
    } catch {
      existing = true;
    }
    if (existing) {
      const failure = { check: "id", message: `task ${id} already has a trajectory; an id is admitted once` };
      // Nothing is written to a trajectory that already exists.
      return { admitted: false, failures: [...(result.admitted ? [] : result.failures), failure] };
    }
    if (!result.admitted) {
      // Never run, never referenced: recorded at the most restrictive class.
      this.#layer.refuse(id, { failures: result.failures, request: input }, RUNNER_ACTOR);
      return result;
    }
    // D-305: at most `#maxTasks` tasks that have not ended; one beyond is refused, journalled in the runner's own record,
    // never under its own id, so it is admitted once one of them has ended.
    const live = this.#liveTasks();
    if (live >= this.#maxTasks) {
      this.#append(RUNNER_RECORD, "note", { sensitivity: "internal", integrity: "derived" }, { type: "admission_deferred", task: id, live, limit: this.#maxTasks });
      return { admitted: false, failures: [{ check: "concurrency", message: `${String(live)} tasks of JUNO's own loop have not ended, and the limit is ${String(this.#maxTasks)}; admit this task again once one has ended (D-305)` }] };
    }
    const { admission } = result;
    const provider = this.#providers.find((candidate) => candidate.profile.id === admission.provider.id);
    if (provider === undefined) throw new RunnerError(`provider ${admission.provider.id} vanished during admission`);
    const { task } = admission;
    // Everything admission records is operator input, except a model-drafted criterion (§5.2).
    const admissionClass: DataClass = {
      sensitivity: task.sensitivity_floor,
      integrity: admission.criterion === null ? "operator" : minIntegrity("operator", task.criterion_integrity),
    };
    const session = this.#layer.admit(task.id, this.#limits(task, admission.rejection_limit), { mode: "own_loop", dataClass: admissionClass, actor: RUNNER_ACTOR, now: () => this.#clock().getTime(), admittedAt: now.getTime(), payload: {
      admitted_at: now.toISOString(),
      task,
      criterion: admission.criterion,
      criterion_ref: admission.criterion === null ? null : contentAddress(canonicalJson(admission.criterion)),
      constants: admission.constants,
      provider: admission.provider.id,
      provider_profile: admission.provider,
      sources: admission.sources,
      warnings: admission.warnings,
      rejection_limit: admission.rejection_limit,
      reversible_workspaces: admission.reversible_workspaces,
    } });
    // D-364: the task held is the task its admission entry records, as every replay starts it.
    const [first] = readTrajectory(this.#layer.root, task.id);
    if (first === undefined) throw new RunnerError(`task ${task.id}'s admission was not journalled`);
    this.#runs.set(task.id, this.#initialRun(task.id, first, this.#payloadOf(first.payload_ref), () => session));
    return { admitted: true, admission };
  }

  /**
   * D-305: how many tasks of JUNO's own loop have not ended, by each one's plan (D-389): every task this runner holds or
   * its journal held at start, whether held now or not, so a restart counts the same.
   */
  #liveTasks(): number {
    // D-462: the own loop's records alone, by the layer's one answer (D-413); a hook or gateway session is never counted.
    return this.#layer.ownLoopRecords().filter((id) => !id.startsWith(RESERVED_ID_PREFIX) && this.#plan(id).kind !== "ended").length;
  }

  /** Starts an admitted task and runs its turn loop until it parks or ends; its head is anchored when it stops (§3.4.1). */
  async run(id: string): Promise<RunOutcome> {
    return this.#anchoredOutcome(id, await this.#start(id));
  }

  async #start(id: string): Promise<RunOutcome> {
    try {
      return await this.#startChecked(id);
    } catch (error: unknown) {
      // D-380: a stop for good found while starting fails the task with its reason.
      return this.#stoppedOutcome(id, error);
    }
  }

  /** D-380: the task's failure for a stop for good found mid-step; anything else is thrown on. */
  #stoppedOutcome(id: string, error: unknown): RunOutcome {
    const run = this.#runs.get(id);
    // D-056, D-382: a journal found broken mid-step (a write refused by the chain) ends the task there, recorded failed.
    if (error instanceof JournalIntegrityError && run !== undefined) {
      this.#active.delete(id);
      this.#journalVerifies(id, error);
      return { task_id: id, state: "failed", reason: "journal_unverifiable" };
    }
    if (!(error instanceof NeverRunsAgain) || run === undefined) throw error;
    this.#active.delete(id);
    return run.task.state === "failed" ? this.#outcome(run, error.reason) : this.#fail(run, error.reason);
  }

  async #startChecked(id: string): Promise<RunOutcome> {
    // D-367: a task the journal holds is held, rebuilt from it if need be.
    const run = this.#held(id);
    // D-389: a task whose plan is to fail (a broken journal, a stop for good, its time limit) never starts.
    if (run !== undefined) {
      const plan = this.#plan(id);
      if (plan.kind === "fail") return this.#executeFail(id, plan.reason);
    }
    if (run === undefined) throw new RunnerError(`task ${id} was not admitted by this runner`);
    if (run.task.state !== "admitted") throw new RunnerError(`task ${id} is ${run.task.state}; only an admitted task starts (resume is Increment 6)`);
    // D-305: tasks of JUNO's own loop run several at once; admission holds them to the limit.
    const started = this.#setState(run, "running", "start");
    // D-377: `#setState` records a task stopped for good as failed; then it does not start.
    if (started !== "start") return this.#outcome(run, started);
    this.#active.add(id);
    await this.#pushContext(run, { role: "system", content: PREAMBLE }, { sensitivity: run.task.sensitivity_floor, integrity: "operator" });
    // The model is shown the constants by name only, and the criterion in plain words with its instruction-field values
    // hidden: a value it can read is a value it can copy as a literal, which parks (Slice 1.2, D-075), and a criterion
    // shown as a call invites the model to send it as one (Slice 1.3, D-087).
    await this.#pushContext(
      run,
      {
        role: "user",
        content: {
          task_id: run.task.id,
          objective: run.task.objective,
          how_the_task_is_checked: this.#shownCriterion(run),
          constants: offeredConstants(run.admission.constants),
        },
      },
      run.admissionClass,
    );
    // §3.4.1 (D-122): the interval is recorded in the journal, and a task whose head cannot be anchored does not start.
    // The shared session layer journals the `anchoring` note and anchors the head, as in every mode (D-198).
    if (!(await run.session.anchor(this.#runnerClass(run), { force: true })) || !(await this.#layer.anchorHead(RUNNER_RECORD, { sensitivity: "internal", integrity: "derived" }))) {
      // The task never ran (D-203).
      this.#active.delete(id);
      return this.#fail(run, "anchor_unavailable");
    }
    return this.#continue(run);
  }

  /**
   * Resumes a parked task (§6.3). A task this runner does not hold is rebuilt
   * from its journal first (§3.4.5: derived state is rebuildable from the
   * journal). On resume the task's grants are re-evaluated (expired, revoked or
   * otherwise unusable: re-park `awaiting_grant`), its model policy and
   * sensitivity floor against the provider (unservable: re-park
   * `routing_unavailable`), and its TTL, which counts parked time (expired:
   * `failed`). A `resume` entry records what was found. The operator may add
   * grants issued while the task was parked; each must pass admission's grant
   * rules, and may drop grants (which only narrows authority). A task parked on a park that is not overridable (§8.3) is never
   * resumed, and nor is one whose journal does not verify (D-056).
   */
  async resume(id: string, options: { readonly grants?: readonly string[]; readonly remove_grants?: readonly string[] } = {}): Promise<RunOutcome> {
    return this.#resumeAnchored(id, { grants: options.grants, remove_grants: options.remove_grants });
  }

  /**
   * §9.1 (D-448): the estate's serial, metered recovery. The tasks the estate parked resume one at a time, in §12's order
   * (the queue's own comparator: irreversibility, then budget at risk, then age). Each waits until the one before it has
   * taken its first step (its first model turn is journalled, or it parked or ended; review round 1 F2), so no two
   * start together; the estate is then read again from the journal before the next. Recovery halts while the estate is
   * exhausted, or once the share `kernel.estate.recovery_fraction` (default 50%) of the day's budget is committed on either axis; the
   * rest stay parked as `estate_deferred`, journalled in the runner's own record when that set changes, shown in
   * `estateStatus`, never in the queue, sending nothing. It needs no operator action (§9.1 step 4).
   *
   * "Committed" (D-448, review round 1 U3): what the estate has spent today, plus what every task not ended may still
   * spend (its budget less its spend): running, admitted and not yet started, or parked for any other reason, and every
   * task this recovery resumed. Each resumed task's whole run is answered, not awaited.
   */
  recoverEstate(): Promise<EstateRecovery> {
    // Review round 2 F4: single-flight. A call made while a recovery runs gets that recovery's result and starts nothing,
    // so two recoveries can never resume two tasks together.
    if (this.#recovering !== null) return this.#recovering;
    const recovering = this.#recover().finally(() => {
      this.#recovering = null;
    });
    this.#recovering = recovering;
    return recovering;
  }

  async #recover(): Promise<EstateRecovery> {
    const estate = this.#estate;
    if (estate === undefined) return { resumed: [], deferred: [], refused: [], runs: [] };
    const fraction = this.#recoveryFraction;
    const resumed: string[] = [];
    const refused: string[] = [];
    const runs: Promise<RunOutcome>[] = [];
    const handled = new Set<string>();
    let deferred: string[] = [];
    for (;;) {
      // §9.1 step 2 (review round 3 F5): the tasks still parked by the estate, read again before each resumption.
      const waiting = this.#estateParked().filter((candidate) => !handled.has(candidate.id));
      const next = waiting[0];
      if (next === undefined) break;
      const now = this.#estateNow();
      if (now === null) break;
      const committed = this.#estateCommitted(
        now.spent,
        waiting.map((candidate) => candidate.id),
      );
      if (now.exhausted.length > 0 || ESTATE_AXES.some((axis) => committed[axis] >= fraction * estate[axis])) {
        deferred = waiting.map((candidate) => candidate.id);
        break;
      }
      handled.add(next.id);
      const resumesBefore = this.#resumeCount(next.id);
      const firstStep = new Promise<void>((resolve) => this.#firstTurn.set(next.id, resolve));
      const run = this.#resumeAnchored(next.id, { automaticOf: { seq: next.seq } });
      const settled = run.then(
        () => undefined,
        () => undefined,
      );
      await Promise.race([firstStep, settled]);
      this.#firstTurn.delete(next.id);
      // Review round 3 F6: a resume began only when its entry was written (the journal says so); a task refused, or
      // failed instead (its TTL, a stop for good), did not resume. Recovery stops there; the next reads all again.
      // N1 (Increment 7 review round 4): a count that cannot be read (-1) is never read as a resume (fail-closed).
      const resumesAfter = this.#resumeCount(next.id);
      if (resumesBefore < 0 || resumesAfter < 0 || resumesAfter <= resumesBefore) {
        refused.push(next.id);
        deferred = this.#estateParked()
          .map((candidate) => candidate.id)
          .filter((id) => !handled.has(id));
        break;
      }
      resumed.push(next.id);
      runs.push(run);
    }
    const key = JSON.stringify(deferred);
    if (deferred.length > 0 && key !== this.#lastDeferred) this.#append(RUNNER_RECORD, "note", { sensitivity: "internal", integrity: "derived" }, { type: "estate_deferred", tasks: deferred, fraction });
    this.#lastDeferred = key;
    return { resumed, deferred, refused, runs };
  }

  /** How many resume entries a task's record holds (review round 3 F6: a resume began only when one was written). */
  #resumeCount(id: string): number {
    try {
      return readTrajectory(this.#layer.root, id).filter((entry) => entry.kind === "resume").length;
    } catch {
      return -1;
    }
  }

  /**
   * §9.1 step 5 (D-448): the estate's status view: what it spent today and its budget, the axes exhausted, and each task
   * the estate parked: `estate_parked` while the estate is exhausted, `estate_deferred` while it is not (waiting for
   * recovery's room). Showing it changes nothing.
   */
  estateStatus(): { readonly spent: EstateSpend; readonly budget: EstateSpend; readonly exhausted: readonly EstateAxis[]; readonly tasks: readonly { readonly id: string; readonly status: "estate_parked" | "estate_deferred" }[] } | null {
    const estate = this.#estate;
    const now = this.#estateNow();
    if (estate === undefined || now === null) return null;
    const status = now.exhausted.length > 0 ? ("estate_parked" as const) : ("estate_deferred" as const);
    return { spent: now.spent, budget: { currency: estate.currency, tokens: estate.tokens }, exhausted: now.exhausted, tasks: this.#estateParked().map(({ id }) => ({ id, status })) };
  }

  /** The tasks the estate parked, each with its estate park's seq, in §12's order (the queue's comparator, D-413). */
  #estateParked(): { readonly id: string; readonly seq: number }[] {
    const items: { readonly id: string; readonly seq: number; readonly informational: boolean; readonly irreversible: boolean; readonly budget_at_risk: number; readonly enqueued_at: number }[] = [];
    for (const id of this.#layer.ownLoopRecords()) {
      if (id.startsWith(RESERVED_ID_PREFIX)) continue;
      const run = this.#held(id);
      if (run === undefined || run.task.state !== "parked" || run.park === null || !automaticallyLiftable(run.park.reason)) continue;
      const entry = this.#entryAt(id, run.park.seq);
      const facts = parkFacts(this.#layer, id, run.park.seq, this.#payloadOf(entry.payload_ref));
      // An estate park names no call: JUNO cannot tell its next effect, so it is ordered as irreversible (as the queue does).
      items.push({ id, seq: run.park.seq, informational: false, irreversible: true, budget_at_risk: facts.kind === "park" ? facts.budget_at_risk : 0, enqueued_at: Date.parse(entry.timestamp) });
    }
    return items.sort(queueOrder).map((item) => ({ id: item.id, seq: item.seq }));
  }

  /**
   * §9.1 (D-448): spent today plus what every own-loop task not ended may still spend, per axis; the estate-parked tasks
   * not yet resumed (`waiting`) excepted, since recovery decides them.
   */
  #estateCommitted(spent: EstateSpend, waiting: readonly string[]): EstateSpend {
    let currency = spent.currency;
    let tokens = spent.tokens;
    for (const id of this.#layer.ownLoopRecords()) {
      if (id.startsWith(RESERVED_ID_PREFIX) || waiting.includes(id)) continue;
      const run = this.#held(id);
      if (run === undefined || ENDED_STATES.has(run.task.state)) continue;
      const used = run.session.spent();
      currency += Math.max(0, run.task.budget.currency - used.currency);
      tokens += Math.max(0, run.task.budget.tokens - used.tokens);
    }
    return { currency, tokens };
  }

  async #resumeAnchored(id: string, options: ResumeOptions): Promise<RunOutcome> {
    const outcome = await this.#resume(id, options);
    return outcome.reason === "journal_unverifiable" ? outcome : this.#anchoredOutcome(id, outcome);
  }

  /**
   * The operator's Override of the park a task is parked on (spec §8.1, §8.2; Slice 2 Increment 3; D-277, D-326). It is
   * accepted only from an open console surface (the principal's, D-277), for the park the task is parked on now, when
   * an Override is offered for it (§8.3, §8.2 A2), naming the hash of the risk statement the operator was shown, with a
   * justification that is not blank. It is journalled as an `override` entry, with that risk statement verbatim. For a
   * `scope_violation` or `sensitivity_ceiling` park, the check is then waived for the parked call alone, once (the task's
   * next call, if it is that call); for any other overridable park the task resumes as `resume` does (D-326). Anything
   * else is refused and journalled, and the task stays parked.
   */
  /**
   * The presentation of the park at entry `parkSeq` of task `record`, as this runner shows it (§11.1, §11.2). Its
   * Override section comes from the one decision (D-334): it offers an Override only where `override` would accept one,
   * so only when this runner holds the task, parked on that very entry.
   */
  presentPark(record: string, parkSeq: number): ParkPresentation {
    const hash = (text: string): string => contentAddress(new TextEncoder().encode(text));
    let trajectory: readonly TrajectoryEntry[] | null;
    try {
      trajectory = readTrajectory(this.#layer.root, record);
    } catch (error: unknown) {
      if (!(error instanceof JournalIntegrityError)) throw error;
      trajectory = null;
    }
    // D-341: the runner's facts, made into whether it can apply an Override by the one shared function. D-367: a task
    // the journal holds is held, rebuilt from it if need be, as by a runner that never restarted.
    const run = trajectory === null ? this.#runs.get(record) : this.#held(record);
    const last = run === undefined || trajectory === null ? null : trajectory.findLast((entry) => entry.kind === "park") ?? null;
    const entries = trajectory === null ? null : trajectory.map((entry) => ({ entry, payload: this.#payloadOf(entry.payload_ref) }));
    // D-389: what resuming the task would do now, by the runner's own plan (with no side effect), is said first.
    const plan = this.#plan(record);
    const holder = runnerHolder({
      record,
      park_seq: parkSeq,
      held: run !== undefined,
      plan,
      parked_here: run !== undefined && run.task.state === "parked" && last?.seq === parkSeq,
      // A record that does not verify is refused for that (above); nothing more of it is read.
      blocked_before_next_call: run === undefined || trajectory === null || plan.kind !== "run" ? null : this.#blockedBeforeNextCall(run),
      // D-359: a steer due at the next turn boundary lands before the task's next call.
      steer_pending: run !== undefined && run.steers.some((pending) => this.#steerDue(run, pending)),
    });
    if (entries === null) return unverifiedPresentation(record, parkSeq, holder, hash);
    const presented = presentPark(record, entries, parkSeq, "own_loop", holder, (capability) => this.#registry.capability(capability)?.side_effect ?? null, hash);
    // §9 (D-448): a gated task is not parked by an exhausted estate; its next approval (a presentation of its own park)
    // names the condition, with what was spent and the ceiling.
    const estate = run?.task.attendance === "gated" ? this.#estateNow() : null;
    if (estate === null || estate.exhausted.length === 0 || this.#estate === undefined) return presented;
    return { ...presented, estate: { exhausted: estate.exhausted, spent: estate.spent, budget: { currency: this.#estate.currency, tokens: this.#estate.tokens } } };
  }

  async override(surfaces: Surfaces, surfaceId: string, request: { readonly record: string; readonly park_seq: number; readonly risk_hash: string; readonly justification: string }): Promise<RunOutcome> {
    // D-341: the one refusal of the apply path. Its reason is the shared decision's own, the same words its screen shows;
    // it is journalled in the record wherever the journal holds that record.
    const refuse = (decision: { readonly why: string }): never => {
      this.#journalRefusal(request.record, { type: "override_refused", park_seq: request.park_seq, surface: surfaceId, why: decision.why });
      throw new RunnerError(`the Override is refused: ${decision.why}`);
    };
    // D-329: the Override names its task, and is decided for that task alone, never matched to another by its entry.
    // D-334, D-341: the screen the operator is shown, and the one decision its Override section was built from, decide.
    const presentation = this.presentPark(request.record, request.park_seq);
    const surface = surfaces.get(surfaceId);
    const decision = acceptOverride(presentation.override, surface, request);
    if (!decision.accepted) return refuse(decision);
    const id = request.record;
    const run = this.#runs.get(id) as TaskRun;
    const override = OverrideRecord.parse({
      id: `override-${contentAddress(new TextEncoder().encode(`${id}#${String(request.park_seq)}#${this.#clock().toISOString()}`)).slice(7, 39)}`,
      target: { kind: "park", record: id, park_seq: request.park_seq },
      overridden_check: presentation.reason,
      // §8.1: the principal who decided, as the console surface names them (D-277, D-331).
      principal: (surface as Surface).principal,
      justification: decision.justification,
      risk_disclosed: decision.risk_disclosed,
      acknowledged_at: this.#clock().toISOString(),
      surface: surfaceId,
    });
    // §8.2: the entry holds the risk statement shown, verbatim; it quotes the call's values, so it is journalled at their class.
    const callClass = presentation.effect === null ? this.#runnerClass(run) : this.#entryClass(id, presentation.effect.call_seq);
    this.#append(id, "override", callClass, { ...override });
    // D-339: the waiver is built from what the section showed and the statement named, item by item, and from nothing else.
    // D-364: it is carried by the resume entry, and the task holds it only as the replay of that entry derives it.
    const shownWaives = presentation.override.offered ? presentation.override.waives : null;
    const waiver: TaskRun["waiver"] =
      presentation.effect === null || shownWaives === null
        ? undefined
        : shownWaives.kind === "scope_violation"
          ? { reason: "scope_violation", capability: presentation.effect.capability, digest: callDigest(presentation.effect.arguments), override: override.id, outside: shownWaives.violations.map((v) => scopeKey(v.argument, v.path)) }
          : { reason: "sensitivity_ceiling", capability: presentation.effect.capability, digest: callDigest(presentation.effect.arguments), override: override.id, outside: [], aggregate: shownWaives.aggregate as "public" | "internal" | "confidential" | "secret" };
    try {
      const outcome = await this.#resumeAnchored(id, { waiver });
      // D-344: a waiver the resumed task did not use (its next call was another, or something the runner cannot know
      // beforehand stopped it first) leaves a record that the Override was not applied.
      if (shownWaives !== null && !this.#waiverUsed(id, override.id)) {
        this.#append(id, "note", { sensitivity: "internal", integrity: "derived" }, { type: "override_not_applied", override: override.id, why: `no call proceeded on the waiver; the task is now ${outcome.state}${outcome.reason === undefined ? "" : ` (${String(outcome.reason)})`}` });
      }
      return outcome;
    } catch (error: unknown) {
      // D-338: a resume that could not start after all leaves a record that the Override was not applied.
      try {
        this.#append(id, "note", { sensitivity: "internal", integrity: "derived" }, { type: "override_not_applied", override: override.id, why: error instanceof Error ? error.message : String(error) });
      } catch {
        // The throw below still reports it.
      }
      throw error;
    }
  }

  async #resume(id: string, options: ResumeOptions): Promise<RunOutcome> {
    try {
      return await this.#resumeChecked(id, options);
    } catch (error: unknown) {
      // D-380: a stop for good found while resuming (a write refused, after a wait) fails the task with its reason.
      return this.#stoppedOutcome(id, error);
    }
  }

  async #resumeChecked(id: string, options: ResumeOptions): Promise<RunOutcome> {
    // D-389: resume executes its plan, and acts on nothing else: fail, refuse (an ended task too), or run.
    const plan = this.#plan(id);
    if (plan.kind === "fail") return this.#executeFail(id, plan.reason);
    if (plan.kind === "ended") throw new RunnerError(`task ${id} is ${plan.reason}; only a parked task resumes: ${plan.why}`);
    if (plan.kind !== "run") throw new RunnerError(`task ${id} is not resumed: ${plan.why}`);
    const run = this.#runs.get(id) ?? this.#loadToRun(id);
    const park = this.#lastPark(run);
    // §9.1 (D-448, review round 3 F5): recovery resumes only a task still parked by the estate, on the park it listed: the
    // park the plan to run read. One parked again meanwhile (on rejection_limit, awaiting_grant, any park the operator
    // decides) is never resumed by recovery; refused before anything is written.
    const expected = options.automaticOf;
    if (expected !== undefined && (park === null || !automaticallyLiftable(park.reason) || park.seq !== expected.seq)) {
      throw new RunnerError(`task ${id} is no longer parked by the estate (park ${String(expected.seq)}), so estate recovery does not resume it (§9.1, D-448)`);
    }
    // §8.2 (A2): a park the plan lets run only with a grant (an untrusted scope violation) runs once one covers it (below).
    const grantRemedy = park !== null && !park.overridable && park.reason === "scope_violation" && park.remedy === "grant";

    const added = options.grants ?? [];
    if (added.length > 0) {
      const env = { registry: this.#registry, grants: this.#grants, providers: this.#providers.map((p) => p.profile), sources: this.#sources, now: this.#clock() };
      const problems = added.flatMap((grantId) => {
        const grant = this.#grants.signed(grantId);
        if (grant === undefined) {
          // §3.2 C1: an unsigned or forged grant does not exist (D-125).
          const message = this.#grants.get(grantId) === undefined ? `grant ${grantId} is not stored` : this.#grants.issuedBeforeRecovery(grantId) ? `grant ${grantId} was issued before this journal's recovery epoch, so it is refused; sign a new grant (D-206)` : `grant ${grantId} has no valid operator signature, so it does not exist (§3.2)`;
          return [{ check: "3.2", message }];
        }
        return grantChecks(grant, run.task.principal, env, run.admission.sources);
      });
      if (problems.length > 0) throw new RunnerError(`the grants added on resume do not pass admission's grant rules: ${JSON.stringify(problems)}`);
    }
    // Dropping a grant only narrows the task's authority, so it is always allowed (§7.4 rule 2's direction).
    const removed = options.remove_grants ?? [];
    const strays = removed.filter((grantId) => !run.task.grants.includes(grantId) || added.includes(grantId));
    if (strays.length > 0) throw new RunnerError(`grants to remove must be on the task and not also added: ${strays.join(", ")}`);
    const grants = [...run.task.grants, ...added.filter((grantId) => !run.task.grants.includes(grantId))].filter((grantId) => !removed.includes(grantId));
    if (park !== null && grantRemedy) {
      // §8.2 (A2): no plain resume. The task must now hold a usable grant for the capability whose scope covers every
      // out-of-scope path the park recorded (D-109).
      const uncovered = await this.#uncoveredByGrants(run, grants, park);
      if (uncovered.length > 0) {
        throw new RunnerError(
          `task ${id} is parked scope_violation on an untrusted value, which is not overridden (§8.2): issue or widen a grant covering ${uncovered.join(", ")} and add it on resume`,
        );
      }
    }
    const now = this.#clock();
    // The grants the task will hold once the resume entry records them (D-364: applied by the replay of that entry).
    const refused = this.#refusedGrants(run, now, grants);
    const provider = run.provider;
    const routing = this.#routable(run);
    const status = grants.map((grantId) => ({
      grant: grantId,
      refused: refused.find((item) => item.grant === grantId)?.reason ?? null,
      invocations: this.#grants.invocations(grantId),
      expires_at: this.#grants.get(grantId)?.expires_at ?? null,
    }));
    // Everything up to the loop is synchronous; the task claims the runner only when it runs again (so a re-park leaves it free).
    this.#append(run.task.id, "resume", this.#runnerClass(run), {
      resumed_park_seq: park?.seq ?? null,
      parked_reason: park?.reason ?? null,
      added_grants: added,
      removed_grants: removed,
      grants: status,
      provider: provider?.profile.id ?? run.admission.provider.id,
      provider_available: provider !== null,
      routable: routing,
      sensitivity_floor: run.task.sensitivity_floor,
      ttl_remaining_ms: run.task.ttl - (now.getTime() - run.session.admittedAt),
      ...this.#spentNow(run),
      // D-326, D-364: the one check an Override clears for the next call only; no other resume carries one.
      ...(options.waiver === undefined ? {} : { waiver: options.waiver }),
    });
    // The resume entry's replay set the task running, its grants, and the rejection count reset (§2.7.1).
    if (refused.length > 0) return this.#park(run, "awaiting_grant", this.#runnerClass(run), { phase: "resume", refused });
    if (!routing) {
      return this.#park(run, "routing_unavailable", this.#runnerClass(run), { phase: "resume", provider: run.admission.provider.id, sensitivity_floor: run.task.sensitivity_floor });
    }
    if (park !== null && park.tool_call !== null) {
      await this.#pushContext(run, { role: "tool", content: { tool_call: park.tool_call, outcome: "parked", reason: park.reason, park_seq: park.seq, resumed: true } }, this.#runnerClass(run));
    }
    return this.#continue(run);
  }

  /** Whether a call of task `id` was authorized with the waiver of Override `overrideId` (D-344). */
  #waiverUsed(id: string, overrideId: string): boolean {
    return readTrajectory(this.#layer.root, id).some((entry) => entry.kind === "capability_call" && (this.#payloadOf(entry.payload_ref) as { verdict?: { override?: unknown } } | null)?.verdict?.override === overrideId);
  }

  /**
   * The checks a resumed task meets before its next model call, each in the one place `#resume` and `#loop` make it
   * (§6.3 steps 1 and 2, §3.1), so that what the runner's screen says of an Override (D-343) is what resuming does.
   */
  #refusedGrants(run: TaskRun, now: Date, grants: readonly string[] = run.task.grants): ReturnType<GrantStore["validity"]> {
    return this.#grants.validity({ ...run.task, grants: [...grants] }, now);
  }

  /** Whether the task's provider may serve it at `floor` (its own floor unless a steer would raise it, §7.7). */
  #routable(run: TaskRun, floor: Sensitivity = run.task.sensitivity_floor): boolean {
    const provider = run.provider;
    return provider !== null && routable(run.task.model_policy, floor, provider.profile);
  }

  #exhausted(run: TaskRun): readonly BudgetAxis[] {
    return run.session.exhausted();
  }

  /**
   * What would stop a resumed task before its next model turn, in the order `#resume` then `#loop` apply them, or null
   * (D-344, D-354): the runner's screen offers no Override at all while one stands.
   */
  #blockedBeforeNextCall(run: TaskRun): { readonly why: string; readonly remedy: string; readonly remedy_kind: "grant" | "none" } | null {
    const refused = this.#refusedGrants(run, this.#clock());
    if (refused.length > 0) return { why: `the task's grants no longer authorize it (${refused.map((item) => `${item.grant}: ${item.reason}`).join("; ")}), so resuming parks it awaiting_grant before its next model turn (§6.3)`, remedy: "issue a grant, add it on resume, then present the park it parks on", remedy_kind: "grant" };
    if (!this.#routable(run)) return { why: "no provider the task's model policy permits can serve it now, so resuming parks it routing_unavailable before its next model turn (§6.3)", remedy: "nothing on this screen: present the park again once routing is available", remedy_kind: "none" };
    // D-356: a task whose verification baseline is not yet taken runs the verifier's baseline calls (the protected-path
    // listing, then the pin hashing) on resume, before any model turn. An Override changes nothing for them (D-347), so
    // a resume does as much, and none is offered.
    if (this.#baselinePending(run)) return { why: "the task's verification baseline is not yet taken, so resuming runs the verifier's baseline calls before any model turn, and an Override changes nothing for them (D-347, D-356)", remedy: "issue a grant that covers the verifier's calls, then resume", remedy_kind: "grant" };
    // D-359: the steers due at the next turn boundary land before it, and one may park the task.
    const steered = this.#pendingSteerPark(run);
    if (steered !== null) return steered;
    const spent = this.#exhausted(run);
    if (spent.length > 0) return { why: `the task's budget is spent (${spent.join(", ")}), so resuming parks it budget_exceeded before its next model turn (§3.1)`, remedy: "nothing: a task's budget is not raised; start a new task", remedy_kind: "none" };
    // §9 (D-448, review round 1 F1): the loop's own estate check, by the same one decision.
    const estate = this.#estateStops(run);
    if (estate !== null) return { why: `the estate's daily budget is exhausted (${estate.exhausted.join(", ")}), so resuming parks it estate_budget_exceeded before its next model turn (§9)`, remedy: "nothing on this screen: it resumes on its own in the estate's recovery (§9.1)", remedy_kind: "none" };
    return null;
  }

  /** Whether resuming the task runs the verifier's baseline before any model turn (§3.4.4 B2, D-112): one place, for `#continue` and the screen. */
  #baselinePending(run: TaskRun): boolean {
    return run.task.closure_mode === "verified" && run.admission.criterion !== null && this.#baselinePins(run) === null;
  }

  /**
   * A steer, composed on a surface, for a task this runner holds (spec §7; Slice 2 Increment 4). It is authorized
   * separately from the task's grants (§7.4 rule 1): composed only on the principal's console (D-277, D-296); carrying
   * the surface's floor as its integrity and the surface's `sensitivity_max`, joined with the payload's, as its
   * sensitivity (§7.5, §7.1); its intent allowed at that integrity (§7.4 rule 3); only for a task that can receive it
   * (§7.8). Accepted, it enters the task's trajectory as its own attributed entry (§7.4 rule 4) and waits for its timing
   * (§7.3). Anything else is refused, and the refusal journalled.
   */
  async steer(surfaces: Surfaces, surfaceId: string, input: unknown): Promise<{ readonly steer: Steer; readonly seq: number }> {
    // D-361: the target is taken from the request only when it is a well-formed task id; nothing else of the request is
    // ever written in a refusal.
    const named = typeof input === "object" && input !== null ? (input as Record<string, unknown>)["target_task"] : undefined;
    const target = typeof named === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(named) ? named : null;
    const refuse = (why: string): never => {
      this.#journalRefusal(target, { type: "steer_refused", surface: surfaceId, why });
      throw new RunnerError(`the steer is refused: ${why}`);
    };
    const parsed = SteerRequest.safeParse(input);
    // D-361: the refusal never quotes the request: its fields are named by JUNO's own words only.
    if (!parsed.success) return refuse("it is not a steer JUNO reads: its fields do not match a steer request (a target task, one of the five intents with its payload, and optionally a timing and the payload's sensitivity) (§7.1, D-357)");
    const request = parsed.data;
    // D-456: every check below is made before the payload's scan and again after it, on the task and surface as they are
    // then: while the scan ran (in its worker), the task may have ended, parked, closed or been rebuilt, and the surface
    // may have read something.
    const check = (): { readonly run: TaskRun; readonly surface: NonNullable<ReturnType<Surfaces["get"]>> } => {
      const surface = surfaces.get(surfaceId);
      if (surface === null) return refuse("no open surface composed it");
      // D-277, D-296: the phone composes nothing; only the principal's console composes a steer.
      if (surface.kind !== "console") return refuse(`a ${surface.kind} surface composes no steer; only the principal's console does (D-277, D-296)`);
      // D-389, D-408 (round 9 of PR #79): whether the task can ever run again first, by the one plan: a steer for a task
      // whose plan is to fail (a stop for good, its time limit, a run cut short, a broken journal) or that has ended is
      // refused with the plan's words, and the refusal journalled (§7.4 rule 4, D-357), never lost to the write gate.
      const plan = this.#plan(request.target_task);
      if (plan.kind === "fail" || plan.kind === "ended") return refuse(plan.why);
      const run = this.#held(request.target_task);
      if (run === undefined) return refuse("this runner holds no task of that id");
      if (ENDED_STATES.has(run.task.state)) return refuse(`task ${run.task.id} is ${run.task.state}; no steer reaches it`);
      if (run.closing) return refuse(`task ${run.task.id} claimed done and the verifier is deciding its closure; no steer lands on it now (D-360)`);
      // D-359: a task parked on a park it is never resumed from (§8.3) would never receive a steer: none is accepted.
      const parkedOn = run.task.state === "parked" ? this.#lastPark(run) : null;
      if (parkedOn !== null && !parkedOn.overridable && parkedOn.remedy !== "grant") return refuse(`task ${run.task.id} is parked ${parkedOn.reason}, which it is never resumed from (§8.3); no steer reaches it`);
      // §7.8: a task that cannot receive a steer is offered no steer control, and a steer sent anyway is refused.
      if (run.task.steer_capability !== "full") return refuse(`task ${run.task.id} has steer_capability ${String(run.task.steer_capability)}; no steer reaches it (§7.8)`);
      const intent = request.payload.intent;
      // §7.4 rule 3, §7.5, §7.6: the steer carries the surface's floor; there is no clean compose in Slice 2 (D-285).
      if (!steerIntegrityAllows(intent, surface.integrity_floor)) {
        return refuse(`a ${intent} steer needs ${STEER_MIN_INTEGRITY[intent]} integrity, and this surface's floor is ${surface.integrity_floor}, lowered by what it read (§7.4, §7.5); there is no clean compose in Slice 2 (D-285): open a new surface that has read nothing`);
      }
      return { run, surface };
    };
    const asked = check();
    const intent = request.payload.intent;
    const integrity = asked.surface.integrity_floor;
    // §1.4 C2 (D-450, review round 1 F1; review round 2: computed once, D-413): the steer's class, decided as it is received,
    // by the worker within its deadline (D-456); a scan that did not finish answers secret.
    const declared = maxSensitivity(asked.surface.sensitivity_max, request.payload_sensitivity ?? "public");
    const classified = await this.#scan({ sensitivity: declared, integrity }, request.payload);
    const { run, surface } = check();
    // D-456: a surface whose floor moved while its steer was scanned sent a steer of a class no longer its own: refused.
    if (surface.integrity_floor !== integrity || surface.sensitivity_max !== asked.surface.sensitivity_max) return refuse("the surface read something while its steer was being checked, so its class changed; send the steer again (D-456)");
    const now = this.#clock().toISOString();
    const steer = SteerSchema.parse({
      id: `steer-${contentAddress(new TextEncoder().encode(`${run.task.id}#${surfaceId}#${now}#${String(readTrajectory(this.#layer.root, run.task.id).length)}`)).slice(7, 39)}`,
      target_task: run.task.id,
      principal: surface.principal,
      intent,
      payload: request.payload,
      integrity,
      // §1.4 C2 (D-450, review round 1 F1): the steer's sensitivity is decided once, as it is received: its surface's
      // and payload's, raised to secret when its payload holds one, so its verdict, the screen and its application all
      // read this one recorded fact, and a steer carrying a secret parks steer_routing_violation unapplied (§7.7).
      sensitivity: classified.dataClass.sensitivity,
      timing: request.timing ?? STEER_TIMING_DEFAULTS[intent],
      issued_at: now,
      surface: surfaceId,
    });
    // §7.4 rule 4: its own attributed entry. D-357: at most `derived` integrity, so nothing in it can ever satisfy an
    // instruction field (invariant 4, §7.6): a steer is quoted into the task as data, never instruction.
    // D-364: the replay of this entry makes it pending.
    // D-408: a stop arriving after the plan was asked is met by the write gate; the steer is then refused, journalled.
    let seq: number;
    try {
      seq = this.#append(run.task.id, "steer", { sensitivity: steer.sensitivity, integrity: minIntegrity(integrity, "derived") }, { ...steer, status: "received" });
      if (classified.raised) this.#recordContradiction(run, { sensitivity: declared, integrity }, classified.dataClass, classified.hits, "steer", classified.scan);
    } catch (error: unknown) {
      if (!(error instanceof NeverRunsAgain)) throw error;
      const now = this.#plan(run.task.id);
      return refuse(now.kind === "fail" || now.kind === "ended" ? now.why : error.message);
    }
    return { steer, seq };
  }

  /** Applies, in the order they arrived, the steers due at this boundary (§7.2, §7.3, D-284); answers the outcome when one ended or parked the task. */
  async #applySteers(run: TaskRun): Promise<RunOutcome | null> {
    // D-362: when the task's provider cannot serve it at its own floor already, no steer is the cause: none is applied
    // now, and the turn's routing check parks the task routing_unavailable (§6.2), its steers still pending.
    if (!this.#routable(run)) return null;
    for (;;) {
      const due = run.steers.find((candidate) => this.#steerDue(run, candidate));
      if (due === undefined) return null;
      const outcome = await this.#applySteer(run, due.steer, due.seq);
      if (outcome !== null) return outcome;
      // D-364: the steer's `steer_applied` note, replayed, is what made it no longer pending.
      if (run.steers.some((pending) => pending.steer.id === due.steer.id)) throw new RunnerError(`steer ${due.steer.id} was applied and is still pending`);
    }
  }

  /**
   * Whether applying `steer` to the task, at sensitivity floor `floor`, parks it instead (§7.7, D-358): the one place
   * that says so, for applying it and for the runner's screen (D-359).
   */
  #steerVerdict(run: TaskRun, steer: Steer, floor: Sensitivity): { readonly reason: "steer_routing_violation" | "steer_conflict"; readonly why: string } | null {
    // §7.7: evaluated against the task's model_policy before application, never applied and then discovered.
    if (!this.#routable(run, raiseSensitivityFloor(floor, steer.sensitivity))) return { reason: "steer_routing_violation", why: `the steer carries ${steer.sensitivity} material, which the task's provider may not hold (§7.7)` };
    // D-358: an objective change contradicts a task whose criterion was admitted: what "done" means was fixed then.
    if ((steer.intent === "amend_objective" || steer.intent === "redirect") && run.admission.criterion !== null) return { reason: "steer_conflict", why: "the task's admitted criterion fixes what done means; the steer would change the objective under it" };
    return null;
  }

  /** Whether a steer is due at the next turn boundary (§7.3, D-284). */
  #steerDue(run: TaskRun, pending: { readonly steer: Steer; readonly seq: number }): boolean {
    return pending.steer.timing === "next_turn" || run.lastResultSeq > pending.seq;
  }

  /** D-359: whether the steers due at the next turn boundary would park the task before its next model turn, as `#applySteers` would apply them. */
  #pendingSteerPark(run: TaskRun): { readonly why: string; readonly remedy: string; readonly remedy_kind: "grant" | "none" } | null {
    let floor = run.task.sensitivity_floor;
    for (const pending of run.steers) {
      if (!this.#steerDue(run, pending)) continue;
      const verdict = this.#steerVerdict(run, pending.steer, floor);
      if (verdict !== null) return { why: `a pending steer (${pending.steer.intent}, entry ${String(pending.seq)}) would park the task ${verdict.reason} before its next model turn: ${verdict.why} (D-359)`, remedy: "nothing on this screen: the steer lands when the task resumes, and parks it", remedy_kind: "none" };
      if (pending.steer.intent === "abort") return null;
      floor = raiseSensitivityFloor(floor, pending.steer.sensitivity);
    }
    return null;
  }

  async #applySteer(run: TaskRun, steer: Steer, steerSeq: number): Promise<RunOutcome | null> {
    const verdict = this.#steerVerdict(run, steer, run.task.sensitivity_floor);
    if (verdict !== null) {
      // D-359: the steer is dropped, and that is journalled, so a restart does not make it pending again.
      this.#append(run.task.id, "note", this.#runnerClass(run), { type: "steer_dropped", steer: steer.id, steer_seq: steerSeq, reason: verdict.reason });
      return this.#park(run, verdict.reason, this.#runnerClass(run), { steer: steer.id, steer_seq: steerSeq, intent: steer.intent, steer_sensitivity: steer.sensitivity, sensitivity_floor: run.task.sensitivity_floor, provider: run.provider?.profile.id ?? run.admission.provider.id, why: verdict.why });
    }
    this.#raiseFloor(run, steer.sensitivity, steerSeq);
    // D-360: a steer changes the task; no Override's waiver outlives it (the replay of its `steer_applied` note ends it).
    // D-357: the steer reaches the context as data, at most `derived` integrity (invariant 4).
    const dataClass: DataClass = { sensitivity: steer.sensitivity, integrity: minIntegrity(steer.integrity, "derived") };
    const payload = steer.payload;
    let applied: Record<string, unknown> = {};
    if (payload.intent === "narrow_authority") {
      // §7.4 rule 2: only grants the task holds are removed; naming any other changes nothing.
      // D-364: the replay of the `steer_applied` note below removes them.
      const removed = payload.remove_grants.filter((grant) => run.task.grants.includes(grant));
      applied = { removed_grants: removed, not_held: payload.remove_grants.filter((grant) => !removed.includes(grant)) };
    }
    if (payload.intent === "abort") {
      // D-361: the task's end is journalled before the steer is marked applied, so a crash between them never leaves an
      // applied abort on a task that did not end.
      const aborted = this.#setState(run, "aborted", "steer_abort", { steer: steer.id, steer_seq: steerSeq });
      // D-377: a task stopped for good is recorded failed instead, with the stop's reason; the steer is then not applied.
      if (aborted !== "steer_abort") return this.#outcome(run, aborted);
      this.#append(run.task.id, "note", this.#runnerClass(run), { type: "steer_applied", steer: steer.id, steer_seq: steerSeq, intent: steer.intent });
      return this.#outcome(run, "steer_abort");
    }
    const appliedSeq = this.#append(run.task.id, "note", this.#runnerClass(run), { type: "steer_applied", steer: steer.id, steer_seq: steerSeq, intent: steer.intent, ...applied });
    await this.#pushContext(run, { role: "user", content: { steer: { id: steer.id, entry: steerSeq, applied_at_seq: appliedSeq, intent: steer.intent, payload } } }, dataClass);
    return null;
  }

  /** §7.2: the calls of a step a next_turn steer interrupted, recorded as abandoned with the work already done referenced. */
  async #abandon(run: TaskRun, turnSeq: number, done: readonly string[], abandoned: readonly string[]): Promise<void> {
    // D-360: a steer interrupted the step; an Override's waiver does not outlive it (the replay of the `abandon` entry
    // ends it): the park the task reaches next is decided again.
    const steers = run.steers.filter((pending) => pending.steer.timing === "next_turn").map((pending) => pending.steer.id);
    const seq = this.#append(run.task.id, "abandon", this.#runnerClass(run), { turn_seq: turnSeq, done, abandoned, steers });
    for (const id of abandoned) await this.#pushContext(run, { role: "tool", content: { tool_call: id, outcome: "abandoned", abandon_seq: seq, reason: "a steer arrived; this call was not made" } }, this.#runnerClass(run));
  }

  async #continue(run: TaskRun): Promise<RunOutcome> {
    this.#active.add(run.task.id);
    try {
      // §6.3 step 4 (D-444): a resumed task re-acquires the locks it released when it last stopped, before anything else
      // it does; one it cannot take makes it `blocked`, not parked.
      // A next_turn steer stops the wait: the run goes on to apply it, and each call still takes its own locks first.
      if (run.locks.length === 0 && run.released.length > 0) {
        try {
          await this.#acquireLocks(run, run.released, null, {}, true);
        } catch (error: unknown) {
          if (!(error instanceof StepInterrupted)) throw error;
        }
      }
      // §2.2.2 (D-136): every reversible workspace is checkpointed before the task's first turn, so before its first
      // effect. A workspace that cannot be checkpointed is not reversible, and the task fails before any turn.
      for (const root of run.admission.reversible_workspaces) {
        if (run.checkpoints.has(root)) continue;
        const failure = await this.#checkpoint(run, root);
        if (failure !== null) return this.#fail(run, failure);
      }
      // §3.4.4 B2 / §5.1 (D-112): before the first turn of a task the verifier will check, pin its verification scope.
      // A task whose pinning parked has no pins yet, so they are taken when the task runs again (D-067).
      if (this.#baselinePending(run)) {
        const baseline = await this.#pin(run, "baseline");
        if (!baseline.ok) return baseline.outcome;
        // Pins that were not taken protect nothing: the task fails before any turn (D-067, D-112).
        if (baseline.pins === null) return this.#fail(run, baseline.failure);
      }
      return await this.#loop(run);
    } catch (error: unknown) {
      // D-444: a deadlock or a starvation parked the task while a call waited for its locks.
      if (error instanceof LockPark) return error.outcome;
      // D-372: a stop for good found before a turn or a call (`#requireNotStopped`) ends the task there.
      if (error instanceof NeverRunsAgain) return this.#fail(run, error.reason);
      throw error;
    } finally {
      // §3.3, §6.4 (D-444): whatever ended the run (completion, a park, an abort, the TTL, a stop for good), the task's
      // locks are released, and the release journalled.
      this.#releaseLocks(run);
      this.#active.delete(run.task.id);
    }
  }

  /**
   * §3.3 (D-444): takes `resources` for the task, all or none, before an effect (`callSeq`) or on resume (null). Resources
   * it already holds are not taken again. A refusal makes the task `blocked` (journalled; no park, no queue item, no
   * notification), and it tries again after a bounded backoff with jitter (D-442). A wait that would close a cycle parks
   * it `resource_deadlock`; once it has waited longer than its TTL has left (D-292), `resource_starved`. A table that is
   * busy grants nothing: the task waits as if blocked (fail-closed). Before every try, whether it can run at all. A
   * next_turn steer pending ends the wait (§7.2, D-445): its wait is withdrawn and `StepInterrupted` thrown, so the steer
   * lands before anything the wait was for runs.
   */
  async #acquireLocks(run: TaskRun, resources: readonly Resource[], callSeq: number | null, parkDetail: Record<string, unknown> = {}, interruptible = false): Promise<void> {
    const wanted = resources.filter((resource) => !run.locks.some((held) => sameResource(held, resource)));
    if (wanted.length === 0) return;
    const holder = this.#locks.holder(run.task.id);
    for (let attempt = 0; ; attempt += 1) {
      this.#requireCanRun(run);
      let result: Acquired;
      try {
        result = this.#locks.change((state) => {
          const next = acquireLocks(state, holder, wanted);
          return { state: next.state, value: next.result };
        });
      } catch (error: unknown) {
        if (!(error instanceof LockStoreError)) throw error;
        result = { ok: false, blockers: [], deadlock: false };
      }
      const now = this.#clock();
      if (result.ok) {
        if (run.blockedSince !== null) this.#append(run.task.id, "note", this.#runnerClass(run), { type: "unblocked", call_seq: callSeq, waited_ms: Math.max(0, now.getTime() - run.blockedSince) });
        this.#append(run.task.id, "note", this.#runnerClass(run), { type: "locked", call_seq: callSeq, resources: wanted });
        return;
      }
      // A park names the call it stopped at and the calls of its step not acted on, as every park in a step does.
      const detail = { call_seq: callSeq, ...parkDetail, resources: wanted, waits_on: result.blockers };
      if (result.deadlock) throw new LockPark(this.#park(run, "resource_deadlock", this.#runnerClass(run), detail));
      // Only the model's own calls and a resume's re-acquisition: the verifier's are never interrupted (D-360).
      if (interruptible && run.steers.some((pending) => pending.steer.timing === "next_turn")) {
        try {
          this.#locks.change((state) => ({ state: withdraw(state, holder), value: null }));
        } catch (error: unknown) {
          // A busy table keeps the wait; at worst another task parks resource_deadlock on it (fail-safe). The steer lands.
          if (!(error instanceof LockStoreError)) throw error;
        }
        if (run.blockedSince !== null) this.#append(run.task.id, "note", this.#runnerClass(run), { type: "unblocked", call_seq: callSeq, waited_ms: Math.max(0, now.getTime() - run.blockedSince), acquired: false });
        throw new StepInterrupted();
      }
      if (run.blockedSince === null) this.#append(run.task.id, "note", this.#runnerClass(run), { type: "blocked", ...detail, since: now.toISOString() });
      const since = run.blockedSince ?? now.getTime();
      if (starved(since, run.session.admittedAt + run.session.limits.ttl, now.getTime())) {
        throw new LockPark(this.#park(run, "resource_starved", this.#runnerClass(run), { ...detail, blocked_since: new Date(since).toISOString(), waited_ms: now.getTime() - since }));
      }
      await this.#wait(backoffMs(attempt, this.#random));
    }
  }

  /**
   * §3.3, §6.4 (D-444): releases every lock the task holds, and its wait, journalling what it held (`locks_released`), so
   * a replay derives the same state (D-365) and a resume knows what to re-acquire. A record that no longer verifies takes
   * no note; the locks are released all the same.
   */
  #releaseLocks(run: TaskRun): void {
    const holder = this.#locks.holder(run.task.id);
    let failure: unknown = null;
    if (run.locks.length > 0) {
      try {
        this.#append(run.task.id, "note", this.#runnerClass(run), { type: "locks_released", resources: run.locks, state: run.task.state });
      } catch (error: unknown) {
        if (!(error instanceof JournalIntegrityError)) failure = error;
      }
    }
    try {
      this.#locks.change((state) => ({ state: releaseLocks(state, holder), value: null }));
    } catch (error: unknown) {
      // A table that stays busy: the locks are dropped once this process no longer runs (D-442).
      if (!(error instanceof LockStoreError) && failure === null) failure = error;
    }
    if (failure !== null) throw failure;
  }

  /**
   * D-389 (operator ruling): THE plan of what resuming task `id` would do now, with no side effect: fail (and why), ended,
   * refuse (and why), or run (`planResume`). Resume executes it and acts on nothing else; the runner's screen reads it;
   * the write gate and every run path act on its plan to fail. From what this runner holds of the task, or, for one it
   * does not hold, from its journal by the rule a rebuild applies. `fresh`: whether its journal verifies is read now (a
   * screen, resume, the start); the gate reads what this runner already knows (the journal's writer refuses a broken
   * chain itself).
   */
  #plan(id: string, fresh = true): ResumePlan {
    const run = this.#runs.get(id);
    // D-432 (D-413): whether the record verifies now, by the layer's one check. Asked whenever the plan reads the record,
    // and for a task held in memory whenever the layer has found its record damaged; otherwise a held task's writes are
    // the check (a refused one is observed). A record found damaged and then restored verifies again: THE rule keeps it
    // stopped for good (`record_unverifiable`), for this runner and the console alike.
    let verifies = fresh || run === undefined || this.#layer.foundDamaged(id) ? this.#layer.recordVerifies(id) : true;
    let trajectory: readonly TrajectoryEntry[] | null = null;
    if (verifies && (fresh || run === undefined)) {
      try {
        trajectory = readTrajectory(this.#layer.root, id);
      } catch (error: unknown) {
        if (!(error instanceof JournalIntegrityError)) throw error;
        verifies = false;
      }
    }
    // D-373: a task's state is the replay of its own entries plus every journal-wide entry that applies to it. One this
    // runner holds is its live replay; one it does not hold, a replay of its journal held by nothing (no session
    // registered, nothing written or failed: the plan has no side effect).
    const replayed = run ?? (trajectory === null ? undefined : this.#replayDetached(id, trajectory));
    // A record that does not verify (`verifies` false), or holds no task admitted in JUNO's own loop (verifies, no task).
    if (replayed === undefined) return planResume({ mode: "own_loop", verifies, state: null, running_here: false, stopped_for_good: null, ttl_expired: false, park: null });
    const park = verifies ? this.#lastPark(replayed) : null;
    // A task held in this runner's memory is one this runner runs, whenever its state is running (between its resume
    // entry and its run loop included): a rebuild fails any task its journal shows running (D-066, D-367), so only a
    // task this runner does not hold can have been cut short (one runner per journal, D-025).
    return planResume({ mode: "own_loop", verifies, state: replayed.task.state, running_here: run !== undefined, stopped_for_good: this.#stopOf(replayed), ttl_expired: replayed.session.expired(), park: park === null ? null : { reason: park.reason, overridable: park.overridable, remedy: park.remedy } });
  }

  /**
   * D-373, D-409, D-410 (round 10 of PR #79): a task's stop for good. Its own, as the replay of its own entries derives it;
   * else what the journal says of it now: a journal whose own record does not verify stops every task (§3.4.5,
   * fail-closed, with its own reason: the task's record still verifies, so resume fails it there), and otherwise the
   * first journal-wide stop made after the task was named, by the layer's one rule. A journal-wide fact is never held
   * in a task's state: it is read here, whenever the task is judged or compared, held or not, so a task the runner holds
   * and a replay of its journal can never differ by it, whenever it arrives or the journal's own record breaks.
   */
  #stopOf(run: TaskRun): string | null {
    // D-412, D-413, D-419: the session's `stopped` is the layer's one rule (`stopFor`), from the stop the replay of the
    // task's own entries derived, combined once.
    return run.session.stopped;
  }

  /** D-373, D-389: a task's replay held by nothing; undefined when its journal holds no task admitted in JUNO's own loop. */
  #replayDetached(id: string, entries: readonly TrajectoryEntry[]): TaskRun | undefined {
    const first = entries[0];
    if (first === undefined || first.kind !== "note" || !AdmissionRecord.safeParse(this.#payloadOf(first.payload_ref)).success) return undefined;
    return this.#replay(id, entries, (record) => this.#layer.detachedSession(id, this.#limits(record.task, record.rejection_limit), { mode: "own_loop", admittedAt: Date.parse(record.admitted_at), spent: { ...NO_SPEND }, now: () => this.#clock().getTime() }));
  }

  /** D-389: the plan where the task must fail (a broken journal, a stop for good, its time limit): what a run path acts on. */
  #planFails(run: TaskRun): Extract<ResumePlan, { kind: "fail" }> | null {
    const plan = this.#plan(run.task.id, false);
    return plan.kind === "fail" ? plan : null;
  }

  /**
   * D-389: resume's execution of a plan to fail, with its side effects: a broken journal is recorded in the runner's own
   * record (D-056); a task it does not hold is rebuilt first (which fails one its journal shows running, D-066); any
   * other is failed with the plan's reason.
   */
  #executeFail(id: string, reason: string): RunOutcome {
    if (reason === "journal_unverifiable") {
      this.#journalVerifies(id);
      return { task_id: id, state: "failed", reason };
    }
    const held = this.#runs.get(id);
    if (held === undefined) {
      const loaded = this.#load(id);
      if (!loaded.ok) return { task_id: id, state: "failed", reason: loaded.reason };
      return this.#fail(loaded.run, reason);
    }
    return this.#fail(held, reason);
  }

  /** D-389: the task a plan to run names, rebuilt from its journal when this runner does not hold it (§3.4.5). */
  #loadToRun(id: string): TaskRun {
    const loaded = this.#load(id);
    if (!loaded.ok) throw new RunnerError(`task ${id} was planned to run, yet its rebuild ${loaded.reason}`);
    return loaded.run;
  }

  /**
   * D-056, D-382: whether a task's journal verifies now. One that does not is recorded as failed in the runner's own
   * record (nothing can be appended to a broken chain), once, and so never runs again. Answers whether it verifies.
   */
  #journalVerifies(id: string, failure?: JournalIntegrityError): boolean {
    // D-432: the layer's one check (which observes a damaged record); a write the chain refused was observed by it.
    if (failure === undefined && this.#layer.recordVerifies(id)) return true;
    if (this.#failedNoted.has(id)) return false;
    let broken = failure;
    if (broken === undefined) {
      try {
        readTrajectory(this.#layer.root, id);
      } catch (error: unknown) {
        if (!(error instanceof JournalIntegrityError)) throw error;
        broken = error;
      }
    }
    this.#append(RUNNER_RECORD, "note", { sensitivity: "secret", integrity: "derived" }, { type: "task_failed", task: id, reason: "journal_unverifiable", failure: broken === undefined ? {} : { ...broken.failure } });
    this.#failedNoted.add(id);
    return false;
  }

  /** D-372, D-382: nothing more is done for a task that can never run again; the step ends as the task's failure. */
  #requireCanRun(run: TaskRun): void {
    const never = this.#planFails(run);
    if (never !== null) throw new NeverRunsAgain(never.reason);
  }

  /**
   * Checkpoints one reversible workspace (§2.2.2, D-136): the root must be its own canonical form (a root reached through
   * a symlink is refused); every file's bytes go to the store; the manifest is journalled. Returns why it failed, or null.
   */
  async #checkpoint(run: TaskRun, root: string): Promise<string | null> {
    if (this.#checkpoints === undefined) return "checkpoint_unavailable";
    const resolved = (await this.#resolver.resolve([root])).get(root);
    if (resolved === undefined || !resolved.ok || resolved.canonical !== root) return "checkpoint_failed";
    const taken = await this.#checkpoints.workspace.list(root, true);
    if (!taken.ok) {
      this.#append(run.task.id, "note", this.#runnerClass(run), { type: "checkpoint_failed", root, reason: taken.reason });
      return "checkpoint_failed";
    }
    for (const bytes of taken.snapshot.contents.values()) this.#checkpoints.store.put(bytes);
    const checkpoint = checkpointId(root, taken.snapshot.manifest);
    this.#append(run.task.id, "note", this.#runnerClass(run), { type: "checkpoint", root, checkpoint, manifest: taken.snapshot.manifest });
    return null;
  }

  /**
   * The operator restores one of a task's checkpoints (§2.2.2, D-138): never while the task is running here. The outcome
   * is journalled in the task's trajectory, with the operator as its actor.
   */
  async restoreCheckpoint(id: string, checkpoint: string, principal: string): Promise<RestoreOutcome> {
    if (this.#active.has(id)) throw new RunnerError(`task ${id} is running; a checkpoint is restored only while it is not (§2.2.2)`);
    if (this.#checkpoints === undefined) return { ok: false, reason: "no checkpoint store is configured" };
    return restoreCheckpoint(this.#layer, this.#checkpoints, id, checkpoint, principal);
  }

  /** The operator closes a task that completed unverified (§6, §6.1): `accepted`, the weakest closure; then anchors it. */
  async accept(id: string, principal: string): Promise<RunOutcome> {
    const run = this.#held(id);
    if (run === undefined) throw new RunnerError(`task ${id} was not admitted by this runner`);
    if (run.task.state !== "complete_unverified") throw new RunnerError(`task ${id} is ${run.task.state}; only a complete_unverified task can be accepted`);
    if (principal !== run.task.principal) throw new RunnerError(`only the task's principal ${run.task.principal} can accept it`);
    // D-372 (restrictive): a task stopped for good is closed by nothing, the operator's acceptance included: its history
    // is not known to be off the machine (§3.4.1, D-203).
    const never = this.#planFails(run);
    if (never !== null) throw new RunnerError(`task ${id} cannot be accepted: ${never.why}`);
    this.#writeClosure(run, "accepted", "inconclusive", principal);
    return this.#anchoredOutcome(id, this.#outcome(run, this.#setState(run, "accepted", "operator_accepted")));
  }

  /**
   * Anchors the task's and the runner record's heads when a run stops (park or end, §3.4.1, D-122). A failure is
   * recorded in the journal by `#anchor` and leaves the outcome unchanged: the task has already stopped, and
   * `juno journal check` reports the entries after the last anchor as not yet protected.
   */
  async #anchoredOutcome(id: string, outcome: RunOutcome): Promise<RunOutcome> {
    await this.#anchorRecords(id);
    return outcome;
  }

  /** Anchors a task's head and the runner record's head; false when either could not be anchored. */
  async #anchorRecords(taskId: string): Promise<boolean> {
    const task = await this.#anchor(taskId);
    const record = await this.#anchor(RUNNER_RECORD);
    return task && record;
  }

  /** Copies one journal record's head off the host through the shared session layer (§3.4.1, D-122, D-198). */
  #anchor(recordId: string): Promise<boolean> {
    const dataClass = recordId === RUNNER_RECORD ? { sensitivity: "internal" as const, integrity: "derived" as const } : this.#recordClass(recordId);
    return this.#layer.anchorHead(recordId, dataClass);
  }

  /** Whether a running task is due an anchor: its interval has passed since the last one (§3.4.1). */
  #anchorDue(taskId: string): boolean {
    return this.#layer.anchorDue(taskId);
  }

  #recordClass(taskId: string): DataClass {
    const run = this.#runs.get(taskId);
    return run === undefined ? { sensitivity: "internal", integrity: "derived" } : this.#runnerClass(run);
  }

  async #loop(run: TaskRun): Promise<RunOutcome> {
    for (;;) {
      // D-372, D-382: whether the task can ever run again first (a stop for good, its time limit), as the screen and
      // resume order it, before any park this turn could make.
      this.#requireCanRun(run);
      // §7.2, §7.3, D-284: the steers due at this turn boundary are applied before the next turn is assembled.
      const steered = await this.#applySteers(run);
      if (steered !== null) return steered;
      // §3.4.1 (D-122): at most one interval passes between anchors; a running task whose head cannot be anchored stops.
      if (this.#anchorDue(run.task.id) && !(await this.#anchorRecords(run.task.id))) return this.#fail(run, "anchor_unavailable");
      const before = this.#exhausted(run);
      if (before.length > 0) return this.#budgetPark(run, before);
      // §9 (D-448): an exhausted estate parks an autonomous task before its next turn; a gated one goes on, and its next
      // approval names the condition.
      const estateBefore = this.#estatePark(run);
      if (estateBefore !== null) return estateBefore;
      const provider = run.provider;
      if (provider === null || !this.#routable(run)) {
        return this.#park(run, "routing_unavailable", this.#runnerClass(run), { provider: run.admission.provider.id, sensitivity_floor: run.task.sensitivity_floor });
      }

      const request = this.#assemble(run, provider);
      const turnClass = join([{ sensitivity: run.task.sensitivity_floor, integrity: "derived" }, ...run.context.map((entry) => entry.data_class)]);
      // D-372: no model turn for a task stopped for good; checked again after the anchoring's wait, right before the
      // provider is asked. D-364: the turn is counted by the replay of its turn entry, so a turn never taken is never
      // counted.
      this.#requireCanRun(run);
      const started = this.#clock().getTime();
      let raw: unknown;
      try {
        raw = await provider.complete(request);
      } catch (error: unknown) {
        // §3.1: the turn the provider was asked for counts, though it returned none: the park records it spent.
        return this.#park(run, "routing_unavailable", this.#runnerClass(run), {
          provider: provider.profile.id,
          error: error instanceof Error ? error.message : String(error),
        }, null, { turns: 1 });
      }
      const duration = Math.max(0, this.#clock().getTime() - started);
      const parsed = ProviderResponse.safeParse(raw);
      const usage = parsed.success ? parsed.data.usage : { tokens_in: 0, tokens_out: 0, tokens_cached: 0 };
      // §1.4 C2 (D-450, review round 1 F1): what the model wrote is classified once, before its turn entry is written.
      const responseClass = await this.#classify(run, turnClass, parsed.success ? parsed.data : unreadText(raw), "turn");
      const { cost } = provider.profile;
      const currency = usage.tokens_in * cost.per_token_in + usage.tokens_out * cost.per_token_out + usage.tokens_cached * cost.per_token_cached;
      // D-364: the replay of the turn entry counts the turn, charges its cost, adds its model to the executing actors,
      // counts an unreadable turn as a rejection, and makes a claim of done a safe checkpoint (D-362), before anything
      // below reads the task: the budget check included (D-363).
      const turnSeq = this.#append(
        run.task.id,
        "turn",
        responseClass,
        {
          turn: run.turns + 1,
          provider: provider.profile.id,
          model: provider.profile.model,
          model_version: provider.profile.model_version,
          request,
          request_hash: contentAddress(canonicalJson(request)),
          response: parsed.success ? parsed.data : null,
          malformed: parsed.success ? null : parsed.error.message,
          // What the provider returned when it could not be read, for example its refusal of the turn (D-077). The
          // provider adapter scrubs its key from everything it returns (D-073); the text is bounded.
          unread: parsed.success ? null : unreadText(raw),
        },
        { tokens_in: usage.tokens_in, tokens_out: usage.tokens_out, tokens_cached: usage.tokens_cached, currency, duration_ms: duration },
        provider.profile.model,
        provider.profile.id,
      );
      if (!parsed.success) {
        await this.#pushContext(run, { role: "user", content: { turn_seq: turnSeq, error: "the runner could not read that turn", detail: parsed.error.message } }, responseClass);
        // A turn the runner cannot read counts as one rejection and never resets the count (§2.7.1, D-102); the turn
        // entry's replay counted it.
        const counted = run.session.atRejectionLimit((marks) => this.#rejectionPark(run, marks, responseClass, { turn_seq: turnSeq, not_acted_on: [] }));
        if (counted.parked) return counted.result;
        continue;
      }
      const response = parsed.data;
      await this.#pushContext(run, { role: "assistant", content: { turn_seq: turnSeq, text: response.text, tool_calls: response.tool_calls } }, responseClass);
      // §1.2: a turn that held a secret raises the floor, as reading one does.
      if (responseClass.sensitivity !== turnClass.sensitivity) this.#raiseFloor(run, responseClass.sensitivity, turnSeq);

      const overrun = run.session.overrun();
      if (overrun.length > 0) return this.#budgetPark(run, overrun, { turn_seq: turnSeq, not_acted_on: response.tool_calls.map((call) => call.id) });
      // D-358: a task never closes over a steer it has not applied: a claim of done is a safe checkpoint, so every
      // pending steer lands first, and the model takes another turn.
      if (response.tool_calls.length === 0) {
        // D-362, D-364: a claim of done is a safe checkpoint; the replay of the turn entry recorded it.
        if (run.steers.length > 0) continue;
        return this.#complete(run, turnSeq);
      }

      for (const [index, call] of response.tool_calls.entries()) {
        const rest = response.tool_calls.slice(index + 1).map((later) => later.id);
        // D-382: no call for a task that can never run again (its time limit, a stop for good).
        this.#requireCanRun(run);
        // §7.2: a next_turn steer that arrived during this step lands on the next turn; the calls of this step not yet
        // made are abandoned and recorded, never discarded; a call in flight is never interrupted.
        if (run.steers.some((pending) => pending.steer.timing === "next_turn")) {
          await this.#abandon(run, turnSeq, response.tool_calls.slice(0, index).map((done) => done.id), [call.id, ...rest]);
          break;
        }
        const clock = run.session.exhausted(["wall_clock_ms"]);
        if (clock.length > 0) return this.#budgetPark(run, clock, { turn_seq: turnSeq, not_acted_on: [call.id, ...rest] });
        // §9 (D-448): and before each call, so the turn that spent the estate's last tokens makes no call after it.
        const estateCall = this.#estatePark(run, { turn_seq: turnSeq, not_acted_on: [call.id, ...rest] });
        if (estateCall !== null) return estateCall;

        const verdict = await this.#authorize(run, toProposal(call), responseClass.sensitivity, "executing");
        if (verdict.outcome === "park") return this.#boundaryPark(run, verdict, call.capability, "executing", { tool_call: call.id, not_acted_on: rest });
        if (verdict.outcome === "reject") {
          // The rejection's text can name an instruction field's allowed values (for example a registry message listing
          // the program enum); the model is shown it with those values hidden (D-075). The journal keeps the full detail.
          const shown = hideValues(rejection(call.id, verdict.call_seq, verdict.detail), this.#instructionValues(run));
          await this.#pushContext(run, { role: "tool", content: shown }, this.#entryClass(run.task.id, verdict.call_seq));
          // §2.7.1: the call entry's replay counted the rejection.
          const counted = run.session.atRejectionLimit((marks) => this.#rejectionPark(run, marks, this.#entryClass(run.task.id, verdict.call_seq), { call_seq: verdict.call_seq, tool_call: call.id, not_acted_on: rest }));
          if (counted.parked) return counted.result;
          continue;
        }
        // §2.7.1: the rejection count reset when the call proceeded (its entry's replay).
        let performed: Performed;
        try {
          performed = await this.#perform(run, verdict.authorization, { tool_call: call.id, turn_seq: turnSeq, not_acted_on: rest }, true);
        } catch (error: unknown) {
          // §7.2 (D-445): a next_turn steer arrived while the call waited for its locks: it was not made, so it is
          // abandoned with the rest of the step, and the steer lands at the next turn.
          if (!(error instanceof StepInterrupted)) throw error;
          await this.#abandon(run, turnSeq, response.tool_calls.slice(0, index).map((done) => done.id), [call.id, ...rest]);
          break;
        }
        const { seq, dataClass, payload } = performed;
        await this.#pushContext(run, { role: "tool", content: { tool_call: call.id, call_seq: verdict.call_seq, result_seq: seq, ...payload } }, dataClass);
      }
    }
  }

  /** The model claims the task is done. It cannot confer completion (§6.1): the runner verifies, or records it unverified. */
  async #complete(run: TaskRun, turnSeq: number): Promise<RunOutcome> {
    const criterion = run.admission.criterion;
    if (run.task.closure_mode !== "verified" || criterion === null) {
      // D-377: a task stopped for good ends failed instead (`#setState` decides, and answers the reason it recorded).
      return this.#outcome(run, this.#setState(run, "complete_unverified", "model_claimed_done", { turn_seq: turnSeq }));
    }
    // D-360: while the verifier decides the task's closure, no steer is accepted; one sent is refused and journalled, so
    // the task never closes over a steer it accepted (D-358). A verifier park opens it again. D-364: the replay of the
    // verifier's `verification` start note closes the task to steers, and of the next park or state change opens it.
    return this.#verify(run, criterion, turnSeq);
  }

  /**
   * Runs the criterion's command (§3.4.4, D-062). Every argument is a constant
   * slot the criterion fixed at admission, so the call goes through the same
   * boundary as any other, under the task's grants.
   */
  async #verify(run: TaskRun, criterion: CriterionStatement, turnSeq: number): Promise<RunOutcome> {
    this.#requireCanRun(run);
    const args: Record<string, unknown> = {};
    for (const { slot, field, index } of criterionSlots(criterion)) {
      const source = { class: "constant", slot };
      if (index === null) args[field] = source;
      else ((args[field] ??= []) as unknown[])[index] = source;
    }
    for (const [field, value] of Object.entries(criterion.command.arguments)) if (Array.isArray(value) && value.length === 0) args[field] = [];
    this.#append(run.task.id, "note", this.#runnerClass(run), { type: "verification", phase: "start", method: run.task.verification, claimed_at_turn: turnSeq });

    const verdict = await this.#authorize(run, { capability: criterion.command.capability, arguments: args }, run.task.sensitivity_floor, "verifier");
    if (verdict.outcome === "park") {
      return this.#boundaryPark(run, verdict, criterion.command.capability, "verification", { phase: "verification" });
    }
    let result: "pass" | "fail" | "inconclusive" = "inconclusive";
    let resultSeq: number | null = null;
    let exitCode: number | null = null;
    let protectedPaths: "unchanged" | "changed" | null = null;
    let inputs: "unchanged" | "changed" | null = null;
    let changedPaths: string[] = [];
    if (verdict.outcome === "proceed") {
      const performed = await this.#perform(run, verdict.authorization);
      resultSeq = performed.seq;
      exitCode = performed.exitCode;
      if (performed.exitCode !== null) result = performed.exitCode === criterion.expect_exit_code ? "pass" : "fail";
    }
    if (result === "pass") {
      // §3.4.4 B2 (D-112): verification fails if any pinned path changed: a verification input, or anything under a
      // protected path (D-057).
      const check = await this.#pin(run, "check");
      if (!check.ok) return check.outcome;
      const baseline = this.#baselinePins(run);
      if (check.pins === null || baseline === null) {
        // Pins that were not taken cannot show anything is unchanged (D-067).
        result = "inconclusive";
      } else {
        changedPaths = changedPins(baseline, check.pins);
        inputs = changedPaths.length === 0 ? "unchanged" : "changed";
        protectedPaths = changedPaths.some((path) => criterion.protected_paths.some((prefix) => within(path, prefix))) ? "changed" : "unchanged";
        if (inputs === "changed") result = "fail";
      }
    }
    this.#append(run.task.id, "note", this.#runnerClass(run), {
      type: "verification",
      phase: "result",
      result,
      call_seq: verdict.call_seq,
      result_seq: resultSeq,
      exit_code: exitCode,
      expected_exit_code: criterion.expect_exit_code,
      protected_paths: protectedPaths,
      inputs,
      changed_paths: changedPaths,
      rejected: verdict.outcome === "reject" ? verdict.detail.reason : null,
    });
    if (result !== "pass") return this.#fail(run, `verification_${result}`);
    // D-377: no closure for a task stopped for good: it fails instead (`#writeClosure` refuses one too).
    const never = this.#planFails(run);
    if (never !== null) return this.#fail(run, never.reason);
    try {
      this.#writeClosure(run, "verified", "pass", this.#verifier);
    } catch (error: unknown) {
      // D-377: a stop for good ends the run in `#continue`, with the stop's reason.
      if (error instanceof NeverRunsAgain) throw error;
      // The closure was refused (§3.4.4): the task never becomes verified, and its trajectory ends in a terminal state.
      this.#setState(run, "failed", "closure_refused", { error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    return this.#outcome(run, this.#setState(run, "verified", "verification_pass"));
  }

  /**
   * Lists the criterion's protected paths through the boundary, every argument a constant the criterion fixed
   * (D-057, D-067). A park parks the task; a rejection fails it, since the verifier then cannot check them.
   */
  async #listProtected(
    run: TaskRun,
    phase: "baseline" | "check",
  ): Promise<{ ok: true; listing: Record<string, unknown>; result_seq: number } | { ok: false; outcome: RunOutcome }> {
    const criterion = run.admission.criterion;
    if (criterion === null) throw new RunnerError(`task ${run.task.id} has no criterion`);
    const args: Record<string, unknown> = {};
    for (const { slot, field, index } of protectedSlots(criterion, this.#registry.entry(criterion.command.capability))) {
      const source = { class: "constant", slot };
      if (index === null) args[field] = source;
      else ((args[field] ??= []) as unknown[])[index] = source;
    }
    const verdict = await this.#authorize(run, { capability: PROTECTED_LISTING.capability, arguments: args }, run.task.sensitivity_floor, "verifier");
    if (verdict.outcome === "park") {
      return { ok: false, outcome: this.#boundaryPark(run, verdict, PROTECTED_LISTING.capability, `protected_${phase}`, { phase: `protected_${phase}` }) };
    }
    if (verdict.outcome === "reject") return { ok: false, outcome: this.#fail(run, "protected_listing_rejected") };
    const performed = await this.#perform(run, verdict.authorization);
    const listing = listingOf(performed.payload);
    this.#append(run.task.id, "note", this.#runnerClass(run), { type: "protected_listing", phase, call_seq: verdict.call_seq, result_seq: performed.seq });
    return { ok: true, listing, result_seq: performed.seq };
  }

  /**
   * Pins the verification scope (§3.4.4 B2, D-097, D-112): the listing, then `sha256sum -z` over the pinned files in
   * batches, every argument a verifier constant. At the baseline the files to hash are fixed from the listing; at the
   * check the same files are hashed again, and the listing shows anything added or removed. Returns the pins, or `null`
   * with the reason the task fails when they could not be taken; a park parks the task.
   */
  async #pin(
    run: TaskRun,
    phase: "baseline" | "check",
  ): Promise<{ ok: true; pins: Record<string, Pin>; failure?: undefined } | { ok: true; pins: null; failure: string } | { ok: false; outcome: RunOutcome }> {
    const criterion = run.admission.criterion;
    if (criterion === null) throw new RunnerError(`task ${run.task.id} has no criterion`);
    const listed_ = await this.#listProtected(run, phase);
    if (!listed_.ok) return listed_;
    if (!listed(listed_.listing)) return { ok: true, pins: null, failure: "protected_listing_failed" };
    const roots = verificationScope(criterion, this.#registry.entry(criterion.command.capability));
    const parsed = parseListing(String(listed_.listing["stdout"]), roots);
    if (!parsed.ok) return this.#pinsFailed(run, phase, parsed.reason);
    if (phase === "baseline") {
      const files = filesToHash(parsed.entries, criterion.outputs);
      if (files.length > MAX_PINNED_FILES) return this.#pinsFailed(run, phase, `the verification scope has more than ${String(MAX_PINNED_FILES)} files to pin`);
      // Fixed now, before the first turn, as part of admission's pins (§5.1); journalled so a rebuilt task hashes the same files.
      // D-364: the replay of the `pin_files` note fixes them for the task.
      this.#append(run.task.id, "note", this.#runnerClass(run), { type: "pin_files", files, data_class: this.#entryClass(run.task.id, listed_.result_seq) });
    }
    const files = run.pinFiles?.files ?? [];
    const hashes = new Map<string, string>();
    for (let start = 0; start < files.length; start += PIN_HASH_BATCH) {
      const argv: unknown[] = hashSlots(criterion, this.#registry.entry(criterion.command.capability))
        .filter((slot) => slot.field === "argv")
        .map((slot) => ({ class: "constant", slot: slot.slot }));
      for (let index = start; index < Math.min(files.length, start + PIN_HASH_BATCH); index += 1) argv.push({ class: "constant", slot: pinFileSlot(index) });
      const args = { program: { class: "constant", slot: "criterion.pin.program" }, argv, cwd: { class: "constant", slot: "criterion.pin.cwd" } };
      const verdict = await this.#authorize(run, { capability: PROTECTED_LISTING.capability, arguments: args }, run.task.sensitivity_floor, "verifier");
      if (verdict.outcome === "park") {
        return { ok: false, outcome: this.#boundaryPark(run, verdict, PROTECTED_LISTING.capability, `pin_${phase}`, { phase: `pin_${phase}` }) };
      }
      if (verdict.outcome === "reject") return this.#pinsFailed(run, phase, `the hashing call was rejected: ${verdict.detail.reason}`);
      const performed = await this.#perform(run, verdict.authorization);
      this.#append(run.task.id, "note", this.#runnerClass(run), { type: "pin_hash", phase, call_seq: verdict.call_seq, result_seq: performed.seq });
      const stdout = performed.payload["stdout"];
      if (typeof stdout === "string") for (const [path, hash] of parseHashes(stdout)) hashes.set(path, hash);
    }
    const pins = pinsOf(parsed.entries, hashes, criterion.outputs);
    this.#append(run.task.id, "note", this.#runnerClass(run), { type: "verification_pins", phase, roots, outputs: criterion.outputs, pins });
    return { ok: true, pins };
  }

  #pinsFailed(run: TaskRun, phase: "baseline" | "check", reason: string): { ok: true; pins: null; failure: string } {
    this.#append(run.task.id, "note", this.#runnerClass(run), { type: "verification_pins", phase, failed: reason });
    return { ok: true, pins: null, failure: "verification_pins_failed" };
  }

  /** The pins taken at admission, read back from the journal so a rebuilt task is checked against the same record. */
  #baselinePins(run: TaskRun): Record<string, Pin> | null {
    let pins: Record<string, Pin> | null = null;
    for (const entry of readTrajectory(this.#layer.root, run.task.id)) {
      if (entry.kind !== "note") continue;
      const note = PinsNote.safeParse(this.#payloadOf(entry.payload_ref));
      if (note.success && note.data.phase === "baseline") pins = note.data.pins;
    }
    return pins;
  }

  /** The closure (§3.4.4), written by the runner and checked against its executing actors at write time. */
  #writeClosure(run: TaskRun, mode: "verified" | "accepted", result: "pass" | "inconclusive", verifier: string): void {
    // D-377: no closure is ever written for a task stopped for good, whoever closes it.
    this.#requireCanRun(run);
    const { task, admission } = run;
    const closure = parseAtBoundary("closure", closureSchemaFor([...run.executingActors]), {
      task_id: task.id,
      criterion_ref: admission.criterion === null ? null : contentAddress(canonicalJson(admission.criterion)),
      criterion_integrity: task.criterion_integrity,
      verification_method: task.verification,
      verification_result: result,
      closure_mode: mode,
      verifier_identity: verifier,
      replay_fidelity: run.provider?.profile.replay_fidelity ?? "none",
      artifacts: [],
      cost_actual: { ...run.session.spent() },
    });
    this.#append(task.id, "note", this.#runnerClass(run), { type: "closure", closure });
  }

  /**
   * Judges one call through the boundary. Only the constants fixed for `actor` are resolvable (§2.6, v0.6 B1): the
   * executing model naming a verifier constant is an unresolved reference, a rejection (§2.7.1).
   */
  async #authorize(run: TaskRun, proposal: unknown, sensitivity: Sensitivity, actor: ConstantActor): Promise<Verdict> {
    const constants: Record<string, AdmittedConstant> = Object.fromEntries(Object.entries(run.admission.constants).filter(([, constant]) => constant.actors.includes(actor)));
    if (actor === "verifier" && run.pinFiles !== null) {
      for (const [index, path] of run.pinFiles.files.entries()) constants[pinFileSlot(index)] = { value: path, data_class: run.pinFiles.data_class, actors: ["verifier"] };
    }
    // §2.2.2 (D-135): the task's checkpointed workspaces are the only reversible ones.
    const base: TaskContext = { task: run.task, constants, synthesis: { sensitivity }, reversible: [...run.checkpoints.keys()] };
    // §2.7.1 C4 (D-113): the paths the call names are resolved where the effect will run, then the boundary judges them.
    const canonical = await this.#resolver.resolve(this.#boundary.pathsToResolve(base, proposal));
    // D-326: an Override's waiver goes with the next call only, and is dropped after it, whatever that call was.
    // D-364: the call's entry, replayed, ends the waiver, whichever actor made it.
    const waiver = actor === "executing" ? run.waiver : undefined;
    const context: TaskContext = { ...base, canonical, ...(waiver === undefined ? {} : { waiver }) };
    // D-372: no call is judged for a task stopped for good, the verifier's included; checked after the last wait.
    this.#requireCanRun(run);
    const verdict = this.#boundary.authorize(context, proposal);
    this.#recordQuarantines();
    return verdict;
  }

  /** Performs an authorized call through the boundary and journals its result (§2.1 `output_class`). */
  async #perform(run: TaskRun, authorization: Authorization, parkDetail: Record<string, unknown> = {}, interruptible = false): Promise<Performed> {
    // D-372: no call is made for a task stopped for good, even one judged before the stop.
    this.#requireCanRun(run);
    const capability = this.#registry.capability(authorization.capability);
    if (capability === undefined) throw new RunnerError(`capability ${authorization.capability} is no longer registered`);
    // The charge is made durable before the effect, so a restart never under-counts a grant (D-066).
    this.#append(RUNNER_RECORD, "note", { sensitivity: "internal", integrity: "derived" }, { type: "grant_charge", grant: authorization.grant, task: run.task.id, call_seq: authorization.call_seq });
    // §3.3 (D-444): a `write` or `irreversible` call's resources are locked before its effect, and stay locked until the
    // task completes, parks, is aborted or reaches its TTL. Every effect passes here, so none runs unlocked.
    await this.#acquireLocks(run, authorization.resources, authorization.call_seq, parkDetail, interruptible);
    this.#requireCanRun(run);
    const started = this.#clock().getTime();
    let result: InvocationResult | null = null;
    let error: string | null = null;
    try {
      result = await this.#boundary.perform(authorization);
    } catch (failure: unknown) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
    const duration = Math.max(0, this.#clock().getTime() - started);
    const rule = capability.output_class;
    let sensitivity = rule.sensitivity === "input" ? authorization.input_class.sensitivity : rule.sensitivity;
    // The output carries what was read: every source the task references (§1.3, D-063).
    for (const source of run.admission.sources) sensitivity = maxSensitivity(sensitivity, source.data_class.sensitivity);
    const integrity: Integrity = compareIntegrity(rule.integrity, authorization.input_class.integrity) <= 0 ? rule.integrity : authorization.input_class.integrity;
    const declared: DataClass = { sensitivity, integrity };
    const stdout = result === null ? null : decodeOutput(result.stdout);
    const stderr = result === null ? null : decodeOutput(result.stderr);
    const payload: Record<string, unknown> =
      result === null
        ? { capability: authorization.capability, adapter: authorization.adapter, error }
        : {
            capability: authorization.capability,
            adapter: authorization.adapter,
            exit_code: result.exitCode,
            signal: result.signal,
            stdout: stdout?.text ?? null,
            stdout_lines: linesOf(stdout?.text ?? null),
            stdout_base64: stdout?.base64 ?? null,
            stderr: stderr?.text ?? null,
            stderr_base64: stderr?.base64 ?? null,
          };
    // §1.4 C2 (D-450, review round 1 F1): the result's class is decided once, here, before it is journalled: what a bound
    // reference to it, the console and the model's context all read is this class.
    const dataClass = await this.#classify(run, declared, payload, "tool_result");
    const seq = this.#append(
      run.task.id,
      "capability_result",
      dataClass,
      { call_seq: authorization.call_seq, ...payload },
      { ...NO_COST, duration_ms: duration },
      authorization.adapter,
      authorization.adapter,
    );
    this.#raiseFloor(run, dataClass.sensitivity, seq);
    return { seq, dataClass, exitCode: result?.exitCode ?? null, payload };
  }

  /** §1.2: reading material raises the task's sensitivity floor, permanently. */
  #raiseFloor(run: TaskRun, exposure: Sensitivity, causeSeq: number): void {
    const from = run.task.sensitivity_floor;
    const to = raiseSensitivityFloor(from, exposure);
    if (to === from) return;
    // D-364: the replay of the note raises it; the note is written at the floor it raises to.
    this.#append(run.task.id, "note", { sensitivity: to, integrity: "derived" }, { type: "sensitivity_floor", from, to, cause_seq: causeSeq });
  }

  /**
   * Parks on a boundary verdict, whoever made the call: the executing model, or the verifier checking the criterion,
   * listing or hashing (§6.2). §8.2 (A2): a scope violation caused by an untrusted value is cleared only by a grant,
   * never by a plain resume, on every one of these paths (D-109). The park names the capability, so a resume can check
   * a grant covers the parked paths, and the source of each value that caused it (§11.1).
   */
  #boundaryPark(run: TaskRun, verdict: Extract<Verdict, { outcome: "park" }>, capability: string, point: CallPoint, extra: Record<string, unknown>): RunOutcome {
    const grantOnly = verdict.detail.reason === "scope_violation" && verdict.detail.untrusted.length > 0;
    return this.#park(
      run,
      verdict.detail.reason,
      this.#entryClass(run.task.id, verdict.call_seq),
      // D-347: the park names the point its call was made at: the model's own call, or one of the verifier's.
      { call_seq: verdict.call_seq, capability, call_point: point, ...extra, detail: verdict.detail, sources: this.#parkSources(run, verdict.call_seq, verdict.detail) },
      grantOnly ? "grant" : null,
    );
  }

  /** §2.7.1 (A4): the limit's worth of consecutive rejections parks `rejection_limit` (overridable, §6.2), naming each one. */
  #rejectionPark(run: TaskRun, marks: readonly { readonly kind: string; readonly seq: number | null }[], dataClass: DataClass, extra: Record<string, unknown>): RunOutcome {
    // D-379: called by the layer, which requires a rejection_limit park of it (D-194); a task stopped for good is never
    // parked, so the run ends here, through `#continue`, failed with the stop's reason.
    this.#requireCanRun(run);
    return this.#park(run, "rejection_limit", dataClass, { limit: run.admission.rejection_limit, rejections: [...marks], ...extra });
  }

  #budgetPark(run: TaskRun, axes: readonly BudgetAxis[], extra: Record<string, unknown> = {}): RunOutcome {
    return this.#park(run, "budget_exceeded", this.#runnerClass(run), { axes, spent: run.session.spent(), budget: run.task.budget, ...extra });
  }

  /** §9 (D-448): what the estate has spent today, the records it could not read, and the axes exhausted; null without an estate. */
  #estateNow(): { readonly spent: EstateSpend; readonly unreadable: readonly string[]; readonly remaining: EstateSpend; readonly exhausted: readonly EstateAxis[] } | null {
    if (this.#estate === undefined) return null;
    const ledger = estateSpent(this.#layer, this.#estate, this.#clock().getTime());
    return { spent: ledger.spent, unreadable: ledger.unreadable, remaining: estateRemaining(this.#estate, ledger), exhausted: estateExhausted(this.#estate, ledger) };
  }

  /**
   * §9 (D-448, review round 1 F1): THE one decision whether the estate stops this task before its next step, for the
   * loop and for the screen alike (D-413): an autonomous task, while the estate is exhausted. A gated task never (§9).
   */
  #estateStops(run: TaskRun): { readonly exhausted: readonly EstateAxis[]; readonly spent: EstateSpend; readonly unreadable: readonly string[] } | null {
    if (run.task.attendance !== "autonomous") return null;
    const now = this.#estateNow();
    return now === null || now.exhausted.length === 0 ? null : now;
  }

  /**
   * §9 (D-448): an exhausted estate parks an autonomous task (`estate_budget_exceeded`, overridable, §6.2), naming the
   * axes, what was spent and the ceiling (and any record it could not read); a gated task is not parked (§9).
   */
  #estatePark(run: TaskRun, extra: Record<string, unknown> = {}): RunOutcome | null {
    const stops = this.#estateStops(run);
    if (stops === null || this.#estate === undefined) return null;
    return this.#park(run, "estate_budget_exceeded", this.#runnerClass(run), { axes: stops.exhausted, estate_spent: stops.spent, estate_budget: { currency: this.#estate.currency, tokens: this.#estate.tokens }, ...(stops.unreadable.length === 0 ? {} : { unreadable: stops.unreadable }), ...extra });
  }

  #park(run: TaskRun, reason: ParkReason, dataClass: DataClass, detail: Record<string, unknown>, remedy: "grant" | null = null, charged: { readonly turns?: number } = {}): RunOutcome {
    // D-377: a task stopped for good is never parked (nothing could resume it): it fails, with the stop's reason.
    const never = this.#planFails(run);
    if (never !== null) return this.#fail(run, never.reason);
    const entryClass = join([dataClass, this.#runnerClass(run)]);
    const { spent, spent_at } = this.#spentNow(run);
    // §8.2 (A2): a park whose only remedy is a grant is not overridden; §8.3: some reasons never are (the shared layer
    // applies them). The layer journals the park; its replay (D-364) parks the task, stops its clock, resets the
    // rejection count (§2.7.1) and sets the spend it records.
    run.session.park(reason, remedy === null, entryClass, RUNNER_ACTOR, { ...(remedy === null ? {} : { remedy }), from: run.task.state, ...detail, spent: { ...spent, turns: spent.turns + (charged.turns ?? 0) }, spent_at });
    return this.#outcome(run, reason);
  }

  /** The limits the shared layer enforces for a task in JUNO's own loop: all four budget axes, wall clock only while running (§3.1, D-025). */
  #limits(task: Task, rejectionLimit: number): SessionLimits {
    return { rejection_limit: rejectionLimit, ttl: task.ttl, budget: task.budget, metered: BUDGET_AXES, clock: "while_running" };
  }

  #fail(run: TaskRun, reason: string): RunOutcome {
    this.#setState(run, "failed", reason);
    return this.#outcome(run, reason);
  }

  /**
   * Journals the task's change of state; answers the reason it recorded. D-377: the one gate every outcome passes when
   * it is written. A task stopped for good reaches no state but `failed`: any other is recorded as `failed`, with the
   * stop's reason and the state it would have reached, whenever the stop arrived. D-364: the replay of the note changes
   * the state, and starts or stops the clock.
   */
  #setState(run: TaskRun, intended: TaskState, intendedReason: string, intendedExtra: Record<string, unknown> = {}): string {
    const stopped = intended === "failed" ? null : (this.#planFails(run)?.reason ?? null);
    const to: TaskState = stopped === null ? intended : "failed";
    const reason = stopped ?? intendedReason;
    const extra = stopped === null ? intendedExtra : { instead_of: intended };
    this.#append(run.task.id, "note", this.#runnerClass(run), { type: "state", from: run.task.state, to, reason, ...extra, ...this.#spentNow(run) });
    return reason;
  }

  /** The task's spend now, and the time it was taken on the runner's clock: what an entry records of it (§3.1, D-364). */
  #spentNow(run: TaskRun): { readonly spent: Spend; readonly spent_at: string } {
    // D-374: one clock reading, for the spend and for the time it records, so a replay that moves its clock by
    // `spent_at` finds exactly the spend recorded with it.
    const at = this.#clock();
    return { spent: run.session.spentAt(at.getTime()), spent_at: at.toISOString() };
  }

  #outcome(run: TaskRun, reason: string | null): RunOutcome {
    return { task_id: run.task.id, state: run.task.state, reason };
  }

  #assemble(run: TaskRun, provider: Provider): ProviderRequest {
    const tools: ToolDefinition[] = this.#registry
      .capabilities()
      .map((capability) => ({ capability: capability.id, interface: capability.interface, slots: slotOffers(capability.interface, run.admission.constants, this.#declaredInstructionValues()) }));
    return { model: provider.profile.model, context: run.context.map((entry) => entry.item), tools };
  }

  /**
   * The instruction-field values the model must not be shown in the runner's own messages (D-075): every allowed value
   * of every registered instruction field that is an enum. If an instruction field takes free text, any constant could
   * fill it, so every constant's value is hidden too. Longest first, so no value is left half-hidden.
   */
  #instructionValues(run: TaskRun): string[] {
    const values = new Set<string>(this.#declaredInstructionValues());
    let freeText = false;
    for (const capability of this.#registry.capabilities()) {
      for (const field of Object.values(capability.interface)) if (field.role === "instruction" && field.type.kind !== "enum") freeText = true;
    }
    if (freeText) for (const constant of Object.values(run.admission.constants)) if (typeof constant.value === "string" && constant.value.length > 0) values.add(constant.value);
    return [...values].sort((a, b) => b.length - a.length);
  }

  /** Every allowed value of every registered instruction field that is an enum: what the registry declares as instruction values. */
  #declaredInstructionValues(): Set<string> {
    const values = new Set<string>();
    for (const capability of this.#registry.capabilities()) {
      for (const field of Object.values(capability.interface)) {
        if (field.role === "instruction" && field.type.kind === "enum") for (const value of field.type.values) values.add(value);
      }
    }
    return values;
  }

  /**
   * The criterion as the model is shown it: plain words saying what will be checked (D-087), never a call or anything
   * shaped like one, and never an instruction-field value (D-075). Data-field values appear as admitted.
   */
  #shownCriterion(run: TaskRun): string | null {
    const criterion = run.admission.criterion;
    if (criterion === null) return null;
    const entry = this.#registry.entry(criterion.command.capability);
    const fields = entry?.capability.interface ?? {};
    // The criterion's own non-data values are hidden too, whatever the registry declares (fail-closed).
    const own = Object.entries(criterion.command.arguments)
      .filter(([field]) => fields[field]?.role !== "data")
      .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
      .filter((value): value is string => typeof value === "string" && value.length > 0);
    const hidden = [...new Set([...this.#instructionValues(run), ...own])].sort((a, b) => b.length - a.length);
    return describeCriterion(criterion, entry, hidden);
  }

  /** Runner-written facts: never more trusted than `derived`, so no bound reference can lift text into an instruction field through them. */
  #runnerClass(run: TaskRun): DataClass {
    return { sensitivity: run.task.sensitivity_floor, integrity: "derived" };
  }

  #entryClass(taskId: string, seq: number): DataClass {
    const entry = readTrajectory(this.#layer.root, taskId).find((candidate) => candidate.seq === seq);
    if (entry === undefined) throw new RunnerError(`task ${taskId} has no entry ${String(seq)}`);
    return entry.data_class;
  }

  #append(
    taskId: string,
    kind: EntryDraft["kind"],
    dataClass: DataClass,
    payload: unknown,
    cost: EntryDraft["cost"] = NO_COST,
    actor: string = RUNNER_ACTOR,
    provider: string | null = null,
  ): number {
    // D-380: nothing the runner writes takes a task stopped for good one step further, whenever the stop arrived: into
    // its record, only its failure and the record of a refusal are ever written after the stop. Anything else ends the
    // run where it was, and resume, the start and the run loop make that the task's failure.
    const held = this.#runs.get(taskId);
    if (held !== undefined && !writableWhenStopped(kind, payload)) this.#requireCanRun(held);
    return this.#write(taskId, kind, dataClass, payload, cost, actor, provider);
  }

  /**
   * D-341, D-357, D-409: the one place the record of a refusal (an Override's, a steer's) is written. In the task's own
   * record when the journal holds it and it can take the note, whatever the task's state (D-380); otherwise (no such
   * task, or a record that cannot be read or written) in the runner's own record, naming the task. A refusal is never
   * left unrecorded while the journal can record anything; one that cannot be journalled at all is still a refusal.
   */
  #journalRefusal(target: string | null, refusal: { readonly type: Extract<z.infer<typeof RunnerRecordEntry>["type"], `${string}_refused`>; readonly surface: string; readonly why: string; readonly park_seq?: number }): void {
    if (target !== null && !target.startsWith(RESERVED_ID_PREFIX)) {
      try {
        if (readTrajectory(this.#layer.root, target).length > 0) {
          this.#appendRefusal(target, refusal);
          return;
        }
      } catch {
        // A record that cannot be read or written: the runner's own record holds the refusal.
      }
    }
    try {
      this.#append(RUNNER_RECORD, "note", { sensitivity: "internal", integrity: "derived" }, { type: refusal.type, task: target ?? "(none)", surface: refusal.surface, why: refusal.why });
    } catch {
      // A refusal that cannot be journalled is still a refusal.
    }
  }

  /** D-380: the record of a refusal (D-341): written into a task's record whatever its state, its stop included. */
  #appendRefusal(taskId: string, payload: Record<string, unknown>): number {
    return this.#write(taskId, "note", { sensitivity: "internal", integrity: "derived" }, payload);
  }

  #write(taskId: string, kind: EntryDraft["kind"], dataClass: DataClass, payload: unknown, cost: EntryDraft["cost"] = NO_COST, actor: string = RUNNER_ACTOR, provider: string | null = null): number {
    this.#requireOpen();
    // Every record goes through the shared session layer (D-194).
    return this.#layer.append(taskId, kind, dataClass, payload, { actor, provider, cost });
  }

  /** Adds an item to the task's context and journals it, so a rebuilt task sends exactly the same context (D-066). */
  async #pushContext(run: TaskRun, item: ContextItem, dataClass: DataClass): Promise<void> {
    // §1.4 C2 (D-450): content entering the context was classified where it first got its class (a tool result, a turn,
    // a steer), and its entry here copies that class. The same one function runs here once more as a backstop, for the
    // runner's own messages; for content classified at its source it changes nothing (it only ever raises).
    const classed = await this.#classify(run, dataClass, item.content, item.role);
    // D-364: the replay of the note adds it to the context.
    const seq = this.#append(run.task.id, "note", join([classed, this.#runnerClass(run)]), { type: "context", item, data_class: classed });
    if (classed.sensitivity !== dataClass.sensitivity) this.#raiseFloor(run, classed.sensitivity, seq);
  }

  /**
   * §1.4 C2 (D-413, D-450): THE class of content `value` declared at `declared`: raised to secret on a pattern's hit,
   * recorded as a classification_contradiction that names the patterns, never the value. Never lower, never more trusted.
   */
  async #classify(run: TaskRun, declared: DataClass, value: unknown, role: string): Promise<DataClass> {
    // D-456: asked of the worker, within its deadline; meanwhile every other task keeps running. A scan that reached its
    // deadline or failed answers secret (never lower), and that is journalled too, never "no secret".
    const classified = await this.#scan(declared, value);
    if (classified.raised) this.#recordContradiction(run, declared, classified.dataClass, classified.hits, role, classified.scan);
    else if (classified.scan !== "scanned") this.#append(run.task.id, "note", this.#runnerClass(run), { type: "content_scan", scan: classified.scan, role, declared, class: classified.dataClass });
    return classified.dataClass;
  }

  #recordContradiction(run: TaskRun, declared: DataClass, raised: DataClass, patterns: readonly string[], role: string, scan: string): void {
    this.#append(run.task.id, "classification_contradiction", this.#runnerClass(run), { source: "secret_detector", declared, raised_to: raised, patterns, role, ...(scan === "scanned" ? {} : { scan }) });
  }

  /** The park entry the task is parked on, with the call it stopped at (D-364: as the replay derived it). */
  #lastPark(run: TaskRun): LastPark | null {
    return run.park;
  }

  /** A park entry as resume reads it (§6.3, §8.2); a park it cannot read is never overridable (fail-closed). */
  #parkOf(seq: number, body: unknown): LastPark {
    const parsed = ParkRecord.safeParse(body);
    if (!parsed.success) {
      const reason = typeof body === "object" && body !== null && typeof (body as Record<string, unknown>)["reason"] === "string" ? ((body as Record<string, unknown>)["reason"] as ParkReason) : ("unreadable" as ParkReason);
      return { seq, reason, tool_call: null, overridable: false, remedy: null, capability: null, outside: [] };
    }
    const payload = parsed.data;
    return {
      seq,
      reason: payload.reason,
      tool_call: payload.tool_call ?? null,
      // Fail-closed: a park recorded as not overridable stays so, whatever its reason (§8.2, §8.3).
      overridable: payload.overridable !== false && !NON_OVERRIDABLE.has(payload.reason),
      remedy: payload.remedy ?? null,
      capability: payload.capability ?? null,
      outside: [
        ...new Map(
          (payload.detail?.grants ?? []).flatMap((item) => (item.outside ?? []).map((violation) => [violation.path, { path: violation.path, unresolved: violation.unresolved !== undefined }] as const)),
        ).values(),
      ],
    };
  }

  /**
   * §11.1 (v0.6 A3, v0.6.1 V6-8): for every value that caused a boundary park, its provenance class, its integrity, and
   * where it came from (D-110). A `bound` value names the entry it was bound to; a `constant` names the admission entry
   * and its slot; a `synthesized` value cannot be traced without comparing contents (invariant 7), so it lists the
   * untrusted entries in the model's context since the last operator input as possible sources.
   */
  #parkSources(run: TaskRun, callSeq: number, detail: ParkDetail): Record<string, unknown>[] {
    const call = CallRecord.parse(this.#payloadOf(this.#entryAt(run.task.id, callSeq).payload_ref));
    const causing = causingArguments(detail, call.arguments);
    const admissionSeq = readTrajectory(this.#layer.root, run.task.id)[0]?.seq ?? null;
    const lastOperator = run.context.findLastIndex((entry) => entry.data_class.integrity === "operator");
    const possible = run.context
      .slice(lastOperator + 1)
      // Content the model read, not its own turns: those are what it composed, including the value being traced.
      .filter((entry) => entry.data_class.integrity === "untrusted" && entry.item.role !== "assistant")
      .map((entry) => ({ entry: sourceSeqOf(entry), context_entry: entry.seq, role: entry.item.role }));
    return causing.map((argument) => {
      const record = call.arguments.find((item) => item.argument === argument);
      const unresolved = call.unresolved.find((item) => item.argument === argument);
      if (record === undefined) {
        // No established value: an unresolved reference (judged untrusted, D-048) or a value with no provenance (D-054).
        return { argument, class: unresolved?.class ?? "none", integrity: "untrusted", source: { kind: unresolved === undefined ? "no_provenance" : "unresolved" } };
      }
      const base = { argument, class: record.class, integrity: record.integrity };
      if (record.origin.class === "bound") return { ...base, source: { kind: "entry", entry: record.origin.bound_to, binding_entry: record.origin.binding_entry } };
      if (record.origin.class === "constant") return { ...base, source: { kind: "admission", entry: admissionSeq, slot: record.origin.slot } };
      return { ...base, source: { kind: "possible_sources", since_operator_input: lastOperator < 0 ? null : (run.context[lastOperator]?.seq ?? null), entries: possible } };
    });
  }

  #entryAt(taskId: string, seq: number): TrajectoryEntry {
    const entry = readTrajectory(this.#layer.root, taskId).find((candidate) => candidate.seq === seq);
    if (entry === undefined) throw new RunnerError(`task ${taskId} has no entry ${String(seq)}`);
    return entry;
  }

  /**
   * The parked out-of-scope paths no usable grant among `grants` covers for the parked capability (§8.2, D-109). A path
   * that had no canonical form when it parked is resolved again now (§2.7.1 C4, D-114): a grant can cover only a
   * canonical path, so one that still cannot be resolved is never covered.
   */
  async #uncoveredByGrants(run: TaskRun, grants: readonly string[], park: LastPark): Promise<string[]> {
    if (park.capability === null || park.outside.length === 0) return ["the parked values (the park does not name them)"];
    const covering = this.#grants.coverage({ principal: run.task.principal, grants }, park.capability, this.#clock()).covering;
    const covered = (path: string): boolean => covering.some((grant) => grant.resource_scope.some((selector) => selector.kind === "path" && pathWithin(path, selector.prefix)));
    const unresolved = park.outside.filter((item) => item.unresolved).map((item) => item.path);
    const now = await this.#resolver.resolve(unresolved);
    return park.outside
      .filter((item) => {
        if (!item.unresolved) return !covered(item.path);
        const answer = now.get(item.path);
        return answer === undefined || !answer.ok || !covered(answer.canonical);
      })
      .map((item) => item.path);
  }

  #payloadOf(ref: string): unknown {
    const blob = readPayload(this.#layer.root, ref);
    if (blob.status !== "present") throw new RunnerError(`payload ${ref} is ${blob.status}`);
    return JSON.parse(decoder.decode(blob.bytes));
  }

  /**
   * Rebuilds a task from its journal alone (§3.4.5, D-066). A journal that does
   * not verify is never resumed: the task is failed, and the failure recorded
   * in the runner's own record, since nothing can be appended to a broken chain
   * (D-056). A task the journal shows still running was interrupted by a crash;
   * it is failed `runner_interrupted`, because an effect may have happened that
   * its trajectory does not show.
   */
  #load(id: string): { ok: true; run: TaskRun } | { ok: false; reason: string } {
    let entries: readonly TrajectoryEntry[];
    try {
      entries = readTrajectory(this.#layer.root, id);
    } catch (error: unknown) {
      if (!(error instanceof JournalIntegrityError)) throw error;
      this.#journalVerifies(id, error);
      return { ok: false, reason: "journal_unverifiable" };
    }
    // §3.4.5: rebuilt from the journal; the shared layer reopens the session (D-194).
    const run = this.#replay(id, entries, (record) => this.#layer.restore(id, this.#limits(record.task, record.rejection_limit), { mode: "own_loop", admittedAt: Date.parse(record.admitted_at), spent: { ...NO_SPEND }, now: () => this.#clock().getTime() }));
    this.#runs.set(id, run);
    if (run.task.state === "running") {
      this.#fail(run, "runner_interrupted");
      // §3.3 (D-444): the run that held its locks is gone; the release is journalled, so the replay holds none.
      this.#releaseLocks(run);
      return { ok: false, reason: "runner_interrupted" };
    }
    return { ok: true, run };
  }

  /**
   * D-364: THE replay of a task's journal: the task as admitted, then `#reduce` over every later entry, in order. A
   * rebuild (`#load`), a fresh replay (`replayState`) and the running task itself (every entry it writes, as it is
   * written) all derive the task's state by it, and by nothing else.
   */
  #replay(id: string, entries: readonly TrajectoryEntry[], session: (record: z.infer<typeof AdmissionRecord>) => GovernedSession): TaskRun {
    const [first] = entries;
    if (first === undefined) throw new RunnerError(`task ${id} has no trajectory`);
    const run = this.#initialRun(id, first, this.#payloadOf(first.payload_ref), session);
    for (const entry of entries.slice(1)) this.#reduce(run, entry, this.#payloadOf(entry.payload_ref));
    return run;
  }

  /** The task as its admission entry records it (§5): the start of every replay (D-364). */
  #initialRun(id: string, first: TrajectoryEntry, payload: unknown, session: (record: z.infer<typeof AdmissionRecord>) => GovernedSession): TaskRun {
    const admitted = AdmissionRecord.safeParse(payload);
    if (first.kind !== "note" || !admitted.success) throw new RunnerError(`task ${id}'s trajectory does not start with its admission`);
    const record = admitted.data;
    const opened = session(record);
    // D-370: the task's time limit runs from the admission time its journal records (§6.4), and from nothing else: a
    // session timed otherwise is never held, whoever opened it (admission, a rebuild or a fresh replay).
    if (opened.admittedAt !== Date.parse(record.admitted_at)) throw new RunnerError(`task ${id}'s session is timed from ${new Date(opened.admittedAt).toISOString()}, not from the admission time its journal records (${record.admitted_at})`);
    const admission: AdmittedTask = {
      task: record.task,
      constants: record.constants,
      criterion: record.criterion,
      provider: record.provider_profile,
      sources: record.sources,
      warnings: record.warnings,
      rejection_limit: record.rejection_limit,
      reversible_workspaces: record.reversible_workspaces,
    };
    return {
      task: record.task,
      waiver: undefined,
      admission,
      provider: this.#providers.find((candidate) => candidate.profile.id === record.provider) ?? null,
      admissionClass: first.data_class,
      session: opened,
      context: [],
      executingActors: new Set([RUNNER_ACTOR, ENFORCEMENT_ACTOR]),
      turns: 0,
      pinFiles: null,
      checkpoints: new Map(),
      steers: [],
      lastResultSeq: -1,
      closing: false,
      park: null,
      locks: [],
      released: [],
      blockedSince: null,
    };
  }

  /**
   * D-364: what one journal entry changes in the task's state; the one place any of it changes. It judges nothing: it
   * reads what the entry records, whoever wrote it (the runner, the boundary, the shared layer), and derives from it.
   */
  #reduce(run: TaskRun, entry: TrajectoryEntry, payload: unknown): void {
    const body: Record<string, unknown> = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
    const setTask = (change: Partial<Task>): void => {
      run.task = TaskSchema.parse({ ...run.task, ...change });
    };
    // The time the entry's spend was taken, on the runner's clock (`spent_at`); the entry's own time for one written
    // before D-364. The replay's wall clock moves by these recorded times, never by when it is replayed.
    const at = typeof body["spent_at"] === "string" ? Date.parse(body["spent_at"]) : Date.parse(entry.timestamp);
    const enter = (state: TaskState): void => {
      setTask({ state, runtime_substate: state === "running" ? "active" : null });
      // §3.1, D-025: the wall clock counts only while the task runs.
      if (state === "running") run.session.startClock(at);
      else run.session.stopClock(at);
      // D-360: a closure being decided ends with any change of state, or a park.
      run.closing = false;
      // §3.3: `blocked` is a sub-state of running; any change of state ends it.
      run.blockedSince = null;
    };
    const spent = SpendRecord.safeParse(body["spent"]);
    // The spend an entry records is the task's spend as of that entry (§3.1).
    if (spent.success) run.session.setSpent({ ...spent.data }, at);
    switch (entry.kind) {
      case "turn": {
        run.turns += 1;
        run.executingActors.add(entry.actor);
        // §3.1: a turn is charged as its entry records it.
        run.session.charge({ turns: 1, tokens: entry.cost.tokens_in + entry.cost.tokens_out + entry.cost.tokens_cached, currency: entry.cost.currency });
        const response = body["response"] as { tool_calls?: unknown } | null | undefined;
        // §2.7.1, D-102: a turn the runner cannot read counts as one rejection.
        if (response === null) run.session.noteRejection({ kind: "unreadable_turn", seq: entry.seq });
        // D-362: a turn that claimed done (no tool calls) is a safe checkpoint.
        else if (Array.isArray(response?.tool_calls) && response.tool_calls.length === 0) run.lastResultSeq = Math.max(run.lastResultSeq, entry.seq);
        return;
      }
      case "capability_call": {
        // D-326: an Override's waiver goes with the next call only, whatever that call was.
        run.waiver = undefined;
        const outcome = (body["verdict"] as { outcome?: unknown } | undefined)?.outcome;
        // §2.7.1: a rejected call counts one rejection; the count resets when a call proceeds.
        if (outcome === "reject") run.session.noteRejection({ kind: "call", seq: entry.seq });
        else if (outcome === "proceed") run.session.clearRejections();
        return;
      }
      case "capability_result":
        run.executingActors.add(entry.actor);
        // D-284, D-359: the safe checkpoint follows the last journalled result.
        run.lastResultSeq = Math.max(run.lastResultSeq, entry.seq);
        return;
      case "steer": {
        // §7.4 rule 4: a steer received waits, in the order it arrived, until it is applied or dropped.
        const { status: _status, ...received } = body;
        void _status;
        run.steers.push({ steer: SteerSchema.parse(received), seq: entry.seq });
        return;
      }
      case "abandon":
        // D-360: a steer interrupted the step; no Override's waiver outlives it.
        run.waiver = undefined;
        return;
      case "park":
        run.park = this.#parkOf(entry.seq, body);
        run.waiver = undefined;
        // §2.7.1: a park clears the rejection count.
        run.session.clearRejections();
        enter("parked");
        return;
      case "resume": {
        const grants = [...run.task.grants];
        for (const grant of asStrings(body["added_grants"])) if (!grants.includes(grant)) grants.push(grant);
        for (const grant of asStrings(body["removed_grants"])) if (grants.includes(grant)) grants.splice(grants.indexOf(grant), 1);
        setTask({ grants });
        // D-364: the waiver an Override's resume carries, and no other.
        run.waiver = body["waiver"] === undefined ? undefined : (body["waiver"] as TaskRun["waiver"]);
        // §2.7.1: the rejection count resets on resume.
        run.session.clearRejections();
        enter("running");
        return;
      }
      case "note":
        break;
      default:
        return;
    }
    // D-203, D-369, D-419: a stop for good (a `stopped` note, or a `state: failed` for `anchor_unavailable`), folded into
    // the session's own stop by the shared layer's one fold (`ownStopStep`), so the own loop and the layer cannot judge
    // one differently.
    run.session.noteEntry(entry, payload);
    switch (body["type"]) {
      case "state":
        if (typeof body["to"] === "string") {
          run.waiver = undefined;
          enter(TaskStateSchema.parse(body["to"]));
        }
        return;
      case "sensitivity_floor":
        if (typeof body["to"] === "string") setTask({ sensitivity_floor: SensitivitySchema.parse(body["to"]) });
        return;
      case "context": {
        const item = Replayed.parse(body).item;
        const dataClass = DataClassSchema.safeParse(body["data_class"]);
        if (item !== undefined && dataClass.success) run.context.push({ item: item as ContextItem, data_class: dataClass.data, seq: entry.seq });
        return;
      }
      case "pin_files": {
        const pinned = PinFilesNote.parse(body);
        run.pinFiles = { files: pinned.files, data_class: pinned.data_class };
        return;
      }
      case "checkpoint": {
        const taken = CheckpointNote.parse(body);
        run.checkpoints.set(taken.root, taken.checkpoint);
        return;
      }
      case "steer_applied":
      case "steer_dropped": {
        // §7.4 rule 2: a steer only removes grants the task holds; it is no longer pending.
        const removed = asStrings(body["removed_grants"]);
        if (removed.length > 0) setTask({ grants: run.task.grants.filter((grant) => !removed.includes(grant)) });
        run.steers = run.steers.filter((pending) => pending.steer.id !== body["steer"]);
        run.waiver = undefined;
        return;
      }
      case "verification":
        if (body["phase"] === "start") run.closing = true;
        return;
      case "override_not_applied":
        run.waiver = undefined;
        return;
      case "anchoring":
        run.session.noteAnchoring();
        return;
      // §3.3 (D-444): the task's locks, and whether it waits for them, are what these notes record.
      case "locked":
        run.locks = [...run.locks, ...resourcesOf(body["resources"])];
        return;
      case "blocked":
        if (run.task.state === "running") setTask({ runtime_substate: "blocked" });
        run.blockedSince = typeof body["since"] === "string" ? Date.parse(body["since"]) : at;
        return;
      case "unblocked":
        if (run.task.state === "running") setTask({ runtime_substate: "active" });
        run.blockedSince = null;
        return;
      case "locks_released":
        run.released = resourcesOf(body["resources"]);
        run.locks = [];
        return;
      default:
        return;
    }
  }

  /** D-364: every entry written to a task this runner holds is applied to it as it is written. */
  #observe(entry: TrajectoryEntry, bytes: Uint8Array): void {
    const run = this.#runs.get(entry.task_id);
    if (run === undefined) return;
    const payload: unknown = JSON.parse(decoder.decode(bytes));
    this.#reduce(run, entry, payload);
    // §9.1 (D-448): a resumed task's first model turn, a park, or a change of its state (its end) lets recovery go on.
    const type = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)["type"] : undefined;
    if (entry.kind === "turn" || entry.kind === "park" || (entry.kind === "note" && type === "state")) this.#firstTurn.get(entry.task_id)?.();
  }

  /**
   * The task of `id` as this runner holds it, rebuilt from its journal when it does not yet (§3.4.5, D-367): a runner
   * restarted between two steps acts on a task exactly as the one that never stopped. Undefined for an id whose journal
   * holds no task admitted in JUNO's own loop, or does not verify.
   */
  #held(id: string): TaskRun | undefined {
    const held = this.#runs.get(id);
    if (held !== undefined) return held;
    // D-432: a task whose record was found damaged is held like any other (a restart changes nothing, D-365); THE rule keeps
    // it stopped for good. One whose record cannot be read now is no task this runner can hold (below).
    if (id.startsWith(RESERVED_ID_PREFIX)) return undefined;
    try {
      const first = readTrajectory(this.#layer.root, id)[0];
      if (first?.kind !== "note" || !AdmissionRecord.safeParse(this.#payloadOf(first.payload_ref)).success) return undefined;
    } catch {
      // A record that cannot be read here is no task this runner can hold; resume reports why (D-056).
      return undefined;
    }
    // D-389: a task whose run was cut short is not rebuilt by a read, a screen or an Override: rebuilding it would fail
    // it, and only resume executes that plan. The plan, read from its journal, says so first wherever it is shown. Any
    // other task (one past its time limit or stopped for good included) is rebuilt with nothing written, so a restarted
    // runner holds it exactly as one that never stopped does (D-367, D-374).
    const plan = this.#plan(id);
    if (plan.kind === "fail" && plan.reason === "runner_interrupted") return undefined;
    this.#load(id);
    return this.#runs.get(id);
  }

  /**
   * D-365: the state of a task this runner holds, every field the replay derives, in one comparable form. Undefined for
   * a task it does not hold.
   */
  derivedState(id: string, at?: number): DerivedState | undefined {
    const run = this.#runs.get(id);
    return run === undefined ? undefined : snapshotOf(run, this.#stopOf(run), at);
  }

  /**
   * D-365: the same state, from a fresh replay of the task's journal as it stands: nothing is registered, written or
   * held by it. Undefined when the journal holds no task of that id admitted in JUNO's own loop.
   */
  replayState(id: string, at?: number): DerivedState | undefined {
    const entries = readTrajectory(this.#layer.root, id);
    const first = entries[0];
    if (first === undefined || first.kind !== "note" || !AdmissionRecord.safeParse(this.#payloadOf(first.payload_ref)).success) return undefined;
    const run = this.#replay(id, entries, (record) => this.#layer.detachedSession(id, this.#limits(record.task, record.rejection_limit), { mode: "own_loop", admittedAt: Date.parse(record.admitted_at), spent: { ...NO_SPEND }, now: () => this.#clock().getTime() }));
    return snapshotOf(run, this.#stopOf(run), at);
  }


  /**
   * Failed tasks survive a restart (D-066). Grant charges do too, through the
   * shared session layer (D-201).
   */
  #rebuildRunnerRecord(): void {
    for (const entry of readTrajectory(this.#layer.root, RUNNER_RECORD)) {
      // D-416: the anchoring layer's note of a failed anchoring of this record (D-203) is the layer's, not the runner's:
      // a start reads past it. Any other entry the runner cannot read is refused, as before.
      const payload = this.#payloadOf(entry.payload_ref);
      if (layerNote(entry, payload)) continue;
      const record = RunnerRecordEntry.safeParse(payload);
      if (!record.success) throw new RunnerError(`the runner record at ${RUNNER_RECORD} entry ${String(entry.seq)} is not readable`);
      // D-201: every grant's use count is rebuilt by the shared session layer, for every mode, from the calls the journal
      // shows each grant authorized (`requireGrants`, in the constructor). The `grant_charge` notes stay as the runner's
      // record that a charge was durable before its effect (D-066); they are no longer a second count.
      if (record.data.type === "task_failed") {
        this.#failedNoted.add(record.data.task);
        // D-432: a journal written before D-428 kept no observation; the layer's one observer takes it now.
        if (record.data.reason === "journal_unverifiable") this.#layer.observeRecordedDamage(record.data.task);
      }
    }
  }

  /** Records every quarantine the registry holds that the runner has not yet recorded (D-064). */
  #recordQuarantines(): void {
    for (const capability of this.#registry.capabilities()) {
      for (const adapter of capability.providers) {
        const evidence = this.#registry.quarantined(capability.id, adapter);
        const key = JSON.stringify([capability.id, adapter]);
        if (evidence === undefined || this.#recordedQuarantines.has(key)) continue;
        this.#append(REGISTRY_RECORD, "note", { sensitivity: "internal", integrity: "derived" }, { type: "quarantine", ...evidence });
        this.#recordedQuarantines.add(key);
      }
    }
  }

  /** A quarantine is permanent: the ones recorded before a restart are applied again at start (D-064). */
  #reapplyQuarantines(): void {
    for (const entry of readTrajectory(this.#layer.root, REGISTRY_RECORD)) {
      const blob = readPayload(this.#layer.root, entry.payload_ref);
      if (blob.status !== "present") throw new RunnerError(`the quarantine record at ${REGISTRY_RECORD} entry ${String(entry.seq)} is ${blob.status}`);
      const payload: unknown = JSON.parse(decoder.decode(blob.bytes));
      // D-419 (as D-416 for the runner's record): the anchoring layer's note of a failed anchoring of this record is the
      // layer's, not a quarantine: a start reads past it. Any other entry it cannot read is refused, as before.
      if (layerNote(entry, payload)) continue;
      const record = QuarantineRecord.safeParse(payload);
      if (!record.success) throw new RunnerError(`the quarantine record at ${REGISTRY_RECORD} entry ${String(entry.seq)} is not readable`);
      const { capability, adapter, observation } = record.data;
      this.#registry.quarantine({ capability, adapter, observation });
      this.#recordedQuarantines.add(JSON.stringify([capability, adapter]));
    }
  }
}

/** D-365: every field of a task's state that the replay derives, as plain data that two states compare by. */
export type DerivedState = {
  readonly task: Task;
  readonly waiver: TaskContext["waiver"] | null;
  readonly context: readonly { readonly item: ContextItem; readonly data_class: DataClass; readonly seq: number }[];
  readonly executing_actors: readonly string[];
  readonly turns: number;
  readonly pin_files: { readonly files: readonly string[]; readonly data_class: DataClass } | null;
  readonly checkpoints: readonly (readonly [string, string])[];
  readonly steers: readonly { readonly id: string; readonly seq: number; readonly intent: string; readonly timing: string }[];
  readonly last_result_seq: number;
  readonly closing: boolean;
  readonly park: LastPark | null;
  readonly spent: Spend;
  readonly clock_running: boolean;
  readonly rejections: readonly { readonly kind: string; readonly seq: number | null }[];
  readonly stopped: string | null;
  readonly anchoring_noted: boolean;
  /** When the session's time limit runs from (§6.4): the admission time the journal records (D-370). */
  readonly admitted_at: number;
  /** The limits the session enforces: budget, TTL, rejection limit, metered axes and clock (§3.1, §2.7.1, §6.4). */
  readonly limits: unknown;
  /** §3.3, §6.3 (D-444): the resources it holds locked, those its last release named, and since when it is blocked. */
  readonly locks: readonly Resource[];
  readonly released: readonly Resource[];
  readonly blocked_since: number | null;
};

/**
 * The state, its spend taken at `at` (one clock reading for a live task and its replay, D-374), else now; its stop for
 * good as `#stopOf` reads it (D-410).
 */
function snapshotOf(run: TaskRun, stopped: string | null, at?: number): DerivedState {
  return JSON.parse(
    JSON.stringify({
      task: run.task,
      waiver: run.waiver ?? null,
      context: run.context,
      executing_actors: [...run.executingActors].sort(),
      turns: run.turns,
      pin_files: run.pinFiles,
      checkpoints: [...run.checkpoints.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      steers: run.steers.map((pending) => ({ id: pending.steer.id, seq: pending.seq, intent: pending.steer.intent, timing: pending.steer.timing })),
      last_result_seq: run.lastResultSeq,
      closing: run.closing,
      park: run.park,
      spent: at === undefined ? run.session.spent() : run.session.spentAt(at),
      clock_running: run.session.clockRunning,
      rejections: run.session.rejections,
      stopped,
      anchoring_noted: run.session.anchoringNoted,
      admitted_at: run.session.admittedAt,
      limits: run.session.limits,
      locks: run.locks,
      released: run.released,
      blocked_since: run.blockedSince,
    }),
  ) as DerivedState;
}

const ResourceRecord = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("path"), path: z.string() }),
  z.strictObject({ kind: z.literal("exact"), key: z.string() }),
  z.strictObject({ kind: z.literal("unresolved"), capability: z.string() }),
]);

/** The resources a lock note records (D-444); a list that cannot be read is read as one unresolved resource (fail-closed). */
function resourcesOf(value: unknown): Resource[] {
  const parsed = z.array(ResourceRecord).safeParse(value);
  return parsed.success ? parsed.data : [{ kind: "unresolved", capability: "(unreadable)" }];
}

function sameResource(a: Resource, b: Resource): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The strings of a list a journal entry records; anything else is no string. */
function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * What the protected-path comparison looks at: the listing itself (exit code and stdout, or the error when
 * the program could not start). Not stderr, which carries the container runtime's own messages and differs
 * on every run (D-067).
 */
function listingOf(payload: Record<string, unknown>): Record<string, unknown> {
  return { exit_code: payload["exit_code"] ?? null, stdout: payload["stdout"] ?? null, stdout_base64: payload["stdout_base64"] ?? null, error: payload["error"] ?? null };
}

/** Whether a listing actually listed the paths: the program ran, exited 0, and printed text. */
function listed(listing: Record<string, unknown>): boolean {
  return listing["error"] === null && listing["exit_code"] === 0 && typeof listing["stdout"] === "string";
}

type Constants = AdmittedTask["constants"];

/** The constant slots offered to the executing model: the operator's, never the verifier's (D-075). */
export function offeredConstants(constants: Constants): string[] {
  // Only constants fixed for the executing actor (§2.6, v0.6 B1); a criterion slot never is (D-075, D-111).
  return Object.entries(constants)
    .filter(([slot, constant]) => constant.actors.includes("executing") && !slot.startsWith(VERIFIER_SLOT_PREFIX))
    .map(([slot]) => slot)
    .sort();
}

/** Whether a constant's value fits a field's scalar type: the same kinds the call schema checks, a path being absolute. */
function fits(type: Exclude<FieldType, { kind: "list" | "map" }>, value: unknown): boolean {
  switch (type.kind) {
    case "enum":
      return typeof value === "string" && type.values.includes(value);
    case "path":
      return typeof value === "string" && value.startsWith("/");
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
  }
}

/**
 * The slot names offered for each field of a capability (D-075, D-077). A constant's role comes from the registry's
 * declarations: a constant whose value is an allowed value of a declared instruction field (a program) has the
 * instruction role; every other constant has the data role. An instruction field is offered the instruction-role
 * constants whose value fits it; a data field (or the items of a list, the values of a map) only the data-role
 * constants whose value fits it, so a program constant is never offered for argv. Offering is not permission: the
 * boundary judges whatever the model sends, named slot or not.
 */
export function slotOffers(
  fields: Readonly<Record<string, { readonly type: FieldType; readonly role: string }>>,
  constants: Constants,
  instructionValues: ReadonlySet<unknown>,
): Record<string, string[]> {
  const offered = offeredConstants(constants);
  return Object.fromEntries(
    Object.entries(fields).map(([field, { type, role }]) => {
      const scalar = type.kind === "list" ? type.items : type.kind === "map" ? type.values : type;
      const wanted = role === "instruction";
      return [field, offered.filter((slot) => instructionValues.has(constants[slot]?.value) === wanted && fits(scalar, constants[slot]?.value))];
    }),
  );
}

/** The most of an unreadable answer the journal keeps (D-077). */
export const MAX_UNREAD_CHARS = 16_384;

/** An unreadable provider answer as bounded text for the journal. */
export function unreadText(raw: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(raw) ?? String(raw);
  } catch {
    text = String(raw);
  }
  return text.length > MAX_UNREAD_CHARS ? `${text.slice(0, MAX_UNREAD_CHARS)}...(truncated, ${String(text.length)} characters)` : text;
}

/** What a hidden value is replaced with in the runner's messages (D-075). */
export const HIDDEN_VALUE = "(a value hidden by the runner; name a constant by slot)";

/** Replaces every occurrence of the given values in every string of a message (keys included). */
export function hideValues<T>(message: T, values: readonly string[]): T {
  const hide = (text: string): string => values.reduce((out, value) => out.split(value).join(HIDDEN_VALUE), text);
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return hide(value);
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, member]) => [hide(key), walk(member)]));
    return value;
  };
  return walk(message) as T;
}

function rejection(toolCall: string, callSeq: number, detail: RejectDetail): Record<string, unknown> {
  return { tool_call: toolCall, call_seq: callSeq, outcome: "rejected", ...detail };
}

/** What `#parkSources` reads from a `capability_call` entry the boundary wrote. Unknown fields are ignored. */
const CallRecord = z.object({
  arguments: z.array(
    z.object({
      argument: z.string(),
      class: z.string(),
      integrity: z.string(),
      sensitivity: z.string(),
      origin: z.discriminatedUnion("class", [
        z.object({ class: z.literal("bound"), bound_to: z.number(), binding_entry: z.number() }),
        z.object({ class: z.literal("constant"), slot: z.string() }),
        z.object({ class: z.literal("synthesized") }),
      ]),
    }),
  ),
  unresolved: z.array(z.object({ argument: z.string(), class: z.string() })),
});

/**
 * The arguments that caused a boundary park (§11.1, D-110): the values below a floor; the out-of-scope values; the
 * values above the ceiling that was exceeded (every argument when none is above it, since the composing context then
 * raised the class). Parks that no value caused (`awaiting_grant`, `adapter_quarantined`) name none.
 */
function causingArguments(detail: ParkDetail, args: readonly { readonly argument: string; readonly sensitivity: string }[]): string[] {
  const unique = (items: readonly string[]): string[] => [...new Set(items)];
  switch (detail.reason) {
    case "integrity_floor":
      return unique([
        ...detail.violations.map((item) => item.argument),
        ...detail.grants.flatMap((item) => item.violations.map((violation) => violation.argument)),
        ...(detail.effects ?? []).flatMap((item) => item.refused.map((refusal) => refusal.argument)),
      ]);
    case "scope_violation":
      return unique(detail.grants.flatMap((item) => item.outside.map((violation) => violation.argument)));
    case "sensitivity_ceiling": {
      const ceilings = compareSensitivity(detail.aggregate, detail.ceiling) > 0 ? [detail.ceiling] : detail.grants.map((item) => item.max_sensitivity);
      const lowest = ceilings.reduce<Sensitivity | null>((low, item) => (low === null || compareSensitivity(item, low) < 0 ? item : low), null);
      const above = args.filter((item) => lowest !== null && compareSensitivity(SensitivitySchema.parse(item.sensitivity), lowest) > 0).map((item) => item.argument);
      return unique(above.length > 0 ? above : args.map((item) => item.argument));
    }
    default:
      return [];
  }
}

/** The entry a context item's content came from: the result or turn it carries, else the context note itself. */
function sourceSeqOf(entry: Contextual): number {
  const content = entry.item.content;
  if (typeof content === "object" && content !== null) {
    const record = content as Record<string, unknown>;
    for (const key of ["result_seq", "turn_seq"]) if (typeof record[key] === "number") return record[key];
  }
  return entry.seq;
}
