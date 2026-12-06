import { sessionEnd } from "./replay.js";
import { NON_OVERRIDABLE_PARKS } from "./session-layer.js";

/**
 * Operator ruling D-389 (from D-388): THE plan of what resuming a task would do now, with no side effect. Resume executes
 * it and acts on nothing else; every screen (the runner's and the console's) and the decision queue read it and show its
 * answer first. Nothing else keeps a list of reasons a task cannot run: ended tasks, interrupted runs, stops for good,
 * time limits, broken journals and any later reason are here, and so covered wherever the plan is read.
 */

/** The task states a task never leaves to run again; `complete_unverified` is closed only by its principal's acceptance. */
const ENDED: ReadonlySet<string> = new Set(["failed", "verified", "accepted", "aborted"]);

/** The park a task is parked on, as resume reads it (§6.3, §8.2, §8.3). */
export type PlannedPark = { readonly reason: string; readonly overridable: boolean; readonly remedy: string | null };

/** Everything the plan reads of a task, wherever it is read from: the runner's own task, or the journal. */
export type ResumeFacts = {
  readonly mode: "own_loop" | "hook" | "gateway";
  /** Its journal verifies (§3.4.5, D-056). */
  readonly verifies: boolean;
  /** Its state, by the rule its own rebuild applies (`foldResumeEntry`); a hook or gateway session: `running` or `failed`. */
  readonly state: string | null;
  /**
   * Whether the one asking is running this very task now: true or false when it knows (the runner, which holds the
   * journal and knows what it runs); null when it cannot know (a reader of the journal alone: the console, the queue).
   */
  readonly running_here: boolean | null;
  /** Another task the runner asking is running now, or null. */
  readonly other_running: string | null;
  /** Why its session is stopped for good (D-203), or null. */
  readonly stopped_for_good: string | null;
  /** Its time limit has run out (§6.4). */
  readonly ttl_expired: boolean;
  /** The park it is parked on, or null. */
  readonly park: PlannedPark | null;
};

/** What resuming the task would do now (D-389). */
export type ResumePlan =
  /** It fails, with this reason: nothing else can happen to it. */
  | { readonly kind: "fail"; readonly reason: string; readonly why: string; readonly remedy: string }
  /** It has ended (or, a session, never runs again): resume refuses it, and nothing is left to decide. */
  | { readonly kind: "ended"; readonly reason: string; readonly why: string; readonly remedy: string }
  /**
   * The task is running, not parked on any park: resume refuses it, and nothing on a park's screen applies (if its run
   * was in fact cut short, as a reader of the journal alone cannot tell, its runner fails it on its next resume).
   */
  | { readonly kind: "running"; readonly why: string; readonly remedy: string }
  /** Resume refuses it now, and why; it may still be decided (another task runs, a park that is not overridable, …). */
  | { readonly kind: "refuse"; readonly why: string }
  /** It runs. */
  | { readonly kind: "run" };

/** D-382: the only true remedy for a task whose plan is to fail: there is none. */
export const NEVER_RUNS_AGAIN_REMEDY = "none: the task fails on its next resume";
/** D-387: the only true remedy for a hook or gateway session that never runs again. */
export const SESSION_NEVER_RUNS_AGAIN_REMEDY = "none: every later call of this session is denied; start a new session";
const FAILS = NEVER_RUNS_AGAIN_REMEDY;
const SESSION = SESSION_NEVER_RUNS_AGAIN_REMEDY;

/** D-203, D-372: why a task stopped for good is never resumed or overridden, in the operator's words. */
export function stoppedForGoodWhy(reason: string): string {
  const cause = reason === "anchor_unavailable" ? "its journal head could not be copied off the machine (§3.4.1)" : `its session stopped (${JSON.stringify(reason)})`;
  return `the task is stopped for good: ${cause}, so it never runs again: it is never resumed and never overridden (D-203)`;
}

/** D-389: THE plan. One order, for every reader. */
export function planResume(facts: ResumeFacts): ResumePlan {
  const unverifiable = "the task's journal does not verify, so it never runs again: it is never resumed and never overridden (§3.4.5, D-056)";
  const expired = "the task's TTL has expired, so it never runs again: it is never resumed and never overridden (§6.4)";
  if (facts.mode !== "own_loop") {
    // A hook or gateway session is never resumed: what is true of one that cannot run is that every later call of it is
    // denied (D-306).
    if (!facts.verifies) return { kind: "ended", reason: "journal_unverifiable", why: unverifiable, remedy: SESSION };
    if (facts.stopped_for_good !== null) return { kind: "ended", reason: facts.stopped_for_good, why: stoppedForGoodWhy(facts.stopped_for_good), remedy: SESSION };
    if (facts.state === "failed") return { kind: "ended", reason: "session_ended", why: "the session has ended, so it never runs again: this park is never resumed and never overridden", remedy: SESSION };
    if (facts.ttl_expired) return { kind: "ended", reason: "ttl_expired", why: expired, remedy: SESSION };
    return { kind: "run" };
  }
  if (!facts.verifies) return { kind: "fail", reason: "journal_unverifiable", why: unverifiable, remedy: FAILS };
  // An ended task first: what is true of it is that it has ended, whatever else is also true (D-388 F2).
  if (facts.state !== null && ENDED.has(facts.state)) return { kind: "ended", reason: facts.state, why: `the task has ended (${facts.state}), so it never runs again: this park is never resumed and never overridden`, remedy: "none: the task has ended; start a new task for anything left to do" };
  // D-066: a task its journal shows running, that no runner here runs, was cut short; resuming it fails it.
  if (facts.state === "running" && facts.running_here === false) return { kind: "fail", reason: "runner_interrupted", why: "the task's journal shows it running and no runner here is running it: its run was cut short, so it never runs again: a resume fails it runner_interrupted (D-066)", remedy: FAILS };
  if (facts.stopped_for_good !== null) return { kind: "fail", reason: facts.stopped_for_good, why: stoppedForGoodWhy(facts.stopped_for_good), remedy: FAILS };
  if (facts.ttl_expired) return { kind: "fail", reason: "ttl_expired", why: expired, remedy: FAILS };
  if (facts.state === "complete_unverified") return { kind: "ended", reason: "complete_unverified", why: "the task has ended (complete_unverified), so it never runs again: this park is never resumed and never overridden", remedy: "none on this park: the task completed unverified, and only its principal's acceptance closes it" };
  if (facts.state === "running") {
    const why = facts.running_here === true ? "the task is running now, so it is not parked on this park; only a parked task resumes" : "the task's journal shows it running, so it is not parked on this park: its runner is running it now, or its run was cut short and its runner fails it on its next resume (D-066)";
    return { kind: "running", why, remedy: "none on this park" };
  }
  if (facts.other_running !== null) return { kind: "refuse", why: `task ${facts.other_running} is running; this runner runs one task at a time` };
  if (facts.state !== "parked") return { kind: "refuse", why: `the task is ${String(facts.state)}; only a parked task resumes` };
  const park = facts.park;
  // §8.2: only a scope violation is cleared by a grant; any other park recorded not overridable is never resumed (§8.3).
  if (park !== null && !park.overridable && !(park.reason === "scope_violation" && park.remedy === "grant")) {
    return { kind: "refuse", why: `the task is parked ${park.reason}, which is not overridable (§8.3); it is never resumed. Remedy the cause and start a new task` };
  }
  return { kind: "run" };
}

function field(payload: unknown, name: string): unknown {
  return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)[name] : undefined;
}

/** A park entry's payload as resume reads it (fail-closed: a park recorded not overridable stays so, §8.2, §8.3). */
export function plannedParkOf(payload: unknown): PlannedPark {
  const reason = String(field(payload, "reason"));
  const remedy = field(payload, "remedy");
  return { reason, overridable: field(payload, "overridable") !== false && !NON_OVERRIDABLE_PARKS.has(reason), remedy: typeof remedy === "string" ? remedy : null };
}

type FoldEntry = { readonly entry: { readonly kind: string; readonly seq?: number }; readonly payload: unknown };

/**
 * D-389, D-394 (round 9 of PR #80): the plan's facts of one record as its entries are read, one entry at a time. Every
 * reader that holds no task keeps this and nothing else of a record's entries, so the work of one more entry is the same
 * however long the journal is (D-322). Built and read only by `foldResumeEntry` and `resumeFactsOfFold`.
 */
export type ResumeFold = {
  /** The record's first admission's payload (an id is admitted once, D-201), or undefined. */
  admission: unknown;
  /** Its own-loop state by the rule its rebuild applies: its last state note, park or resume. */
  state: string | null;
  /** The first stop for good of its session (D-203), or null. */
  stopped: string | null;
  /** Its session has ended. */
  session_ended: boolean;
  /** Its last park, as resume reads it, or null. */
  park: PlannedPark | null;
};

export function emptyResumeFold(): ResumeFold {
  return { admission: undefined, state: null, stopped: null, session_ended: false, park: null };
}

/**
 * D-394 (round 10 of PR #80): the fold of a record of which only its admission's facts are known (its mode, when it was
 * admitted, its TTL): what a reader that holds an item of the record knows of it before, or without, reading the record.
 * So a time limit never depends on the record being read (§6.4, D-320).
 */
export function admittedFold(mode: "own_loop" | "hook" | "gateway", admittedAt: number, ttl: number): ResumeFold {
  return { ...emptyResumeFold(), admission: { type: "admission", outcome: "admitted", ...(mode === "own_loop" ? {} : { mode }), admitted_at: new Date(admittedAt).toISOString(), task: { ttl } } };
}

/** D-394: folds one more entry of a record into its plan's facts. The only reading of a record's entries for the plan. */
export function foldResumeEntry(fold: ResumeFold, entry: FoldEntry["entry"], payload: unknown): void {
  const admitted = entry.kind === "note" && field(payload, "type") === "admission" && field(payload, "outcome") === "admitted";
  if (admitted && fold.admission === undefined) fold.admission = payload;
  if (entry.kind === "park") {
    fold.state = "parked";
    fold.park = plannedParkOf(payload);
  } else if (entry.kind === "resume") fold.state = "running";
  else if (entry.kind === "note" && field(payload, "type") === "state" && typeof field(payload, "to") === "string") fold.state = field(payload, "to") as string;
  else if (admitted && fold.state === null) fold.state = "admitted";
  const end = sessionEnd(entry as never, payload);
  if (end !== null) {
    fold.session_ended = true;
    if (end.stop && fold.stopped === null) fold.stopped = end.reason;
  }
}

/** D-394: the plan's facts of a record, from its fold. `verifies`: whether the record verifies; `now`: the reader's clock. */
export function resumeFactsOfFold(fold: ResumeFold, verifies: boolean, now: number, asker: { readonly running_here?: boolean; readonly other_running?: string | null } = {}): ResumeFacts {
  const declared = field(fold.admission, "mode");
  const mode = declared === "hook" || declared === "gateway" ? declared : "own_loop";
  const ttl = field(field(fold.admission, "task"), "ttl");
  const admittedAt = Date.parse(String(field(fold.admission, "admitted_at")));
  return {
    mode,
    verifies,
    state: mode === "own_loop" ? fold.state : fold.session_ended ? "failed" : "running",
    running_here: asker.running_here ?? null,
    other_running: asker.other_running ?? null,
    stopped_for_good: fold.stopped,
    ttl_expired: typeof ttl === "number" && !Number.isNaN(admittedAt) && now - admittedAt >= ttl,
    park: fold.park,
  };
}

/**
 * D-389: the plan's facts as a journal record alone shows them, for a reader that holds no task (the console, a runner
 * that has not loaded it): the fold of its entries (D-394), so there is one reading of a record for the plan.
 */
export function resumeFactsOf(entries: readonly FoldEntry[], verifies: boolean, now: number, asker: { readonly running_here?: boolean; readonly other_running?: string | null } = {}): ResumeFacts {
  const fold = emptyResumeFold();
  for (const { entry, payload } of entries) foldResumeEntry(fold, entry, payload);
  return resumeFactsOfFold(fold, verifies, now, asker);
}
