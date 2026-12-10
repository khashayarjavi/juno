import { randomBytes } from "node:crypto";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";

/**
 * The fake Telegram server (plan §4; D-434): a local HTTP server speaking the Bot API's JSON as Increment 5 read it from
 * the reference. It answers only requests made with this run's throwaway token, records every request, and can be told
 * to answer 429 (with `retry_after`) or to drop the connection. No real Telegram call is ever made by a test.
 */

export type FakeRequest = { readonly method: string; readonly params: Record<string, unknown>; readonly at: number };

/** A throwaway token, generated per run, shaped as a bot token; never written to disk. */
export function throwawayToken(): string {
  return `${String(100000 + Math.floor(Math.random() * 899999))}:${randomBytes(27).toString("base64url")}`;
}

/** The reference: a week with no updates, after which the next update's number is chosen at random. */
export const FAKE_RENUMBER_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** The reference: updates "will not be kept longer than 24 hours". */
export const FAKE_KEEP_MS = 24 * 60 * 60 * 1000;

export class FakeTelegram {
  readonly token = throwawayToken();
  readonly requests: FakeRequest[] = [];
  readonly #updates: Record<string, unknown>[] = [];
  #nextUpdate: number;
  #lastPushAt: number | null = null;
  readonly #pushedAt = new Map<number, number>();
  #nextMessage = 1;
  /** Failures to give `sendMessage`, in order: a 429 with that `retry_after`, or "drop" to cut the connection. */
  readonly sendFailures: (number | "drop")[] = [];
  #server: Server | null = null;
  #clock: () => number;

  /**
   * `firstUpdateId`: where numbering starts. The reference: after no updates for at least a week, "the identifier of the
   * next update will be chosen randomly instead of sequentially"; this server does so, choosing below 1000 (D-441).
   */
  constructor(clock: () => number = () => Date.now(), firstUpdateId = 1) {
    this.#clock = clock;
    this.#nextUpdate = firstUpdateId;
  }

  async start(): Promise<string> {
    const server = createServer((request, response) => {
      void this.#handle(request, response);
    });
    this.#server = server;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("the fake server has no port");
    return `http://127.0.0.1:${String(address.port)}`;
  }

  async stop(): Promise<void> {
    const server = this.#server;
    if (server === null) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** An update as Telegram would deliver it (the next `update_id`). */
  push(update: Record<string, unknown>): number {
    const at = this.#clock();
    if (this.#lastPushAt !== null && at - this.#lastPushAt >= FAKE_RENUMBER_AFTER_MS) this.#nextUpdate = 1 + Math.floor(Math.random() * 999);
    this.#lastPushAt = at;
    const id = this.#nextUpdate++;
    this.#updates.push({ update_id: id, ...update });
    this.#pushedAt.set(id, at);
    return id;
  }

  /** A press of a button the relay sent, as the configured user in the configured chat would make it. */
  pressButton(data: string, chatId: number, userId: number, override: Record<string, unknown> = {}): number {
    return this.push({ callback_query: { id: `cq-${randomBytes(4).toString("hex")}`, from: { id: userId, is_bot: false, first_name: "op" }, message: { message_id: 1, date: 0, chat: { id: chatId, type: "private" } }, chat_instance: "1", data, ...override } });
  }

  sent(): FakeRequest[] {
    return this.requests.filter((request) => request.method === "sendMessage");
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const match = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(request.url ?? "");
    const reply = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (match === null || match[1] !== this.token) {
      reply(401, { ok: false, error_code: 401, description: "Unauthorized" });
      return;
    }
    const method = match[2] ?? "";
    let params: Record<string, unknown>;
    try {
      params = chunks.length === 0 ? {} : (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
    } catch {
      reply(400, { ok: false, error_code: 400, description: "Bad Request: can't parse JSON" });
      return;
    }
    this.requests.push({ method, params, at: this.#clock() });
    switch (method) {
      case "getUpdates": {
        const offset = typeof params["offset"] === "number" ? params["offset"] : 0;
        // "An update is considered confirmed as soon as getUpdates is called with an offset higher than its update_id."
        while (this.#updates.length > 0 && (this.#updates[0]?.["update_id"] as number) < offset) this.#updates.shift();
        // "They will not be kept longer than 24 hours."
        const now = this.#clock();
        for (let index = this.#updates.length - 1; index >= 0; index -= 1) if (now - (this.#pushedAt.get(this.#updates[index]?.["update_id"] as number) ?? now) > FAKE_KEEP_MS) this.#updates.splice(index, 1);
        reply(200, { ok: true, result: [...this.#updates] });
        return;
      }
      case "sendMessage": {
        const failure = this.sendFailures.shift();
        if (failure === "drop") {
          request.socket.destroy();
          return;
        }
        if (typeof failure === "number") {
          reply(429, { ok: false, error_code: 429, description: `Too Many Requests: retry after ${String(failure)}`, parameters: { retry_after: failure } });
          return;
        }
        reply(200, { ok: true, result: { message_id: this.#nextMessage++, date: 0, chat: { id: params["chat_id"], type: "private" }, text: params["text"] } });
        return;
      }
      case "answerCallbackQuery":
        reply(200, { ok: true, result: true });
        return;
      default:
        reply(404, { ok: false, error_code: 404, description: "Not Found: method not found" });
    }
  }
}
