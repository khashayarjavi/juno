import { readFileSync } from "node:fs";
import type { EffectiveParameters } from "../../config/src/index.js";
import { type FetchPage, type PageReader, PageRefused, type ReaderDone, type ReaderHands, type ReaderTool, pageFetcher } from "../../engine/src/index.js";
import { DriverFailed, type Format, type Got, type PageDriver } from "./driver.js";
import { READER_BYTES, READER_CHARS, READER_MOST_PAGES, READER_PAUSE, READER_SECONDS } from "./parameters.js";
import { robotsAllow } from "./robots.js";

/**
 * JUNO's page reader (the director's order of 2026-12-26, point 5; D-798), for every model. Each address passes the
 * kernel as today's web reading does (`WebFetch`), and a file it saves passes it as a `Write`. Before the browser is
 * sent, JUNO asks the address itself, by the same rules as ever: never an address of this computer or its network, and
 * never on to another address than the one that was judged.
 */
type Words = Readonly<Record<string, string>>;
export const READER_PROMPTS = JSON.parse(readFileSync(new URL("../prompts/reader.json", import.meta.url), "utf8")) as { readonly tool: ReaderTool; readonly words: Words };
const say = (key: string, values: Readonly<Record<string, string | number>> = {}): string => (READER_PROMPTS.words[key] ?? key).replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));

export const notHere = (why: string): string => say("not_here", { why });

/** How JUNO calls itself to a site's robots rules. */
const AGENT = "juno";
const FORMATS: readonly Format[] = ["markdown", "text", "html", "links", "data", "screenshot", "pdf"];
const HTML = /^(?:text\/html|application\/xhtml\+xml)$/;
const TEXT = /^(?:text\/|application\/(?:[a-z0-9.+-]*(?:json|xml|javascript|yaml)))|^$/;

export type ReaderOptions = {
  readonly driver: PageDriver;
  readonly parameters: EffectiveParameters;
  /** Tests stand in; else JUNO's own fetcher and clock. */
  readonly fetch?: FetchPage;
  readonly pause?: (ms: number, signal: AbortSignal) => Promise<void>;
};

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

/** A screenshot or a PDF, not yet saved. */
type Made = { readonly path: string; readonly bytes: Uint8Array };

export function pageReader(options: ReaderOptions): PageReader {
  const { driver, parameters } = options;
  const plain = options.fetch ?? pageFetcher();
  const pause = options.pause ?? wait;
  const failed = (text: string): ReaderDone => ({ text, failed: true });

  async function read(input: Readonly<Record<string, unknown>>, hands: ReaderHands): Promise<ReaderDone> {
    if (driver.unavailable !== null) return failed(notHere(driver.unavailable));
    const urls = input["urls"];
    if (!Array.isArray(urls) || urls.length === 0 || !urls.every((url): url is string => typeof url === "string")) return failed(say("no_urls"));
    const most = parameters.read(READER_MOST_PAGES);
    if (urls.length > most) return failed(say("too_many", { count: urls.length, most }));
    const format = (input["format"] ?? "markdown") as Format;
    if (!FORMATS.includes(format)) return failed(say("failed", { url: "format", why: String(input["format"]) }));
    const file = format === "screenshot" || format === "pdf";
    const saveTo = typeof input["save_to"] === "string" && input["save_to"] !== "" ? input["save_to"] : null;
    if (file && (urls.length !== 1 || saveTo === null)) return failed(say("one_for_a_file"));
    const spec = typeof input["spec"] === "object" && input["spec"] !== null ? JSON.stringify(input["spec"]) : undefined;
    if (format === "data" && spec?.startsWith("{") !== true) return failed(say("spec_needed"));

    const robots = new Map<string, string>();
    const asked = new Set<string>();
    const parts: string[] = [];
    let bad = 0;
    for (const url of urls) {
      if (hands.signal.aborted) break;
      const address = URL.parse(url);
      // A file the browser made waits here: it is saved as a call of its own, once the page's call has its result.
      let made: Made | null = null;
      let done = address?.protocol !== "https:" ? failed(say("not_https", { url })) : await hands.judged("WebFetch", { url }, async () => {
        // A site is asked at a walking pace, and where several pages are read, its robots rules are followed.
        if (asked.has(address.host)) await pause(parameters.read(READER_PAUSE), hands.signal);
        asked.add(address.host);
        if (urls.length > 1 && !robotsAllow(await robotsOf(address.origin, robots, hands.signal), AGENT, `${address.pathname}${address.search}`)) return failed(say("robots", { url }));
        return one(url, format, spec, saveTo, hands, (file) => (made = file));
      });
      const kept = made as Made | null;
      if (kept !== null && !done.failed) done = await save(url, format, kept, hands);
      if (done.failed) bad += 1;
      parts.push(urls.length > 1 ? `${say("page", { url })}\n${done.text}` : done.text);
    }
    return { text: shown(parts.join("\n\n"), typeof input["offset"] === "number" ? input["offset"] : 0), failed: bad === urls.length };
  }

  /** Empty where the site has none or it cannot be had. */
  async function robotsOf(origin: string, known: Map<string, string>, signal: AbortSignal): Promise<string> {
    let text = known.get(origin);
    if (text === undefined) {
      text = await plain(new URL("/robots.txt", origin).href, limits(signal)).then((page) => (page.status === 200 ? page.bytes.toString("utf8") : ""), () => "");
      known.set(origin, text);
    }
    return text;
  }

  const limits = (signal: AbortSignal): { bytes: number; seconds: number; signal: AbortSignal } => ({ bytes: parameters.read(READER_BYTES), seconds: parameters.read(READER_SECONDS), signal });

  async function one(url: string, format: Format, spec: string | undefined, saveTo: string | null, hands: ReaderHands, keep: (file: Made) => void): Promise<ReaderDone> {
    try {
      const page = await plain(url, limits(hands.signal));
      if (page.moved !== null) return failed(say("moved", { url, to: page.moved }));
      if (page.status >= 400) return failed(say("status", { url, status: page.status }));
      const type = page.type.split(";")[0]?.trim().toLowerCase() ?? "";
      // What is no web page needs no browser: its words are told as they are.
      if (!HTML.test(type) && (format === "markdown" || format === "text" || format === "html")) {
        if (!TEXT.test(type)) return failed(say("failed", { url, why: type }));
        return { text: page.bytes.toString("utf8"), failed: false };
      }
      const got: Got = await driver.read({ url, format, ...(spec === undefined ? {} : { spec }), ...limits(hands.signal) });
      // A script, or a second answer of the server, led the browser elsewhere: what it found there was never judged.
      if (URL.parse(got.url)?.href.replace(/#.*$/, "") !== URL.parse(url)?.href.replace(/#.*$/, "")) return failed(say("moved", { url, to: got.url }));
      if (got.status >= 400) return failed(say("status", { url, status: got.status }));
      if (saveTo === null || got.file === undefined) return { text: got.text === "" ? say("nothing") : got.text, failed: false };
      keep({ path: hands.path(saveTo), bytes: got.file });
      return { text: say("made", { url }), failed: false };
    } catch (error: unknown) {
      if (!(error instanceof DriverFailed || error instanceof PageRefused || error instanceof Error)) throw error;
      return failed(say("failed", { url, why: error.message }));
    }
  }

  async function save(url: string, format: Format, { path, bytes }: Made, hands: ReaderHands): Promise<ReaderDone> {
    try {
      return await hands.judged("Write", { file_path: path, content: say(format === "pdf" ? "pdf_of" : "screenshot_of", { url }) }, () => {
        hands.write(path, bytes);
        return Promise.resolve({ text: say("saved", { what: format === "pdf" ? "PDF" : "screenshot", url, path, bytes: bytes.length }), failed: false });
      });
    } catch (error: unknown) {
      return failed(say("failed", { url, why: error instanceof Error ? error.message : String(error) }));
    }
  }

  function shown(text: string, from: number): string {
    const to = Math.min(text.length, from + parameters.read(READER_CHARS));
    return `${text.slice(from, to)}${to < text.length ? `\n${say("more", { from, to, all: text.length })}` : ""}`;
  }

  return { unavailable: driver.unavailable, tool: READER_PROMPTS.tool, read };
}
