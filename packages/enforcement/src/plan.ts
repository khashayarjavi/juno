import { ownStopStep, sessionEnd } from "./replay.js";
import { NON_OVERRIDABLE_PARKS, admittedMode } from "./session-layer.js";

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
  /** Its state, by the rule its own rebuild applies (`ownLoopState`); a hook or gateway session: `running` or `failed`. */
  readonly state: string | null;
  /**
   * Whether the one asking is running this very task now: true or false when it knows (the runner, which holds the
   * journal and knows what it runs); null when it cannot know (a reader of the journal alone: the console, the queue).
   */
  readonly running_here: boolean | null;
  /** Another task the runner asking is running now, or null. */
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

/**
 * D-418: what the gate of a hook or gateway session answers a call when THE rule (`stopFor`) says the session is
 * stopped for good, with the same reason the console shows. The one text for it, in both modes.
 */
export function stoppedCallText(reason: string): string {
  if (reason === "anchor_disagrees") return "the anchors in your public repository do not agree with this journal, so every session has stopped (§3.4.1)";
  if (reason === "anchor_unavailable") return "JUNO could not anchor this session's journal head, so the session has stopped (§3.4.1)";
  return `JUNO has stopped this session for good (${JSON.stringify(reason)}), so this call is denied: ${SESSION_NEVER_RUNS_AGAIN_REMEDY} (§3.4.1, D-418)`;
}

/** D-203, D-372: why a task stopped for good is never resumed or overridden, in the operator's words. */
export function stoppedForGoodWhy(reason: string): string {
  const cause = reason === "anchor_unavailable" ? "its journal head could not be anchored (§3.4.1)" : reason === "anchor_disagrees" ? "the anchors in your public repository do not agree with the journal (§3.4.1)" : `its session stopped (${JSON.stringify(reason)})`;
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

/** D-389: a task of JUNO's own loop's state, by the rule its rebuild applies: its last state note, park or resume. */
export function ownLoopState(entries: readonly { readonly entry: { readonly kind: string }; readonly payload: unknown }[]): string | null {
  let state: string | null = null;
  for (const { entry, payload } of entries) {
    if (entry.kind === "park") state = "parked";
    else if (entry.kind === "resume") state = "running";
    else if (entry.kind === "note" && field(payload, "type") === "state" && typeof field(payload, "to") === "string") state = field(payload, "to") as string;
    else if (entry.kind === "note" && field(payload, "type") === "admission" && field(payload, "outcome") === "admitted" && state === null) state = "admitted";
  }
  return state;
}

/**
 * D-404 (round 13 of PR #80): the entries the plan reads at all: a park, a resume, and the notes of an admission, of a
 * state, or of a stop. A note whose payload cannot be read is counted among them, since what it says cannot be told. The
 * plan reads nothing else (`resumeFactsOf` keeps only these), so no other entry can change what it says.
 */
export function planReadsEntry(entry: { readonly kind: string }, payload: unknown): boolean {
  if (entry.kind === "park" || entry.kind === "resume") return true;
  if (entry.kind !== "note") return false;
  if (payload === undefined) return true;
  const type = field(payload, "type");
  return type === "admission" || type === "state" || type === "stopped";
}

/**
 * D-389: the plan's facts as a journal record alone shows them, for a reader that holds no task (the console, the queue,
 * a runner that has not loaded it). `verifies`: whether the record verifies; `now`: the reader's clock.
 */
export function resumeFactsOf(all: readonly { readonly entry: { readonly kind: string; readonly seq: number }; readonly payload: unknown }[], verifies: boolean, now: number, asker: { readonly running_here?: boolean } = {}): ResumeFacts {
  // D-404: the plan reads only the entries `planReadsEntry` names.
  const entries = all.filter(({ entry, payload }) => planReadsEntry(entry, payload));
  const admission = entries.find(({ entry, payload }) => entry.kind === "note" && field(payload, "type") === "admission" && field(payload, "outcome") === "admitted")?.payload;
  // D-462: the record's mode by THE rule (`admittedMode`), as the runner's own-loop records are chosen by it.
  const mode = admittedMode(admission);
  const ttl = field(field(admission, "task"), "ttl");
  const admittedAt = Date.parse(String(field(admission, "admitted_at")));
  let stopped: string | null = null;
  let ended = false;
  for (const { entry, payload } of entries) {
    // D-419: the record's own stop, by THE fold of it; whether it is stopped for good is `stopOf`'s, asked by the reader.
    stopped = ownStopStep(stopped, entry, payload);
    if (sessionEnd(entry as never, payload) !== null) ended = true;
  }
  const last = entries.filter(({ entry }) => entry.kind === "park").at(-1);
  return {
    mode,
    verifies,
    state: mode === "own_loop" ? ownLoopState(entries) : ended ? "failed" : "running",
    running_here: asker.running_here ?? null,
    stopped_for_good: stopped,
    ttl_expired: typeof ttl === "number" && !Number.isNaN(admittedAt) && now - admittedAt >= ttl,
    park: last === undefined ? null : plannedParkOf(last.payload),
  };
}

/** D-398: what is shown of a task whose plan cannot be read: no remedy, never sent as needing a decision. */
export const STATUS_UNKNOWN = "status unknown, check the console";

/**
 * D-398: what a screen or a message of the decision queue says of a park's task, made from the plan (D-389) asked at the
 * moment of showing, and from nothing else. `null`: the plan cannot be read.
 */
export type ShownStatus =
  /** The task is parked: its park needs a decision (resume, Override where offered, or clear). */
  | { readonly kind: "needs_decision" }
  /** A hook or gateway park whose session can still run: its call was already denied; nothing is pending (D-306). */
  | { readonly kind: "informational" }
  /** The task must fail, or has ended: shown as ended, with the plan's reason, and no remedy (D-390). */
  | { readonly kind: "ended"; readonly reason: string; readonly why: string }
  /** The task's journal shows it running: it is not parked on this park, and nothing on it needs a decision. */
  | { readonly kind: "running"; readonly why: string }
  /** The plan cannot be read: no remedy, and never sent as needing a decision (D-398). */
  | { readonly kind: "unknown"; readonly why: typeof STATUS_UNKNOWN };

export function shownStatus(plan: ResumePlan | null, informational: boolean): ShownStatus {
  if (plan === null) return { kind: "unknown", why: STATUS_UNKNOWN };
  if (plan.kind === "fail" || plan.kind === "ended") return { kind: "ended", reason: plan.reason, why: plan.why };
  if (plan.kind === "running") return { kind: "running", why: plan.why };
  return informational ? { kind: "informational" } : { kind: "needs_decision" };
}

/**
 * D-403 (round 12 of PR #80): the words every screen of the decision queue says of a status, and no screen says anything
 * else of a task's state: a status the plan gives is said as it is, so an ended task is never said to need a decision,
 * and only a task that still needs one is said to.
 */
export function statusWords(status: ShownStatus): string {
  switch (status.kind) {
    case "needs_decision":
      return "decision pending";
    case "informational":
      return "informational (the call was denied; its remedy is a grant)";
    case "ended":
      return `ended (${status.reason}): ${status.why}; no remedy`;
    case "running":
      return `running: ${status.why}; nothing to decide on this park`;
    case "unknown":
      return STATUS_UNKNOWN;
  }
}

/** Whether a value read from elsewhere (a console answer) is a status as `shownStatus` makes it (D-403). */
export function isShownStatus(value: unknown): value is ShownStatus {
  if (typeof value !== "object" || value === null) return false;
  const status = value as Record<string, unknown>;
  switch (status["kind"]) {
    case "needs_decision":
    case "informational":
      return true;
    case "ended":
      return typeof status["reason"] === "string" && typeof status["why"] === "string";
    case "running":
      return typeof status["why"] === "string";
    case "unknown":
      return status["why"] === STATUS_UNKNOWN;
    default:
      return false;
  }
}
