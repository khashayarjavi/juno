import { createHash } from "node:crypto";
import type { DataClass, ParkReason, SideEffect, Surface } from "../../contracts/src/index.js";
import { type QueueSource, type Surfaces, SurfaceError, queueRecord, queueSources } from "./journal-read.js";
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
  readonly kind: "individual" | "escalation" | "digest";
  /** `reserved` is the digest's own slot (D-280); every other message is `normal`. */
  readonly slot: "reserved" | "normal";
  readonly at: number;
  /** The items it lists by id, with their §6.2 reason (public words only, D-288). */
  readonly items: readonly { readonly id: string; readonly reason: ParkReason | null; readonly informational: boolean }[];
  /** A digest piece: how many irreversible items wait (counted, never listed) and how many items it does not list. */
  readonly irreversible_count?: number;
  readonly waiting?: number;
};

/** Where presentations go: the console's journal now, the phone from Increment 5. Every send is one interruption. */
export type Notifier = { readonly send: (presentation: Presentation) => void };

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
  /** Every park the queue has seen, enqueued or not, so none is enqueued twice. */
  readonly #seen = new Set<string>();
  readonly #presented = new Set<string>();
  readonly #escalated = new Set<string>();
  /** When this queue began watching: its own record's first entry, else its first step (D-320). */
  #origin: number | null = null;
  /** Items whose record did not verify, already said in the queue's record (D-318). */
  readonly #unverified = new Set<string>();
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
    this.#rebuild();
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
   * One step of the queue at `now`: new parks enqueue; items whose task or session ended, or whose TTL expired, leave;
   * then what may be presented is presented, within the budget.
   */
  tick(now: number): void {
    this.#origin ??= now;
    const sources = queueSources(this.#layer);
    const byRecord = new Map(sources.map((source) => [source.record, source]));
    for (const source of sources) this.#enqueue(source);
    for (const item of [...this.#items.values()]) {
      // §6.4, D-311, D-320: the TTL is the item's own (from the queue's record), so it applies first, whatever its task's
      // record says or fails to say: no item outlives its TTL.
      if (item.ttl_end !== null && now >= item.ttl_end) {
        this.#remove(item, "ttl_expired");
        continue;
      }
      const source = byRecord.get(item.record);
      // D-318: a record that does not verify (or cannot be found) decides nothing: its item stays, and the queue says
      // why, once; it is never taken for an ended task.
      if (source === undefined || !source.verifies) {
        if (!this.#unverified.has(item.id)) {
          this.#unverified.add(item.id);
          this.#journal({ type: "queue_record_unverified", item: item.id });
        }
        continue;
      }
      // D-311: an item leaves only when decided at the console (`clear`), when its task or session ends, or at its TTL.
      if (source.ended) this.#remove(item, "task_or_session_ended");
    }
    this.#individual(now);
    this.#digest(now);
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

  #enqueue(source: QueueSource): void {
    for (const park of source.parks) {
      const id = `${park.record}#${String(park.seq)}`;
      if (this.#seen.has(id)) continue;
      this.#seen.add(id);
      // A park of a task already ended has nothing to decide; nor has one of a record never admitted, or admitted with no
      // TTL (D-319: an item must have a TTL, so none can wait for ever, §6.4). Each is seen, said, and not enqueued.
      const skip = source.ended ? "ended" : !source.admitted ? "never_admitted" : source.ttl_end === null ? "no_ttl" : null;
      if (skip !== null) {
        this.#journal({ type: "queue_skipped", item: id, why: skip });
        continue;
      }
      const effect = park.capability === null ? null : this.#options.sideEffect(park.capability);
      const item: QueueItem = {
        id,
        record: park.record,
        park_seq: park.seq,
        reason: park.reason,
        // D-306, D-316: only a hook or gateway park is informational (its call was already denied); every other park,
        // own-loop records among them (whose admission names no mode), has a decision pending.
        informational: source.mode === "hook" || source.mode === "gateway",
        irreversible: effect === null || effect === "irreversible",
        enqueued_at: park.at,
        ttl_ms: source.ttl_ms,
        ttl_end: source.ttl_end,
        budget_at_risk: source.budget_at_risk,
      };
      this.#journal({ type: "queue_item", item });
      this.#items.set(id, item);
    }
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

  #send(presentation: Presentation): void {
    // Journalled before it is sent; a message the journal cannot hold is never sent.
    this.#journal({ type: "presentation", presentation });
    this.#sent.push(presentation);
    for (const listed of presentation.items) this.#presented.add(listed.id);
    this.#options.notifier.send(presentation);
  }

  #individual(now: number): void {
    for (const item of this.items()) {
      if (item.informational) continue;
      const escalate = item.ttl_end !== null && item.ttl_ms !== null && now >= item.ttl_end - QUEUE_DEFAULTS.escalateShare * item.ttl_ms && !this.#escalated.has(item.id);
      const irreversibleUnseen = item.irreversible && !this.#presented.has(item.id);
      if (!escalate && !irreversibleUnseen) continue;
      if (!this.#normalRoom(now)) return;
      if (escalate) this.#escalated.add(item.id);
      this.#send({ kind: escalate ? "escalation" : "individual", slot: "normal", at: now, items: [{ id: item.id, reason: item.reason, informational: false }] });
    }
  }

  #digest(now: number): void {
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
      this.#send({ kind: "digest", slot: piece === 0 ? "reserved" : "normal", at: now, items: listed.map((item) => ({ id: item.id, reason: item.reason, informational: item.informational })), irreversible_count: irreversible, waiting: items.length - (start + listed.length) });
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
      } else if (type === "digest_moment") this.#digestDay = String(field(payload, "day"));
      else if (type === "queue_record_unverified") this.#unverified.add(String(field(payload, "item")));
    }
  }
}

/** §12's order: irreversibility, then budget at risk, then age; informational items after every decision (D-308). */
function order(a: QueueItem, b: QueueItem): number {
  if (a.informational !== b.informational) return a.informational ? 1 : -1;
  if (a.irreversible !== b.irreversible) return a.irreversible ? -1 : 1;
  if (a.budget_at_risk !== b.budget_at_risk) return b.budget_at_risk - a.budget_at_risk;
  return a.enqueued_at - b.enqueued_at || a.id.localeCompare(b.id);
}
