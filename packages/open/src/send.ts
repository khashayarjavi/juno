import { type IncomingHttpHeaders, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

/**
 * How engine `open` reaches a provider (Phase 3A Increment 3A.9): one POST from JUNO's own process, its answer read as it
 * comes. A redirect is an answer like any other and is never followed: a key goes to the address it was given for alone.
 */
export type Sent = { readonly status: number; readonly headers: Readonly<Record<string, string | undefined>>; readonly body: AsyncIterable<Uint8Array> };
export type Send = (url: string, init: { readonly headers: Readonly<Record<string, string>>; readonly body: string; readonly signal: AbortSignal }) => Promise<Sent>;

const plain = (headers: IncomingHttpHeaders): Record<string, string | undefined> => Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(", ") : value]));

/** The machine's own way; no time limit of its own, since a model on a slow computer may think for minutes (`stall_seconds` says how long). */
export const machineSend: Send = (url, { headers, body, signal }) =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const call = (target.protocol === "https:" ? httpsRequest : httpRequest)(target, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream", ...headers, "content-length": String(Buffer.byteLength(body)) }, signal }, (answer) => {
      resolve({ status: answer.statusCode ?? 0, headers: plain(answer.headers), body: answer });
    });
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
