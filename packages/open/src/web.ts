import { type FetchPage, PageRefused, pageFetcher as plainFetcher } from "../../engine/src/index.js";
import { CallFailed } from "./files.js";
import { ofCall } from "./words.js";

export type { FetchPage, Page } from "../../engine/src/index.js";

/** THE page fetcher (engine package), with a refusal told in the words of a call. */
export const pageFetcher = (...how: Parameters<typeof plainFetcher>): FetchPage => {
  const read = plainFetcher(...how);
  return (url, limits) => read(url, limits).catch((error: unknown) => {
    throw error instanceof PageRefused ? new CallFailed(ofCall("failed", { why: error.message })) : error;
  });
};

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
