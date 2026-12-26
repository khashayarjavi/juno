import { Agent as HttpAgent, type IncomingHttpHeaders, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";

/**
 * How engine `open` reaches a provider (Phase 3A Increment 3A.9): one POST from JUNO's own process, its answer read as it
 * comes. A redirect is an answer like any other and is never followed: a key goes to the address it was given for alone.
 */
export type Sent = { readonly status: number; readonly headers: Readonly<Record<string, string | undefined>>; readonly body: AsyncIterable<Uint8Array> };
/** The proxy a question goes through, as Node's own agents take it. */
export type Proxy = Readonly<Record<string, string>>;
export type Line = {
  /** How long it may take until the line stands. */
  readonly connectMs: number;
  /** After how long without a word the system checks that the line still stands. */
  readonly checkMs: number;
  readonly proxy: Proxy | null;
  /** The line stands. */
  readonly connected: () => void;
};
export type Send = (url: string, init: { readonly headers: Readonly<Record<string, string>>; readonly body: string; readonly signal: AbortSignal; readonly line?: Line }) => Promise<Sent>;

const plain = (headers: IncomingHttpHeaders): Record<string, string | undefined> => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(", ") : value]));

/** The line to a provider did not stand in time. */
export const UNREACHED = "ECONNECTTIMEOUT";

/**
 * The machine's own way. Every question has a connection of its own (D-768): one kept from the question before may have
 * died unseen behind a VPN. No limit here but the one for connecting: a model on a slow computer may think for minutes.
 */
export const machineSend: Send = (url, { headers, body, signal, line }) =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const secure = target.protocol === "https:";
    const options = { keepAlive: false, ...(line?.proxy == null ? {} : { proxyEnv: { ...line.proxy } }) };
    const agent = secure ? new HttpsAgent(options) : new HttpAgent(options);
    const call = (secure ? httpsRequest : httpRequest)(target, { method: "POST", agent, headers: { "content-type": "application/json", accept: "text/event-stream", ...headers, "content-length": String(Buffer.byteLength(body)) }, signal }, (answer) => {
      resolve({ status: answer.statusCode ?? 0, headers: plain(answer.headers), body: answer });
    });
    // While a proxy keeps silent, Node.js holds the line back and tells no one that the question was ended: it is said here.
    const over = (error: Error): void => {
      reject(error);
      call.destroy(error);
    };
    const stopped = (): void => over(Object.assign(new Error("the question was stopped"), { code: "ABORT_ERR" }));
    if (signal.aborted) stopped();
    else signal.addEventListener("abort", stopped, { once: true });
    call.once("close", () => { signal.removeEventListener("abort", stopped); });
    if (line !== undefined) {
      const late = setTimeout(() => over(Object.assign(new Error(`${target.host} could not be reached in ${String(line.connectMs / 1000)} s`), { code: UNREACHED })), line.connectMs);
      call.once("close", () => { clearTimeout(late); });
      call.once("socket", (socket) => {
        const stands = (): void => {
          clearTimeout(late);
          socket.setKeepAlive(true, line.checkMs);
          line.connected();
        };
        // Through a proxy the socket is given when its line stands already.
        if (socket.connecting || (socket as typeof socket & { readonly secureConnecting?: boolean }).secureConnecting === true) socket.once(secure ? "secureConnect" : "connect", stands);
        else stands();
      });
    }
    call.on("error", reject);
    call.end(body);
  });

/**
 * THE reading of server-sent events: each event's data. `[DONE]`, which providers of OpenAI's form end with, comes as null.
 * What is no event (a comment that keeps the line open, an unknown field) is passed over.
 */
export async function* events(body: AsyncIterable<Uint8Array>): AsyncGenerator<Readonly<Record<string, unknown>> | null> {
  const letters = new TextDecoder();
  let held = "";
  let data: string[] = [];
  const event = (): Readonly<Record<string, unknown>> | null | undefined => {
    const text = data.join("\n").trim();
    data = [];
    if (text === "") return undefined;
    if (text === "[DONE]") return null;
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  };
  const line = (text: string): Readonly<Record<string, unknown>> | null | undefined => {
    if (text === "") return event();
    if (text.startsWith("data:")) data.push(text.slice(text.startsWith("data: ") ? 6 : 5));
    return undefined;
  };
  for await (const piece of body) {
    held += letters.decode(piece, { stream: true });
    // A line may end with \n or \r\n; a \r at the very end may still get its \n.
    for (let at = held.indexOf("\n"); at >= 0; at = held.indexOf("\n")) {
      const read = line(held.slice(0, at).replace(/\r$/, ""));
      held = held.slice(at + 1);
      if (read !== undefined) yield read;
    }
  }
  // Some servers leave the last blank line out.
  const last = line(held.replace(/\r$/, "")) ?? event();
  if (last !== undefined) yield last;
}
