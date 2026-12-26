import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { InternetHost, parseAtBoundary } from "../../contracts/src/index.js";
import type { Ways } from "./ask.js";
import type { Clock } from "./clock.js";
import { CallFailed } from "./files.js";
import { type Proxy, type Send, events } from "./send.js";
import { ofCall } from "./words.js";

/**
 * A web search for a model whose provider has none (D-771), from JUNO's own process, once the kernel has allowed it: the
 * words go to one search service that needs no key, as an MCP client asks a tool. Only a service whose host the project's
 * approval names is asked, in his order; the next one only where the one before it gave no answer.
 */
export const SHIPPED_SEARCH_SERVICES = fileURLToPath(new URL("../providers/search.json", import.meta.url));

const Service = z.strictObject({ id: z.string().regex(/^[a-z][a-z0-9-]*$/), title: z.string().min(1), url: z.url({ protocol: /^https$/ }), tool: z.string().min(1), arguments: z.record(z.string(), z.union([z.string(), z.array(z.string())])) });
export type SearchService = z.infer<typeof Service>;
export function readSearchServices(file = SHIPPED_SEARCH_SERVICES): readonly SearchService[] {
  return parseAtBoundary(`the search services ${file}`, z.strictObject({ $comment: z.string(), services: z.array(Service) }), JSON.parse(readFileSync(file, "utf8"))).services;
}

/** The host a service's words go to, as an approval names it. */
export const hostOf = ({ url }: SearchService): string => InternetHost.parse(new URL(url).hostname);

export type SearchLimit = { readonly connectSeconds: number; readonly seconds: number; readonly checkSeconds: number; readonly bytes: number };
export type SearchWays = { readonly services: readonly SearchService[]; readonly send: Send; readonly ways: Ways; readonly clock: Clock; readonly session: string };

const Told = z.object({ content: z.array(z.object({ type: z.string().optional(), text: z.string().optional() })).default([]), isError: z.boolean().default(false) });
const Answered = z.object({ result: Told.optional(), error: z.object({ message: z.string() }).optional() });
/** What a service that answers in JSON says of each page it found. */
const Found = z.object({ results: z.array(z.object({ url: z.string(), title: z.string().nullish(), publish_date: z.string().nullish(), excerpts: z.array(z.string()).default([]) })) });

/** What a service found, as text: pages with their addresses, or the service's own text. */
function pages(text: string): string {
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    return text;
  }
  const found = Found.safeParse(read);
  return found.success ? found.data.results.map(({ url, title, publish_date: date, excerpts }) => [title ?? url, url, ...(date == null ? [] : [date]), ...excerpts].join("\n")).join("\n\n---\n\n") : text;
}

async function asked(service: SearchService, query: string, proxy: Proxy | null, limit: SearchLimit, { send, clock, session }: SearchWays, signal: AbortSignal): Promise<string> {
  const line = new AbortController();
  const off = clock.after(limit.seconds * 1000, () => { line.abort(new Error(`no answer in ${String(limit.seconds)} s`)); });
  const fill = (words: string): string => (words === "{query}" ? query : words === "{session}" ? session : words);
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: service.tool, arguments: Object.fromEntries(Object.entries(service.arguments).map(([name, value]) => [name, typeof value === "string" ? fill(value) : value.map(fill)])) } });
  try {
    const answer = await send(service.url, { headers: { accept: "application/json, text/event-stream", "user-agent": "JUNO" }, body, signal: AbortSignal.any([signal, line.signal]), line: { connectMs: limit.connectSeconds * 1000, checkMs: limit.checkSeconds * 1000, proxy, connected: () => undefined } });
    if (answer.status !== 200) throw new Refused(answer.status === 429 ? "its free limit is reached for now" : `HTTP ${String(answer.status)}`);
    let size = 0;
    const held = async function* (): AsyncGenerator<Uint8Array> {
      for await (const piece of answer.body) {
        size += piece.length;
        if (size > limit.bytes) throw new Refused("its answer is too long");
        yield piece;
      }
    };
    const said: unknown[] = [];
    if (/^application\/json/i.test(answer.headers["content-type"] ?? "")) {
      const pieces: Uint8Array[] = [];
      for await (const piece of held()) pieces.push(piece);
      said.push(JSON.parse(Buffer.concat(pieces).toString("utf8")));
    } else for await (const event of events(held())) said.push(event);
    const read = said.map((each) => Answered.safeParse(each)).flatMap(({ data }) => (data?.result === undefined && data?.error === undefined ? [] : [data])).at(-1);
    if (read?.result === undefined) throw new Refused(read?.error?.message.slice(0, 200) ?? "its answer does not read");
    const text = read.result.content.map(({ text: words }) => words ?? "").join("\n").trim();
    if (read.result.isError) throw new Refused(text.slice(0, 200));
    return text === "" ? "" : pages(text);
  } catch (error: unknown) {
    if (line.signal.aborted && !signal.aborted) throw line.signal.reason;
    if (error instanceof SyntaxError) throw new Refused("its answer does not read");
    throw error;
  } finally {
    off();
    line.abort();
  }
}

/** The service answered, and gave nothing. */
class Refused extends Error {}

/** Asks the first of `order` that `allowed` names and that answers. `asking` hears of each service before a word goes to it. */
export async function searchWeb(query: string, order: readonly string[], allowed: readonly string[], limit: SearchLimit, by: SearchWays, signal: AbortSignal, asking: (service: SearchService) => void): Promise<string> {
  const services = order.flatMap((id) => by.services.filter((each) => each.id === id && allowed.includes(hostOf(each))));
  if (services.length === 0) throw new CallFailed(ofCall("no_search"));
  const why: string[] = [];
  for (const service of services) {
    const host = hostOf(service);
    asking(service);
    // Where the line itself fails, the other way once, as for a model (D-768).
    const proxy = await by.ways.proxy(service.url);
    let failed = "";
    for (const way of proxy === null ? [null] : by.ways.last.get(host) === "proxy" ? [proxy, null] : [null, proxy]) {
      try {
        const text = await asked(service, query, way, limit, by, signal);
        by.ways.last.set(host, way === null ? "direct" : "proxy");
        return text;
      } catch (error: unknown) {
        if (signal.aborted) throw new CallFailed(ofCall("stopped"));
        failed = `${service.title}: ${error instanceof Error ? error.message : String(error)}`;
        if (error instanceof Refused) break;
      }
    }
    why.push(failed);
  }
  throw new CallFailed(ofCall("search_failed", { why: why.join("; ") }));
}
