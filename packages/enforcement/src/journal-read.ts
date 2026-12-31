import { randomBytes } from "node:crypto";
import {
  type DataClass,
  type ParkReason,
  type TrajectoryEntry,
  type Surface,
  type SurfaceKind,
  PARK_REASONS,
  SURFACE_MAX_LIFE_MS,
  TASK_STATES,
  afterRead,
  initialFloor,
  join,
} from "../../contracts/src/index.js";
import { readAppended, readPayload, verifyAppended, type ChainTail } from "../../journal/src/index.js";
import { replaySession } from "./replay.js";
import { type OverrideHolder, type ParkPresentation, planHolder, presentPark, unknownHolder } from "./override.js";
import { type ResumePlan, planResume, resumeFactsOf } from "./plan.js";
import { contentAddress } from "../../journal/src/index.js";
import { SessionLayer, admittedMode, recordMode } from "./session-layer.js";

/**
 * Surfaces and the journal read interface (spec §3.4.1, §3.6, §7.5; Slice 2 Increment 1).
 *
 * The read interface is not a Capability and cannot appear in any Grant (§3.4.1): it is this class, held by a service
 * on its session layer and reached only through the console's control socket (D-276), never by any task or capability
 * path. Read authority is the surface's (`journal_read`), never a task's.
 *
 * Every change to a surface is journalled in that surface's own record, `juno.surface.<hex>`, before anything it allows
 * is shown (D-301). A trajectory read lowers the surface's floor to the lowest integrity it shows and raises its
 * `sensitivity_max` to the highest sensitivity it shows (§7.5, the §1.2 join). The task and park views show only what
 * JUNO itself writes from closed sets, and change nothing (D-298).
 */

/** The actor of every surface record entry. */
export const SURFACE_ACTOR = "juno.surface";

/** A surface record holds only JUNO's own words about the surface (ids, levels, seq numbers), never read content. */
const SURFACE_NOTE_CLASS: DataClass = { sensitivity: "internal", integrity: "derived" };

/** The prefix of every surface's record (D-301). */
export const SURFACE_RECORD_PREFIX = "juno.surface.";

/** Why a surface closes (D-278). */
export type SurfaceEnd = "closed" | "expired" | "service_stopped";

/** At most this many entries per trajectory read (D-298). */
export const MAX_ENTRIES_PER_READ = 500;

export class SurfaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SurfaceError";
  }
}

/** The record a surface's changes are journalled in (D-301). */
export function surfaceRecordId(surfaceId: string): string {
  return `${SURFACE_RECORD_PREFIX}${surfaceId.slice("surface-".length)}`;
}

/**
 * The surfaces a service holds (§3.6). Only this class makes a surface, and only it changes one: the floor only falls,
 * `sensitivity_max` only rises, and each change is journalled first. A surface lives until it is closed, until the
 * service stops (`closeAll`), or for 24 hours, whichever comes first (D-278); a surface past its life is closed the
 * next time anything asks for it, and by a timer at its end.
 */
export class Surfaces {
  readonly #layer: SessionLayer;
  readonly #open = new Map<string, Surface>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #listeners = new Set<(surface: Surface, end: SurfaceEnd) => void>();

  constructor(layer: SessionLayer) {
    // D-194: only on a session layer the shared start-up check opened.
    if (!SessionLayer.genuine(layer)) throw new SurfaceError("surfaces are held only on a session layer the shared start-up check opened (D-194)");
    this.#layer = layer;
  }

  /**
   * Opens a new surface for the principal. A composing surface starts at `operator` / `public` (§7.5). A phone surface
   * starts at `untrusted` / `public`, has no `journal_read` and composes nothing (D-279, D-296).
   */
  open(kind: SurfaceKind, principal: string, options: { readonly journal_read: boolean }): Surface {
    if (kind === "phone" && options.journal_read) throw new SurfaceError("a phone surface never has journal_read (D-296)");
    const now = this.#layer.now();
    const surface: Surface = {
      id: `surface-${randomBytes(16).toString("hex")}`,
      principal,
      kind,
      integrity_floor: initialFloor(kind),
      sensitivity_max: "public",
      journal_read: options.journal_read,
      opened_at: new Date(now).toISOString(),
      expires_at: new Date(now + SURFACE_MAX_LIFE_MS).toISOString(),
    };
    // Journalled before it exists for anyone (D-301).
    this.#layer.append(surfaceRecordId(surface.id), "note", SURFACE_NOTE_CLASS, { type: "surface_opened", surface }, { actor: SURFACE_ACTOR });
    this.#open.set(surface.id, surface);
    const timer = setTimeout(() => this.close(surface.id, "expired"), SURFACE_MAX_LIFE_MS);
    timer.unref();
    this.#timers.set(surface.id, timer);
    return surface;
  }

  /** The surface as it is now, or null when it is closed or unknown. A surface past its life is closed first (D-278). */
  get(id: string): Surface | null {
    const surface = this.#open.get(id);
    if (surface === undefined) return null;
    if (this.#layer.now() >= Date.parse(surface.expires_at)) {
      this.close(id, "expired");
      return null;
    }
    return surface;
  }

  /** Every surface open now. */
  list(): Surface[] {
    return [...this.#open.keys()].map((id) => this.get(id)).filter((surface): surface is Surface => surface !== null);
  }

  /**
   * §7.5: `read` was (or is about to be) shown on the surface. The new state is journalled first, then held; the caller
   * shows the material only after this returns. Answers the surface as it now is.
   */
  read(id: string, read: DataClass, what: Readonly<Record<string, unknown>>): Surface {
    const surface = this.get(id);
    if (surface === null) throw new SurfaceError("the surface is closed");
    const next = afterRead(surface, read);
    this.#layer.append(surfaceRecordId(id), "note", SURFACE_NOTE_CLASS, {
      type: "surface_read",
      ...what,
      read: { sensitivity: read.sensitivity, integrity: read.integrity },
      integrity_floor: next.integrity_floor,
      sensitivity_max: next.sensitivity_max,
    }, { actor: SURFACE_ACTOR });
    this.#open.set(id, next);
    return next;
  }

  /** Closes the surface (D-278): it is journalled, and the surface, with its `journal_read`, is gone. */
  close(id: string, end: SurfaceEnd): void {
    const surface = this.#open.get(id);
    if (surface === undefined) return;
    this.#open.delete(id);
    const timer = this.#timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.#timers.delete(id);
    try {
      this.#layer.append(surfaceRecordId(id), "note", SURFACE_NOTE_CLASS, { type: "surface_closed", end }, { actor: SURFACE_ACTOR });
    } finally {
      for (const listener of this.#listeners) listener(surface, end);
    }
  }

  /** The service stops: every surface closes (D-278). */
  closeAll(): void {
    for (const id of [...this.#open.keys()]) this.close(id, "service_stopped");
  }

  /** Called whenever a surface closes, with why. */
  onClose(listener: (surface: Surface, end: SurfaceEnd) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/** One record in the task view: only JUNO's own words from closed sets (D-298). */
export type TaskSummary = {
  readonly record: string;
  /** False for a record that does not verify now; nothing else of it is then shown. */
  readonly verifies: boolean;
  readonly mode: "hook" | "gateway" | "own_loop" | null;
  readonly admission: "admitted" | "refused" | "not_recorded" | null;
  /** The last state note's state, when it is one of §6's states. */
  readonly state: (typeof TASK_STATES)[number] | null;
  readonly ended: boolean;
  readonly stopped: boolean;
  readonly calls: { readonly allowed: number; readonly parked: number; readonly rejected: number };
  readonly entries: number;
};

/** One park in the park view: only JUNO's own words from closed sets (D-298). */
export type ParkSummary = {
  readonly record: string;
  readonly seq: number;
  readonly at: string;
  /** The §6.2 reason, or null when the entry names none of them (nothing else of the entry is shown). */
  readonly reason: ParkReason | null;
};

/** One entry as the trajectory view shows it. */
export type ShownEntry = {
  readonly seq: number;
  readonly kind: string;
  readonly actor: string;
  readonly provider: string | null;
  readonly data_class: DataClass;
  readonly timestamp: string;
  /** The payload, as stored; `undefined` when it cannot be read. */
  readonly payload: unknown;
};

/** Every mode a record is governed in: JUNO's own loop, a Claude Code (hook) session, an MCP gateway session (D-348). */
export const RECORD_MODES = ["own_loop", "hook", "gateway"] as const;
const STATES: ReadonlySet<string> = new Set(TASK_STATES);
const REASONS: ReadonlySet<string> = new Set(PARK_REASONS);

function field(payload: unknown, name: string): unknown {
  return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)[name] : undefined;
}

/**
 * The §3.4.1 read interface. Every read names a surface; a surface without `journal_read`, or a closed one, reads
 * nothing. It reads records of every mode, so the console can read everything; no task holds it.
 */
export class JournalRead {
  readonly #layer: SessionLayer;
  readonly #surfaces: Surfaces;

  constructor(layer: SessionLayer, surfaces: Surfaces) {
    if (!SessionLayer.genuine(layer)) throw new SurfaceError("the journal read interface is held only on a session layer the shared start-up check opened (D-194)");
    this.#layer = layer;
    this.#surfaces = surfaces;
  }

  #reader(surfaceId: string): Surface {
    const surface = this.#surfaces.get(surfaceId);
    if (surface === null) throw new SurfaceError("the surface is closed, so it reads nothing (D-278)");
    if (!surface.journal_read) throw new SurfaceError("this surface has no journal_read, so it reads nothing (§3.4.1)");
    return surface;
  }

  /** The task records (every record but JUNO's own), each in JUNO's own words only. The surface is unchanged (D-298). */
  tasks(surfaceId: string): { readonly surface: Surface; readonly tasks: readonly TaskSummary[] } {
    const surface = this.#reader(surfaceId);
    const tasks = this.#layer.journalRecords().filter((id) => !id.startsWith("juno.")).map((record): TaskSummary => {
      const entries = this.#layer.verifiedRecord(record);
      if (entries === null) return { record, verifies: false, mode: null, admission: null, state: null, ended: false, stopped: false, calls: { allowed: 0, parked: 0, rejected: 0 }, entries: 0 };
      const replay = replaySession(entries);
      // D-463: by THE rule (`recordMode`), as every other reader names a record's mode.
      const mode = recordMode(replay);
      const state = replay.state !== null && STATES.has(replay.state) ? (replay.state as TaskSummary["state"]) : null;
      return {
        record,
        verifies: true,
        mode,
        admission: replay.admission.kind,
        state,
        ended: replay.end !== null,
        // D-412, D-413: by the one rule (`stopFor`): its own stop, else what the journal says of it now.
        stopped: this.#layer.stopFor(record, replay.stop) !== null,
        calls: { allowed: replay.calls.allowed, parked: replay.calls.parked, rejected: replay.calls.rejected },
        entries: entries.length,
      };
    });
    return { surface, tasks };
  }

  /** Every park entry of every task record, with its §6.2 reason only. The surface is unchanged (D-298). */
  parks(surfaceId: string): { readonly surface: Surface; readonly parks: readonly ParkSummary[] } {
    const surface = this.#reader(surfaceId);
    const parks: ParkSummary[] = [];
    for (const record of this.#layer.journalRecords()) {
      if (record.startsWith("juno.")) continue;
      for (const { entry, payload } of this.#layer.verifiedRecord(record) ?? []) {
        if (entry.kind !== "park") continue;
        const reason = field(payload, "reason");
        parks.push({ record, seq: entry.seq, at: entry.timestamp, reason: typeof reason === "string" && REASONS.has(reason) ? (reason as ParkReason) : null });
      }
    }
    return { surface, parks };
  }

  /**
   * The presentation of one park (§11.1; Slice 2 Increment 3). It shows the park, the call it judged and the admission,
   * so, as any read of content does, it lowers the surface's floor and raises its `sensitivity_max` to theirs first,
   * journalled (§7.5); in a hook, gateway or unadmitted record, at `untrusted` (D-315).
   */
  present(surfaceId: string, record: string, parkSeq: number, holder: OverrideHolder, sideEffect: (capability: string) => string | null, held?: (record: string, parkSeq: number) => ParkPresentation): { readonly surface: Surface; readonly presentation: ParkPresentation } {
    this.#reader(surfaceId);
    const entries = this.#layer.verifiedRecord(record);
    if (entries === null) throw new SurfaceError("the journal holds no record of that id that verifies now, so nothing of it is shown");
    const replay = replaySession(entries);
    // D-463: by THE rule (`recordMode`).
    const mode = recordMode(replay);
    // D-389: what resuming the task would do now, as its journal shows it, is said first: a plan to fail, or a task that
    // has ended, whoever would otherwise hold it.
    // D-398: by the one reading of a record's plan, which every screen of the queue reads too; a plan that cannot be read
    // is said as such, first, with no remedy.
    const plan = planOfRecord(this.#layer, record, this.#layer.now());
    const planned = plan === null ? unknownHolder() : planHolder(plan);
    // D-454: for a task the hosted runner holds, the presentation is the runner's own (one decision, D-413); the read it
    // makes of the journal is accounted here all the same.
    const presentation = held !== undefined ? held(record, parkSeq) : presentPark(record, entries.map(({ entry, payload }) => ({ entry, payload })), parkSeq, mode, planned ?? holder, sideEffect, (text) => contentAddress(new TextEncoder().encode(text)));
    const shownSeqs = new Set([parkSeq, ...(presentation.effect === null ? [] : [presentation.effect.call_seq])]);
    const shown = entries.filter(({ entry, payload }) => shownSeqs.has(entry.seq) || (entry.kind === "note" && field(payload, "type") === "admission"));
    if (shown.length === 0) throw new SurfaceError("no park at that entry");
    const ownLoop = mode === "own_loop";
    const [first, ...rest] = shown.map(({ entry }): DataClass => (ownLoop ? entry.data_class : { sensitivity: entry.data_class.sensitivity, integrity: "untrusted" }));
    const surface = this.#surfaces.read(surfaceId, join([first as DataClass, ...rest]), { record, presented_park: parkSeq });
    return { surface, presentation };
  }

  /**
   * Entries `from` to `from + limit - 1` of one record, with their payloads. Before anything is returned, the surface's
   * floor falls to the lowest integrity among them and its `sensitivity_max` rises to the highest sensitivity among
   * them, journalled (§7.5). A record that does not verify shows nothing and changes nothing.
   */
  trajectory(surfaceId: string, record: string, range: { readonly from?: number; readonly limit?: number } = {}): { readonly surface: Surface; readonly entries: readonly ShownEntry[]; readonly total: number } {
    this.#reader(surfaceId);
    const from = range.from ?? 0;
    const limit = range.limit ?? 50;
    if (!Number.isSafeInteger(from) || from < 0) throw new SurfaceError("from must be a whole number of at least 0");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_ENTRIES_PER_READ) throw new SurfaceError(`limit must be a whole number from 1 to ${String(MAX_ENTRIES_PER_READ)}`);
    const entries = this.#layer.verifiedRecord(record);
    if (entries === null) throw new SurfaceError("the journal holds no record of that id that verifies now, so nothing of it is shown");
    const shown = entries.slice(from, from + limit);
    if (shown.length === 0) return { surface: this.#reader(surfaceId), entries: [], total: entries.length };
    // §1.2's join over every entry shown: the highest sensitivity, the lowest integrity. In every record JUNO cannot
    // show to be its own loop's (hook, gateway, or no readable admission), any content shown is untrusted whatever class
    // its entry was journalled at: those notes carry values the model or an upstream server wrote (§2.6, D-315).
    // D-463: the own loop's by THE rule (`recordMode`), as `present` and the runner ask it (D-315: admitted, and no hook
    // or gateway mode recorded).
    const ownLoop = recordMode(replaySession(entries)) === "own_loop";
    const [first, ...rest] = shown.map(({ entry }): DataClass => (ownLoop ? entry.data_class : { sensitivity: entry.data_class.sensitivity, integrity: "untrusted" }));
    const read = join([first as DataClass, ...rest]);
    // Journalled and held before anything is returned (§7.5, D-301).
    const surface = this.#surfaces.read(surfaceId, read, { record, from: shown[0]?.entry.seq ?? from, to: shown[shown.length - 1]?.entry.seq ?? from });
    return {
      surface,
      total: entries.length,
      entries: shown.map(({ entry, payload }) => ({ seq: entry.seq, kind: entry.kind, actor: entry.actor, provider: entry.provider, data_class: entry.data_class, timestamp: entry.timestamp, payload })),
    };
  }
}

/** One entry the decision queue's feed read, verified, with its payload (D-322). */
export type FeedEntry = { readonly record: string; readonly entry: TrajectoryEntry; readonly payload: unknown };

/** What one read of the feed did: the work counted per entry (D-322's test reads it). */
export type FeedStats = { readonly entries: number; readonly records: number };

type Position = { offset: number; tail: ChainTail; broken: boolean };

/**
 * The decision queue's view of the journal (Slice 2 Increment 2; D-322): it keeps its place in every task record and
 * reads only what was appended since, each new entry checked against the chain where it left off, so a step's work
 * grows with what is new, never with the journal's length. A record is read when the layer says it grew, or when the
 * queue holds an item of it (so a record changed under the service is noticed, D-318). At its first read it reads every
 * record from the start, once: the rebuild from the verified journal. A record found cut short or broken is reported,
 * and nothing more is read from it (D-318). Like the read interface, no capability reaches it (§3.4.1).
 */
export class QueueFeed {
  readonly #layer: SessionLayer;
  readonly #positions = new Map<string, Position>();
  readonly #dirty = new Set<string>();
  #stats: FeedStats = { entries: 0, records: 0 };

  constructor(layer: SessionLayer) {
    if (!SessionLayer.genuine(layer)) throw new SurfaceError("the decision queue reads only a session layer the shared start-up check opened (D-194)");
    this.#layer = layer;
    layer.observeAppends((record) => {
      if (!record.startsWith("juno.")) this.#dirty.add(record);
    });
    // The rebuild, once: every task record is read from its start at the first reads.
    for (const record of layer.journalRecords()) if (!record.startsWith("juno.")) this.#dirty.add(record);
  }

  /** The work of the last `read` (D-322). */
  get stats(): FeedStats {
    return this.#stats;
  }

  /**
   * Reads at most `maxEntries` new entries, from records that grew and from `watched` (records the queue holds items
   * of). Answers them in order per record, the records found broken, and whether more is waiting.
   */
  read(maxEntries: number, watched: Iterable<string>): { readonly entries: readonly FeedEntry[]; readonly broken: readonly string[]; readonly more: boolean } {
    for (const record of watched) if (!this.#positions.get(record)?.broken) this.#dirty.add(record);
    const entries: FeedEntry[] = [];
    const broken: string[] = [];
    let records = 0;
    for (const record of [...this.#dirty]) {
      if (entries.length >= maxEntries) break;
      const position = this.#positions.get(record) ?? { offset: 0, tail: null, broken: false };
      this.#positions.set(record, position);
      if (position.broken) {
        this.#dirty.delete(record);
        continue;
      }
      records += 1;
      const appended = readAppended(this.#layer.root, record, position.offset);
      if (appended.shrunk) {
        position.broken = true;
        broken.push(record);
        this.#dirty.delete(record);
        continue;
      }
      const lines = appended.text === "" ? [] : appended.text.slice(0, -1).split("\n");
      const take = lines.slice(0, maxEntries - entries.length);
      const text = take.length === 0 ? "" : `${take.join("\n")}\n`;
      const checked = verifyAppended(record, text, position.tail);
      if (!checked.ok) {
        position.broken = true;
        broken.push(record);
        this.#dirty.delete(record);
        continue;
      }
      position.offset += Buffer.byteLength(text, "utf8");
      position.tail = checked.tail;
      for (const entry of checked.entries) {
        const blob = readPayload(this.#layer.root, entry.payload_ref);
        let payload: unknown;
        try {
          payload = blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as unknown) : undefined;
        } catch {
          payload = undefined;
        }
        entries.push({ record, entry, payload });
      }
      if (take.length === lines.length && !appended.more) this.#dirty.delete(record);
    }
    this.#stats = { entries: entries.length, records };
    return { entries, broken, more: this.#dirty.size > 0 && entries.length >= maxEntries };
  }
}

/** The decision queue's own record, verified, with payloads; empty when it holds nothing yet (D-316). */
export function queueRecord(layer: SessionLayer, id: string): readonly { readonly payload: unknown; readonly at: number }[] {
  if (!SessionLayer.genuine(layer)) throw new SurfaceError("the decision queue reads only a session layer the shared start-up check opened (D-194)");
  return (layer.verifiedRecord(id) ?? []).map(({ entry, payload }) => ({ payload, at: Date.parse(entry.timestamp) }));
}

/**
 * D-398: THE plan (D-389) of one task, read from its record as the journal holds it at `now`, for a reader that holds no
 * task: the console's screens and the decision queue's every list and message. It is the runner's plan for a task it
 * does not hold, except that a reader of the journal alone cannot know whether a runner is running the task now
 * (`running_here` unknown, D-389).
 *
 * `null` when the plan cannot be read: the journal does not name the record, an entry's stored payload cannot be read
 * (an admission, a park or a state note it would read may be among them), or the record holds no admission. A record the journal names that does not
 * verify is read: its plan is to fail (§3.4.5, D-056).
 */
export function planOfRecord(layer: SessionLayer, record: string, now: number): ResumePlan | null {
  if (!layer.names(record) || layer.erased(record)) return null;
  const entries = layer.verifiedRecord(record);
  if (entries === null) return planResume(resumeFactsOf([], false, now));
  if (entries.some(({ payload }) => payload === undefined)) return null;
  // A record with no admission it can read (one named whose entries are not written yet, or no longer there) has no task
  // whose plan could be read.
  if (!entries.some(({ entry, payload }) => entry.kind === "note" && field(payload, "type") === "admission" && field(payload, "outcome") === "admitted")) return null;
  // D-412, D-413: its stop for good by the one rule (`stopFor`): its own, else what the journal says of it now.
  const facts = resumeFactsOf(entries, true, now);
  return planResume({ ...facts, stopped_for_good: layer.stopFor(record, facts.stopped_for_good) });
}

/**
 * D-397, D-402: what the decision queue orders and times a park by (§12), read once from its task's record as the journal
 * holds it when the park is enqueued: its call's capability (the park's own, or the call its `call_seq` names, never an
 * earlier, other call's: D-319), its task's mode, its TTL and its calls against its budget. Nothing of the task's state.
 *
 * `skip`: a park of a record never admitted, or admitted with no TTL, has nothing to decide; nor has one whose record
 * cannot give its TTL because it does not verify or holds a payload that cannot be read (D-319: every item has a TTL and
 * leaves by it at the latest, so none can wait for ever, §6.4; D-403).
 */
export type ParkFacts =
  | { readonly kind: "skip"; readonly why: "never_admitted" | "no_ttl" | "unreadable" }
  | { readonly kind: "park"; readonly capability: string | null; readonly mode: unknown; readonly ttl_ms: number; readonly ttl_end: number; readonly budget_at_risk: number };

export function parkFacts(layer: SessionLayer, record: string, seq: number, payload: unknown): ParkFacts {
  const entries = layer.verifiedRecord(record);
  const readable = entries !== null && entries.every((recovered) => recovered.payload !== undefined);
  const named = field(payload, "capability");
  if (!readable) return { kind: "skip", why: "unreadable" };
  const admission = entries.find(({ entry, payload: note }) => entry.kind === "note" && field(note, "type") === "admission" && field(note, "outcome") === "admitted")?.payload;
  const task = field(admission, "task");
  const ttl = field(task, "ttl");
  const ttlMs = typeof ttl === "number" && Number.isSafeInteger(ttl) && ttl > 0 ? ttl : null;
  const admittedAt = Date.parse(String(field(admission, "admitted_at")));
  if (admission === undefined) return { kind: "skip", why: "never_admitted" };
  if (ttlMs === null || Number.isNaN(admittedAt)) return { kind: "skip", why: "no_ttl" };
  const calls = entries.filter(({ entry }) => entry.kind === "capability_call" && entry.seq < seq);
  const callSeq = field(payload, "call_seq");
  const called = typeof callSeq === "number" ? field(calls.find(({ entry }) => entry.seq === callSeq)?.payload, "capability") : undefined;
  const budget = field(field(task, "budget"), "turns") ?? field(field(task, "budget"), "tool_calls");
  return {
    kind: "park",
    capability: typeof named === "string" ? named : typeof called === "string" ? called : null,
    // D-463: by THE rule (`admittedMode`).
    mode: admittedMode(admission),
    ttl_ms: ttlMs,
    ttl_end: admittedAt + ttlMs,
    budget_at_risk: typeof budget === "number" && budget > 0 ? Math.min(1, calls.length / budget) : 0,
  };
}

/**
 * D-435 (the phone desk, through the read interface: the layer's raw reads stay here, D-299): the payload of the park at
 * entry `seq` of `record`, verified as the record stands now; null when there is none, or it cannot be read.
 */
export function parkOfRecord(layer: SessionLayer, record: string, seq: number): unknown {
  const found = layer.verifiedRecord(record)?.find(({ entry }) => entry.seq === seq && entry.kind === "park");
  return found === undefined || found.payload === undefined ? null : found.payload;
}

/**
 * D-435: the payloads of the phone's own record, verified as it stands now; empty for a record this journal does not
 * name yet; null when it does not verify.
 */
export function phoneRecordPayloads(layer: SessionLayer, record: string): readonly unknown[] | null {
  if (!record.startsWith("juno.phone.")) throw new SurfaceError("only the phone's own record is read here (D-435)");
  if (!layer.names(record)) return [];
  return layer.verifiedRecord(record)?.map(({ payload }) => payload) ?? null;
}
