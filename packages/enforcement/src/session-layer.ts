import { platform } from "../../platform/src/index.js";
import { createHash } from "node:crypto";
import { realpathSync, statSync, unlinkSync } from "node:fs";
import { entriesFile } from "../../journal/src/index.js";
import { type AbsolutePath, type Budget, type ContentHash, type DataClass, type TrajectoryEntry, hostPathResolved, hostPathWithin, hostPathsOverlap } from "../../contracts/src/index.js";
import {
  type RunnerLock,
  RunnerLockRefused,
  acquireRunnerLock,
  ensureLivenessPipe,
  AnchorExistsError,
  AnchorReadBackError,
  AnchorUnreachableError,
  type AnchorSink,
  type LocalAnchorStore,
  type ChainVerdict,
  type EntryDraft,
  type JournalKey,
  JournalIntegrityError,
  JournalWriter,
  type JournalWriterOptions,
  type StoredRecord,
  anchorOf,
  type JournalHandle,
  type PendingRepair,
  canonicalJson,
  checkAnchors,
  clearPendingRepairs,
  contentAddress,
  dropTornTail,
  journalLayoutRefusals,
  listRecords,
  openJournalFolder,
  readPayload,
  eraseBlobs,
  readPendingRepairs,
  sameKey,
  taskDigest,
  type TornTail,
  tornTail,
  verifyTrajectory,
  writePendingRepairs,
} from "../../journal/src/index.js";
import type { CapabilityRegistry } from "../../registry/src/index.js";
import { EnforcementBoundary } from "./boundary.js";
import type { GrantStore } from "./grants.js";
import { type VerifiedPin, recoveryEpochOf } from "./anchor-pin.js";
import { AnchorCopier, type AnchorCopies } from "./anchor-copy.js";
import { type TrustAnchor, anchorKeys, sameAnchor } from "./signature.js";
import { type HostIo, type ServiceName, type StartupSpec, StartupRefused, laterFileRefusals, socketRefusals, startupCheck, systemHostIo, workspaceOverlapRefusals } from "./startup.js";
import { type RecoveredEntry, type RejectionMark, type SessionReplay, grantUseOf, ownStopStep, replaySession } from "./replay.js";

/**
 * THE session layer (operator ruling D-193; DECISIONS.md D-194). Every mode (JUNO's own loop, the Claude Code hook, the
 * MCP gateway) admits its sessions, passes its calls and writes its journal only through it:
 *   - `SessionLayer.open` runs THE start-up check (startup.ts) before anything is opened; it is the only way to get the
 *     journal, so no service can start without the check;
 *   - the layer holds the journal privately: a mode appends only through `record` or `append`, and its boundary is the
 *     one `boundary()` builds on that journal;
 *   - `admit` journals the admission and opens the session; `refuse` journals a refused one at the most restrictive class;
 *   - a session owns the rejection limit (§2.7.1 A4; it journals the `rejection_limit` park itself), the budgets (§3.1,
 *     §4.3: `beginCall` counts every call and parks `budget_exceeded` itself; the own loop charges turns, tokens and
 *     currency), TTL expiry (§6.4), and every park (§8.3: `integrity_floor` and `adapter_quarantined` are never
 *     overridable, whatever the mode asks).
 * Mode classes take a `SessionLayer` and refuse anything else (`SessionLayer.require`), and check that the workspaces,
 * state and sockets they use are the ones the start-up check judged.
 *
 * Nothing is forgotten across a restart (operator ruling D-201; DECISIONS.md D-202). `open`, after the start-up check and
 * before it hands out the layer, verifies every record of the journal (§3.4.2) and compares each with the anchors held
 * off the host (§3.4.1); a record that does not verify, one the journal's own record does not name, one that contradicts
 * an anchor, anchors of a record the journal no longer holds, or a destination that cannot be read, refuses the start.
 * Only then is state rebuilt from the journal, here, for every mode: each grant's use count (`requireGrants`), every
 * admitted id (`admit` refuses it again), and each session's spend, consecutive rejections and stop (`resume`).
 *
 * Recovery (operator ruling D-206 item 1; DECISIONS.md D-207). One failure is repaired at start: a torn final write (a
 * power loss in the middle of one append). If everything before the incomplete last entry verifies and agrees with the
 * anchors, the incomplete entry is dropped, a `recovered_truncation` note records it, and every grant used by a session
 * open at the crash is exhausted for good. Every other failure still refuses the start. A journal also records its
 * recovery epoch, the time the operator registered its folder in the anchor pin (D-208); a grant issued before it is
 * refused, so a manual recovery to a new journal folder invalidates every grant issued before it.
 *
 * The repair is atomic (operator ruling D-211 item 1; D-213): what it will do and the grants it exhausts are made durable
 * in the journal folder before the incomplete entry is removed, and that record is removed only when the journal's own
 * notes are durable. A power loss at any step of the repair leaves the grants exhausted, and the next start finishes it.
 *
 * The journal folder is opened once, from a directory handle, with no symbolic link followed in any component of its
 * path (D-211 item 1; D-213); every read and write of this layer goes through that handle.
 */

/** The task states after which a session is no longer open (§6). */
const CLOSED_STATES: ReadonlySet<string> = new Set(["verified", "failed", "aborted", "accepted"]);

/** The reserved prefix of JUNO's own records (the runner's `RESERVED_ID_PREFIX`); no task or session id may start with it. */
const OWN_RECORD_PREFIX = "juno.";

/** Every journal's own record id begins so (D-202); `juno journal report` finds it by this prefix on a copy (D-254). */
export const JOURNAL_RECORD_PREFIX = `${OWN_RECORD_PREFIX}journal.`;

/**
 * What one entry of a journal's own record is (D-202), or null when it is not one JUNO writes there. The one rule for
 * the service's start (`#recover`) and for `juno journal report` (D-254), so the two can never judge differently.
 */
export function ownRecordEntry(entry: TrajectoryEntry, payload: unknown): { readonly kind: "record"; readonly task: string } | { readonly kind: "recovery_epoch"; readonly epoch: string } | { readonly kind: "journal_stop"; readonly reason: string } | { readonly kind: "journal_note" } | null {
  const task = field(payload, "task");
  const type = field(payload, "type");
  const own = entry.kind === "note" && entry.actor === LAYER_ACTOR;
  if (own && type === "record" && typeof task === "string") return { kind: "record", task };
  // D-373: a stop for good of every session the journal held then, journalled here before it reaches each one.
  const reason = field(payload, "reason");
  if (own && type === "journal_stopped" && typeof reason === "string") return { kind: "journal_stop", reason };
  // D-203 journals a failed anchor of this record in it; that note is JUNO's own and names no record (D-205).
  if (layerNote(entry, payload)) return { kind: "journal_note" };
  // D-207: the recovery epoch is this record's first entry and no other; a recovered torn write is recorded here.
  const epoch = field(payload, "epoch");
  if (own && type === "recovery_epoch" && entry.seq === 0 && typeof epoch === "string") return { kind: "recovery_epoch", epoch };
  if (own && type === "recovered_truncation" && Array.isArray(field(payload, "exhausted_grants"))) return { kind: "journal_note" };
  // D-243: a start that took over the lock of a service that was provably no longer running records it here.
  if (own && type === "stale_lock_reclaimed" && typeof field(payload, "reason") === "string") return { kind: "journal_note" };
  // D-457: a second start refused while this service held the journal, recorded here by the service that holds it.
  if (own && type === "start_refused" && Array.isArray(field(payload, "modes")) && typeof field(payload, "why") === "string") return { kind: "journal_note" };
  // D-794: conversations he deleted: these records' payloads are destroyed; their chains stand.
  if (own && type === "erased" && erasureOf(entry, payload) !== null) return { kind: "journal_note" };
  // D-486: the service's effective parameters, at its start and at every change (architecture §5.2).
  if (own && type === "parameters" && typeof field(payload, "reason") === "string" && typeof field(payload, "values") === "object" && Array.isArray(field(payload, "changed"))) return { kind: "journal_note" };
  return null;
}

/** What one erasure said: the records whose payloads it destroyed, and the uses of grants their calls had made. */
export type Erasure = { readonly records: readonly string[]; readonly grant_use: Readonly<Record<string, number>> };

function erasureOf(entry: TrajectoryEntry, payload: unknown): Erasure | null {
  if (entry.kind !== "note" || entry.actor !== LAYER_ACTOR || field(payload, "type") !== "erased") return null;
  const records = field(payload, "records");
  const use = field(payload, "grant_use");
  if (!Array.isArray(records) || !records.every((record) => typeof record === "string" && !record.startsWith(OWN_RECORD_PREFIX + "journal."))) return null;
  if (typeof use !== "object" || use === null || !Object.values(use).every((count) => Number.isInteger(count))) return null;
  return { records: records as string[], grant_use: use as Record<string, number> };
}

/**
 * THE records of a journal that he deleted, and the grant uses their calls had made (D-413, D-794), from its own record.
 * For a service's start and for `juno journal report`: a payload may be missing from these records and no other.
 */
export function erasedOf(own: readonly { readonly entry: TrajectoryEntry; readonly payload: unknown }[]): { readonly records: ReadonlySet<string>; readonly grantUse: ReadonlyMap<string, number> } {
  const records = new Set<string>();
  const grantUse = new Map<string, number>();
  for (const { entry, payload } of own) {
    const erasure = erasureOf(entry, payload);
    if (erasure === null) continue;
    for (const record of erasure.records) records.add(record);
    for (const [grant, count] of Object.entries(erasure.grant_use)) grantUse.set(grant, (grantUse.get(grant) ?? 0) + count);
  }
  return { records, grantUse };
}

/** The content addresses a text names, as bare digests. */
const NAMED_CONTENT = /[0-9a-f]{64}/g;

/**
 * D-373: what the journal's own record says of every record it names, journal-wide: where each record was first named,
 * and each stop for good of every session the journal held when it was made. The one reading of it for a service's
 * start, `juno journal report` and the own loop's replay of a task.
 */
export type JournalWide = { readonly named: ReadonlyMap<string, number>; readonly stops: readonly { readonly seq: number; readonly reason: string }[] };

export function journalWideOf(own: readonly { readonly entry: TrajectoryEntry; readonly payload: unknown }[]): JournalWide {
  const named = new Map<string, number>();
  const stops: { seq: number; reason: string }[] = [];
  for (const { entry, payload } of own) {
    const judged = ownRecordEntry(entry, payload);
    if (judged?.kind === "record" && !named.has(judged.task)) named.set(judged.task, entry.seq);
    if (judged?.kind === "journal_stop") stops.push({ seq: entry.seq, reason: judged.reason });
  }
  return { named, stops };
}

/** D-373: the first journal-wide stop for good that reaches `recordId` (one made after it was named), or null. */
export function journalWideStop(wide: JournalWide, recordId: string): string | null {
  const at = wide.named.get(recordId);
  if (at === undefined) return null;
  return wide.stops.find((stop) => stop.seq > at)?.reason ?? null;
}

/**
 * D-412, D-413 (operator rulings on D-411): THE rule for whether a record's session is stopped for good, and why: its own
 * stop (`own`, as the replay of its own entries derives it); else the first journal-wide stop made after it was named
 * (`journalWideStop`); and a journal whose own record does not verify (`wide` null) stops every record (§3.4.5,
 * fail-closed). Every reader decides it by this function alone, through the layer's `stopFor` (D-418, D-419): the gate
 * of every call in every mode (`GovernedSession.stopped`), the layer's stop of every session, the own loop, and the
 * console's screens and lists.
 */
export function stopOf(own: string | null, wide: JournalWide | null, recordId: string, damage: JournalDamage = NO_DAMAGE): string | null {
  if (own !== null) return own;
  // D-428: a journal's own record found damaged while the service runs stops every session for the rest of the run.
  if (wide === null || damage.journal) return "journal_record_unverifiable";
  // D-428: the runner's own record could not keep an observation of damage: the service serves nothing (fail closed).
  if (damage.halted) return "runner_record_unverifiable";
  // D-428: a session's own record found damaged while a service ran (this run, or one before it: the runner's own
  // record keeps the observation) is stopped for good, whatever happens to the file afterwards.
  if (damage.records.has(recordId)) return "record_unverifiable";
  return journalWideStop(wide, recordId);
}

/**
 * D-428 (operator ruling on D-427): what the layer has found damaged while a service ran: the sessions whose records
 * did (this run, or a run before it, as the runner's own record keeps it), whether the journal's own record did this run
 * (then every session is stopped for the rest of the run), and whether that observation could not be kept (`halted`).
 * One of THE rule's inputs (`stopOf`); `#observeDamage` alone changes it.
 */
export type JournalDamage = { readonly records: ReadonlySet<string>; readonly journal: boolean; readonly halted: boolean };
export const NO_DAMAGE: JournalDamage = Object.freeze({ records: new Set<string>(), journal: false, halted: false });

/** The own loop's runner record (D-056); the runner names it `RUNNER_RECORD`. */
export const RUNNER_RECORD_ID = "juno.runner";

/**
 * D-428, D-431: the record that keeps the observations of records found damaged while a service ran: the runner's own
 * record of this journal, in every mode. Like the journal's own record (D-202), it is named after the journal's folder,
 * so two journals that anchor to one repository never share it.
 */
export function observationRecordId(journalRoot: string): string {
  return `${OWN_RECORD_PREFIX}runner.${createHash("sha256").update(journalRoot, "utf8").digest("hex").slice(0, 32)}`;
}

/**
 * The id of a journal's own record (D-202): one note per record the journal ever held, written before that record's
 * first entry, chained and anchored like every record. It is named after the journal's folder, so two journals that
 * anchor to one repository never share it. The name is the folder's path exactly as the service was given it, which is
 * exactly what the anchor pin names; the path is never looked up a second time to name the record (review round 7
 * finding F3; D-213), and the journal itself is opened once, from a directory handle (`openJournalFolder`). At start, a record the journal holds that it does not name was not written
 * by JUNO, and anchors of a record it names that the journal no longer holds show a deleted record.
 */
export function journalRecordId(journalRoot: string): string {
  return `${OWN_RECORD_PREFIX}journal.${createHash("sha256").update(journalRoot, "utf8").digest("hex").slice(0, 32)}`;
}

/** One record of the journal as it stood, verified, when the service started. */
export type RecoveredRecord = {
  readonly id: string;
  readonly entries: readonly RecoveredEntry[];
  /** The payload of the note that admitted it, or null for a record that admitted nothing (a refused admission, JUNO's own records). */
  readonly admission: Readonly<Record<string, unknown>> | null;
  /** THE replay of its entries (D-266): what a start rebuilds from it, and all `juno journal report` reads of it. */
  readonly replay: SessionReplay;
};

/**
 * A verified record as a start rebuilds it (D-201, D-266): its entries, its admission and its replay. `juno journal
 * report` builds its records with it too. D-419: the replay's `stop` is the record's OWN stop, as its own entries say;
 * whether the record's session is stopped for good is decided by `stopOf` alone (through the layer's `stopFor`), which
 * combines it with the journal-wide stops once, when it is asked.
 */
export function recoveredRecord(id: string, entries: readonly RecoveredEntry[]): RecoveredRecord {
  const replay = replaySession(entries);
  return { id, entries, admission: replay.admission.kind === "admitted" ? replay.admission.payload : null, replay };
}

function field(payload: unknown, name: string): unknown {
  return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)[name] : undefined;
}

export const BUDGET_AXES = ["tokens", "currency", "wall_clock_ms", "turns"] as const;
export type BudgetAxis = (typeof BUDGET_AXES)[number];
export type Spend = { tokens: number; currency: number; wall_clock_ms: number; turns: number };
export const NO_SPEND: Readonly<Spend> = Object.freeze({ tokens: 0, currency: 0, wall_clock_ms: 0, turns: 0 });

/** The axes with nothing left: no further turn or call may start. */
export function exhaustedAxes(spent: Readonly<Spend>, budget: Budget, axes: readonly BudgetAxis[] = BUDGET_AXES): BudgetAxis[] {
  return axes.filter((axis) => spent[axis] >= budget[axis]);
}

/** The axes a finished turn went past. Its proposed calls are then not acted on. */
export function overrunAxes(spent: Readonly<Spend>, budget: Budget, axes: readonly BudgetAxis[] = BUDGET_AXES): BudgetAxis[] {
  return axes.filter((axis) => spent[axis] > budget[axis]);
}

/** §8.3: parks the operator can never override, in every mode. */
export const NON_OVERRIDABLE_PARKS: ReadonlySet<string> = new Set(["integrity_floor", "adapter_quarantined", "steer_routing_violation"]);

/** A refused admission is recorded at the most restrictive class (as mode A always has). */
export const REFUSED_ADMISSION_CLASS: DataClass = { sensitivity: "secret", integrity: "untrusted" };

export type SessionMode = "own_loop" | "hook" | "gateway";

/**
 * How a layer copies its journal's heads off the host (§3.4.1, v0.6 C1; D-122; D-198). Every layer has one: §3.4.1
 * anchors "the journal", so every mode's journal is anchored the same way, here.
 */
export type Anchoring = {
  /** Where every anchor goes first: a service's own is on this machine (P3A-R7; D-699), so no call waits for a network. */
  readonly sink: AnchorSink;
  /** The operator's public repository, when he has one: copies of the anchors, in the background. */
  readonly copies?: AnchorCopies & { readonly from: Pick<LocalAnchorStore, "missingFrom"> };
  /** The runner's own key for anchors; never the operator's grant-signing key (§3.4.1 V6-4). */
  readonly journalKey: JournalKey;
  /** At most this long passes between anchors of a running session; it is recorded in the session's journal. */
  readonly intervalMs: number;
  /** How a start retries reading the anchors from `sink` (D-272); `START_ANCHOR_READ_RETRY` when absent. */
  readonly startRetry?: AnchorReadRetry;
  /**
   * The clock the anchoring interval runs on: calls `tick` every `ms` until cancelled; `tick` answers when its anchoring
   * has finished. A real interval (never keeping the process alive) when absent; a test may tick it by hand and await each
   * tick (D-465), as a scan's deadline clock is (D-456 item 7).
   */
  readonly every?: (tick: () => Promise<void>, ms: number) => () => void;
};

/** The real anchoring clock: an interval that never keeps the process alive. */
function realInterval(tick: () => Promise<void>, ms: number): () => void {
  const handle = setInterval(() => void tick(), ms);
  handle.unref();
  return () => {
    clearInterval(handle);
  };
}

/** The journal key's fingerprint, as the `anchoring` note records it. */
export function journalKeyFingerprint(key: JournalKey): string {
  return contentAddress(new Uint8Array(key.publicKey.export({ type: "spki", format: "der" })));
}

/** Why a layer's anchoring is refused before anything is opened (D-198); empty when it may be used. */
export function anchoringRefusals(anchoring: Anchoring | undefined): string[] {
  if (anchoring === undefined || anchoring === null) return ["no anchor destination and journal key were given; every mode's journal is anchored (§3.4.1, D-198)"];
  const refusals: string[] = [];
  if (!Number.isSafeInteger(anchoring.intervalMs) || anchoring.intervalMs < 1) refusals.push("the anchoring interval must be a positive whole number of milliseconds (§3.4.1)");
  if (anchoring.journalKey?.privateKey?.asymmetricKeyType !== "ed25519" || anchoring.journalKey.privateKey.type !== "private") refusals.push("the journal key must be an Ed25519 private key (§3.4.1)");
  return refusals;
}

const MODE_OF_SERVICE: Readonly<Record<ServiceName, SessionMode>> = { runner: "own_loop", hook: "hook" };

/**
 * D-462 (director ruling), D-459, D-317: THE mode an admission records. `hook` or `gateway` where it names one; anything
 * else (no mode named, as older runner admissions name none, or any other value) is JUNO's own loop (restrictive). Every
 * reader that asks whether an admitted record is the own loop's asks this, through `SessionLayer.ownLoopRecords` or the
 * plan of a record (`resumeFactsOf`).
 */
export function admittedMode(admission: unknown): SessionMode {
  const declared = field(admission, "mode");
  return declared === "hook" || declared === "gateway" ? declared : "own_loop";
}

/**
 * D-463 (review round 1 of PR #94, D-413): THE mode of a record as its replay shows it, for every reader that names a
 * record's mode or asks whether it is the own loop's. An admitted record's mode is its admission's (`admittedMode`, so a
 * runner task, whose admission names none, is the own loop's). A record JUNO never admitted is never the own loop's
 * (D-315, restrictive): its mode is `hook` or `gateway` where a refused admission named one, else null.
 */
export function recordMode(replay: Pick<SessionReplay, "admission" | "mode">): SessionMode | null {
  if (replay.admission.kind === "admitted") return admittedMode(replay.admission.payload);
  return replay.mode === "hook" || replay.mode === "gateway" ? replay.mode : null;
}

export type SessionLimits = {
  /** §2.7.1 A4: consecutive rejections that park `rejection_limit`. */
  readonly rejection_limit: number;
  /** §6.4: wall time since admission, parked time included. */
  readonly ttl: number;
  readonly budget: Budget;
  /** The axes JUNO measures in this mode: all four in its own loop; tool calls (`turns`) and wall clock in hook and gateway modes (§4.3). */
  readonly metered: readonly BudgetAxis[];
  /** When wall clock runs: only while the task runs (own loop, D-025), or from admission on (hook and gateway sessions never stop). */
  readonly clock: "while_running" | "from_admission";
  /** Fields every park of this session carries (hook: `{ mode: "hook", answer: "deny" }`; gateway: `{ mode: "gateway", answer: "isError" }`). */
  readonly park_fields?: Readonly<Record<string, unknown>>;
};

const NO_COST = { tokens_in: 0, tokens_out: 0, tokens_cached: 0, currency: 0, duration_ms: 0 };
const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** The actor of the journal's own record (D-202). */
export const LAYER_ACTOR = "juno.session-layer";
const INDEX_CLASS: DataClass = { sensitivity: "internal", integrity: "derived" };

export type RecordOptions = { readonly actor: string; readonly provider?: string | null; readonly cost?: EntryDraft["cost"] };

/** A torn final write a start repaired (D-207). */
export type RecoveredTruncation = { readonly record: string | null; readonly how: "partial_line" | "unheaded_entry"; readonly kept_entries: number; readonly open_sessions: readonly string[]; readonly exhausted_grants: readonly string[] };

export type LayerOpened = { readonly spec: StartupSpec; readonly refusals: readonly string[]; readonly layer: SessionLayer | null };
const OBSERVERS = new Set<(event: LayerOpened) => void>();

/** Held only by `SessionLayer.open`. */
const OPENED_BY_CHECK = Symbol("opened by the shared start-up check");

export class SessionLayerError extends Error {
  override readonly name = "SessionLayerError";
}

/**
 * How a start retries reading its anchors (D-272, finding d of the field report): a transient failure to reach the
 * anchor destination (a GitHub timeout; `AnchorUnreachableError`) is tried again, a bounded number of times, each
 * failure said in its own line; then the start refuses exactly as before. A destination that answers and disagrees is
 * never retried. Only the read is retried; nothing is served, rebuilt or written meanwhile.
 *   - `attempts`: at most this many reads in all;
 *   - `delaysMs`: the wait before each further attempt;
 *   - `windowMs`: no further attempt starts once this long has passed since the first started.
 */
export type AnchorReadRetry = {
  readonly attempts: number;
  readonly delaysMs: readonly number[];
  readonly windowMs: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
};

/** At most four reads within two minutes: the first, then after 10, 20 and 30 seconds (D-272). */
export const START_ANCHOR_READ_RETRY: AnchorReadRetry = Object.freeze({ attempts: 4, delaysMs: Object.freeze([10_000, 20_000, 30_000]), windowMs: 120_000 });

export class SessionLayer {
  readonly #journal: JournalWriter;
  readonly #spec: StartupSpec;
  readonly #anchor: TrustAnchor | null;
  readonly #host: HostIo;
  readonly #clock: () => Date;
  readonly #sessions = new Map<string, GovernedSession>();
  readonly #workspaces: { readonly path: string; readonly real: string }[];
  /** The journal's one-writer lock, held by the hook and gateway services while they run (D-221). */
  #lock: RunnerLock | null = null;
  /** D-221, D-445 (review round 5): this layer held the journal's lock and has released it: it writes nothing more. */
  #released = false;
  /** D-445 (Increment 6 review round 7, N1): the service is closing: its timers write nothing more from now on. */
  #closing = false;
  /** How this start retries reading its anchors, and where it says each failed attempt (D-272). */
  #anchorRetry: AnchorReadRetry = START_ANCHOR_READ_RETRY;
  #notice: (line: string) => void = () => undefined;
  /** Socket files a service killed without a stop left, removed by this start (D-243). */
  readonly #clearedSockets: string[] = [];
  readonly #anchoring: Anchoring;
  /** Per journal record: the seq last anchored and when (§3.4.1, D-122, D-198). */
  readonly #anchored = new Map<string, { seq: number; at: number }>();
  /** Every record this layer wrote, with the class of its last entry (an `anchor_failed` note is recorded at it). */
  readonly #written = new Map<string, DataClass>();
  /** Anchoring runs one at a time, so two anchors of one record never race. */
  #anchorQueue: Promise<unknown> = Promise.resolve();
  /** The copies in the operator's public repository, when he has one (P3A-R7; D-699). */
  readonly #copier: AnchorCopier | null;
  /** Why that repository contradicts this journal, once it does: from then on nothing is anchored and no session goes on. */
  #contradicted = false;
  /** Cancels the anchoring interval while it runs (`startAnchoring`). */
  #timer: (() => void) | null = null;
  /** This journal's own record (D-202). */
  readonly #indexId: string;
  /** D-409: the journal's own record as last verified: its file's size and time, and whether it verified. */
  #ownChecked: { readonly size: number; readonly mtimeMs: number; readonly wide: JournalWide | null } | null = null;
  /** D-428: the records found damaged while a service ran; changed by `#observeDamage` alone. */
  readonly #damaged = new Set<string>();
  /** D-431: the runner's own record of this journal, which keeps the observations (`observationRecordId`). */
  readonly #observationId: string;
  #journalDamaged = false;
  #halted = false;
  /** Every record this journal's own record names: the ones found at start and the ones written since. */
  readonly #known = new Set<string>();
  /**
   * D-373: what the journal's own record says now of naming and journal-wide stops (kept as the layer writes it): a
   * journal-wide stop is journalled again only when a record has been named since the last one.
   */
  #lastNamed = -1;
  #lastJournalStop = -1;
  /** The records as they stood, verified against their anchors, when the layer opened (D-201). */
  readonly #recovered = new Map<string, RecoveredRecord>();
  /** D-794: the records he deleted (nothing is read from or written to them again), and the grant uses they had made. */
  readonly #erased = new Set<string>();
  readonly #erasedUse = new Map<string, number>();
  /** D-462: the admission payload of every session this layer admitted in this run, as its admission note records it. */
  readonly #admissions = new Map<string, Readonly<Record<string, unknown>>>();
  /** The grant stores whose use counts were set from the journal (D-201). */
  readonly #adopted = new WeakSet<GrantStore>();
  /** The store last given its counts. */
  #counted: GrantStore | null = null;
  /** The anchor pin the start-up check verified, or null when the entry named none (D-208). */
  readonly #pin: VerifiedPin | null;
  /** The journal's recovery epoch, as its own record holds it (D-207); null when it records none. */
  #recoveryEpoch: number | null = null;
  /** Every grant a recovered torn write exhausted, from the journal's own record (D-207). */
  readonly #exhausted = new Set<string>();
  /** What this start recovered, if anything (D-207). */
  #recovery: RecoveredTruncation | null = null;
  /** Told the id of each record this layer appends to (D-322). */
  readonly #appendListeners = new Set<(taskId: string) => void>();
  /** The journal folder as it was opened, once, from a directory handle (D-213). */
  readonly #handle: JournalHandle;

  private constructor(token: symbol, spec: StartupSpec, anchor: TrustAnchor | null, pin: VerifiedPin | null, host: HostIo, clock: () => Date, journal: JournalWriterOptions, anchoring: Anchoring) {
    // Only `open` holds the token, so no code can make a layer without the start-up check (D-194).
    if (token !== OPENED_BY_CHECK) throw new SessionLayerError("a session layer is made only by SessionLayer.open, after the shared start-up check (D-194)");
    this.#spec = spec;
    this.#anchor = anchor;
    this.#pin = pin;
    this.#host = host;
    this.#clock = clock;
    this.#workspaces = spec.workspaces.map((path) => ({ path, real: realOrGiven(path) }));
    this.#anchoring = anchoring;
    const { copies } = anchoring;
    this.#copier = copies === undefined ? null : new AnchorCopier(copies, {
      tasks: () => this.#anchoredIds().map((id) => taskDigest(id)),
      contradiction: (held) => this.#contradictions(this.#anchoredIds(), held, (id) => this.#verify(id))[0] ?? null,
      missingFrom: (held) => copies.from.missingFrom(held),
      contradicted: () => {
        this.#contradicted = true;
        if (this.writable) this.#stopEverySession("anchor_disagrees");
      },
      say: (line) => this.#notice(line),
    });
    // D-211 item 1, D-213: the journal's path is looked up once, here, component by component from a directory handle,
    // following no symbolic link; everything after uses the folder that was opened, and the journal's own record is
    // named after the path as given (the one the pin names), not after a second look-up of it.
    this.#handle = openJournalFolder(spec.journal, host.uid);
    this.#journal = JournalWriter.open(this.#handle.via, journal);
    this.#indexId = journalRecordId(this.#handle.path);
    this.#observationId = observationRecordId(this.#handle.path);
  }

  /**
   * Runs the shared start-up check for `spec` and, only if it passes, opens the journal; then verifies the journal's
   * chains and its anchors, and only if both hold rebuilds what the journal records and returns the layer
   * (operator ruling D-201). Throws `StartupRefused` with every refusal otherwise; a start refused by the start-up
   * check has opened nothing, and one refused for its journal or anchors hands out no layer, so nothing is served.
   */
  static async open(spec: StartupSpec, options: { readonly anchoring: Anchoring | ((journalRoot: string, pin: VerifiedPin | null) => Anchoring); readonly host?: HostIo; readonly clock?: () => Date; readonly journal?: JournalWriterOptions; readonly lockJournal?: boolean; readonly anchorReadRetry?: AnchorReadRetry; readonly notice?: (line: string) => void }): Promise<SessionLayer> {
    const host = options.host ?? systemHostIo();
    const checked = startupCheck(spec, host);
    const refuse = (refusals: readonly string[], options: { readonly journalInUse?: boolean } = {}): never => {
      for (const listener of OBSERVERS) listener({ spec, refusals, layer: null });
      throw new StartupRefused(spec.service, refusals, options);
    };
    if (!checked.ok) refuse(checked.refusals);
    // D-198: every mode's journal is anchored (§3.4.1), so a layer without an anchor destination and a journal key of its
    // own is refused like any other start-up refusal. A factory (the services' real key and clone) runs only once the
    // check has passed, so nothing is created for a refused start. The journal key is never the operator's.
    const given = (options as { readonly anchoring?: Anchoring | ((journalRoot: string, pin: VerifiedPin | null) => Anchoring) } | undefined)?.anchoring;
    let anchoring: Anchoring | undefined;
    try {
      anchoring = typeof given === "function" ? given(spec.journal, checked.ok ? checked.pin : null) : given;
    } catch (error: unknown) {
      refuse([`the journal key or the anchor destination could not be opened: ${error instanceof Error ? error.message : String(error)} (§3.4.1, D-198)`]);
    }
    const refusals = anchoringRefusals(anchoring);
    if (refusals.length === 0 && anchoring !== undefined && checked.ok && checked.anchor !== null && anchorKeys(checked.anchor).some((key) => sameKey(anchoring.journalKey.publicKey, key))) {
      refusals.push("the journal key is the operator's grant-signing key; the runner must hold its own (§3.4.1 V6-4)");
    }
    if (refusals.length > 0 || anchoring === undefined || !checked.ok) return refuse(refusals);
    let layer: SessionLayer;
    try {
      layer = new SessionLayer(OPENED_BY_CHECK, Object.freeze({ ...spec, workspaces: [...spec.workspaces], state: spec.state.map((item) => ({ ...item })) }), checked.anchor, checked.pin, host, options.clock ?? (() => new Date()), options.journal ?? {}, anchoring);
    } catch (error: unknown) {
      return refuse([`the journal ${spec.journal} could not be opened: ${error instanceof Error ? error.message : String(error)} (§3.4.1, D-213)`]);
    }
    layer.#anchorRetry = options.anchorReadRetry ?? anchoring.startRetry ?? START_ANCHOR_READ_RETRY;
    if (options.notice !== undefined) layer.#notice = options.notice;
    // D-221: the hook and gateway services hold the journal's one-writer lock (the runner takes its own, D-069) from
    // before the journal is verified or repaired until they stop, so `juno checkpoint restore` can prove that no service
    // writes it. A journal another process holds (a running service, or a restore in progress) refuses the start.
    if (options.lockJournal === true) {
      try {
        // D-243: a lock whose owner is provably dead (a service killed without a stop, as when WSL tears its instance
        // down) is taken over here; the take-over is recorded in the journal's own record once the journal has verified.
        // D-270: the journal's liveness pipe, made once; the lock holds it, so a later start in another PID namespace (WSL's
        // next instance) can tell whether this process still runs. Without it the lock is taken as before, and says so.
        const unmade = await ensureLivenessPipe(layer.root, layer.path);
        if (unmade !== null) layer.#notice(`the journal's liveness pipe is not held, so a start in another process namespace cannot take this lock over if this process is killed: ${unmade} (D-270)`);
        layer.#lock = acquireRunnerLock(layer.root as AbsolutePath, undefined, undefined, { shown: layer.path });
      } catch (error: unknown) {
        const running = error instanceof RunnerLockRefused && error.inUse;
      return refuse([`the journal ${spec.journal} ${running ? "is in use by another process (a service already running on it, or a checkpoint restore)" : "cannot be locked for this service"}: ${error instanceof Error ? error.message : String(error)} (D-221, D-243)`], { journalInUse: running });
      }
    }
    // D-201: the journal and its anchors are verified before anything is rebuilt, admitted or served.
    let unverified: string[];
    try {
      unverified = journalLayoutRefusals(layer.#handle.via);
      if (unverified.length === 0) unverified = await layer.#recover();
    } catch (error: unknown) {
      unverified = [`the journal could not be verified: ${error instanceof Error ? error.message : String(error)} (§3.4.1, D-201)`];
    }
    if (unverified.length > 0) {
      layer.releaseLock();
      return refuse(unverified);
    }
    for (const listener of OBSERVERS) listener({ spec, refusals: [], layer });
    layer.#copier?.start();
    return layer;
  }

  /**
   * Verifies the whole journal against itself and against the anchors held off the host, then rebuilds from it (operator
   * ruling D-201; D-202). Answers every reason the service may not start; empty when it may.
   *   1. Every record's chain verifies (§3.4.2), and its folder is named by the id its entries carry.
   *   2. Every record is one the journal's own record names (it is written before a record's first entry).
   *   3. For the journal's own record and every record it names, each anchor the destination holds carries the journal
   *      key's signature and agrees with the entry at its seq (§3.4.1); a record whose anchors exist while the journal
   *      holds fewer entries, or none, was cut or deleted. Entries after a record's latest anchor are within the interval
   *      §3.4.1 leaves unanchored: they are not a contradiction, and they are anchored now, before anything is served.
   *   4. A destination that cannot be read verifies nothing, so the start is refused.
   */
  /**
   * The start's one read of its anchors, retried as `#anchorRetry` bounds it (D-272): each failed attempt is said, with
   * its number and reason, and the last failure is thrown, so the start refuses as it always did. A read that succeeds is
   * what the journal is checked against; nothing differs from a read that succeeded the first time.
   */
  async #readAnchors(tasks: readonly string[]): Promise<Map<string, unknown[]>> {
    const retry = this.#anchorRetry;
    const now = retry.now ?? (() => Date.now());
    const sleep = retry.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const started = now();
    const most = Math.max(1, Math.floor(retry.attempts));
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.#anchoring.sink.listMany(tasks);
      } catch (error: unknown) {
        // Only a destination that could not be reached, or did not answer, is read again; one that answered and
        // disagrees, or a clone changed under the service, refuses at once, as before (restrictive).
        if (!(error instanceof AnchorUnreachableError)) throw error;
        const why = error.message;
        const delay = retry.delaysMs[attempt - 1] ?? retry.delaysMs.at(-1) ?? 0;
        const again = attempt < most && now() + delay - started < retry.windowMs;
        this.#notice(`reading the anchors (attempt ${String(attempt)} of at most ${String(most)}) failed: ${why}; ${again ? `trying again in ${String(Math.round(delay / 1000))} s (D-272)` : "no further attempt, so this start is refused (D-272)"}`);
        if (!again) throw new Error(`${why} (after ${String(attempt)} attempt${attempt === 1 ? "" : "s"}, D-272)`, { cause: error });
        await sleep(delay);
      }
    }
  }

  /** Every record that is anchored: this journal's own, and each it names. */
  #anchoredIds(): string[] {
    return [this.#indexId, ...this.#known];
  }

  /**
   * THE comparison of this journal's records with the anchors a destination holds (§3.4.1; D-413): what is kept on this
   * machine, at a start, and what the public repository holds, when it answers. `agrees` is told each record's latest.
   */
  #contradictions(ids: readonly string[], anchors: ReadonlyMap<string, readonly unknown[]>, chainOf: (id: string) => ChainVerdict, agrees: (id: string, seq: number, at: number) => void = () => undefined): string[] {
    const refusals: string[] = [];
    for (const id of ids) {
      const held = anchors.get(taskDigest(id)) ?? [];
      if (held.length === 0) continue;
      const check = checkAnchors(id, chainOf(id), held, this.#anchoring.journalKey.publicKey);
      if (check.ok) {
        const latest = held.find((anchor) => field(anchor, "seq") === check.anchored_seq);
        agrees(id, check.anchored_seq, Date.parse(String(field(latest, "at"))));
        continue;
      }
      const failure = check.failure;
      const what =
        failure.code === "truncated" ? `an anchor names its entry ${String(failure.anchor_seq)}, but the journal holds ${String(failure.chain_length)} entries: entries were removed`
        : failure.code === "rewritten" ? `its entry ${String(failure.anchor_seq)} is not the one that was anchored: history at or before it was rewritten`
        : failure.code === "anchor_invalid" ? `a stored anchor is not valid: ${failure.reason}`
        : failure.code;
      refusals.push(`journal record ${id} disagrees with its anchors: ${what} (§3.4.1, D-201)`);
    }
    return refusals;
  }

  async #recover(): Promise<string[]> {
    const refusals: string[] = [];
    const stored = new Map<string, StoredRecord>();
    // D-206 item 1: one record may end in a torn final write. It is judged, with everything else, as it stands without
    // its incomplete last entry; nothing on disk is changed until every check below has passed.
    let torn: TornTail | null = null;
    // D-211 item 1 (D-213): a repair an earlier start began and did not finish recording. Its grants are exhausted
    // whatever else this start finds; it is finished below, once the journal has verified.
    let pending: PendingRepair[];
    try {
      pending = readPendingRepairs(this.#journal.root);
    } catch (error: unknown) {
      return [`the journal's record of an unfinished repair cannot be read: ${error instanceof Error ? error.message : String(error)}; nothing was changed (D-207, D-213)`];
    }
    for (const record of listRecords(this.#journal.root)) {
      if (record.verdict.ok) {
        if (record.taskId !== null) stored.set(record.taskId, record);
        continue;
      }
      const tail = tornTail(this.#journal.root, record.digest);
      if (tail !== null && torn === null) {
        torn = tail;
        if (tail.taskId !== null) stored.set(tail.taskId, { digest: record.digest, taskId: tail.taskId, verdict: tail.kept });
        continue;
      }
      const also = tail !== null ? "; a second record ends in an incomplete entry, and a single interrupted write leaves only one" : "";
      refusals.push(`journal record ${record.taskId ?? record.digest} does not verify: ${record.verdict.failure.code} (${record.verdict.failure.message})${also} (§3.4.2)`);
    }
    if (refusals.length > 0) return refusals;
    const named: string[] = [];
    let journalEpoch: string | null = null;
    const index = this.#read(this.#indexId, stored.get(this.#indexId)?.verdict);
    for (const item of index) {
      const judged = ownRecordEntry(item.entry, item.payload);
      if (judged === null) refusals.push(`the journal's own record has an entry (seq ${String(item.entry.seq)}) that is not one JUNO writes there (D-202)`);
      else if (judged.kind === "record") named.push(judged.task);
      else if (judged.kind === "recovery_epoch") journalEpoch = judged.epoch;
    }
    // D-206, D-207: the journal and the anchor pin must name the same recovery epoch. A journal that already has entries
    // was registered at the epoch it records; a pin that now says otherwise (or a journal with an epoch and no pin) is a
    // journal or a setting that was replaced.
    const pinnedEpoch = this.#pin === null ? null : this.#pin.journal.recovery_epoch;
    const fresh = index.length === 0;
    if (!fresh && (journalEpoch === null) !== (pinnedEpoch === null)) {
      refusals.push(journalEpoch === null ? `the anchor pin names a recovery epoch for this journal (${String(pinnedEpoch)}), but the journal records none: it was not started under this pin (D-206, D-207)` : `the journal records a recovery epoch (${journalEpoch}), but no anchor pin names it (D-206, D-207)`);
    } else if (!fresh && journalEpoch !== null && pinnedEpoch !== null && Date.parse(journalEpoch) !== Date.parse(pinnedEpoch)) {
      refusals.push(`the journal records the recovery epoch ${journalEpoch}, but the anchor pin says ${pinnedEpoch}; they must agree (D-206, D-207)`);
    }
    for (const id of stored.keys()) {
      if (id !== this.#indexId && !named.includes(id)) refusals.push(`journal record ${id} is not named by the journal's own record, so this journal did not write it (D-202)`);
    }
    const ids = [this.#indexId, ...new Set(named)];
    let anchors: Map<string, unknown[]>;
    try {
      anchors = await this.#readAnchors(ids.map((id) => taskDigest(id)));
    } catch (error: unknown) {
      return [...refusals, `the anchor destination could not be read, so the journal cannot be checked against its anchors: ${error instanceof Error ? error.message : String(error)} (§3.4.1, D-201)`];
    }
    refusals.push(...this.#contradictions(ids, anchors, (id) => stored.get(id)?.verdict ?? { ok: true, entries: [], head: null }, (id, seq, at) => this.#anchored.set(id, { seq, at })));
    if (refusals.length > 0) return refusals;
    const erased = erasedOf(index);
    // Every entry's payload must be there and readable, but in a record he deleted (D-794), whatever its kind (D-204): the chain and the anchors cover the
    // entries, and a payload removed or damaged in the blob store would otherwise be state silently dropped.
    for (const id of ids) {
      if (id === this.#indexId || erased.records.has(id)) continue;
      for (const item of this.#read(id, stored.get(id)?.verdict)) {
        if (item.payload === undefined) refusals.push(`journal record ${id} entry ${String(item.entry.seq)} has no readable payload, so what it records cannot be rebuilt (§3.4.5, D-201)`);
      }
    }
    if (refusals.length > 0) return refusals;
    // Verified. Only now is anything changed or rebuilt (D-201).
    // D-206 item 1, D-211 item 1 (D-207, D-213): the repair, in an order that a power loss at any step leaves safe.
    //   1. What the repair will do, and the grants it exhausts, is made durable (`recovery-pending.json`).
    //   2. The incomplete entry is cut off.
    //   3. The journal's own notes of the repair are written.
    //   4. Only then is the record of step 1 removed.
    const repairs = [...pending];
    if (torn !== null) {
      const cut = torn;
      // The same incomplete entry an earlier start already recorded and did not get to cut: it is not recorded twice.
      if (!repairs.some((repair) => repair.record_digest === cut.digest && repair.kept_bytes === cut.keptBytes && repair.dropped_sha256 === cut.droppedSha256)) {
        repairs.push(this.#planRepair(cut, ids, stored));
        writePendingRepairs(this.#journal.root, repairs);
      }
      dropTornTail(this.#journal.root, cut);
    }
    // D-207: a journal opened for the first time under a pin records its recovery epoch as its own record's first entry.
    if (fresh && pinnedEpoch !== null) {
      this.#write(this.#indexId, "note", INDEX_CLASS, { type: "recovery_epoch", epoch: pinnedEpoch }, { actor: LAYER_ACTOR });
      journalEpoch = pinnedEpoch;
    }
    this.#recoveryEpoch = journalEpoch === null ? null : Date.parse(journalEpoch);
    if (this.#pin !== null && this.#recoveryEpoch !== recoveryEpochOf(this.#pin)) return ["the journal's recovery epoch could not be set from the anchor pin (D-207)"];
    if (repairs.length > 0) {
      this.#recordRepairs(repairs);
      clearPendingRepairs(this.#journal.root);
    }
    // D-243: the lock this start took over, from a service that was provably no longer running, is on the record; only
    // now, once the journal has verified and any torn write is repaired, so it is never written to an unverified journal.
    const reclaimed = this.#lock?.cleared ?? null;
    if (reclaimed !== null) this.#write(this.#indexId, "note", INDEX_CLASS, { type: "stale_lock_reclaimed", reason: reclaimed.reason, holder: { ...reclaimed.holder } }, { actor: LAYER_ACTOR });
    const read = new Map<string, RecoveredEntry[]>();
    let ownEntries: RecoveredEntry[] = [];
    for (const id of ids) {
      // A record this start wrote to (the recovery's own notes, a lock take-over) is read again from the journal.
      const verdict = repairs.length > 0 || reclaimed !== null || (fresh && id === this.#indexId) ? verifyTrajectory(this.#journal.root, id) : stored.get(id)?.verdict;
      if (id !== this.#indexId) this.#known.add(id);
      if (verdict === undefined || !verdict.ok) continue;
      const entries = this.#read(id, verdict);
      const last = entries.at(-1);
      if (last !== undefined) this.#written.set(id, last.entry.data_class);
      if (id === this.#indexId) {
        ownEntries = entries;
        for (const item of entries) {
          if (field(item.payload, "type") !== "recovered_truncation") continue;
          for (const grant of field(item.payload, "exhausted_grants") as unknown[]) if (typeof grant === "string") this.#exhausted.add(grant);
        }
        continue;
      }
      if (!erased.records.has(id)) read.set(id, entries);
    }
    for (const id of erased.records) this.#erased.add(id);
    for (const [grant, count] of erased.grantUse) this.#erasedUse.set(grant, count);
    // D-266: THE replay, the one `juno journal report` runs too; D-373: with what the journal's own record says of each.
    const wide = journalWideOf(ownEntries);
    this.#lastNamed = Math.max(-1, ...wide.named.values());
    this.#lastJournalStop = Math.max(-1, ...wide.stops.map((stop) => stop.seq));
    for (const [id, entries] of read) this.#recovered.set(id, recoveredRecord(id, entries));
    // D-428: the sessions a run before this one found damaged, as the runner's own record keeps them.
    for (const { entry, payload } of read.get(this.#observationId) ?? []) {
      const stops = damageNoteStops(entry, payload);
      for (const id of stops ?? []) this.#damaged.add(id);
    }
    // D-794: a removal that was cut short is finished.
    if (this.#erased.size > 0) this.#removeErased();
    // §3.4.1: what was written and not yet copied off the host is copied before the service serves anything.
    const unanchored = await this.anchorPending();
    return unanchored.map((id) => `journal record ${id} could not be anchored (journalled as anchor_failed), so the service does not start (§3.4.1, D-201)`);
  }

  /**
   * What the repair of a torn final write will record (operator ruling D-206 item 1; D-207). Called only when every
   * entry before the incomplete one has verified (§3.4.2), agrees with every anchor held off the host (§3.4.1) and has
   * its payload. Changes nothing.
   *   - Every session open at the crash is found: one the journal admitted whose record shows no closing state.
   *   - Every grant such a session holds (its admission's list) or used (any call it made under one) is exhausted.
   */
  #planRepair(torn: TornTail, ids: readonly string[], stored: ReadonlyMap<string, StoredRecord>): PendingRepair {
    const open: string[] = [];
    const grants = new Set<string>();
    for (const id of ids) {
      if (id === this.#indexId) continue;
      const entries = this.#read(id, stored.get(id)?.verdict);
      // D-263, D-266: the admission and the last state by THE replay.
      const replay = replaySession(entries);
      const admission = replay.admission;
      if (admission.kind !== "admitted") continue;
      if (replay.state !== null && CLOSED_STATES.has(replay.state)) continue;
      open.push(id);
      const held = field(field(admission.payload, "task"), "grants");
      if (Array.isArray(held)) for (const grant of held) if (typeof grant === "string") grants.add(grant);
      for (const item of entries) {
        const grant = field(item.payload, "grant");
        if (item.entry.kind === "capability_call" && typeof grant === "string") grants.add(grant);
      }
    }
    return { record: torn.taskId, record_digest: torn.digest, how: torn.how, kept_entries: torn.kept.entries.length, kept_bytes: torn.keptBytes, dropped_bytes: torn.droppedBytes, dropped_sha256: torn.droppedSha256, open_sessions: open.sort(), exhausted_grants: [...grants].sort() };
  }

  /**
   * Writes the journal's notes of each repair, unless the journal already holds them (a start that lost its power after
   * writing a note and before the next step; D-213). Called after the incomplete entry is gone.
   *   - A `recovered_truncation` note in the journal's own record says which record, how many entries were kept, the
   *     size and digest of what was dropped, the open sessions and the exhausted grants. The exhausted grants are read
   *     back from that note at every later start.
   *   - The record that lost the entry gets a note of its own, so whoever reads that record alone sees it (§3.4.5).
   * A note is the same repair's when it names the same record, the same number of kept entries and the same dropped
   * bytes; a record cannot lose the same bytes at the same place twice, because the note itself then follows them.
   */
  #recordRepairs(repairs: readonly PendingRepair[]): void {
    for (const repair of repairs) {
      const what = { how: repair.how, kept_entries: repair.kept_entries, dropped_bytes: repair.dropped_bytes, dropped_sha256: repair.dropped_sha256 };
      const same = (payload: unknown): boolean => field(payload, "type") === "recovered_truncation" && field(payload, "kept_entries") === repair.kept_entries && field(payload, "dropped_sha256") === repair.dropped_sha256 && field(payload, "dropped_bytes") === repair.dropped_bytes;
      const index = this.#read(this.#indexId, verifyTrajectory(this.#journal.root, this.#indexId));
      if (!index.some((item) => item.entry.actor === LAYER_ACTOR && same(item.payload) && field(item.payload, "record_digest") === repair.record_digest)) {
        this.#write(this.#indexId, "note", INDEX_CLASS, { type: "recovered_truncation", record: repair.record, record_digest: repair.record_digest, ...what, open_sessions: repair.open_sessions, exhausted_grants: repair.exhausted_grants }, { actor: LAYER_ACTOR });
      }
      if (repair.record === null || repair.record === this.#indexId || repair.kept_entries === 0) continue;
      const record = this.#read(repair.record, verifyTrajectory(this.#journal.root, repair.record));
      const last = record[repair.kept_entries - 1];
      if (last === undefined || record.some((item) => item.entry.kind === "note" && item.entry.actor === LAYER_ACTOR && same(item.payload))) continue;
      this.#journal.append(repair.record, { kind: "note", actor: LAYER_ACTOR, provider: null, data_class: last.entry.data_class, cost: NO_COST }, encoder.encode(canonicalJson({ type: "recovered_truncation", ...what })));
    }
    const first = repairs[0];
    if (first !== undefined) {
      this.#recovery = { record: first.record, how: first.how, kept_entries: first.kept_entries, open_sessions: [...new Set(repairs.flatMap((repair) => repair.open_sessions))].sort(), exhausted_grants: [...new Set(repairs.flatMap((repair) => repair.exhausted_grants))].sort() };
    }
  }

  /** What this start recovered from a torn final write, or null (D-207). A service says it on its output. */
  get recovery(): RecoveredTruncation | null {
    return this.#recovery;
  }

  /** The lock this start took over from a service that was provably no longer running, or null (D-243). */
  get reclaimedLock(): { readonly reason: string; readonly holder: Readonly<Record<string, unknown>> } | null {
    const cleared = this.#lock?.cleared ?? null;
    return cleared === null ? null : { reason: cleared.reason, holder: { ...cleared.holder } };
  }

  /** The journal's recovery epoch in milliseconds, or null when it records none (D-207). */
  get recoveryEpoch(): number | null {
    return this.#recoveryEpoch;
  }

  /** The anchor pin the start-up check verified for this service, or null (D-208). */
  get pin(): VerifiedPin | null {
    return this.#pin;
  }

  /** A verified record's entries with their payloads. */
  #read(id: string, verdict: ChainVerdict | undefined): RecoveredEntry[] {
    if (verdict === undefined || !verdict.ok) return [];
    return verdict.entries.map((entry) => {
      if (entry.task_id !== id) return { entry, payload: undefined };
      const blob = readPayload(this.#journal.root, entry.payload_ref);
      if (blob.status !== "present") return { entry, payload: undefined };
      try {
        return { entry, payload: JSON.parse(decoder.decode(blob.bytes)) as unknown };
      } catch {
        return { entry, payload: undefined };
      }
    });
  }

  /**
   * §3.4.1, for the journal read interface only (`JournalRead`, which is not a Capability and is never in a grant): every
   * record this journal's own record names, as of now, in order of id. The journal's own record is not among them.
   */
  journalRecords(): string[] {
    return [...this.#known].filter((id) => !this.#erased.has(id)).sort();
  }

  /**
   * D-794: destroys what these records hold, and those `also` picks out of all it names. First the journal's own record says which they are and what grant uses their
   * calls made (deleting a conversation gives no grant a use back), then their payloads go from the disk; a payload some
   * other record names too stays. Their chains stand and verify. Nothing is written to them again. Answers the content
   * they named (files kept for undo, say), for whoever keeps it to remove.
   */
  erase(records: readonly string[], also: (id: string) => boolean = () => false): ReadonlySet<string> {
    if (this.#released) throw new SessionLayerError("the journal's lock was released when this service closed, so nothing can be deleted (D-221, D-445)");
    // Those `also` picks out go first: the ones named say what else is to go, until it is gone.
    const going = [...new Set([...[...this.#known].filter(also).sort(), ...records])].filter((id) => this.#known.has(id) && !this.#erased.has(id) && !id.startsWith(OWN_RECORD_PREFIX + "journal.") && id !== this.#observationId);
    // What a damaged record names cannot be read, so nothing is removed while one is (D-428).
    const damaged = this.unverified();
    if (damaged !== null) throw new SessionLayerError(`journal record ${damaged} does not verify, so nothing is deleted (D-794)`);
    const named = new Set<string>();
    const use: Record<string, number> = {};
    for (const id of going) {
      const verdict = this.#verify(id);
      if (!verdict.ok) continue;
      for (const { entry, payload } of this.#read(id, verdict)) {
        for (const match of JSON.stringify(payload ?? null).match(NAMED_CONTENT) ?? []) named.add(match);
        const grant = payload === undefined ? null : grantUseOf(entry, payload);
        if (grant !== null) use[grant] = (use[grant] ?? 0) + 1;
      }
    }
    if (going.length === 0) return named;
    this.#write(this.#indexId, "note", INDEX_CLASS, { type: "erased", records: going, grant_use: use }, { actor: LAYER_ACTOR });
    for (const id of going) {
      this.#erased.add(id);
      this.#sessions.delete(id);
      this.#recovered.delete(id);
      this.#admissions.delete(id);
    }
    for (const [grant, count] of Object.entries(use)) this.#erasedUse.set(grant, (this.#erasedUse.get(grant) ?? 0) + count);
    this.#removeErased();
    return named;
  }

  /** A record of this journal that does not verify now, or null: while there is one, nothing can be deleted (D-794). */
  unverified(): string | null {
    return [this.#indexId, ...this.#known].find((id) => !this.#verify(id).ok) ?? null;
  }

  /** Whether this record was deleted (D-794). */
  erased(id: string): boolean {
    return this.#erased.has(id);
  }

  /** Whether any conversation was ever deleted from this journal. */
  get hasErased(): boolean {
    return this.#erased.size > 0;
  }

  /** THE content every record that was not deleted names (D-413, D-794): what may still be needed. */
  namedContent(): ReadonlySet<string> {
    const named = new Set<string>();
    for (const id of [this.#indexId, ...this.#known]) {
      if (this.#erased.has(id)) continue;
      for (const entry of this.#verifiedOrNone(id)) {
        const blob = readPayload(this.#journal.root, entry.payload_ref);
        if (blob.status === "present") for (const match of decoder.decode(blob.bytes).match(NAMED_CONTENT) ?? []) named.add(match);
      }
    }
    return named;
  }

  #verifiedOrNone(id: string): readonly TrajectoryEntry[] {
    const verdict = this.#verify(id);
    return verdict.ok ? verdict.entries : [];
  }

  #removeErased(): void {
    const gone = new Set<ContentHash>();
    const kept = new Set<ContentHash>();
    let whole = true;
    for (const id of [this.#indexId, ...this.#known]) {
      const verdict = this.#verify(id);
      // What a damaged record names is not known, so nothing is removed until it is (fail closed: nothing is lost).
      if (!verdict.ok) {
        whole = false;
        continue;
      }
      for (const entry of verdict.entries) (this.#erased.has(id) ? gone : kept).add(entry.payload_ref);
    }
    if (whole) eraseBlobs(this.#journal.root, [...gone].filter((ref) => !kept.has(ref)));
  }

  /** §3.4.1, for the journal read interface only: whether this journal's own record names this record (D-202). */
  names(id: string): boolean {
    return this.#known.has(id);
  }

  /**
   * D-409, D-410: the journal's own record, read and verified only when its file changed since it was last read; null
   * when it does not verify (or cannot be read). What `journalWide` answers, so the write gate may ask it at every write.
   */
  #ownReading(): JournalWide | null {
    let file: { readonly size: number; readonly mtimeMs: number };
    try {
      file = statSync(entriesFile(this.#journal.root, this.#indexId));
    } catch {
      // D-433 (round 19 of PR #79): a journal's own record this layer has neither read nor written is not created yet (a
      // fresh journal names its first record on its first write): it says nothing, and nothing is stopped by it.
      if (!this.#written.has(this.#indexId)) return { named: new Map(), stops: [] };
      // D-432 (round 18 of PR #79, F1): one it has, that cannot be read now, is found damaged, as one that does not
      // verify is (`#observeDamage`): remembered for good, whatever happens to the file afterwards.
      this.#observeDamage(this.#indexId);
      return null;
    }
    if (this.#ownChecked !== null && this.#ownChecked.size === file.size && this.#ownChecked.mtimeMs === file.mtimeMs) return this.#ownChecked.wide;
    const verdict = this.#verify(this.#indexId);
    const wide = verdict.ok ? journalWideOf(this.#read(this.#indexId, verdict)) : null;
    this.#ownChecked = { size: file.size, mtimeMs: file.mtimeMs, wide };
    return wide;
  }

  /**
   * D-373, D-410: what the journal's own record says now, journal-wide (`journalWideOf`, the one reading of it): the own
   * loop reads it whenever a task is judged or compared (`#stopOf`). Null when that record does not verify now: nothing
   * it says can be read, and every task is then judged stopped for good (§3.4.5, fail-closed).
   */
  journalWide(): JournalWide | null {
    return this.#ownReading();
  }

  /**
   * D-412, D-413: whether record `id`'s session is stopped for good now, and why, by THE rule (`stopOf`), given its own
   * stop as its reader holds it: the journal's own record read as it stands now.
   */
  stopFor(id: string, own: string | null): string | null {
    const wide = this.#ownReading();
    return stopOf(own, wide, id, { records: this.#damaged, journal: this.#journalDamaged, halted: this.#halted });
  }

  /**
   * D-432 (D-413): THE check of whether a record verifies now, for a reader outside the layer (JUNO's own loop): the
   * layer's own (`#verify`), so a record a reader finds damaged is observed exactly as one the layer finds.
   */
  recordVerifies(id: string): boolean {
    return this.#verify(id).ok;
  }

  /** D-432 (D-413): whether a record was found damaged while a service ran, this run or one before it: the one memory. */
  foundDamaged(id: string): boolean {
    return this.#damaged.has(id);
  }

  /**
   * D-432: a task the runner's own record says was failed because its journal did not verify (a journal written before
   * D-428 kept no observation): observed as found damaged, by the one observer.
   */
  observeRecordedDamage(id: string): void {
    this.#observeDamage(id);
  }

  /**
   * D-428 (D-413): THE check of whether a record verifies, while the service runs. A record that does not is observed
   * damaged (`#observeDamage`), once and for good. Every check the layer makes after its start goes through it.
   */
  #verify(id: string): ReturnType<typeof verifyTrajectory> {
    const verdict = verifyTrajectory(this.#journal.root, id);
    if (!verdict.ok) this.#observeDamage(id);
    return verdict;
  }

  /**
   * D-428 (operator ruling on D-427): a record found damaged while the service runs. A session's record: that session is
   * stopped for good. The journal's own record: every session, for the rest of the run, and every session it names after
   * a restart. Nothing is written into the damaged record. The observation is journalled in the runner's own record, so
   * a restart keeps it; when that record cannot take it (it is itself damaged, or cannot be named), the service serves
   * nothing for the rest of the run (`halted`, fail closed). JUNO's other own records stop no session.
   */
  #observeDamage(id: string): void {
    if (this.#halted) return;
    // The runner's own records: the one that keeps the observations, and the own loop's (D-056).
    if (id === this.#observationId || id === RUNNER_RECORD_ID) {
      this.#halted = true;
      return;
    }
    let stops: string[];
    if (id === this.#indexId) {
      if (this.#journalDamaged) return;
      this.#journalDamaged = true;
      stops = [...this.#known].filter((known) => !known.startsWith(OWN_RECORD_PREFIX) && !this.#damaged.has(known)).sort();
    } else {
      if (id.startsWith(OWN_RECORD_PREFIX) || this.#damaged.has(id)) return;
      stops = [id];
    }
    for (const stopped of stops) this.#damaged.add(stopped);
    if (stops.length === 0) return;
    try {
      // The journal's own record is named after its folder; the note says only that it was that record.
      this.#write(this.#observationId, "note", INDEX_CLASS, id === this.#indexId ? { type: "record_damaged", journal: true, stops } : { type: "record_damaged", record: id, stops }, { actor: LAYER_ACTOR });
    } catch {
      this.#halted = true;
    }
  }

  /**
   * §3.4.1, for the journal read interface only: one record's entries with their payloads, verified as it stands now;
   * null for a record this journal does not name or one that does not verify (nothing of it is then shown).
   */
  verifiedRecord(id: string): RecoveredEntry[] | null {
    if (!this.#known.has(id) || this.#erased.has(id)) return null;
    const verdict = this.#verify(id);
    if (!verdict.ok) return null;
    return this.#read(id, verdict);
  }

  /**
   * D-322: `listener` is told the id of every record this layer appends to, after the append, so a reader can read only
   * what grew. It must only note the id (it runs on the writer's path); one that throws never fails a write.
   */
  observeAppends(listener: (taskId: string) => void): () => void {
    this.#appendListeners.add(listener);
    return () => this.#appendListeners.delete(listener);
  }

  /**
   * D-364: `observer` is given every entry written to this layer's journal, by the layer or by any boundary it made,
   * with its payload, after the entry is durable. An observer that throws makes that write throw.
   */
  observeEntries(observer: (entry: TrajectoryEntry, payload: Uint8Array) => void): () => void {
    return this.#journal.observe(observer);
  }

  /** This journal's own record's id (D-202). */
  get journalRecord(): string {
    return this.#indexId;
  }

  /**
   * The records as the journal held them, verified against their anchors, when this layer opened (D-201): what a mode
   * rebuilds its sessions from. Empty for a journal opened for the first time.
   */
  recovered(): readonly RecoveredRecord[] {
    return [...this.#recovered.values()];
  }

  /**
   * D-305: every record this journal admitted a session or task in, held in memory or not, this run or one before it:
   * what JUNO's own loop counts its tasks from, so a runner restarted on the journal counts the same.
   */
  admittedRecords(): string[] {
    return [...this.#known].filter((id) => this.admitted(id)).sort();
  }

  /**
   * D-462 (director ruling): THE answer to "which records are JUNO's own loop's" (D-413): every record this journal
   * admitted (`admittedRecords`) whose admission did not record mode `hook` or `gateway` (`admittedMode`). A record whose
   * admission names no mode is the own loop's. The runner reads its tasks from this alone; the estate's ledger reads
   * every admitted record (§9), so it keeps `admittedRecords`.
   */
  ownLoopRecords(): string[] {
    return this.admittedRecords().filter((id) => admittedMode(this.#admissionOf(id)) === "own_loop");
  }

  /** D-462: the payload of the note that admitted a record: this run's admission, else the one the journal held at start. */
  #admissionOf(id: string): Readonly<Record<string, unknown>> | null {
    return this.#admissions.get(id) ?? this.#recovered.get(id)?.admission ?? null;
  }

  /** Whether the journal already holds an admission under this id: an id is admitted once, across restarts (D-201). */
  admitted(taskId: string): boolean {
    const record = this.#recovered.get(taskId);
    return this.#sessions.has(taskId) || (record !== undefined && record.admission !== null);
  }

  /**
   * Every grant's use count, as the journal records it now (§3.2 `max_invocations`; D-201): one use per call the
   * boundary let proceed under the grant, in any record of any mode. The boundary journals that call in the same step
   * as it charges the grant, so the count in the journal and the count in a running service are the same number.
   *
   * At start every record has just been verified. Later, a record changed under a running service no longer verifies
   * (its task is failed when it is next touched, D-056) and cannot be counted; a count is then never lower than the one
   * the store this layer last counted for holds, so no use is forgotten that way either.
   */
  grantUse(): Map<string, number> {
    const used = new Map<string, number>();
    for (const [grant, count] of this.#erasedUse) used.set(grant, count);
    for (const id of this.#known) {
      if (this.#erased.has(id)) continue;
      const verdict = this.#verify(id);
      if (!verdict.ok) continue;
      for (const entry of verdict.entries) {
        if (entry.kind !== "capability_call") continue;
        const blob = readPayload(this.#journal.root, entry.payload_ref);
        if (blob.status !== "present") throw new SessionLayerError(`journal record ${id} entry ${String(entry.seq)} has no readable payload, so grant use cannot be counted (D-201)`);
        const payload: unknown = JSON.parse(decoder.decode(blob.bytes));
        // D-266: a grant's use by the one rule the replay, and so `juno journal report`, counts it by.
        const grant = grantUseOf(entry, payload);
        if (grant !== null) used.set(grant, (used.get(grant) ?? 0) + 1);
      }
    }
    for (const [grant, count] of this.#counted?.use() ?? []) used.set(grant, Math.max(used.get(grant) ?? 0, count));
    return used;
  }

  /**
   * Watches every `open` in this process: the spec judged, the refusals (empty when it opened) and the layer. The
   * entry-point test uses it to see that an entry ran THE shared check and admitted through the layer it got (D-194).
   * Returns the function that stops watching.
   */
  static observe(listener: (event: LayerOpened) => void): () => void {
    OBSERVERS.add(listener);
    return () => {
      OBSERVERS.delete(listener);
    };
  }

  /** Whether `value` is a layer `open` made (no other object passes, whatever its shape). */
  static genuine(value: unknown): value is SessionLayer {
    return typeof value === "object" && value !== null && #journal in value;
  }

  /** The layer a mode was given, if `open` made it for `service`; throws otherwise (D-194). */
  static require(value: unknown, service: ServiceName): SessionLayer {
    if (!SessionLayer.genuine(value)) throw new SessionLayerError(`the ${service} service was not given a session layer opened by the shared start-up check (D-194)`);
    if (value.#spec.service !== service) throw new SessionLayerError(`the session layer was opened for the ${value.#spec.service} service, not the ${service} service (D-194)`);
    return value;
  }

  get service(): ServiceName {
    return this.#spec.service;
  }

  get mode(): SessionMode {
    return MODE_OF_SERVICE[this.#spec.service];
  }

  /**
   * The journal's root, for readers in this process: the folder as it was opened, held by its handle (D-213), so a
   * reader reads the very folder this layer writes whatever is done to the path meanwhile.
   */
  get root(): string {
    return this.#journal.root;
  }

  /** The journal's path as the service was given it and the anchor pin names it: for messages and for other programs. */
  get path(): string {
    return this.#handle.path;
  }

  /** The anchor the start-up check verified, or null when none was configured. */
  get anchor(): TrustAnchor | null {
    return this.#anchor;
  }

  /** What the start-up check judged. */
  get spec(): StartupSpec {
    return this.#spec;
  }

  /** The enforcement boundary on this layer's journal; the only boundary a mode may use. */
  boundary(registry: CapabilityRegistry, grants: GrantStore, clock: () => Date = this.#clock): EnforcementBoundary {
    this.requireGrants(grants);
    return new EnforcementBoundary({ registry, grants, journal: this.#journal, clock });
  }

  /** A grant store must check signatures against the verified anchor, when one was configured (§3.2, D-116, D-194). */
  requireGrants(grants: GrantStore): void {
    if (this.#anchor !== null && !sameAnchor(this.#anchor, grants.trustAnchor)) throw new SessionLayerError("the grant store does not check grants against the trust anchor the start-up check verified (§3.2, D-194)");
    // D-201: a store a mode brings starts from the use the journal records, never from zero. Every mode passes its
    // store here before it can get a boundary, so no mode can leave it out.
    if (this.#adopted.has(grants)) return;
    grants.restoreUse(this.grantUse());
    // D-206, D-207: what the journal's recoveries decide for grants goes with the counts, for every mode.
    grants.restoreRecovery({ exhausted: this.#exhausted, recoveryEpoch: this.#recoveryEpoch });
    this.#adopted.add(grants);
    this.#counted = grants;
  }

  /** Throws unless `path` is one of the workspaces the start-up check judged, or inside one, lexically and as the kernel resolves it (D-194). */
  requireWorkspace(what: string, path: string): void {
    const real = realOrGiven(path);
    if (!this.#workspaces.some((root) => hostPathWithin(path, root.path) && hostPathWithin(real, root.real))) {
      throw new SessionLayerError(`${what} ${path} is not a workspace the start-up check judged; JUNO's state could overlap it (D-148, D-194)`);
    }
  }

  /**
   * Why a project may not be worked on in the folder `path` of its owner (P3A-R3): JUNO's own state overlaps it (D-148,
   * D-194), a link leads to it, or it is, by its real place, one with a folder that is a workspace already.
   */
  workspaceRefusals(path: string): readonly string[] {
    const refusals = workspaceOverlapRefusals(this.#spec, path, this.#host);
    if (refusals.length > 0) return refusals;
    const real = realOrGiven(path);
    if (!hostPathWithin(real, path) || !hostPathWithin(path, real)) return [`${path} is reached through a link; the folder itself is ${real}`];
    return this.#workspaces.filter((root) => root.path !== path && hostPathsOverlap(root.real, real)).map((root) => `${path} and the workspace ${root.path} are one inside the other`);
  }

  /** From now on `path` is a workspace too, judged by the start-up check's own rule. */
  addWorkspace(path: string): void {
    const refusals = this.workspaceRefusals(path);
    if (refusals.length > 0) throw new SessionLayerError(refusals.join("; "));
    if (!this.#workspaces.some((root) => root.path === path)) this.#workspaces.push({ path, real: realOrGiven(path) });
  }

  /** Throws unless `path` is state the start-up check judged, or inside it (D-194). */
  requireState(what: string, path: string): void {
    const items = [this.#spec.journal, ...this.#spec.state.map((item) => item.path), ...(this.#spec.anchor === null ? [] : [this.#spec.anchor])];
    if (!items.some((item) => hostPathWithin(path, item))) throw new SessionLayerError(`${what} ${path} is not state the start-up check judged (D-194)`);
  }

  /**
   * Before a service listens: `path` must be a socket the start-up check judged, its folder must still be writable by no
   * one but its owner, and `mode` may give at most read and write to the owner and group (D-144, D-173, D-194).
   */
  requireSocket(path: string, mode: number): void {
    if (!this.#spec.state.some((item) => item.kind === "socket" && item.path === path)) throw new SessionLayerError(`the socket ${path} is not one the start-up check judged (D-194)`);
    const refusals = socketRefusals("the socket", path, this.#host);
    if ((mode & 0o007) !== 0 || (mode & ~0o660) !== 0) refusals.push("the socket's mode may give at most read and write to its owner and group (D-173)");
    if (refusals.length > 0) throw new SessionLayerError(refusals.join("; "));
  }

  /**
   * Removes the socket file a service killed without a stop left at `path`, so this service can listen there (D-243).
   * Only while this layer holds the journal's lock (no other JUNO process writes this journal), only a socket judged by
   * the start-up check, owned by this process's user, on which nothing answers. Whether anything answers is asked of
   * `nothingAnswers`, the mediated services' own Unix-socket probe: the enforcement package holds no socket code (D-073).
   * Anything else is left as it is, and listening then refuses as before. Answers whether it removed one.
   */
  async clearStaleSocket(path: string, nothingAnswers: (socketPath: string) => Promise<boolean>): Promise<boolean> {
    if (this.#lock === null || !this.#spec.state.some((item) => item.kind === "socket" && item.path === path)) return false;
    // Judged through the host, as every other ownership here is (D-194).
    const facts = this.#host.lstat(path);
    if (facts === null || !platform().channels.is(facts) || facts.uid !== this.#host.uid) return false;
    if (!(await nothingAnswers(path))) return false;
    unlinkSync(path);
    this.#clearedSockets.push(path);
    return true;
  }

  /** The socket files left by a service killed without a stop that this start removed (D-243). */
  get clearedSockets(): readonly string[] {
    return [...this.#clearedSockets];
  }

  /**
   * Why a file this running service is asked to read later (a session file, a grant file) must be refused: the start-up
   * check's own rules, against this layer's workspaces and host (D-196). Empty when it may be read.
   */
  fileRefusals(what: string, path: string): string[] {
    return laterFileRefusals(what, path, this.#workspaces.map((root) => root.path), this.#host);
  }

  /** Reads a file `fileRefusals` accepted, through this layer's host. */
  readFile(path: string): string {
    return this.#host.readFile(path);
  }

  now(): number {
    return this.#clock().getTime();
  }

  /** A journal record outside any session (the runner's and registry's own records). */
  append(taskId: string, kind: EntryDraft["kind"], dataClass: DataClass, payload: unknown, options: RecordOptions): number {
    if (taskId === this.#indexId) throw new SessionLayerError("the journal's own record is written only by the session layer (D-202)");
    return this.#write(taskId, kind, dataClass, payload, options);
  }

  /** Every journal write of this layer; the journal's own record is written only from inside the layer. */
  #write(taskId: string, kind: EntryDraft["kind"], dataClass: DataClass, payload: unknown, options: RecordOptions): number {
    // D-221, D-445 (review round 5): no write without the journal's lock: once a layer that held it has released it (its
    // service closed), another writer may hold it, and an entry written now would fork the chain after the last anchor.
    if (this.#released) throw new SessionLayerError(`the journal's lock was released when this service closed, so nothing more is written to ${taskId} (D-221, D-445)`);
    if (this.#erased.has(taskId)) throw new SessionLayerError(`${taskId} was deleted, so nothing more is written to it (D-794)`);
    // D-428: before the first session record is named, the runner's own record is opened (named, with the layer's note
    // that opens it), so an observation of a damaged record can always be kept there while it is intact, even once the
    // journal's own record cannot name anything more.
    if (!taskId.startsWith(OWN_RECORD_PREFIX) && !this.#known.has(this.#observationId)) this.#write(this.#observationId, "note", INDEX_CLASS, { type: "observations_opened" }, { actor: LAYER_ACTOR });
    // D-202: a record is named in the journal's own record before its first entry is written.
    if (taskId !== this.#indexId && !this.#known.has(taskId)) {
      this.#lastNamed = this.#appendTo(this.#indexId, { kind: "note", actor: LAYER_ACTOR, provider: null, data_class: INDEX_CLASS, cost: NO_COST }, encoder.encode(canonicalJson({ type: "record", task: taskId }))).seq;
      this.#written.set(this.#indexId, INDEX_CLASS);
      this.#known.add(taskId);
    }
    const draft: EntryDraft = { kind, actor: options.actor, provider: options.provider ?? null, data_class: dataClass, cost: options.cost ?? NO_COST };
    const seq = this.#appendTo(taskId, draft, encoder.encode(canonicalJson(payload))).seq;
    this.#written.set(taskId, dataClass);
    // D-322: who wants to know which records grew is told, after the write; a listener only notes the id, and one that
    // throws never fails a write.
    for (const listener of this.#appendListeners) {
      try {
        listener(taskId);
      } catch {
        // A listener's failure is its own.
      }
    }
    return seq;
  }

  /**
   * D-428: one append to a record while the service runs. The journal writer refuses a record whose chain does not
   * verify (nothing is written into it); that record is then observed damaged, and the refusal goes on to the caller.
   */
  #appendTo(id: string, draft: EntryDraft, bytes: Uint8Array): { readonly seq: number } {
    try {
      return this.#journal.append(id, draft, bytes);
    } catch (error: unknown) {
      if (error instanceof JournalIntegrityError) this.#observeDamage(id);
      throw error;
    }
  }

  /** How this layer anchors (§3.4.1, D-198). */
  get anchoring(): Anchoring {
    return this.#anchoring;
  }

  /** The `anchoring` note every session records before its first anchor: the interval and the journal key (§3.4.1). */
  anchoringNote(): { readonly type: "anchoring"; readonly interval_ms: number; readonly journal_key: string } {
    return { type: "anchoring", interval_ms: this.#anchoring.intervalMs, journal_key: journalKeyFingerprint(this.#anchoring.journalKey) };
  }

  /**
   * Anchors one journal record's head (§3.4.1, D-122, D-198; on this machine first, P3A-R7): signed with the journal key, appended to the
   * destination. Nothing new since the last anchor: nothing to do. When the destination already holds an anchor at this
   * seq (a restart), it counts only if it names the same head. A failure is journalled (`anchor_failed`, at `dataClass`
   * or the class of the record's last entry) and answers false. Anchors run one at a time.
   */
  anchorHead(recordId: string, dataClass?: DataClass): Promise<boolean> {
    const run = this.#anchorQueue.then(() => this.#anchorNow(recordId, dataClass));
    this.#anchorQueue = run.catch(() => undefined);
    return run;
  }

  async #anchorNow(recordId: string, dataClass: DataClass | undefined): Promise<boolean> {
    const verdict = this.#verify(recordId);
    if (!verdict.ok) return false;
    const head = verdict.head;
    if (head === null) return true;
    if (this.#contradicted) {
      this.#stopEverySession("anchor_disagrees");
      return false;
    }
    if (this.#anchored.get(recordId)?.seq === head.seq) return true;
    const now = this.#clock();
    const anchor = anchorOf(recordId, head, now, this.#anchoring.journalKey.privateKey);
    try {
      try {
        await this.#anchoring.sink.append(anchor);
      } catch (error: unknown) {
        if (!(error instanceof AnchorExistsError)) throw error;
        const stored = (await this.#anchoring.sink.list(taskDigest(recordId))).find((item) => (item as { seq?: unknown }).seq === head.seq) as { head?: unknown } | undefined;
        if (stored?.head !== head.hash) throw new Error(`the destination holds a different anchor at seq ${String(head.seq)}`, { cause: error });
      }
    } catch (error: unknown) {
      const recordClass = dataClass ?? this.#written.get(recordId) ?? { sensitivity: "internal" as const, integrity: "derived" as const };
      // The journal's own record is a record like any other here (D-203): its failed anchor is journalled in it.
      // D-794: nothing is written into a deleted record; its failed anchor is journalled in the journal's own.
      this.#write(this.#erased.has(recordId) ? this.#indexId : recordId, "note", recordClass, { type: "anchor_failed", seq: head.seq, head: head.hash, reason: error instanceof Error ? error.message : String(error) }, { actor: ANCHOR_ACTOR });
      // Operator ruling D-211 item 1 (D-213): an anchor that could not be read back from the pinned repository, or a
      // destination changed under the service, says nothing this run anchors is known to be off the host. Every
      // session stops, not only this record's; each stop is journalled (D-203).
      if (error instanceof AnchorReadBackError) this.#stopEverySession("anchor_unavailable");
      return false;
    }
    this.#anchored.set(recordId, { seq: head.seq, at: now.getTime() });
    this.#copier?.kept(anchor);
    return true;
  }

  /**
   * D-203, D-213, D-373: every session the journal holds stops for good, in memory or not, so which sessions a stop
   * reaches is decided by the journal alone. The stop is journalled first in the journal's own record (so a start, a
   * report and the own loop's replay find it even if what follows is cut short), then in each session's own record, in
   * the order of their ids.
   */
  #stopEverySession(reason: string): void {
    // D-412: which sessions are already stopped is decided by THE rule (`stopFor`), for every session alike, held in
    // memory or not, before this stop is journalled (once journalled, it would reach them all).
    const open = [...this.#known].sort().filter((id) => this.#stoppable(id));
    // Once for every record named so far: a stop already journalled after the last naming reaches them all. D-425 (round
    // 15 of PR #79): never into a journal's own record that does not verify: nothing can be written there, and THE rule
    // already stops every session by it (`journal_record_unverifiable`), so `open` is empty and nothing is journalled.
    if (this.#ownReading() !== null && this.#lastNamed > this.#lastJournalStop) this.#lastJournalStop = this.#write(this.#indexId, "note", INDEX_CLASS, { type: "journal_stopped", reason }, { actor: LAYER_ACTOR });
    for (const id of open) this.#stopSession(id, reason);
  }

  /**
   * D-424 (D-413; round 14 of PR #79): THE one decision of which records a stop for good reaches: a session the journal
   * admitted (in memory or not; never JUNO's own records, a refused admission or a record that admitted nothing) that
   * THE rule (`#stopNow`) says is not stopped yet, and D-426 (round 16): whose record verifies now (§3.4.2). Nothing can
   * be written into a record that does not verify, and it never runs again anyway (§3.4.5), so no stop is ever written
   * there. Every stop of a session asks it (of every session, of each whose anchoring failed, and a session's own failed
   * anchor, through `stopIfOpen`), and nothing else decides it.
   */
  #stoppable(id: string): boolean {
    return this.admitted(id) && this.#stopNow(id) === null && this.#verify(id).ok;
  }

  /**
   * D-435 (D-287, D-294, D-306, D-311): a phone "decline": stops one session or task for good, reason `declined`,
   * journalled in its record with who answered and with what (the phone surface, the token's id, the queue item), if a
   * stop reaches it (`#stoppable`, the one decision); else nothing. Answers whether it stopped it. A hook or gateway
   * session's every later call is then denied; a task of JUNO's own loop must then fail, as at TTL expiry (§6.4).
   */
  decline(id: string, actor: string, detail: Readonly<Record<string, unknown>>): boolean {
    if (!this.#stoppable(id)) return false;
    this.#stopSession(id, "declined", { actor, detail });
    return true;
  }

  /** D-424, D-426: stops one session for good, `reason` journalled, if a stop reaches it (`#stoppable`); else nothing. */
  stopIfOpen(id: string, reason: string): void {
    if (this.#stoppable(id)) this.#stopSession(id, reason);
  }

  /**
   * D-412, D-419: whether a session is stopped for good now, by THE rule: the session in memory answers it (its `stopped`
   * asks `stopFor`), else `stopFor` is asked with the record's own stop as the start read it. Each own stop is combined
   * with the journal-wide stops once, in `stopFor`.
   */
  #stopNow(id: string): string | null {
    const session = this.#sessions.get(id);
    return session === undefined ? this.stopFor(id, this.#recovered.get(id)?.replay.stop ?? null) : session.stopped;
  }

  /**
   * D-373, D-412: one session not yet stopped stops for good: its stop journalled in its record, in memory or not. D-423:
   * every caller has asked THE rule (`#stopNow`) and found the session not stopped, before any stop it journals.
   */
  #stopSession(id: string, reason: string, by: StopBy = ANCHORING_STOP): void {
    const session = this.#sessions.get(id);
    if (session !== undefined) {
      session.stop(reason, by);
      return;
    }
    const recovered = this.#recovered.get(id);
    if (recovered === undefined) return;
    this.#write(id, "note", this.classOf(id), { ...by.detail, type: "stopped", reason }, { actor: by.actor });
    this.#recovered.set(id, { ...recovered, replay: { ...recovered.replay, stop: reason } });
  }

  /** Whether a record is due an anchor: never anchored, or its interval has passed since the last one (§3.4.1). */
  anchorDue(recordId: string): boolean {
    const last = this.#anchored.get(recordId);
    return last === undefined || this.now() - last.at >= this.#anchoring.intervalMs;
  }

  /** Whether every entry of a record this layer wrote is anchored. */
  anchoredUpToDate(recordId: string): boolean {
    const verdict = this.#verify(recordId);
    return verdict.ok && (verdict.head === null || this.#anchored.get(recordId)?.seq === verdict.head.seq);
  }

  /**
   * Anchors every record this layer wrote that has entries after its last anchor (refused admissions and calls from
   * sessions never admitted included). Answers the records that could not be anchored. A service runs it at each
   * interval (`startAnchoring`) and when it stops (`close`), so no record of any mode is left unanchored for longer
   * than one interval while the service runs (§3.4.1, D-198).
   */
  async anchorPending(): Promise<string[]> {
    const failed: string[] = [];
    for (const recordId of [...this.#written.keys()]) {
      if (!(await this.anchorHead(recordId))) failed.push(recordId);
    }
    // §3.4.1: a session whose head cannot be anchored stops for good. The journal's own record names every record, so
    // when it cannot be anchored no session's history is fully off the host, and every session stops (D-203).
    if (failed.includes(this.#indexId)) this.#stopEverySession("anchor_unavailable");
    // D-373: a session whose own head could not be anchored stops, in memory or not. D-423 (round 13 of PR #79): only one
    // THE rule says is not stopped yet (`#stopNow`), as the stop of every session decides, so a session already stopped
    // is never stopped again, whichever way it is held.
    // D-424 (round 14): by the one function that decides which records a stop reaches (`#stoppable`): a session the
    // journal admitted, never JUNO's own records.
    else for (const id of [...failed].sort().filter((id) => this.#stoppable(id))) this.#stopSession(id, "anchor_unavailable");
    return failed;
  }

  /** The class a record's own notes are written at: that of its last entry. */
  classOf(recordId: string): DataClass {
    return this.#written.get(recordId) ?? INDEX_CLASS;
  }

  /** Starts anchoring every pending record once per interval, in the background; `close` stops it (D-198). */
  startAnchoring(): void {
    if (this.#timer !== null) return;
    this.#timer = (this.#anchoring.every ?? realInterval)(
      () =>
        // Fail-closed (D-203): if the anchoring itself cannot run, no session goes on. D-425: if even that stop cannot be
        // journalled while the journal's own record verifies (a write that fails), the rejection ends the service: no
        // session goes on unjournalled. A journal's own record that does not verify never makes it fail (above).
        this.anchorPending().then(
          () => undefined,
          () => {
            this.#stopEverySession("anchor_unavailable");
          },
        ),
      this.#anchoring.intervalMs,
    );
  }

  /** Stops the interval and anchors everything pending (a service's last act, §3.4.1). Answers the records that failed. */
  async close(): Promise<string[]> {
    // N1 (Increment 6 review round 7): from the moment closing starts, before the last anchoring is awaited, a service's
    // timers see the layer as no longer writable, so nothing they write can follow the final anchor. The layer's own
    // closing writes (its anchoring) are not timers', and go on.
    this.#closing = true;
    this.#timer?.();
    this.#timer = null;
    try {
      const failed = await this.anchorPending();
      // P3A-R7: the last copy, for a registered time at most; the next start copies what the repository still lacks.
      await this.#copier?.finish();
      return failed;
    } finally {
      this.releaseLock();
    }
  }

  /**
   * D-445 (review round 6): whether this layer may still write: false once it released the journal's lock it held (its
   * service closed). THE one fact a timer of the service reads to stop itself.
   */
  get writable(): boolean {
    return !this.#released && !this.#closing;
  }

  /** Releases the journal's lock, if this layer holds it (D-221); the layer writes nothing more after it. */
  releaseLock(): void {
    if (this.#lock !== null) this.#released = true;
    this.#lock?.release();
    this.#lock = null;
  }

  /**
   * D-457, D-413 (review round 2 note N3 of PR #89): the mode of a session this layer opens, decided here alone: the mode
   * that opens it (own loop, hook or gateway, all hosted by the one service), else the service's own.
   */
  #sessionMode(given: SessionMode | undefined): SessionMode {
    return given ?? this.mode;
  }

  /**
   * D-457: a second start of the service, refused because this layer holds the journal's one-writer lock (D-221), is
   * recorded in the journal's own record by this layer, which alone may write it: the modes that start asked for, and
   * why it was refused. Bounded, so a refused start cannot fill the journal's own record with text.
   */
  noteRefusedStart(modes: readonly string[], why: string): number {
    const known = modes.filter((mode): mode is "hook" | "gateway" | "own_loop" | "console" | "phone" => ["hook", "gateway", "own_loop", "console", "phone"].includes(mode));
    return this.#write(this.#indexId, "note", INDEX_CLASS, { type: "start_refused", modes: [...new Set(known)], why: why.slice(0, 2_000) }, { actor: LAYER_ACTOR });
  }

  /**
   * D-486 (architecture §5.2: every run records its effective parameters): the service's effective parameter set, each
   * value with the layer and source it came from, recorded in the journal's own record by this layer, which alone may
   * write it: at the service's start (`service_start`, `changed` empty) and at every accepted change (`changed`, the ids
   * that changed). Every session the service hosts runs under the set last recorded before it.
   */
  noteParameters(reason: "service_start" | "changed", values: Readonly<Record<string, unknown>>, changed: readonly string[]): number {
    return this.#write(this.#indexId, "note", INDEX_CLASS, { type: "parameters", reason, values, changed: [...changed] }, { actor: LAYER_ACTOR });
  }

  /** A refused admission: never run, never referenced, so recorded at the most restrictive class. */
  refuse(taskId: string, payload: Record<string, unknown>, actor: string): number {
    return this.append(taskId, "note", REFUSED_ADMISSION_CLASS, { type: "admission", outcome: "rejected", ...payload }, { actor });
  }

  /** Admits a session: journals its admission and opens it. An id is admitted once, across restarts too (D-201). */
  admit(taskId: string, limits: SessionLimits, admission: { readonly dataClass: DataClass; readonly payload: Record<string, unknown>; readonly actor: string; readonly now?: () => number; readonly admittedAt?: number; readonly mode?: SessionMode }): GovernedSession {
    if (this.#sessions.has(taskId)) throw new SessionLayerError(`session ${taskId} is already open`);
    if (this.admitted(taskId)) throw new SessionLayerError(`the journal already holds an admission of ${taskId}; an id is admitted once (D-201)`);
    const now = admission.now ?? (() => this.now());
    // D-370: a mode that records its admission time passes that very time, so the session's limits run from the time the
    // journal records, as they do for a session rebuilt from it.
    // D-457: the one service hosts every mode, so a session's mode is the mode that opens it; the service's own otherwise.
    const session = new GovernedSession(this, taskId, this.#sessionMode(admission.mode), limits, admission.admittedAt ?? now(), { ...NO_SPEND }, now);
    const recorded = { type: "admission", outcome: "admitted", ...admission.payload };
    this.append(taskId, "note", admission.dataClass, recorded, { actor: admission.actor });
    this.#admissions.set(taskId, recorded);
    this.#sessions.set(taskId, session);
    return session;
  }

  /**
   * D-365: a session for a fresh replay of a record, held by nobody: it is not registered, so opening it changes nothing
   * the layer holds, and the replay writes nothing through it.
   */
  detachedSession(taskId: string, limits: SessionLimits, state: { readonly admittedAt: number; readonly spent: Spend; readonly now?: () => number; readonly mode?: SessionMode }): GovernedSession {
    return new GovernedSession(this, taskId, this.#sessionMode(state.mode), limits, state.admittedAt, { ...state.spent }, state.now ?? (() => this.now()));
  }

  /**
   * Reopens a session for the own loop's rebuild (the own loop's resume); journals nothing, and derives nothing. D-369
   * (from round 6 of PR #79, under D-364): everything the session holds of the task (its spend, rejections, anchoring
   * note and stop for good, D-201, D-203) is derived by the own loop's one replay of the task's journal, the same that
   * keeps the running task's session, so a rebuilt session cannot hold state a replay of its journal does not.
   */
  restore(taskId: string, limits: SessionLimits, state: { readonly admittedAt: number; readonly spent: Spend; readonly now?: () => number; readonly mode?: SessionMode }): GovernedSession {
    const session = new GovernedSession(this, taskId, this.#sessionMode(state.mode), limits, state.admittedAt, { ...state.spent }, state.now ?? (() => this.now()));
    this.#sessions.set(taskId, session);
    return session;
  }

  #noted(taskId: string): boolean {
    return this.#recovered.get(taskId)?.entries.some((item) => item.entry.kind === "note" && field(item.payload, "type") === "anchoring") === true;
  }

  /**
   * Reopens a hook or gateway session exactly as its journal leaves it (operator ruling D-201), for every mediated
   * mode the same way; journals nothing. From the record verified at start it rebuilds:
   *   - the admission time, so the time limit and the wall-clock budget go on from admission, not from the restart;
   *   - the calls counted against the budget: every call the boundary judged (`capability_call`), every call rejected
   *     before it (a `rejection` note that names no judged call), every call passed to the gateway (`gateway_call`), and
   *     every call parked before the boundary (a park that names no judged call, other than `budget_exceeded` and
   *     `rejection_limit`, which count nothing, and an injected command parked before the call was counted, D-152);
   *   - the consecutive rejections (§2.7.1 A4): each rejection since the last park or the last call that proceeded;
   *   - a stop for good (`anchor_unavailable`, §3.4.1), which the layer journals at the moment it stops the session.
   * Answers the session and its record, from which the mode rebuilds what only it knows (its floor, its pending calls).
   * Null when the journal holds no admission under this id.
   */
  resume(taskId: string, limits: SessionLimits, options: { readonly now?: () => number; readonly mode?: SessionMode } = {}): { readonly session: GovernedSession; readonly record: RecoveredRecord } | null {
    const record = this.#recovered.get(taskId);
    if (record === undefined || record.admission === null) return null;
    if (this.#sessions.has(taskId)) throw new SessionLayerError(`session ${taskId} is already open`);
    // D-268: the admission time by THE replay, which `juno journal report` reads too.
    const admittedAt = record.replay.admitted_at;
    if (admittedAt === null) throw new SessionLayerError(`the admission of ${taskId} records no admission time, so its limits cannot be rebuilt (D-201)`);
    // D-256, D-266: the calls counted against the budget, the consecutive rejections and the stop, by THE replay,
    // which `juno journal report` reads too.
    const { turns } = record.replay;
    const rejections: RejectionMark[] = [...record.replay.rejections];
    const session = new GovernedSession(this, taskId, this.#sessionMode(options.mode), limits, admittedAt, { ...NO_SPEND, turns }, options.now ?? (() => this.now()));
    session.setRejections(rejections);
    if (this.#noted(taskId)) session.noteAnchoring();
    // D-419: the record's own stop, as THE replay folded it; the session's `stopped` combines it once (`stopFor`).
    session.restoreStop(record.replay.stop);
    this.#sessions.set(taskId, session);
    return { session, record };
  }

  session(taskId: string): GovernedSession | undefined {
    return this.#sessions.get(taskId);
  }

  /** Every session this layer opened, for the entry-point test (D-194). */
  sessions(): readonly GovernedSession[] {
    return [...this.#sessions.values()];
  }
}

export type CallStart =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "ttl_expired" }
  /** D-418: the session is stopped for good, by THE rule (`stopFor`); `stop` is why. No call of it starts again. */
  | { readonly ok: false; readonly reason: "stopped"; readonly stop: string }
  | { readonly ok: false; readonly reason: "budget_exceeded"; readonly axes: readonly BudgetAxis[] };

/** The actor of the layer's own anchoring records. */
export const ANCHOR_ACTOR = "juno.anchoring";

/** D-435: who journals a stop for good, and what else its note records (a phone "decline": the surface, token and item). */
export type StopBy = { readonly actor: string; readonly detail: Readonly<Record<string, unknown>> };
const ANCHORING_STOP: StopBy = Object.freeze({ actor: ANCHOR_ACTOR, detail: Object.freeze({}) });

/**
 * D-203, D-416, D-419, D-428: whether an entry is one of the shared layer's own notes in a record of JUNO's: the
 * anchoring layer's note of a failed anchoring of the record it is in (any record, JUNO's own included), or the layer's
 * observation of a record found damaged (in the runner's own record, `damageNoteStops`). A reader of such a record (the
 * journal's own record, the runner's, the registry's) reads past it. The one test of it, for every reader (D-413).
 */
export function layerNote(entry: Pick<TrajectoryEntry, "kind" | "actor">, payload: unknown): boolean {
  if (entry.kind === "note" && entry.actor === ANCHOR_ACTOR && field(payload, "type") === "anchor_failed") return true;
  if (entry.kind === "note" && entry.actor === LAYER_ACTOR && field(payload, "type") === "observations_opened") return true;
  return damageNoteStops(entry, payload) !== null;
}

/**
 * D-428: the sessions an observation of a damaged record stops (the layer's `record_damaged` note in the runner's own
 * record), or null for any other entry. The one reading of it, at a start and for every reader that reads past it.
 */
export function damageNoteStops(entry: Pick<TrajectoryEntry, "kind" | "actor">, payload: unknown): readonly string[] | null {
  if (entry.kind !== "note" || entry.actor !== LAYER_ACTOR || field(payload, "type") !== "record_damaged") return null;
  const stops = field(payload, "stops");
  return Array.isArray(stops) && stops.every((id) => typeof id === "string") ? (stops as string[]) : null;
}

/** One admitted session: its limits, its spend, its consecutive rejections, and its journal records. */
export class GovernedSession {
  readonly #layer: SessionLayer;
  readonly id: string;
  readonly mode: SessionMode;
  readonly limits: SessionLimits;
  readonly admittedAt: number;
  readonly #spent: Spend;
  #runningSince: number | null;
  #rejections: RejectionMark[] = [];
  #parks = 0;
  #lastPark: string | null = null;
  #anchoringNoted = false;
  /**
   * D-418, D-419: the session's OWN stop for good, as its own record says it (its first `stopped` note, or one this
   * session journals). Never read but as `stopFor`'s argument: whether the session is stopped is `stopped`, below.
   */
  #stopped: string | null = null;
  readonly #now: () => number;

  constructor(layer: SessionLayer, id: string, mode: SessionMode, limits: SessionLimits, admittedAt: number, spent: Spend, now: () => number) {
    this.#layer = layer;
    this.#now = now;
    this.id = id;
    this.mode = mode;
    this.limits = limits;
    this.admittedAt = admittedAt;
    this.#spent = spent;
    this.#runningSince = limits.clock === "from_admission" ? admittedAt : null;
  }

  /** §6.4: TTL is wall time since admission, parked time included. */
  expired(): boolean {
    return this.#now() - this.admittedAt >= this.limits.ttl;
  }

  /** Spend so far, with the running time up to now. */
  spent(): Spend {
    return this.spentAt(this.#now());
  }

  /** D-374: the spend at `at`, one clock reading the caller took (and records with it), never a second reading. */
  spentAt(at: number): Spend {
    const running = this.#runningSince === null ? 0 : Math.max(0, at - this.#runningSince);
    return { ...this.#spent, wall_clock_ms: this.#spent.wall_clock_ms + running };
  }

  /** Whether this session's `anchoring` note is in its journal. */
  get anchoringNoted(): boolean {
    return this.#anchoringNoted;
  }

  /** The `anchoring` note is already in this session's journal (a session rebuilt from it, D-201). */
  noteAnchoring(): void {
    this.#anchoringNoted = true;
  }

  /** Sets the consecutive rejections the journal records (a session rebuilt from it, D-201). */
  setRejections(marks: readonly RejectionMark[]): void {
    this.#rejections = [...marks];
  }

  /**
   * Sets the spend a journal entry records, as of `at` (the entry's own time; the own loop's replay, D-364): a running
   * clock counts on from that moment, so the time the entry already holds is never counted twice.
   */
  setSpent(spent: Spend, at: number = this.#now()): void {
    Object.assign(this.#spent, spent);
    if (this.#runningSince !== null && this.limits.clock === "while_running") this.#runningSince = at;
  }

  /** Starts the wall clock, at `at` (an entry's own time, for a replay, D-364) or now. */
  startClock(at: number = this.#now()): void {
    if (this.#runningSince === null) this.#runningSince = at;
  }

  /** Whether the session's wall clock is counting now. */
  get clockRunning(): boolean {
    return this.#runningSince !== null;
  }

  /** Stops the wall clock, at `at` (an entry's own time, for a replay, D-364) or now. */
  stopClock(at: number = this.#now()): void {
    if (this.#runningSince === null || this.limits.clock === "from_admission") return;
    this.#spent.wall_clock_ms += Math.max(0, at - this.#runningSince);
    this.#runningSince = null;
  }

  charge(spend: Partial<Pick<Spend, "tokens" | "currency" | "turns">>): void {
    this.#spent.tokens += spend.tokens ?? 0;
    this.#spent.currency += spend.currency ?? 0;
    this.#spent.turns += spend.turns ?? 0;
  }

  /** Metered axes with nothing left (all metered axes, or the ones named, which must be metered). */
  exhausted(axes: readonly BudgetAxis[] = this.limits.metered): BudgetAxis[] {
    return exhaustedAxes(this.spent(), this.limits.budget, axes.filter((axis) => this.limits.metered.includes(axis)));
  }

  overrun(): BudgetAxis[] {
    return overrunAxes(this.spent(), this.limits.budget, this.limits.metered);
  }

  /**
   * D-418 (operator ruling on D-417): why the session is stopped for good, or null while it may go on, by THE rule
   * (`stopFor`, D-412, D-413): its own stop, else the first journal-wide stop made after it was named, and every session
   * when the journal's own record does not verify. The gate of every call in every mode asks this, never its own stop.
   */
  get stopped(): string | null {
    return this.#layer.stopFor(this.id, this.#stopped);
  }

  /**
   * Stops the session for good: no call starts again (a session whose head cannot be anchored stops, §3.4.1, D-198).
   * Called by the layer alone (`#stopSession`), once its one decision (`#stoppable`) says a stop reaches the session
   * (D-412, D-418, D-424, D-426).
   */
  stop(reason: string, by: StopBy = ANCHORING_STOP): void {
    this.#stopped = reason;
    // D-203: the stop is journalled when it happens, whoever stops the session (a call, or the interval's anchoring in
    // the background, or a phone "decline", D-435), so a restart finds it. The journal is on this host.
    this.#layer.append(this.id, "note", this.#layer.classOf(this.id), { ...by.detail, type: "stopped", reason }, { actor: by.actor });
  }

  /**
   * The own stop of a session just rebuilt from its record (`resume`), as THE replay of its entries folded it
   * (`replaySession`, by `ownStopStep`); journals nothing.
   */
  restoreStop(stop: string | null): void {
    this.#stopped = stop;
  }

  /** D-364, D-419: one entry of the session's own record, folded into its own stop by THE fold (`ownStopStep`); journals nothing. */
  noteEntry(entry: { readonly kind: string }, payload: unknown): void {
    this.#stopped = ownStopStep(this.#stopped, entry, payload);
  }

  /**
   * Anchors this session's head off the host (§3.4.1, D-198). The first time, it journals the `anchoring` note (the
   * interval and the journal key) and anchors, whatever is due; later, only when the interval has passed, unless
   * `force`. A head that cannot be anchored stops the session for good. Answers whether the session may go on.
   */
  async anchor(dataClass: DataClass, options: { readonly force?: boolean } = {}): Promise<boolean> {
    if (this.stopped !== null) return false;
    if (!this.#anchoringNoted) {
      this.#anchoringNoted = true;
      this.record("note", dataClass, this.#layer.anchoringNote(), { actor: ANCHOR_ACTOR });
    } else if (options.force !== true && !this.#layer.anchorDue(this.id)) return true;
    if (await this.#layer.anchorHead(this.id, dataClass)) return true;
    // A read-back failure has already stopped every session, this one included (D-213); THE rule says so. D-426: whether
    // a stop reaches this session is the layer's one decision (`#stoppable`), never this session's own.
    this.#layer.stopIfOpen(this.id, "anchor_unavailable");
    return false;
  }

  /**
   * One call in a mediated mode (§4.3): the anchor (the first one, or one due), then TTL, then the budget, then the call
   * is counted, so every call counts, one JUNO then rejects included (D-192). A session whose head cannot be anchored
   * stops and no call starts (§3.4.1, D-198). On `budget_exceeded` the park is journalled here.
   */
  async beginCall(dataClass: DataClass, actor: string, detail: Record<string, unknown>): Promise<CallStart> {
    // D-418: a session stopped for good by THE rule starts no call, whatever its own stop says.
    if (!(await this.anchor(dataClass))) return { ok: false, reason: "stopped", stop: this.stopped ?? "anchor_unavailable" };
    if (this.expired()) return { ok: false, reason: "ttl_expired" };
    const axes = this.exhausted();
    if (axes.length > 0) {
      this.park("budget_exceeded", true, dataClass, actor, detail);
      return { ok: false, reason: "budget_exceeded", axes };
    }
    this.charge({ turns: 1 });
    return { ok: true };
  }

  get rejections(): readonly RejectionMark[] {
    return [...this.#rejections];
  }

  /**
   * Counts one rejection (§2.7.1 A4). Under the limit: `parked: false`. At the limit, `park` is called with the marks
   * counted and must journal the `rejection_limit` park through `park()` below (the mode adds what its park records);
   * the layer refuses to go on if it did not.
   */
  reject<T>(mark: RejectionMark, park: (marks: readonly RejectionMark[]) => T): { readonly parked: false } | { readonly parked: true; readonly result: T } {
    this.#rejections.push(mark);
    return this.atRejectionLimit(park);
  }

  /** D-364: one rejection the journal records, counted (the own loop's replay); the limit is checked by `atRejectionLimit`. */
  noteRejection(mark: RejectionMark): void {
    this.#rejections.push(mark);
  }

  /**
   * At the limit, `park` is called with the marks counted and must journal the `rejection_limit` park through `park()`
   * below; the layer refuses to go on if it did not. Under it: `parked: false`.
   */
  atRejectionLimit<T>(park: (marks: readonly RejectionMark[]) => T): { readonly parked: false } | { readonly parked: true; readonly result: T } {
    if (this.#rejections.length < this.limits.rejection_limit) return { parked: false };
    const before = this.#parks;
    const result = park([...this.#rejections]);
    if (this.#parks === before || this.#lastPark !== "rejection_limit") throw new SessionLayerError(`session ${this.id} reached its rejection limit and no rejection_limit park was journalled (§2.7.1 A4, D-194)`);
    return { parked: true, result };
  }

  /** §2.7.1: the count resets when a call proceeds, and on resume. */
  clearRejections(): void {
    this.#rejections = [];
  }

  /**
   * Journals a park and clears the rejection count. It is overridable only if the mode asks and §8.3 allows. Answers
   * whether it is overridable and its `seq`.
   */
  park(reason: string, overridable: boolean, dataClass: DataClass, actor: string, detail: Record<string, unknown>): { readonly overridable: boolean; readonly seq: number } {
    const allowed = overridable && !NON_OVERRIDABLE_PARKS.has(reason);
    this.#rejections = [];
    this.#parks += 1;
    this.#lastPark = reason;
    const seq = this.record("park", dataClass, { ...(this.limits.park_fields ?? {}), ...detail, reason, overridable: allowed }, { actor });
    return { overridable: allowed, seq };
  }

  /** Journals one record of this session. */
  record(kind: EntryDraft["kind"], dataClass: DataClass, payload: unknown, options: RecordOptions): number {
    return this.#layer.append(this.id, kind, dataClass, payload, options);
  }
}

const realOrGiven = (path: string): string => hostPathResolved(path, realpathSync.native);
