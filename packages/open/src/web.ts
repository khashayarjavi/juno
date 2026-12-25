import { request } from "node:https";
import { type BlockList, connect, isIP } from "node:net";
import { connect as secured } from "node:tls";
import { OWN_NETWORKS } from "../../engine/src/index.js";
import { CallFailed } from "./files.js";
import { ofCall } from "./words.js";

/**
 * Reading a page of the internet from JUNO's own process (Phase 3A Increment 3A.9), once the kernel has allowed its
 * address. Over TLS alone, never an address of this machine or its own network whatever name leads there, and never on
 * to another address than the one that was judged: where a page leads on, the model is told, and asks for that one.
 */
export type Page = { readonly status: number; readonly type: string; readonly bytes: Buffer; /** The address it leads on to. */ readonly moved: string | null };
export type FetchPage = (url: string, limits: { readonly bytes: number; readonly seconds: number; readonly signal: AbortSignal }) => Promise<Page>;

/** `own`: the networks nothing is read from; `ca`: tests only, who signed the server. */
export const pageFetcher = (own: BlockList = OWN_NETWORKS, ca?: string): FetchPage => async (given, { bytes, seconds, signal }) => {
  const url = URL.parse(given);
  if (url?.protocol !== "https:") throw new CallFailed(ofCall("failed", { why: "the address must start with https://" }));
  const page = await once(url, own, bytes, AbortSignal.any([signal, AbortSignal.timeout(seconds * 1000)]), ca);
  return page.moved === null ? page : { ...page, moved: URL.parse(page.moved, url.href)?.href ?? null };
};

const once = (url: URL, own: BlockList, most: number, signal: AbortSignal, ca?: string): Promise<Page> =>
  new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const refused = (error: NodeJS.ErrnoException): Error => (error.code === "ERR_IP_BLOCKED" || (error instanceof AggregateError && error.errors.some((each: NodeJS.ErrnoException) => each.code === "ERR_IP_BLOCKED")) ? new CallFailed(ofCall("failed", { why: "that name leads to an address of this computer or its own network, which JUNO does not read for an AI" })) : error);
    // Only a plain socket reads `blockList`, once the name was looked up, for each address it tries: TLS goes over that one.
    const line = connect({ host, port: Number(url.port === "" ? 443 : url.port), blockList: own });
    line.on("error", (error) => reject(refused(error)));
    const options = { method: "GET", signal, headers: { accept: "text/html, text/plain, application/json;q=0.9, */*;q=0.1", "accept-encoding": "identity", "user-agent": "JUNO" }, createConnection: () => secured({ socket: line, host, ...(isIP(host) === 0 ? { servername: host } : {}), ...(ca === undefined ? {} : { ca }) }) };
    const call = request(url, options, (answer) => {
      const status = answer.statusCode ?? 0;
      const to = status >= 300 && status < 400 ? (answer.headers.location ?? null) : null;
      const pieces: Buffer[] = [];
      let length = 0;
      const done = (): void => resolve({ status, type: answer.headers["content-type"] ?? "", bytes: Buffer.concat(pieces).subarray(0, most), moved: to });
      answer.on("data", (piece: Buffer) => {
        pieces.push(piece);
        length += piece.length;
        if (length < most) return;
        done();
        answer.destroy();
      });
      answer.on("end", done);
      answer.on("error", reject);
    });
    call.on("error", (error) => {
      line.destroy();
      reject(refused(error));
    });
    call.end();
  });

const BREAKS = new Set(["p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "header", "footer", "ul", "ol", "table", "pre", "blockquote", "hr", "main", "nav", "dd", "dt"]);
const DROPPED = new Set(["script", "style", "noscript", "template", "svg", "head"]);
const NAMED: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "...", mdash: "-", ndash: "-", copy: "(c)" };

/** What a page says, without its code. It goes through the page once, whatever it holds. */
export function pageText(html: string): string {
  const lower = html.toLowerCase();
  let out = "";
  let at = 0;
  const title = /<title[^>]{0,200}>([^<]{1,500})/i.exec(html.slice(0, 100_000))?.[1];
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) {
      out += html.slice(at);
      break;
    }
    out += html.slice(at, open);
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const close = html.indexOf(">", open);
    if (close < 0) break;
    const name = /^<\/?([a-z][a-z0-9]*)/.exec(lower.slice(open, open + 20))?.[1] ?? "";
    at = close + 1;
    if (DROPPED.has(name) && html[open + 1] !== "/") {
      const end = lower.indexOf(`</${name}`, at);
      const after = end < 0 ? -1 : html.indexOf(">", end);
      at = after < 0 ? html.length : after + 1;
    } else if (BREAKS.has(name)) out += name === "li" && html[open + 1] !== "/" ? "\n- " : /^h[1-6]$/.test(name) && html[open + 1] !== "/" ? `\n${"#".repeat(Number(name[1]))} ` : "\n";
  }
  const words = out.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, ten: string | undefined, sixteen: string | undefined, name: string | undefined) => {
    if (name !== undefined) return NAMED[name.toLowerCase()] ?? whole;
    const code = ten === undefined ? Number.parseInt(sixteen ?? "", 16) : Number(ten);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;
  });
  const lines = words.split("\n").map((line) => line.replace(/[ \t\r\f\v]+/g, " ").trim());
  return `${title === undefined ? "" : `${title.trim()}\n\n`}${lines.filter((line, index) => line !== "" || (index > 0 && lines[index - 1] !== "")).join("\n").trim()}`;
}
