import { headerValue } from "./headers.js";
import { type Answer, ServerProblem, type Transport } from "./protocol.js";
import { answeredError } from "./stdio.js";

/** The call a remote server is reached by: node's `fetch`, unless a test gives its own. */
export type RemoteCall = (url: string, init: { readonly method: "POST"; readonly headers: Readonly<Record<string, string>>; readonly body: string; readonly redirect: "manual"; readonly signal: AbortSignal }) => Promise<Response>;

/**
 * A remote tool server over Streamable HTTP (MCP 2026-07-28): each message its own POST to the one https address the
 * operator was shown, answered with JSON or with a stream of events. No redirect is followed, so a key never goes to an
 * address it was not given for.
 */
export class HttpTransport implements Transport {
  readonly silenceMeansOlder = false;
  readonly #url: string;
  readonly #keys: () => Readonly<Record<string, string>>;
  readonly #call: RemoteCall;
  readonly #limits: () => { readonly callMs: number; readonly startMs: number; readonly bytes: number };
  readonly #stop = new AbortController();
  #next = 1;
  #session: string | null = null;

  constructor(url: string, options: { readonly keys: () => Readonly<Record<string, string>>; readonly call: RemoteCall; readonly limits: () => { readonly callMs: number; readonly startMs: number; readonly bytes: number } }) {
    if (!url.startsWith("https://")) throw new ServerProblem("its address is not an https address");
    this.#url = url;
    this.#keys = options.keys;
    this.#call = options.call;
    this.#limits = options.limits;
  }

  async request(method: string, params: Readonly<Record<string, unknown>>, options: { readonly version: string; readonly era: "current" | "older"; readonly headers?: Readonly<Record<string, string>> }): Promise<Answer> {
    const id = this.#next;
    this.#next += 1;
    const starting = method === "server/discover" || method === "initialize";
    const response = await this.#post({ jsonrpc: "2.0", id, method, params }, starting, {
      ...(method === "initialize" ? {} : { "MCP-Protocol-Version": options.version }),
      ...(options.era === "current" ? { "Mcp-Method": method, ...(typeof params["name"] === "string" ? { "Mcp-Name": headerValue(params["name"]) } : {}), ...options.headers } : {}),
    });
    if (method === "initialize") this.#session = response.headers.get("mcp-session-id");
    const { status } = response;
    if (status === 401 || status === 403) throw new ServerProblem(`its address refused JUNO's request (HTTP ${String(status)}): a key it needs is missing or wrong`);
    if (status >= 300 && status < 400) throw new ServerProblem(`its address sends JUNO to another one (HTTP ${String(status)}), and JUNO does not follow`);
    const answer = await this.#answer(response, id, starting);
    if (answer !== null) return answer;
    // The specification's sign of an older server: a refused first request with no answer of the protocol in it.
    if (method === "server/discover" && status >= 400 && status < 500) return { error: { code: 0, message: `HTTP ${String(status)}` } };
    throw new ServerProblem(status >= 200 && status < 300 ? "its address ended its answer without a result" : `its address answered HTTP ${String(status)}`);
  }

  async notify(method: string, version: string): Promise<void> {
    const response = await this.#post({ jsonrpc: "2.0", method }, true, { "MCP-Protocol-Version": version });
    await response.body?.cancel();
  }

  close(): void {
    this.#stop.abort();
  }

  async #post(message: unknown, starting: boolean, headers: Readonly<Record<string, string>>): Promise<Response> {
    const { startMs, callMs } = this.#limits();
    try {
      return await this.#call(this.#url, {
        method: "POST",
        headers: { ...headers, ...(this.#session === null ? {} : { "Mcp-Session-Id": this.#session }), ...this.#keys(), "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify(message),
        redirect: "manual",
        signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(starting ? startMs : callMs)]),
      });
    } catch (error: unknown) {
      throw this.#unreached(error, starting);
    }
  }

  /** Why a call did not get through: the system's own code, never a header or an address with a key in it. */
  #unreached(error: unknown, starting: boolean): ServerProblem {
    if (error instanceof ServerProblem) return error;
    if (this.#stop.signal.aborted) return new ServerProblem("JUNO closed it");
    if ((error as { name?: unknown }).name === "TimeoutError") return new ServerProblem(`it did not answer in time (the parameter extensions.${starting ? "server_start_seconds" : "server_call_seconds"})`);
    const code = (error as { cause?: { code?: unknown } }).cause?.code;
    return new ServerProblem(`its address could not be reached${typeof code === "string" ? ` (${code})` : ""}`);
  }

  /** The answer to `id` in a response's body, or null when it holds none. */
  async #answer(response: Response, id: number, starting: boolean): Promise<Answer | null> {
    const stream = (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/event-stream");
    const reader = response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined;
    if (reader === undefined) return null;
    const decoder = new TextDecoder();
    const limit = this.#limits().bytes;
    let text = "";
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        size += value?.byteLength ?? 0;
        if (size > limit) throw new ServerProblem(`it sent more than ${String(limit)} bytes in one answer (the parameter extensions.server_max_answer_bytes)`);
        text += done ? decoder.decode() : decoder.decode(value, { stream: true });
        if (stream) {
          const events = text.split(/\r\n\r\n|\n\n|\r\r/);
          text = done ? "" : (events.pop() ?? "");
          for (const event of events) {
            const data = event.split(/\r\n|\n|\r/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
            const answer = answerOf(data, id);
            if (answer !== null) return answer;
          }
        }
        if (done) return stream ? null : answerOf(text, id);
      }
    } catch (error: unknown) {
      throw this.#unreached(error, starting);
    } finally {
      reader.cancel().catch(() => undefined);
    }
  }
}

/** The answer to `id` in one message's text; a notification, another id and text that is no message are none. */
function answerOf(text: string, id: number): Answer | null {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof message !== "object" || message === null || "method" in message) return null;
  const { id: answered, result, error } = message as { id?: unknown; result?: unknown; error?: unknown };
  if (error !== undefined && (answered === id || answered === null || answered === undefined)) return answeredError(error);
  return answered === id && result !== undefined ? { result } : null;
}
