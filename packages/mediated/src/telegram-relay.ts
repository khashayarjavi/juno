/**
 * The Telegram relay (Slice 2 Increment 5; D-286, D-302, D-434, D-435): the one component that talks to the Bot API,
 * and the only file in JUNO that may name its host (D-073's network guard, extended).
 *
 * It decides nothing (D-277, D-287): it sends the messages the service's phone desk gives it, as they are, and hands
 * every update Telegram sends back to the desk, unread; it answers a button press with the desk's own words.
 *
 * - **Long polling only** (`getUpdates`; D-286): it never calls `setWebhook` and listens on no socket.
 * - **Three methods only** (D-434): `getUpdates`, `sendMessage` (plain text, no formatting, link previews off) and
 *   `answerCallbackQuery`.
 * - **The rate** (the FAQ): at most one message a second to the chat. A 429 answer or a network failure is a failure to
 *   deliver: the same message is retried, waiting at least Telegram's `retry_after`, at most 3 times within an hour of
 *   its first try, never faster than one a second; then it is dropped here, and its item waits in the decision queue,
 *   visible at the console (D-302). It counted as one interruption when the queue first sent it.
 * - **The token** is used only in the request's path and never appears in anything the relay reports or journals.
 * - **Where it goes:** the Bot API's origin, HTTPS (`https://api.telegram.org`), or a loopback address over HTTP (a
 *   local Bot API server, or the fake one the tests run): set by configuration, never by a path only tests take.
 */

export const TELEGRAM_API = "https://api.telegram.org";
/** D-302: the retries of one message, and the window they fall in. */
export const RELAY_RETRIES = 3;
export const RELAY_RETRY_WINDOW_MS = 60 * 60 * 1000;
/** The FAQ: "In a single chat, avoid sending more than one message per second." */
export const RELAY_MESSAGE_GAP_MS = 1000;
/**
 * The reference (Bot API 10.5, read 2026-12-10): incoming updates are kept until the bot receives them, but "they will
 * not be kept longer than 24 hours"; after no updates for at least a week, "the identifier of the next update will be
 * chosen randomly instead of sequentially". Once no update
 * has come for this long, every update the relay ever confirmed is gone, so a fresh offset (0: the oldest unconfirmed)
 * can bring back nothing old, and a renumbered update is fetched instead of confirmed unseen (D-441, Increment 9).
 */
export const TELEGRAM_UPDATE_KEEP_MS = 24 * 60 * 60 * 1000;

export class RelayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RelayError";
  }
}

/** A message as the phone desk gives it: plain text, and rows of buttons (a label and a token each). */
export type RelayMessage = { readonly text: string; readonly buttons: readonly (readonly { readonly text: string; readonly data: string }[])[] };

/** The desk's answer to one update: the callback to answer and with what words, or nothing to answer. */
export type RelayAnswer = { readonly callback_query_id: string; readonly text: string } | null;

export type RelayOptions = {
  /** The Bot API's origin: `https://api.telegram.org`, or `http://` to a loopback address only. */
  readonly api: string;
  /** The bot's token: read from the relay's own file, never logged. */
  readonly token: string;
  /** The one chat it sends to. */
  readonly chatId: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** `getUpdates`'s long-polling timeout, in seconds. */
  readonly pollSeconds?: number;
  /** A request's own time limit, in milliseconds. */
  readonly requestMs?: number;
};

type Pending = { readonly message: RelayMessage; readonly first: number; tries: number };

/** Whether an origin is one the relay may reach: the Bot API over HTTPS, or a loopback address over HTTP. */
export function relayOrigin(api: string): string {
  let url: URL;
  try {
    url = new URL(api);
  } catch {
    throw new RelayError("the relay's API origin is not a URL");
  }
  if (url.username !== "" || url.password !== "" || url.pathname !== "/" || url.search !== "" || url.hash !== "") throw new RelayError("the relay's API origin must be an origin only (no path, user, query or fragment)");
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "localhost";
  // D-437 (review round 1 of PR #81, F2): over HTTPS, the Bot API's own origin and no other host, so the token in the
  // request's path can reach no one else; over HTTP, a loopback address only (a local Bot API server, or the fake one).
  if ((url.protocol === "https:" && url.origin === TELEGRAM_API) || (url.protocol === "http:" && loopback)) return url.origin;
  throw new RelayError("the relay's API origin must be the Bot API's own (HTTPS), or a loopback address over HTTP, and nothing else (D-286, D-437)");
}

export class TelegramRelay {
  readonly #origin: string;
  readonly #options: RelayOptions;
  readonly #outbox: Pending[] = [];
  #lastSent = Number.NEGATIVE_INFINITY;
  #offset = 0;
  /** When the relay last received an update (or started): the age D-441's fresh offset is measured from. */
  #lastUpdateAt: number;
  /** What it could not deliver, by count only (never a message's words). */
  #dropped = 0;

  constructor(options: RelayOptions) {
    this.#origin = relayOrigin(options.api);
    if (!/^[0-9]{1,20}:[A-Za-z0-9_-]{20,200}$/.test(options.token)) throw new RelayError("the relay's token is not shaped as a bot token");
    if (!Number.isSafeInteger(options.chatId)) throw new RelayError("the relay's chat id is not an integer");
    this.#options = options;
    this.#lastUpdateAt = options.now();
  }

  get dropped(): number {
    return this.#dropped;
  }

  get waiting(): number {
    return this.#outbox.length;
  }

  /** Takes one message to send; it is sent by `flush`, in order. */
  deliver(message: RelayMessage): void {
    this.#outbox.push({ message, first: this.#options.now(), tries: 0 });
  }

  /**
   * Sends what waits, in order, one a second (the FAQ). A failure to deliver keeps the message for its next try, at most
   * 3 tries within an hour of its first (D-302); past either, it is dropped here and its item waits in the queue.
   */
  async flush(): Promise<void> {
    while (this.#outbox.length > 0) {
      const next = this.#outbox[0];
      if (next === undefined) return;
      const gap = this.#lastSent + RELAY_MESSAGE_GAP_MS - this.#options.now();
      if (gap > 0) await this.#options.sleep(gap);
      this.#lastSent = this.#options.now();
      const sent = await this.#call("sendMessage", {
        chat_id: this.#options.chatId,
        text: next.message.text,
        link_preview_options: { is_disabled: true },
        ...(next.message.buttons.length === 0 ? {} : { reply_markup: { inline_keyboard: next.message.buttons.map((row) => row.map((button) => ({ text: button.text, callback_data: button.data }))) } }),
      });
      if (sent.ok) {
        this.#outbox.shift();
        continue;
      }
      next.tries += 1;
      // D-302: a retry is made only if it is one of the 3 and falls within the hour of the first try, when it is made.
      const wait = Math.max(RELAY_MESSAGE_GAP_MS, (sent.retryAfter ?? 1) * 1000);
      if (next.tries > RELAY_RETRIES || this.#options.now() + wait - next.first >= RELAY_RETRY_WINDOW_MS) {
        this.#outbox.shift();
        this.#dropped += 1;
        continue;
      }
      await this.#options.sleep(wait);
    }
  }

  /**
   * One long poll: the updates Telegram holds, each handed to `handle` unread, a button press answered with its words.
   * Each update is confirmed by the next call's offset, whatever `handle` made of it (D-434).
   */
  async poll(handle: (update: unknown) => RelayAnswer | Promise<RelayAnswer>): Promise<number> {
    // D-441: no update for longer than Telegram keeps one, so everything ever confirmed is gone: this poll starts afresh.
    // Checked before the call, so even a relay that slept through the quiet week never sends the old offset, which would
    // confirm (and so lose, unseen) an update Telegram renumbered below it.
    if (this.#options.now() - this.#lastUpdateAt >= TELEGRAM_UPDATE_KEEP_MS) this.#offset = 0;
    const got = await this.#call("getUpdates", { offset: this.#offset, timeout: this.#options.pollSeconds ?? 25, allowed_updates: ["message", "edited_message", "callback_query"] });
    // A failed poll (a bad token, a conflict, a 429, no network) waits before the next: never a hot loop (D-437).
    if (!got.ok || !Array.isArray(got.result)) {
      await this.#options.sleep(Math.max(5 * RELAY_MESSAGE_GAP_MS, (got.retryAfter ?? 0) * 1000));
      return 0;
    }
    if (got.result.length > 0) this.#lastUpdateAt = this.#options.now();
    for (const update of got.result as unknown[]) {
      const id = typeof update === "object" && update !== null ? (update as Record<string, unknown>)["update_id"] : undefined;
      if (typeof id === "number" && Number.isSafeInteger(id) && id >= this.#offset) this.#offset = id + 1;
      const answer = await handle(update);
      if (answer !== null) await this.#call("answerCallbackQuery", { callback_query_id: answer.callback_query_id, text: answer.text });
    }
    return got.result.length;
  }

  /** One Bot API request. Never throws, and never reports the token: a failure is `ok: false`, with `retry_after` when given. */
  async #call(method: "getUpdates" | "sendMessage" | "answerCallbackQuery", params: Record<string, unknown>): Promise<{ readonly ok: boolean; readonly result?: unknown; readonly retryAfter?: number }> {
    try {
      const response = await fetch(`${this.#origin}/bot${this.#options.token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        redirect: "error",
        signal: AbortSignal.timeout(this.#options.requestMs ?? ((this.#options.pollSeconds ?? 25) + 10) * 1000),
      });
      const body: unknown = await response.json().catch(() => null);
      const ok = typeof body === "object" && body !== null && (body as Record<string, unknown>)["ok"] === true;
      const parameters = typeof body === "object" && body !== null ? (body as Record<string, unknown>)["parameters"] : undefined;
      const retry = typeof parameters === "object" && parameters !== null ? (parameters as Record<string, unknown>)["retry_after"] : undefined;
      return { ok: ok && response.ok, ...(ok ? { result: (body as Record<string, unknown>)["result"] } : {}), ...(typeof retry === "number" && retry > 0 && retry <= 3600 ? { retryAfter: retry } : {}) };
    } catch {
      return { ok: false };
    }
  }
}
