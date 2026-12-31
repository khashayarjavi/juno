import { createHash } from "node:crypto";
import { type DataClass, PARK_REASONS, type ParkReason, type SideEffect, type Surface } from "../../contracts/src/index.js";
import { type FeedEntry, type FeedStats, QueueFeed, type Surfaces, SurfaceError, parkFacts, planOfRecord, queueRecord } from "./journal-read.js";
import { type ShownStatus, planReadsEntry, shownStatus } from "./plan.js";
import { automaticallyLiftable } from "./estate.js";
import { SessionLayer } from "./session-layer.js";
import { DIGEST_MAX_BATCH, DIGEST_MINUTE_OF_DAY, ESCALATION_TTL_SHARE, INTERRUPTION_BUDGET, enforcementDefaults } from "./parameters.js";
import type { EffectiveParameters } from "../../config/src/index.js";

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
 * - **Leaving the queue (D-311, D-398):** only when it is decided at the console (`clear`, D-316), or when, asked at a
 *   showing, its task's plan (D-389) says the task must fail or has ended (its TTL expired among them). Being presented
 *   removes nothing.
 * - **No model of task state (D-397, D-398):** the queue holds its items and the messages it sent, and nothing of a task's
 *   state. Everything it shows or sends of a task comes from the task's plan, read from its record at the moment of
 *   showing (`planOfRecord`): the console's list, the digest and every message. An item whose plan cannot be read is
 *   shown "status unknown, check the console", with no remedy, and is never sent as needing a decision.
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

export type Presentation = {
  readonly kind: "individual" | "escalation" | "digest" | "policy_review";
  /** `reserved` is the digest's own slot (D-280); every other message is `normal`. */
  readonly slot: "reserved" | "normal";
  readonly at: number;
  /**
   * The items it lists by id, with their §6.2 reason (public words only, D-288) and their task's status as its plan said
   * it at the moment the message was made (D-398).
   */
  readonly items: readonly { readonly id: string; readonly reason: ParkReason | null; readonly informational: boolean; readonly status: ShownStatus }[];
  /** A digest piece: how many irreversible items wait (counted, never listed) and how many items it does not list. */
  readonly irreversible_count?: number;
  /** D-398: irreversible items a digest neither lists nor counts as waiting for a decision: running, or status unknown. */
  readonly irreversible_running_count?: number;
  readonly irreversible_unknown_count?: number;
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
  /**
   * The effective parameters the queue reads its budget, digest and escalation from (D-485): the interruption budget,
   * the digest's time and batch size, and the escalation share. Their declared defaults when absent.
   */
  readonly parameters?: EffectiveParameters;
  /** The local time zone's offset from UTC in minutes east (default: the host's). */
  readonly utcOffsetMinutes?: number;
};

export class DecisionQueue {
  readonly #layer: SessionLayer;
  readonly #options: { readonly notifier: Notifier; readonly sideEffect: (capability: string) => SideEffect | null; readonly budget: number; readonly maxBatch: number; readonly digestMinuteOfDay: number; readonly escalateShare: number; readonly utcOffsetMinutes: number | null };
  readonly #items = new Map<string, QueueItem>();
  /** Every park the queue has seen, enqueued or not, so none is enqueued twice. */
  readonly #seen = new Set<string>();
  readonly #presented = new Set<string>();
  /**
   * D-403 (D-322's class): items whose task's plan was asked for a message and gave nothing to send (running, or status
   * unknown), by record, with when. The plan is not asked again for such a message until the task's record grows or the
   * item's TTL passes, so a step's work does not grow with the journal. Never read to say anything of a task: every
   * showing asks the plan (D-398).
   */
  readonly #asked = new Map<string, Map<string, number>>();
  /** Records the plan read in the last step (D-322, D-403). */
  #planReads = 0;
  readonly #escalated = new Set<string>();
  /** When this queue began watching: its own record's first entry, else its first step (D-320). */
  #origin: number | null = null;
  /** The journal as this queue has read it so far (D-322). */
  readonly #feed: QueueFeed;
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
    // D-485: each read once, through the registry, at the queue's start; their ranges were checked when they resolved.
    const parameters = options.parameters ?? enforcementDefaults();
    this.#options = {
      notifier: options.notifier,
      sideEffect: options.sideEffect,
      budget: parameters.read(INTERRUPTION_BUDGET),
      maxBatch: parameters.read(DIGEST_MAX_BATCH),
      digestMinuteOfDay: parameters.read(DIGEST_MINUTE_OF_DAY),
      escalateShare: parameters.read(ESCALATION_TTL_SHARE),
      utcOffsetMinutes: options.utcOffsetMinutes ?? null,
    };
    this.#feed = new QueueFeed(layer);
    this.#rebuild();
  }

  /** The feed's work in its last read: entries and records read (D-322). */
  get feedStats(): FeedStats {
    return this.#feed.stats;
  }

  /** The plan's work in the last step: the task records it read (D-322, D-403). */
  get planStats(): { readonly plans: number } {
    return { plans: this.#planReads };
  }

  /** The queue's own record id. */
  get record(): string {
    return this.#record;
  }

  /** The items waiting now, in §12's order: what the queue holds, saying nothing of their tasks (D-397). */
  items(): QueueItem[] {
    return [...this.#items.values()].sort(queueOrder);
  }

  /**
   * D-398: the console's list: every item, in §12's order, with its task's status as its plan says it now. Showing it
   * changes nothing: an ended task's item is shown as ended, with its reason and no remedy.
   */
  view(now: number): readonly (QueueItem & { readonly status: ShownStatus })[] {
    return this.items().map((item) => ({ ...item, status: this.#status(item, now) }));
  }

  /** Every presentation sent, oldest first (a service's own record of what reached the operator). */
  sent(): readonly Presentation[] {
    return [...this.#sent];
  }

  /**
   * One step of the queue at `now`, all at once (tests, and anything that must finish before it returns): the entries
   * appended since the last step are read (parks enqueue); then what may be presented is presented, within the budget,
   * each item's task's plan asked as it is shown (D-398). A service runs `step` instead (D-323).
   */
  tick(now: number): void {
    this.#origin ??= now;
    this.#planReads = 0;
    for (let more = true; more; ) more = this.#ingest();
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
    this.#planReads = 0;
    for (let more = true; more; ) {
      more = this.#ingest();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const at = now();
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

  /** Reads one slice of the journal's new entries; answers whether more is waiting (D-322). */
  #ingest(): boolean {
    const read = this.#feed.read(SLICE_ENTRIES, []);
    for (const entry of read.entries) this.#apply(entry);
    return read.more;
  }

  /**
   * One new entry of a record (D-322). D-397: the queue keeps nothing of it but what it enqueues: a park becomes an item,
   * an Override is counted for §8.4. Nothing of the task's state is kept.
   */
  #apply({ record, entry, payload }: FeedEntry): void {
    // D-404: an entry the plan reads may change what it says: a message's plan is asked afresh. No other entry can change
    // it (the plan reads none), so a running task's ordinary entries cost the queue nothing (D-322).
    if (planReadsEntry(entry, payload)) this.#asked.delete(record);
    if (entry.kind === "park") this.#enqueue(record, entry.seq, Date.parse(entry.timestamp), payload);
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
   * D-398: what the queue shows or sends of an item's task, from the task's plan (D-389) read from its record at `now`,
   * the moment of showing, by the one reading every screen uses (`planOfRecord`). The queue's only reading of a task's
   * state: no other queue code decides it (D-399).
   */
  #status(item: QueueItem, now: number): ShownStatus {
    this.#planReads += 1;
    // D-793: its conversation was deleted: nothing is left to decide.
    if (this.#layer.erased(item.record)) return { kind: "ended", reason: "deleted", why: "its conversation was deleted" };
    return shownStatus(planOfRecord(this.#layer, item.record, now), item.informational);
  }

  /**
   * D-398: an item whose task's plan, asked at a showing, says the task must fail or has ended is dropped: it leaves the
   * queue, journalled with the plan's reason, and spends no interruption (§6.4, D-311).
   */
  #drop(item: QueueItem, status: Extract<ShownStatus, { kind: "ended" }>): void {
    this.#journal({ type: "queue_removed", item: item.id, why: status.reason === "ttl_expired" ? "ttl_expired" : "task_or_session_ended", ended: { reason: status.reason, why: status.why } });
    this.#forget(item);
  }

  /**
   * D-403 (D-320's class, closed): an item never outlives its own TTL, whatever its task's plan says or cannot say (D-319:
   * every item has one). A showing past it removes the item, journalled with the plan's answer as given (the item's TTL
   * passed; nothing more is said of the task), and spends no interruption.
   */
  #expire(item: QueueItem, status: ShownStatus): void {
    this.#journal({ type: "queue_removed", item: item.id, why: "ttl_expired", status });
    this.#forget(item);
  }

  /** Whether an item's own TTL has passed (D-319, D-320). */
  #pastTtl(item: QueueItem, now: number): boolean {
    return item.ttl_end === null || now >= item.ttl_end;
  }

  #forget(item: QueueItem): void {
    this.#items.delete(item.id);
    this.#asked.get(item.record)?.delete(item.id);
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

  /**
   * A park becomes an item. D-397: the item is which park, which task and which reason, with the facts §12 orders and
   * times it by, fixed when it is enqueued: its call's side effect, its task's mode, TTL and calls against its budget, read
   * once from the task's own record as the journal holds it (each park is enqueued at most once). Nothing of the task's
   * state is kept or decided here: what the task's state is, is asked of its plan whenever the item is shown (D-398).
   */
  #enqueue(record: string, seq: number, at: number, payload: unknown): void {
    const id = `${record}#${String(seq)}`;
    if (this.#seen.has(id)) return;
    this.#seen.add(id);
    // §9.1 step 5, §12 "Not enqueued" (D-448): an estate park needs no operator action; its task resumes on its own in
    // §9.1's serial recovery, and is shown in the estate's status view. Seen, said, and not enqueued.
    if (automaticallyLiftable(parkReasonOf(payload))) {
      this.#journal({ type: "queue_skipped", item: id, why: "an estate park resumes on its own (§9.1); it is shown in the estate's status view, not the queue" });
      return;
    }
    const facts = parkFacts(this.#layer, record, seq, payload);
    // A park of a record never admitted, or admitted with no TTL, has nothing to decide (D-319: an item must have a TTL,
    // so none can wait for ever, §6.4): seen, said, and not enqueued.
    if (facts.kind === "skip") {
      this.#journal({ type: "queue_skipped", item: id, why: facts.why });
      return;
    }
    const effect = facts.capability === null ? null : this.#options.sideEffect(facts.capability);
    const item: QueueItem = {
      id,
      record,
      park_seq: seq,
      reason: parkReasonOf(payload),
      // D-306, D-316: only a hook or gateway park is informational (its call was already denied); every other park,
      // own-loop records among them (whose admission names no mode), has a decision pending.
      informational: facts.mode === "hook" || facts.mode === "gateway",
      irreversible: effect === null || effect === "irreversible",
      enqueued_at: at,
      ttl_ms: facts.ttl_ms,
      ttl_end: facts.ttl_end,
      budget_at_risk: facts.budget_at_risk,
    };
    this.#journal({ type: "queue_item", item });
    this.#items.set(id, item);
  }

  #remove(item: QueueItem, why: "decided" | "task_or_session_ended" | "ttl_expired"): void {
    this.#journal({ type: "queue_removed", item: item.id, why });
    this.#forget(item);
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
      const escalate = item.ttl_end !== null && item.ttl_ms !== null && now >= item.ttl_end - this.#options.escalateShare * item.ttl_ms && !this.#escalated.has(item.id);
      const irreversibleUnseen = item.irreversible && !this.#presented.has(item.id);
      if (!escalate && !irreversibleUnseen) continue;
      // D-403: no interruption can be spent, so none is weighed: nothing is asked.
      if (!this.#normalRoom(now)) return;
      // D-403: asked already, with nothing to send, and neither its record nor its TTL has moved since: not asked again.
      const asked = this.#asked.get(item.record)?.get(item.id);
      if (asked !== undefined && !(item.ttl_end !== null && asked < item.ttl_end && now >= item.ttl_end)) continue;
      // D-398: before an interruption is spent, the task's plan is asked: an ended task's item is dropped, and only a
      // task its plan shows parked is sent as needing a decision (never one running, or whose plan cannot be read).
      const status = this.#status(item, now);
      if (status.kind === "ended") {
        this.#drop(item, status);
        continue;
      }
      if (this.#pastTtl(item, now)) {
        this.#expire(item, status);
        continue;
      }
      if (status.kind !== "needs_decision") {
        const asks = this.#asked.get(item.record) ?? new Map<string, number>();
        asks.set(item.id, now);
        this.#asked.set(item.record, asks);
        continue;
      }
      if (escalate) this.#escalated.add(item.id);
      this.#send({ kind: escalate ? "escalation" : "individual", slot: "normal", at: now, items: [{ id: item.id, reason: item.reason, informational: false, status }] }, due);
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
    if (this.#seen.size > 0) this.#journal({ type: "digest_moment", day });
    // D-398: each item's task's plan is asked as the digest is made: an ended task's item is dropped; every other item is
    // said with its status as the plan says it now.
    const items: (QueueItem & { readonly status: ShownStatus })[] = [];
    for (const item of this.items()) {
      const status = this.#status(item, now);
      if (status.kind === "ended") this.#drop(item, status);
      else if (this.#pastTtl(item, now)) this.#expire(item, status);
      else items.push({ ...item, status });
    }
    if (items.length === 0) return;
    const listable = items.filter((item) => !item.irreversible);
    const irreversible = items.filter((item) => item.irreversible);
    // Irreversible items are counted, never listed (D-295); only those still waiting for a decision (or informational,
    // D-308) are counted as such: one running, or whose plan cannot be read, is counted apart (D-398).
    const pending = irreversible.filter((item) => item.status.kind === "needs_decision" || item.status.kind === "informational").length;
    const running = irreversible.filter((item) => item.status.kind === "running").length;
    const unknown = irreversible.filter((item) => item.status.kind === "unknown").length;
    const max = this.#options.maxBatch;
    for (let start = 0, piece = 0; piece === 0 || start < listable.length; start += max, piece += 1) {
      if (piece > 0 && !this.#normalRoom(now)) return;
      const listed = listable.slice(start, start + max);
      this.#send({ kind: "digest", slot: piece === 0 ? "reserved" : "normal", at: now, items: listed.map((item) => ({ id: item.id, reason: item.reason, informational: item.informational, status: item.status })), irreversible_count: pending, ...(running > 0 ? { irreversible_running_count: running } : {}), ...(unknown > 0 ? { irreversible_unknown_count: unknown } : {}), waiting: items.length - (start + listed.length) }, due);
    }
  }

  #journal(payload: Record<string, unknown>): void {
    this.#layer.append(this.#record, "note", QUEUE_CLASS, payload, { actor: QUEUE_ACTOR });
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
      } else if (type === "queue_skipped") this.#seen.add(String(field(payload, "item")));
      else if (type === "queue_removed") this.#items.delete(String(field(payload, "item")));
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
/** §12's ordering (irreversibility, then budget at risk, then age): THE one comparator, for the queue and §9.1's recovery. */
export function queueOrder(a: Pick<QueueItem, "informational" | "irreversible" | "budget_at_risk" | "enqueued_at" | "id">, b: Pick<QueueItem, "informational" | "irreversible" | "budget_at_risk" | "enqueued_at" | "id">): number {
  if (a.informational !== b.informational) return a.informational ? 1 : -1;
  if (a.irreversible !== b.irreversible) return a.irreversible ? -1 : 1;
  if (a.budget_at_risk !== b.budget_at_risk) return b.budget_at_risk - a.budget_at_risk;
  return a.enqueued_at - b.enqueued_at || a.id.localeCompare(b.id);
}
