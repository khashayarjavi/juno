import { createHash } from "node:crypto";
import { type DataClass, PARK_REASONS, type ParkReason, type SideEffect, type Surface } from "../../contracts/src/index.js";
import { type FeedEntry, type FeedStats, QueueFeed, type Surfaces, SurfaceError, queueRecord } from "./journal-read.js";
import { type ResumeFold, type ResumePlan, admittedFold, emptyResumeFold, foldResumeEntry, planResume, resumeFactsOfFold } from "./plan.js";
import { SessionLayer } from "./session-layer.js";

/**
 * The decision queue and the interruption budget (spec §12; Slice 2 Increment 2; D-280, D-281, D-295, D-297, D-302,
 * D-306, D-308, D-309, D-311, D-316).
 *
 * - **Accumulation:** a park enqueues and notifies nothing. The queue reads the parks from the journal itself, so a park
 *   in any mode enqueues without that mode's code knowing of the queue; only a park enqueues.
 * - **Ordering:** irreversibility, then budget at risk, then age; an informational item (a hook or gateway park, the call
 *   already denied) sits after every item with a decision pending (D-308).
 * - **The budget:** at most `budget` messages (default 5) in any rolling 24 hours, every message one interruption; one is
 *   reserved for the daily digest (D-280, D-297).
 * - **Individually:** an irreversible item with a decision pending, and an escalation (the last 10% of its task's TTL,
 *   D-281), each as its own message, within the budget. An informational item is never presented on its own and never
 *   escalates (D-306, D-309).
 * - **The digest:** at the configured time of day (default 18:00), at most once in any rolling 24 hours, never when the
 *   queue is empty (D-302). A piece holds at most `maxBatch` (default 10) items, never an irreversible one (only their
 *   count), and says how many still wait; a further piece is sent only if the budget has room (D-295).
 * - **Leaving the queue (D-311):** only when it is decided at the console (`clear`, D-316), when its task or session ends,
 *   or when its TTL expires. Being presented removes nothing.
 * - **Authority (§12):** `queue.clear` is the principal's: only an open console surface, which proved the runner's own uid
 *   on the console socket (D-277, D-300), may clear; anything else is refused and journalled.
 *
 * Every item, removal, presentation and clearance is journalled in the queue's own record before it takes effect, and
 * the queue rebuilds from that record when a service starts.
 */

/** Every decision queue's own record id begins so. */
export const QUEUE_RECORD_PREFIX = "juno.queue.";

/**
 * The queue's own record (D-316): named after the journal's folder and its recovery epoch, as the journal's own record
 * is named after its folder (D-202), so two journals anchoring to one repository, or a journal before and after a manual
 * recovery (D-206), never share it.
 */
export function queueRecordId(layer: SessionLayer): string {
  return `${QUEUE_RECORD_PREFIX}${createHash("sha256").update(`${layer.path}\u0000${String(layer.recoveryEpoch ?? "none")}`, "utf8").digest("hex").slice(0, 32)}`;
}
const QUEUE_ACTOR = "juno.queue";
const QUEUE_CLASS: DataClass = { sensitivity: "internal", integrity: "derived" };
const DAY_MS = 24 * 60 * 60 * 1000;

/** §12 and the rulings' defaults: configurable constants, never derived. */
export const QUEUE_DEFAULTS = Object.freeze({ budget: 5, maxBatch: 10, digestMinuteOfDay: 18 * 60, escalateShare: 0.1 });

/** §8.4 (D-282): a policy review at 3 overrides of one check within 7 days; left unaddressed two windows, it is presented. */
export const POLICY_REVIEW = Object.freeze({ threshold: 3, windowMs: 7 * 24 * 60 * 60 * 1000 });

/** A policy-review artifact (§8.4): the check, the tasks and the justifications given. */
export type PolicyReview = { readonly check: string; readonly at: number; readonly tasks: readonly string[]; readonly justifications: readonly string[] };

export type QueueItem = {
  /** `<record>#<park seq>`. */
  readonly id: string;
  readonly record: string;
  readonly park_seq: number;
  readonly reason: ParkReason | null;
  /** A hook or gateway park: the call is already denied, no decision is pending (D-306). */
  readonly informational: boolean;
  /** Its call's side effect is irreversible, or JUNO cannot tell (D-316). */
  readonly irreversible: boolean;
  readonly enqueued_at: number;
  readonly ttl_ms: number | null;
  readonly ttl_end: number | null;
  readonly budget_at_risk: number;
};

/**
 * D-390: a park no longer presented as needing a decision, because its task's plan (D-389) is to fail or it has ended:
 * shown as ended, with the plan's reason, and no remedy.
 */
export type EndedItem = {
  readonly id: string;
  readonly record: string;
  readonly park_seq: number;
  /** The park's own §6.2 reason. */
  readonly park_reason: ParkReason | null;
  /** Why the task's park needs no decision: the plan's reason and its words. */
  readonly ended: { readonly reason: string; readonly why: string };
};

export type Presentation = {
  readonly kind: "individual" | "escalation" | "digest" | "policy_review";
  /** `reserved` is the digest's own slot (D-280); every other message is `normal`. */
  readonly slot: "reserved" | "normal";
  readonly at: number;
  /** The items it lists by id, with their §6.2 reason (public words only, D-288). */
  readonly items: readonly { readonly id: string; readonly reason: ParkReason | null; readonly informational: boolean }[];
  /** A digest piece: how many irreversible items wait (counted, never listed) and how many items it does not list. */
  readonly irreversible_count?: number;
  readonly waiting?: number;
  /** A policy review's check (§8.4): a park reason, public words only (D-288). */
  readonly review?: string;
  /** Which review of that check it presents, by its time, so a rebuild marks that one review alone (D-338). */
  readonly review_at?: number;
};

/**
 * Where presentations go: the console's journal now, the phone from Increment 5. Every send is one interruption. A send
 * may take time (a network): the queue's step waits for it, never a hook request (D-323).
 */
export type Notifier = { readonly send: (presentation: Presentation) => void | Promise<void> };

/** What the queue knows of one task or session record, kept from its entries as they are read (D-322). */
type RecordState = {
  admitted: boolean;
  mode: "hook" | "gateway" | "own_loop" | null;
  ttl_ms: number | null;
  ttl_end: number | null;
  verifies: boolean;
  /**
   * The plan's facts of its entries as read so far (D-389), folded one entry at a time: the queue keeps no entry of a
   * record, so one more entry costs the same however long the journal is (D-322, D-394).
   */
  fold: ResumeFold;
  calls: Map<number, string>;
  calls_counted: number;
  call_budget: number | null;
};

/** Entries a step reads before it lets anything else run (D-323). */
const SLICE_ENTRIES = 50;

export class QueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueueError";
  }
}

function field(payload: unknown, name: string): unknown {
  return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)[name] : undefined;
}

export type DecisionQueueOptions = {
  readonly notifier: Notifier;
  /** The side effect of a capability id, from the registries the service holds; null when unknown (D-316). */
  readonly sideEffect: (capability: string) => SideEffect | null;
  readonly budget?: number;
  readonly maxBatch?: number;
  /** Minutes after local midnight (default 18:00). */
  readonly digestMinuteOfDay?: number;
  /** The local time zone's offset from UTC in minutes east (default: the host's). */
  readonly utcOffsetMinutes?: number;
};

export class DecisionQueue {
  readonly #layer: SessionLayer;
  readonly #options: Required<Omit<DecisionQueueOptions, "utcOffsetMinutes">> & { readonly utcOffsetMinutes: number | null };
  readonly #items = new Map<string, QueueItem>();
  /** The time of the step under way: what a park read in it is planned at (D-389). */
  #now = 0;
  /** D-390: the parks shown as ended. */
  readonly #ended: EndedItem[] = [];
  readonly #endedIds = new Set<string>();
  /** Every park the queue has seen, enqueued or not, so none is enqueued twice. */
  readonly #seen = new Set<string>();
  readonly #presented = new Set<string>();
  readonly #escalated = new Set<string>();
  /** When this queue began watching: its own record's first entry, else its first step (D-320). */
  #origin: number | null = null;
  /** The journal as this queue has read it so far (D-322). */
  readonly #feed: QueueFeed;
  readonly #records = new Map<string, RecordState>();
  /** Every Override read from the journal (§8.4). */
  readonly #overrides: { readonly check: string; readonly at: number; readonly task: string; readonly justification: string }[] = [];
  /** Policy reviews generated, by check; addressed ones and those already presented (§8.4, D-327). */
  readonly #reviews: PolicyReview[] = [];
  readonly #reviewAddressed = new Set<number>();
  readonly #reviewPresented = new Set<number>();
  readonly #sent: Presentation[] = [];
  /** The local day (as `YYYY-MM-DD`) whose digest moment was last acted on. */
  #digestDay: string | null = null;
  readonly #record: string;

  constructor(layer: unknown, options: DecisionQueueOptions) {
    if (!SessionLayer.genuine(layer)) throw new QueueError("the decision queue runs only on a session layer the shared start-up check opened (D-194)");
    this.#layer = layer;
    this.#record = queueRecordId(layer);
    const budget = options.budget ?? QUEUE_DEFAULTS.budget;
    const maxBatch = options.maxBatch ?? QUEUE_DEFAULTS.maxBatch;
    if (!Number.isSafeInteger(budget) || budget < 1) throw new QueueError("the interruption budget must be a whole number of at least 1 (§12)");
    if (!Number.isSafeInteger(maxBatch) || maxBatch < 1) throw new QueueError("the maximum batch size must be a whole number of at least 1 (§12)");
    this.#options = { notifier: options.notifier, sideEffect: options.sideEffect, budget, maxBatch, digestMinuteOfDay: options.digestMinuteOfDay ?? QUEUE_DEFAULTS.digestMinuteOfDay, utcOffsetMinutes: options.utcOffsetMinutes ?? null };
    this.#feed = new QueueFeed(layer);
    this.#rebuild();
  }

  /** The feed's work in its last read: entries and records read (D-322). */
  get feedStats(): FeedStats {
    return this.#feed.stats;
  }

  /** The queue's own record id. */
  get record(): string {
    return this.#record;
  }

  /** The items waiting now, in §12's order. */
  items(): QueueItem[] {
    return [...this.#items.values()].sort(order);
  }

  /** Every presentation sent, oldest first (a service's own record of what reached the operator). */
  sent(): readonly Presentation[] {
    return [...this.#sent];
  }

  /**
   * One step of the queue at `now`, all at once (tests, and anything that must finish before it returns): the entries
   * appended since the last step are read and judged; items whose task or session ended, or whose TTL expired, leave;
   * then what may be presented is presented, within the budget. A service runs `step` instead (D-323).
   */
  tick(now: number): void {
    this.#origin ??= now;
    this.#now = now;
    for (let more = true; more; ) more = this.#ingest();
    this.#settle(now);
    for (const presentation of this.#due(now)) {
      const sending = this.#deliver(presentation);
      // A notifier that answers later is not waited for here; its failure is the journal's (D-323).
      if (sending instanceof Promise) sending.catch((error: unknown) => this.#journal({ type: "queue_step_failed", why: error instanceof Error ? error.message : String(error) }));
    }
  }

  /**
   * The same step, in slices that let everything else run between them (D-323): a hook request never waits behind more
   * than one slice. Sends are awaited here, inside the step, never by a hook request.
   */
  async step(now: () => number): Promise<void> {
    this.#origin ??= now();
    this.#now = now();
    for (let more = true; more; ) {
      more = this.#ingest();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const at = now();
    this.#settle(at);
    for (const presentation of this.#due(at)) {
      await this.#deliver(presentation);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  /**
   * Runs `step` every `everyMs` on the service's own clock, one step at a time, never on a hook request's path
   * (D-323). A step that fails is journalled (`queue_step_failed`); one still running after `stallMs` is journalled once
   * (`queue_step_stalled`) and no other step starts while it runs; the service answers hook calls throughout.
   */
  run(options: { readonly everyMs: number; readonly stallMs: number; readonly now: () => number; readonly said?: (line: string) => void }): { readonly stop: () => Promise<void> } {
    let running: Promise<void> | null = null;
    let started = 0;
    let stallNoted = false;
    const note = (payload: Record<string, unknown>): void => {
      try {
        this.#journal(payload);
      } catch (error: unknown) {
        options.said?.(`the decision queue could not journal ${String(payload["type"])}: ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    const fire = (): void => {
      if (running !== null) {
        if (!stallNoted && options.now() - started >= options.stallMs) {
          stallNoted = true;
          note({ type: "queue_step_stalled", started_at: new Date(started).toISOString() });
          options.said?.("the decision queue's step is still running; hook calls are answered meanwhile (D-323)");
        }
        return;
      }
      started = options.now();
      stallNoted = false;
      running = this.step(options.now)
        .catch((error: unknown) => {
          const why = error instanceof Error ? error.message : String(error);
          note({ type: "queue_step_failed", why });
          options.said?.(`the decision queue's step failed and was journalled: ${why}`);
        })
        .finally(() => {
          running = null;
        });
    };
    setImmediate(fire);
    const timer = setInterval(fire, options.everyMs);
    timer.unref();
    return {
      stop: async () => {
        clearInterval(timer);
        // A step that never ends never holds up the service's stop: it is waited for at most `stallMs`.
        if (running !== null) await Promise.race([running, new Promise<void>((resolve) => setTimeout(resolve, options.stallMs).unref())]);
      },
    };
  }

  /** Reads one slice of the journal's new entries and judges them; answers whether more is waiting (D-322). */
  #ingest(): boolean {
    const read = this.#feed.read(SLICE_ENTRIES, new Set([...this.#items.values()].map((item) => item.record)));
    for (const record of read.broken) this.#state(record).verifies = false;
    for (const entry of read.entries) this.#apply(entry);
    return read.more;
  }

  #state(record: string): RecordState {
    let state = this.#records.get(record);
    if (state === undefined) {
      state = { admitted: false, mode: null, ttl_ms: null, ttl_end: null, verifies: true, fold: emptyResumeFold(), calls: new Map(), calls_counted: 0, call_budget: null };
      this.#records.set(record, state);
    }
    return state;
  }

  /** One new entry of a record, judged with what the queue knows of the record so far (D-322). */
  #apply({ record, entry, payload }: FeedEntry): void {
    const state = this.#state(record);
    const type = entry.kind === "note" ? field(payload, "type") : undefined;
    if (type === "admission" && field(payload, "outcome") === "admitted" && !state.admitted) {
      // The first admission is the record's (an id is admitted once, D-201).
      state.admitted = true;
      const mode = field(payload, "mode");
      state.mode = mode === "hook" || mode === "gateway" ? mode : "own_loop";
      const task = field(payload, "task");
      const ttl = field(task, "ttl");
      state.ttl_ms = typeof ttl === "number" && Number.isSafeInteger(ttl) && ttl > 0 ? ttl : null;
      const at = Date.parse(String(field(payload, "admitted_at")));
      state.ttl_end = state.ttl_ms === null || Number.isNaN(at) ? null : at + state.ttl_ms;
      const budget = field(task, "budget");
      const calls = field(budget, "turns") ?? field(budget, "tool_calls");
      state.call_budget = typeof calls === "number" && calls > 0 ? calls : null;
    }
    // D-389, D-394: the record's entry, folded into the facts the one plan says what resuming its task would do from.
    foldResumeEntry(state.fold, entry, payload);
    if (entry.kind === "capability_call") {
      const named = field(payload, "capability");
      if (typeof named === "string") state.calls.set(entry.seq, named);
      state.calls_counted += 1;
    }
    if (entry.kind === "park") this.#enqueue(record, entry.seq, Date.parse(entry.timestamp), payload, state, this.#planFold(state.fold, state.verifies, this.#now));
    if (entry.kind === "override") {
      // §8.1: an Override's time is its own `acknowledged_at`; the entry's stamp only when that cannot be read.
      const acknowledged = Date.parse(String(field(payload, "acknowledged_at")));
      this.#override(record, Number.isNaN(acknowledged) ? Date.parse(entry.timestamp) : acknowledged, payload);
    }
  }

  /**
   * §8.4 (D-282, D-327): an Override read from the journal. At 3 of one check within 7 days, a policy-review artifact is
   * journalled, naming the check, the tasks and the justifications; one per check while an earlier one is still within
   * its window.
   */
  #override(record: string, at: number, payload: unknown): void {
    const check = field(payload, "overridden_check");
    if (typeof check !== "string") return;
    this.#overrides.push({ check, at, task: record, justification: String(field(payload, "justification") ?? "") });
    // D-330: judged on the check's overrides in time order, whatever order the records were read in: every run of 3
    // within 7 days that no review already covers makes one, dated at its third override.
    const ofCheck = this.#overrides.filter((o) => o.check === check).sort((a, b) => a.at - b.at);
    for (let i = POLICY_REVIEW.threshold - 1; i < ofCheck.length; i += 1) {
      const third = ofCheck[i] as (typeof ofCheck)[number];
      const first = ofCheck[i - POLICY_REVIEW.threshold + 1] as (typeof ofCheck)[number];
      if (third.at - first.at >= POLICY_REVIEW.windowMs) continue;
      if (this.#reviews.some((review) => review.check === check && Math.abs(review.at - third.at) < POLICY_REVIEW.windowMs)) continue;
      const window = ofCheck.filter((o) => o.at > third.at - POLICY_REVIEW.windowMs && o.at <= third.at);
      const review: PolicyReview = { check, at: third.at, tasks: [...new Set(window.map((o) => o.task))], justifications: window.map((o) => o.justification) };
      this.#journal({ type: "policy_review", review });
      this.#reviews.push(review);
    }
  }

  /** The policy reviews generated, with whether each was addressed (§8.4). */
  reviews(): readonly (PolicyReview & { readonly addressed: boolean })[] {
    return this.#reviews.map((review, index) => ({ ...review, addressed: this.#reviewAddressed.has(index) }));
  }

  /** The principal addresses a check's open policy reviews at the console (§8.4, D-277, D-327); anything else is refused. */
  addressReview(surfaces: Surfaces, surfaceId: string, check: string): number {
    const surface = surfaces.get(surfaceId);
    if (surface === null || surface.kind !== "console") {
      this.#journal({ type: "policy_review_refused", surface: surfaceId, check });
      throw new SurfaceError("only the principal's console addresses a policy review (D-277)");
    }
    const open = this.#reviews.map((review, index) => ({ review, index })).filter(({ review, index }) => review.check === check && !this.#reviewAddressed.has(index));
    for (const { index } of open) this.#reviewAddressed.add(index);
    this.#journal({ type: "policy_review_addressed", surface: surfaceId, check, count: open.length });
    return open.length;
  }

  /**
   * D-389: what resuming an item's task would do now, by THE plan, read from its record's fold as the queue has it (a
   * record that does not verify decides nothing but that). The queue keeps no rule of its own on whether a task can run.
   *
   * D-394 (round 10 of PR #80; D-320's class, closed): every item is planned, whatever the queue holds of its record.
   * Until the record's own admission is read (a record not read yet, or no longer there), the plan reads the admission's
   * facts the item itself carries, so its time limit always applies.
   */
  #plan(item: QueueItem, now: number): ResumePlan {
    const state = this.#records.get(item.record);
    const fold = state !== undefined && state.fold.admission !== undefined ? state.fold : admittedFold(item.informational ? "hook" : "own_loop", (item.ttl_end ?? 0) - (item.ttl_ms ?? 0), item.ttl_ms ?? 0);
    return this.#planFold(fold, state?.verifies ?? true, now);
  }

  /** THE plan, of a record's fold: the queue's one reading of whether a task can run (D-389, D-394). */
  #planFold(fold: ResumeFold, verifies: boolean, now: number): ResumePlan {
    return planResume(resumeFactsOfFold(fold, verifies, now));
  }

  /**
   * D-390: an item whose task's plan is to fail, or whose task has ended, is no longer presented as needing a decision: it
   * leaves the queue, journalled, and is shown as ended, with the plan's reason and no remedy (§6.4, D-311).
   */
  #settle(now: number): void {
    for (const item of [...this.#items.values()]) {
      const plan = this.#plan(item, now);
      if (plan.kind === "fail" || plan.kind === "ended") this.#end(item, plan);
    }
  }

  /**
   * D-390, D-394: an item leaves the queue as ended. The whole ended item is journalled in the queue's own record, so a
   * restarted service lists it as this one does.
   */
  #end(item: QueueItem, plan: Extract<ResumePlan, { kind: "fail" | "ended" }>): void {
    const ended_item: EndedItem = { id: item.id, record: item.record, park_seq: item.park_seq, park_reason: item.reason, ended: { reason: plan.reason, why: plan.why } };
    this.#journal({ type: "queue_removed", item: item.id, why: plan.reason === "ttl_expired" ? "ttl_expired" : "task_or_session_ended", ended: ended_item.ended, ended_item });
    this.#items.delete(item.id);
    this.#ended.push(ended_item);
    this.#endedIds.add(ended_item.id);
  }

  /** D-390: the parks whose task's plan is to fail, or whose task has ended: shown as ended, with the reason, no remedy. */
  ended(): readonly EndedItem[] {
    return [...this.#ended];
  }

  /** What may be presented now, journalled as presented, in order (D-280, D-295, D-302). */
  #due(now: number): Presentation[] {
    const due: Presentation[] = [];
    this.#individual(now, due);
    this.#digest(now, due);
    return due;
  }

  /**
   * `queue.clear` (§12): the principal decides items at the console. Only an open console surface may (D-277, D-300);
   * anything else is refused and journalled. A cleared item leaves the queue; its task stays as it is (D-316).
   */
  clear(surfaces: Surfaces, surfaceId: string, ids: readonly string[]): readonly string[] {
    const surface: Surface | null = surfaces.get(surfaceId);
    if (surface === null || surface.kind !== "console") {
      this.#journal({ type: "queue_clear_refused", surface: surfaceId, items: [...ids], why: surface === null ? "no open surface" : `a ${surface.kind} surface holds no queue.clear` });
      throw new SurfaceError("only the principal's console clears the queue (§12, D-277)");
    }
    const cleared = ids.filter((id) => this.#items.has(id));
    this.#journal({ type: "queue_clear", surface: surfaceId, items: cleared });
    for (const id of cleared) {
      const item = this.#items.get(id);
      if (item !== undefined) this.#remove(item, "decided");
    }
    return cleared;
  }

  #enqueue(record: string, seq: number, at: number, payload: unknown, state: RecordState, plan: ResumePlan): void {
    const id = `${record}#${String(seq)}`;
    if (this.#seen.has(id)) return;
    this.#seen.add(id);
    // A park of a task already ended has nothing to decide; nor has one of a record never admitted, or admitted with no
    // TTL (D-319: an item must have a TTL, so none can wait for ever, §6.4). Each is seen, said, and not enqueued.
    // D-389: whether the task has ended (or its plan is to fail) is the plan's answer, and nothing else's.
    const reason = parkReasonOf(payload);
    if (plan.kind === "fail" || plan.kind === "ended") {
      // D-390, D-394: a park first seen with its task already ended is listed as ended too, journalled whole so a
      // restarted service lists it as this one does.
      const ended_item: EndedItem = { id, record, park_seq: seq, park_reason: reason, ended: { reason: plan.reason, why: plan.why } };
      this.#journal({ type: "queue_skipped", item: id, why: "ended", ended_item });
      this.#ended.push(ended_item);
      this.#endedIds.add(ended_item.id);
      return;
    }
    const skip = !state.admitted ? "never_admitted" : state.ttl_end === null ? "no_ttl" : null;
    if (skip !== null) {
      this.#journal({ type: "queue_skipped", item: id, why: skip });
      return;
    }
    // D-319: the park's own capability, or the call its call_seq names; never an earlier, other call's.
    const named = field(payload, "capability");
    const callSeq = field(payload, "call_seq");
    const capability = typeof named === "string" ? named : typeof callSeq === "number" ? (state.calls.get(callSeq) ?? null) : null;
    const effect = capability === null ? null : this.#options.sideEffect(capability);
    const item: QueueItem = {
      id,
      record,
      park_seq: seq,
      reason,
      // D-306, D-316: only a hook or gateway park is informational (its call was already denied); every other park,
      // own-loop records among them (whose admission names no mode), has a decision pending.
      informational: state.mode === "hook" || state.mode === "gateway",
      irreversible: effect === null || effect === "irreversible",
      enqueued_at: at,
      ttl_ms: state.ttl_ms,
      ttl_end: state.ttl_end,
      budget_at_risk: state.call_budget === null ? 0 : Math.min(1, state.calls_counted / state.call_budget),
    };
    this.#journal({ type: "queue_item", item });
    this.#items.set(id, item);
  }

  #remove(item: QueueItem, why: "decided" | "task_or_session_ended" | "ttl_expired"): void {
    this.#journal({ type: "queue_removed", item: item.id, why });
    this.#items.delete(item.id);
  }

  /** Messages sent in the rolling 24 hours before `now`, by slot. */
  #used(now: number): { readonly normal: number; readonly reserved: number } {
    const recent = this.#sent.filter((sent) => sent.at > now - DAY_MS);
    return { normal: recent.filter((sent) => sent.slot === "normal").length, reserved: recent.filter((sent) => sent.slot === "reserved").length };
  }

  #normalRoom(now: number): boolean {
    return this.#used(now).normal < this.#options.budget - 1;
  }

  /** A presentation is decided: journalled and counted before it is sent (D-302); a message the journal cannot hold is never sent. */
  #send(presentation: Presentation, due: Presentation[]): void {
    this.#journal({ type: "presentation", presentation });
    this.#sent.push(presentation);
    for (const listed of presentation.items) this.#presented.add(listed.id);
    due.push(presentation);
  }

  /** Hands a decided presentation to the notifier; a slow one is waited for by the step only (D-323). */
  #deliver(presentation: Presentation): void | Promise<void> {
    return this.#options.notifier.send(presentation);
  }

  #individual(now: number, due: Presentation[]): void {
    this.#decisions(now, due);
    // §8.4: a review unaddressed for two windows is presented on its own, within the budget, after every item with a
    // decision pending (D-280, D-327, D-329).
    for (const [index, review] of this.#reviews.entries()) {
      if (this.#reviewAddressed.has(index) || this.#reviewPresented.has(index) || now < review.at + 2 * POLICY_REVIEW.windowMs) continue;
      if (!this.#normalRoom(now)) break;
      this.#reviewPresented.add(index);
      this.#send({ kind: "policy_review", slot: "normal", at: now, items: [], review: review.check, review_at: review.at }, due);
    }
  }

  #decisions(now: number, due: Presentation[]): void {
    for (const item of this.items()) {
      if (item.informational) continue;
      const escalate = item.ttl_end !== null && item.ttl_ms !== null && now >= item.ttl_end - QUEUE_DEFAULTS.escalateShare * item.ttl_ms && !this.#escalated.has(item.id);
      const irreversibleUnseen = item.irreversible && !this.#presented.has(item.id);
      if (!escalate && !irreversibleUnseen) continue;
      if (!this.#normalRoom(now)) return;
      if (escalate) this.#escalated.add(item.id);
      this.#send({ kind: escalate ? "escalation" : "individual", slot: "normal", at: now, items: [{ id: item.id, reason: item.reason, informational: false }] }, due);
    }
  }

  #digest(now: number, due: Presentation[]): void {
    const offset = (this.#options.utcOffsetMinutes ?? -new Date(now).getTimezoneOffset()) * 60_000;
    // The most recent digest moment at or before now (D-302): today's if it has come, else yesterday's.
    const localNow = now + offset;
    let moment = Math.floor(localNow / DAY_MS) * DAY_MS + this.#options.digestMinuteOfDay * 60_000;
    if (moment > localNow) moment -= DAY_MS;
    // Only a moment since this queue began watching is due: a new queue never sends for yesterday (D-320).
    if (this.#origin === null || moment - offset < this.#origin) return;
    const day = new Date(moment).toISOString().slice(0, 10);
    if (this.#digestDay !== null && this.#digestDay >= day) return;
    // D-280 with D-302 (D-317, D-320): a day's digest waits until no digest was sent in the 24 hours before now, then
    // goes, even past midnight; it is never dropped for being due less than 24 hours after the last one.
    if (this.#used(now).reserved > 0) return;
    // This day's digest moment is acted on once, whatever it finds (D-302). A queue that has never held anything writes
    // nothing: an idle service adds no record to its journal (D-316).
    this.#digestDay = day;
    const items = this.items();
    if (this.#seen.size > 0) this.#journal({ type: "digest_moment", day });
    if (items.length === 0) return;
    const listable = items.filter((item) => !item.irreversible);
    const irreversible = items.length - listable.length;
    const max = this.#options.maxBatch;
    for (let start = 0, piece = 0; piece === 0 || start < listable.length; start += max, piece += 1) {
      if (piece > 0 && !this.#normalRoom(now)) return;
      const listed = listable.slice(start, start + max);
      this.#send({ kind: "digest", slot: piece === 0 ? "reserved" : "normal", at: now, items: listed.map((item) => ({ id: item.id, reason: item.reason, informational: item.informational })), irreversible_count: irreversible, waiting: items.length - (start + listed.length) }, due);
    }
  }

  #journal(payload: Record<string, unknown>): void {
    this.#layer.append(this.#record, "note", QUEUE_CLASS, payload, { actor: QUEUE_ACTOR });
  }

  /** D-394: an ended item, as the note that ended it journalled it whole. */
  #restoreEnded(payload: unknown): void {
    const item = field(payload, "ended_item");
    if (typeof item !== "object" || item === null || this.#endedIds.has(String(field(item, "id")))) return;
    this.#ended.push(item as EndedItem);
    this.#endedIds.add(String(field(item, "id")));
  }

  /** A service's start: the queue as its own record left it (D-316). */
  #rebuild(): void {
    for (const { payload, at } of queueRecord(this.#layer, this.#record)) {
      this.#origin ??= at;
      const type = field(payload, "type");
      if (type === "queue_item") {
        const item = field(payload, "item") as QueueItem;
        this.#items.set(item.id, item);
        this.#seen.add(item.id);
      } else if (type === "queue_skipped") {
        this.#seen.add(String(field(payload, "item")));
        this.#restoreEnded(payload);
      } else if (type === "queue_removed") {
        this.#items.delete(String(field(payload, "item")));
        this.#restoreEnded(payload);
      }
      else if (type === "presentation") {
        const presentation = field(payload, "presentation") as Presentation;
        this.#sent.push(presentation);
        for (const listed of presentation.items) this.#presented.add(listed.id);
        if (presentation.kind === "escalation") for (const listed of presentation.items) this.#escalated.add(listed.id);
        // D-338: exactly the one review it presented, as the live queue marks it: the one of its check and time, or (a
        // presentation that names no time) the first of its check not yet presented.
        if (presentation.kind === "policy_review") {
          const index = this.#reviews.findIndex((review, at) => review.check === presentation.review && !this.#reviewPresented.has(at) && (presentation.review_at === undefined || review.at === presentation.review_at));
          if (index !== -1) this.#reviewPresented.add(index);
        }
      } else if (type === "digest_moment") this.#digestDay = String(field(payload, "day"));
      else if (type === "policy_review") this.#reviews.push(field(payload, "review") as PolicyReview);
      else if (type === "policy_review_addressed") {
        for (const [index, review] of this.#reviews.entries()) if (review.check === field(payload, "check")) this.#reviewAddressed.add(index);
      }
    }
  }
}

/** A park's own §6.2 reason, or null when it names none of them. */
function parkReasonOf(payload: unknown): ParkReason | null {
  const reason = field(payload, "reason");
  return typeof reason === "string" && (PARK_REASONS as readonly string[]).includes(reason) ? (reason as ParkReason) : null;
}

/** §12's order: irreversibility, then budget at risk, then age; informational items after every decision (D-308). */
function order(a: QueueItem, b: QueueItem): number {
  if (a.informational !== b.informational) return a.informational ? 1 : -1;
  if (a.irreversible !== b.irreversible) return a.irreversible ? -1 : 1;
  if (a.budget_at_risk !== b.budget_at_risk) return b.budget_at_risk - a.budget_at_risk;
  return a.enqueued_at - b.enqueued_at || a.id.localeCompare(b.id);
}
