import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { type DataClass, PARK_REASONS, type Surface } from "../../contracts/src/index.js";
import { JournalIntegrityError } from "../../journal/src/index.js";
import { type Surfaces, parkOfRecord, phoneRecordPayloads, planOfRecord } from "./journal-read.js";
import { type ShownStatus, plannedParkOf } from "./plan.js";
import type { Presentation } from "./queue.js";
import { SessionLayer } from "./session-layer.js";

/**
 * The phone desk (Slice 2 Increment 5; D-435): what the service does for the phone, and all it decides. The Telegram
 * relay only carries what the desk gives it and hands back what Telegram sends, unread (D-286); it decides nothing.
 *
 * - **What is sent (D-288):** counts, park reasons and task ids, and a fixed word for a task's status. Never a path, a
 *   value, a command, a reason's explanation or anything a model wrote. Plain text: no formatting, no links (D-434).
 * - **The buttons (D-287, D-308, D-311, §8.3):** for each item a message lists by id whose park can be overridden and
 *   whose task still needs a decision (or is informational, D-306), one "keep parked" and one "decline". Each button is
 *   an opaque token bound to that one item and that one action, single use, expiring one hour after it was sent and in
 *   no other way. Its hash, never itself, is journalled in the phone's own record before the message leaves.
 * - **The two actions, and no other (D-311):** "keep parked" records that the operator saw the item and changes nothing
 *   else. "decline" stops that one task or session for good through the layer's one stop decision (reason `declined`):
 *   a hook or gateway session's every later call is denied (D-306), a task of JUNO's own loop must fail, as at TTL
 *   expiry (D-294). Neither is a `queue.clear`; a queue item leaves only as D-311 says. A "decline" for a task that has
 *   already ended changes nothing.
 * - **Every update is untrusted (invariant 4):** read against a closed schema; anything but a button press, from the
 *   configured chat and user, carrying a live token, is refused and journalled by its update id and a fixed reason,
 *   never by what it held. No value from the phone reaches an instruction field, a grant or a steer.
 */

export const PHONE_ACTIONS = ["keep_parked", "decline"] as const;
export type PhoneAction = (typeof PHONE_ACTIONS)[number];

/** D-297, D-311: a token expires one hour after it was sent, and in no other way. */
export const PHONE_TOKEN_LIFE_MS = 60 * 60 * 1000;
/** D-434: `sendMessage`'s text is "1-4096 characters after entities parsing"; JUNO sends no entities. */
export const PHONE_TEXT_MAX = 4096;
export const PHONE_ACTOR = "juno.phone";
export const PHONE_RECORD_PREFIX = "juno.phone.";
const PHONE_CLASS: DataClass = { sensitivity: "internal", integrity: "derived" };
/** A token: 24 random bytes, base64url, 32 characters (D-434: `callback_data` is 1-64 bytes). */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32}$/;
/** A task id as a phone message may show it; any other is shown as "a task" (D-288). */
const TASK_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REASONS: ReadonlySet<string> = new Set(PARK_REASONS);
/** The update kinds the phone desk names in a refusal; any other is named "unknown" (never the update's own words). */
const KNOWN_UPDATE_KINDS: ReadonlySet<string> = new Set(["message", "edited_message", "channel_post", "edited_channel_post", "callback_query", "inline_query", "chosen_inline_result", "my_chat_member", "chat_member", "chat_join_request", "message_reaction", "poll", "poll_answer"]);

/**
 * The phone's own record (D-435): named after the journal's folder and its recovery epoch, as the queue's is (D-316), so
 * two journals anchoring to one repository, or a journal before and after a manual recovery, never share it.
 */
export function phoneRecordId(layer: SessionLayer): string {
  return `${PHONE_RECORD_PREFIX}${createHash("sha256").update(`${layer.path}\u0000${String(layer.recoveryEpoch ?? "none")}`, "utf8").digest("hex").slice(0, 32)}`;
}

/** What the relay sends: plain text, and rows of buttons, each a label and a token. Nothing else. */
export type PhoneMessage = { readonly text: string; readonly buttons: readonly (readonly { readonly text: string; readonly data: string }[])[] };

/** What the desk made of one update: the answer the relay gives Telegram (always JUNO's own words), and the outcome. */
export type PhoneAnswer = { readonly answer: { readonly callback_query_id: string; readonly text: string } | null; readonly outcome: PhoneOutcome };

export type PhoneOutcome = "kept" | "declined" | "already_ended" | "record_unwritable" | `refused:${PhoneRefusal}`;
export type PhoneRefusal = "unreadable" | "already_seen" | "not_a_button" | "other_chat_or_user" | "not_a_token" | "unknown_token" | "used_token" | "expired_token";

type Token = { readonly id: string; readonly item: string; readonly record: string; readonly park_seq: number; readonly action: PhoneAction; readonly sent_at: number };

const ANSWER_WORDS: Readonly<Record<"kept" | "declined" | "already_ended" | "record_unwritable" | "refused", string>> = {
  kept: "Kept parked. Nothing else changed.",
  declined: "Declined.",
  already_ended: "That task has already ended; nothing changed.",
  record_unwritable: "Not recorded: that task's journal cannot be written. Check the console.",
  refused: "Not accepted.",
};

/** The one word a phone message says of a task's status (D-288: never the plan's explanation). */
function statusWord(status: ShownStatus): string {
  switch (status.kind) {
    case "needs_decision":
      return "decision pending";
    case "informational":
      return "informational";
    case "ended":
      return "ended";
    case "running":
      return "running";
    case "unknown":
      return "status unknown, check the console";
  }
}

function field(payload: unknown, name: string): unknown {
  return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)[name] : undefined;
}

const CallbackQuery = z.object({
  id: z.string().min(1).max(256),
  from: z.object({ id: z.number().int() }),
  message: z.object({ chat: z.object({ id: z.number().int() }) }),
  data: z.string().optional(),
});

export type PhoneDeskOptions = {
  /** The one chat and the one user the phone answers (D-434: compared as exact integers). */
  readonly chatId: number;
  readonly userId: number;
  /** The principal the phone surface is opened for. */
  readonly principal: string;
};

export class PhoneDesk {
  readonly #layer: SessionLayer;
  readonly #surfaces: Surfaces;
  readonly #options: PhoneDeskOptions;
  readonly #record: string;
  readonly #tokens = new Map<string, Token>();
  readonly #used = new Set<string>();
  #lastUpdate = -1;
  #surface: Surface | null = null;

  constructor(layer: unknown, surfaces: Surfaces, options: PhoneDeskOptions) {
    // D-194: only on a session layer the shared start-up check opened.
    if (!SessionLayer.genuine(layer)) throw new Error("the phone desk is held only on a session layer the shared start-up check opened (D-194)");
    this.#layer = layer;
    this.#surfaces = surfaces;
    this.#options = options;
    this.#record = phoneRecordId(layer);
    this.#rebuild();
  }

  /** The phone's own record. */
  get record(): string {
    return this.#record;
  }

  /** D-435: a restart forgets no token, no use and no update: all three are rebuilt from the phone's own record. */
  #rebuild(): void {
    const payloads = phoneRecordPayloads(this.#layer, this.#record);
    if (payloads === null) throw new Error(`the phone's own record ${this.#record} does not verify, so no token can be checked (§3.4.5)`);
    for (const payload of payloads) {
      const type = field(payload, "type");
      const id = field(payload, "token");
      if (type === "phone_token" && typeof id === "string") {
        const action = field(payload, "action");
        this.#tokens.set(id, { id, item: String(field(payload, "item")), record: String(field(payload, "record")), park_seq: Number(field(payload, "park_seq")), action: action === "decline" ? "decline" : "keep_parked", sent_at: Number(field(payload, "sent_at")) });
      }
      if (type === "phone_used" && typeof id === "string") this.#used.add(id);
      const update = field(payload, "update_id");
      if ((type === "phone_used" || type === "phone_refused") && typeof update === "number") this.#lastUpdate = Math.max(this.#lastUpdate, update);
    }
  }

  #note(payload: Readonly<Record<string, unknown>>): void {
    this.#layer.append(this.#record, "note", PHONE_CLASS, payload, { actor: PHONE_ACTOR });
  }

  /** The phone surface (D-279: `untrusted`, `public`, no `journal_read`), opened again when its life has ended (D-278). */
  #phone(): Surface {
    const open = this.#surface === null ? null : this.#surfaces.get(this.#surface.id);
    if (open !== null) return open;
    this.#surface = this.#surfaces.open("phone", this.#options.principal, { journal_read: false });
    return this.#surface;
  }

  /** Whether an item listed by id carries buttons: its park can be overridden (§8.3), and its task still needs a decision, or is informational (D-306, D-308). */
  #buttoned(record: string, parkSeq: number, status: ShownStatus): boolean {
    if (status.kind !== "needs_decision" && status.kind !== "informational") return false;
    const park = parkOfRecord(this.#layer, record, parkSeq);
    return park !== null && plannedParkOf(park).overridable;
  }

  /** A token for one item and one action, journalled (by its hash) before it is handed out. */
  #mint(item: string, record: string, parkSeq: number, action: PhoneAction, now: number): string {
    const data = randomBytes(24).toString("base64url");
    const id = createHash("sha256").update(data, "utf8").digest("hex");
    this.#note({ type: "phone_token", token: id, item, record, park_seq: parkSeq, action, sent_at: now });
    this.#tokens.set(id, { id, item, record, park_seq: parkSeq, action, sent_at: now });
    return data;
  }

  /**
   * The message for one presentation of the decision queue, its buttons' tokens minted and journalled; null when it would
   * not fit Telegram's limit (it stays in the queue, visible at the console). Its words are counts, park reasons, task ids
   * and status words only (D-288).
   */
  message(presentation: Presentation, now: number): PhoneMessage | null {
    const lines: string[] = [];
    const listed = presentation.items.map((item, index) => {
      const hash = item.id.lastIndexOf("#");
      const record = hash < 0 ? item.id : item.id.slice(0, hash);
      const parkSeq = hash < 0 ? -1 : Number(item.id.slice(hash + 1));
      const task = TASK_ID_SHAPE.test(record) ? `task ${record}` : "a task";
      const reason = item.reason !== null && REASONS.has(item.reason) ? item.reason : "unknown reason";
      return { record, parkSeq, n: index + 1, line: `${task}: parked (${reason}), ${statusWord(item.status)}`, buttoned: Number.isSafeInteger(parkSeq) && parkSeq >= 0 && this.#buttoned(record, parkSeq, item.status), id: item.id };
    });
    switch (presentation.kind) {
      case "individual":
        lines.push(`JUNO: ${listed[0]?.line ?? "a park"}.`);
        break;
      case "escalation":
        lines.push(`JUNO, near the end of its time: ${listed[0]?.line ?? "a park"}.`);
        break;
      case "digest": {
        const counts = [`${String(listed.length)} listed`];
        if ((presentation.irreversible_count ?? 0) > 0) counts.push(`${String(presentation.irreversible_count)} irreversible waiting (see the console)`);
        if ((presentation.waiting ?? 0) > 0) counts.push(`${String(presentation.waiting)} more waiting`);
        lines.push(`JUNO digest: ${counts.join(", ")}.`);
        for (const item of listed) lines.push(`${String(item.n)}. ${item.line}`);
        break;
      }
      case "policy_review":
        lines.push(`JUNO: a policy review is due for ${presentation.review !== undefined && REASONS.has(presentation.review) ? presentation.review : "a check"}; see the console.`);
        break;
    }
    const text = lines.join("\n");
    if (text.length > PHONE_TEXT_MAX) return null;
    const buttons = listed
      .filter((item) => item.buttoned)
      .map((item) => [
        { text: `keep parked ${String(item.n)}`, data: this.#mint(item.id, item.record, item.parkSeq, "keep_parked", now) },
        { text: `decline ${String(item.n)}`, data: this.#mint(item.id, item.record, item.parkSeq, "decline", now) },
      ]);
    return { text, buttons };
  }

  /** One update from Telegram, untrusted: a button press with a live token acts; anything else is refused and journalled. */
  answer(raw: unknown, now: number): PhoneAnswer {
    const updateId = field(raw, "update_id");
    if (typeof updateId !== "number" || !Number.isSafeInteger(updateId) || updateId < 0) return this.#refuse(null, "unreadable", null);
    if (updateId <= this.#lastUpdate) return this.#refuse(null, "already_seen", null);
    const kinds = Object.keys(raw as Record<string, unknown>).filter((key) => key !== "update_id");
    const query = CallbackQuery.safeParse(field(raw, "callback_query"));
    const queryId = typeof field(field(raw, "callback_query"), "id") === "string" ? String(field(field(raw, "callback_query"), "id")).slice(0, 256) : null;
    if (kinds.length !== 1 || kinds[0] !== "callback_query") return this.#refuse(updateId, "not_a_button", queryId, kinds);
    if (!query.success) return this.#refuse(updateId, "unreadable", queryId);
    if (query.data.from.id !== this.#options.userId || query.data.message.chat.id !== this.#options.chatId) return this.#refuse(updateId, "other_chat_or_user", query.data.id);
    const data = query.data.data;
    if (data === undefined || !TOKEN_SHAPE.test(data)) return this.#refuse(updateId, "not_a_token", query.data.id);
    const id = createHash("sha256").update(data, "utf8").digest("hex");
    const token = this.#tokens.get(id);
    if (token === undefined) return this.#refuse(updateId, "unknown_token", query.data.id);
    if (this.#used.has(id)) return this.#refuse(updateId, "used_token", query.data.id);
    // D-297, D-311; D-437: a clock read before the token was sent (set back) never lengthens its life.
    if (now < token.sent_at || now - token.sent_at >= PHONE_TOKEN_LIFE_MS) return this.#refuse(updateId, "expired_token", query.data.id);
    // D-287: single use, the use journalled before it acts.
    this.#note({ type: "phone_used", token: id, update_id: updateId });
    this.#used.add(id);
    this.#lastUpdate = updateId;
    const outcome = this.#act(token, now);
    return { answer: { callback_query_id: query.data.id, text: ANSWER_WORDS[outcome] }, outcome };
  }

  #act(token: Token, now: number): "kept" | "declined" | "already_ended" | "record_unwritable" {
    const detail = { surface: this.#phone().id, token: token.id, item: token.item };
    const plan = planOfRecord(this.#layer, token.record, now);
    const ended = plan === null || plan.kind === "ended" || plan.kind === "fail";
    try {
      if (token.action === "keep_parked") {
        // D-311: it records that the operator saw the item, and changes nothing else.
        if (ended) {
          this.#note({ type: "phone_answer", action: "keep_parked", outcome: "already_ended", record: token.record, ...detail });
          return "already_ended";
        }
        this.#layer.append(token.record, "note", this.#layer.classOf(token.record), { type: "phone_answer", action: "keep_parked", ...detail }, { actor: PHONE_ACTOR });
        return "kept";
      }
      // D-311: a decline whose task or session has already ended changes nothing.
      if (ended || !this.#layer.decline(token.record, PHONE_ACTOR, { action: "decline", ...detail })) {
        this.#note({ type: "phone_answer", action: "decline", outcome: "already_ended", record: token.record, ...detail });
        return "already_ended";
      }
      return "declined";
    } catch (error: unknown) {
      // A task's record that does not verify takes nothing (§3.4.5); the layer has observed it (D-428).
      if (!(error instanceof JournalIntegrityError)) throw error;
      this.#note({ type: "phone_answer", action: token.action, outcome: "record_unwritable", record: token.record, ...detail });
      return "record_unwritable";
    }
  }

  #refuse(updateId: number | null, why: PhoneRefusal, queryId: string | null, kinds: readonly string[] = []): PhoneAnswer {
    // Journalled by its update id, a fixed reason and the kinds JUNO knows by name: never by what it held.
    const named = kinds.map((kind) => (KNOWN_UPDATE_KINDS.has(kind) ? kind : "unknown"));
    this.#note({ type: "phone_refused", why, ...(updateId === null ? {} : { update_id: updateId }), ...(named.length === 0 ? {} : { kinds: [...new Set(named)].sort() }) });
    if (updateId !== null) this.#lastUpdate = Math.max(this.#lastUpdate, updateId);
    return { answer: queryId === null ? null : { callback_query_id: queryId, text: ANSWER_WORDS.refused }, outcome: `refused:${why}` };
  }
}
