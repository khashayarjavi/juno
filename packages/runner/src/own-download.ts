import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { getCACertificates } from "node:tls";
import { type EffectiveParameters, defineParameter } from "../../config/src/index.js";
import type { ProgramResult } from "../../mediated/src/index.js";
import { platform, roomText } from "../../platform/src/index.js";

/**
 * How JUNO fetches a file over a bad network (DECISIONS.md D-755): THE one way (D-413) for its updates and for Claude's
 * programs. What has come stays on the disk, a broken fetch goes on from there after a pause that grows, and what came is
 * used only when it is exactly what JUNO's own list names. It goes through the proxy this system is set to.
 */

export const DOWNLOAD_STALL_SECONDS = defineParameter({
  id: "download.stall_seconds",
  type: "integer",
  range: { min: 5, max: 600 },
  default: 30,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How long a download may bring nothing before JUNO takes the connection for dead, opens a new one and goes on from what has come.",
});
export const DOWNLOAD_PAUSE_SECONDS = defineParameter({
  id: "download.pause_seconds",
  type: "integer",
  range: { min: 1, max: 3_600 },
  default: 60,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "The longest pause before JUNO tries a broken download again. The first is 2 seconds, and each one after it twice as long.",
});
export const DOWNLOAD_TRIES = defineParameter({
  id: "download.tries",
  type: "integer",
  range: { min: 1, max: 1_000 },
  default: 10,
  unit: "count",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How many tries in a row that bring nothing at all end a download for now. What has come stays, and the next one goes on from there.",
});
/** Setup is done but for them, and what is left comes by itself later: he does not sit before it for minutes without a network. */
export const DOWNLOAD_CLAUDE_TRIES = defineParameter({
  id: "download.claude_tries",
  type: "integer",
  range: { min: 1, max: 1_000 },
  default: 3,
  unit: "count",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "The same as download.tries, for Claude's programs while JUNO Setup is open. After that JUNO goes on fetching them by itself.",
});
/** In the background nobody waits for it: four hours of an absent network, at the longest pause. */
export const DOWNLOAD_BACKGROUND_TRIES = defineParameter({
  id: "download.background_tries",
  type: "integer",
  range: { min: 1, max: 100_000 },
  default: 240,
  unit: "count",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "The same as download.tries, for what JUNO fetches by itself in the background: a newer JUNO, and Claude's programs when they did not come at once.",
});
export const DOWNLOAD_PARAMETERS = Object.freeze([DOWNLOAD_STALL_SECONDS, DOWNLOAD_PAUSE_SECONDS, DOWNLOAD_TRIES, DOWNLOAD_CLAUDE_TRIES, DOWNLOAD_BACKGROUND_TRIES]);

/** An answer: what of the file it brings begins at byte `from`; `total`: how long the whole file is, when it says so. */
export type NetAnswer = { readonly status: number; readonly from: number; readonly total: number | null; readonly body: Readable };
/** The network, as a download uses it. */
export type Net = {
  /** Asks for `url` from byte `from` on. `told` ends the asking. */
  open(url: string, from: number, told?: AbortSignal): Promise<NetAnswer>;
  pause(milliseconds: number, told?: AbortSignal): Promise<void>;
};
export type Patience = { readonly stallMs: number; readonly longestPauseMs: number; readonly tries: number };
/** What waits for a download: the person, for JUNO itself or, with JUNO set up, for Claude's programs; or nobody. */
export type Waiting = "person" | "claude" | "nobody";
export const patienceOf = (parameters: EffectiveParameters, waiting: Waiting): Patience => ({ stallMs: parameters.read(DOWNLOAD_STALL_SECONDS) * 1_000, longestPauseMs: parameters.read(DOWNLOAD_PAUSE_SECONDS) * 1_000, tries: waiting === "nobody" ? parameters.read(DOWNLOAD_BACKGROUND_TRIES) : waiting === "claude" ? parameters.read(DOWNLOAD_CLAUDE_TRIES) : parameters.read(DOWNLOAD_TRIES) });

/** It did not come now; what has come is kept. */
export class NotFetched extends Error {
  override readonly name = "NotFetched";
}

/** This program was told to end: what has come is kept, and another part of JUNO goes on. */
export class ToldToEnd extends NotFetched {
  constructor() {
    super("another part of JUNO goes on with it");
  }
}

export type Wanted = {
  /** What it is, as the person reads it. */
  readonly what: string;
  readonly url: string;
  /** Where it lies once it is whole and right. */
  readonly to: string;
  /** Its sum, as Node names it: `sha512`, and the digest in base64. */
  readonly sum: { readonly algorithm: string; readonly base64: string };
};

const FIRST_PAUSE_MS = 2_000;
const REDIRECTS = 5;
/** How often a long download says how far it is. */
const SAYS_EVERY_MS = 10_000;

const reason = (error: unknown): string => {
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "the address was not found: is this computer online?";
  return typeof message === "string" && message !== "" ? message : typeof code === "string" ? code : String(error);
};

async function sumOf(path: string, algorithm: string): Promise<string> {
  const hash = createHash(algorithm);
  await pipeline(createReadStream(path), hash);
  return hash.digest("base64");
}

/** How much may wait for the disk before the network is held back. */
const WAITING_BYTES = 1024 * 1024;

/** Writes `body` to `path` as it comes. When it breaks, all that had come is on the disk before this fails. */
async function written(body: Readable, path: string, on: boolean): Promise<void> {
  const file = createWriteStream(path, { mode: 0o600, flags: on ? "a" : "w", highWaterMark: WAITING_BYTES });
  file.on("drain", () => body.resume());
  body.on("data", (chunk: Buffer) => {
    if (!file.write(chunk)) body.pause();
  });
  const broken = await new Promise<Error | null>((resolve) => {
    file.on("error", resolve);
    body.on("error", resolve);
    body.on("end", () => resolve(null));
    body.on("close", () => resolve(new Error("the connection ended early")));
  });
  body.destroy();
  if (file.errored === null) await new Promise<void>((resolve) => file.end(resolve));
  if (broken !== null) throw broken;
}

/** Fetches `wanted`, going on from what an earlier try left beside it. Nothing is asked of the network for what is there. */
export async function download(wanted: Wanted, { net, say, patience, told }: { readonly net: Net; readonly say: (line: string) => void; readonly patience: Patience; readonly told?: AbortSignal }): Promise<void> {
  const { what, url, to, sum } = wanted;
  if (existsSync(to)) return;
  const part = `${to}.part`;
  const size = (): number => statSync(part, { throwIfNoEntry: false })?.size ?? 0;
  let [failed, spoiled, total] = [0, false, null as number | null];
  let last = Date.now();
  const far = (): string => (total === null ? roomText(size()) : `${roomText(size())} of ${roomText(total)}`);
  for (;;) {
    told?.throwIfAborted();
    const before = size();
    let why: string;
    try {
      const answer = await net.open(url, before, told);
      if (answer.status === 416 || (answer.status >= 200 && answer.status < 300)) {
        if (answer.status !== 416) {
          total = answer.total;
          const stalled = new Error(`nothing came for ${String(patience.stallMs / 1_000)} s`);
          const timer = setTimeout(() => answer.body.destroy(stalled), patience.stallMs);
          answer.body.on("data", () => {
            timer.refresh();
            if (Date.now() - last < SAYS_EVERY_MS) return;
            last = Date.now();
            say(`  ${what}: ${far()}`);
          });
          const end = (): void => void answer.body.destroy(new ToldToEnd());
          told?.addEventListener("abort", end, { once: true });
          try {
            // One that does not go on from where it was asked to begins anew.
            await written(answer.body, part, answer.from === before && before > 0);
          } finally {
            clearTimeout(timer);
            told?.removeEventListener("abort", end);
          }
          if (total !== null && size() < total) throw new Error("the connection ended early");
        } else answer.body.destroy();
        if (existsSync(part) && (await sumOf(part, sum.algorithm)) === sum.base64) {
          platform().files.replace(part, to);
          return;
        }
        rmSync(part, { force: true });
        if (spoiled) throw new NotFetched(`${what}: what came is not what JUNO's list names, twice, so JUNO does not use it`);
        [spoiled, why] = [true, "what came was not what JUNO's list names, so it begins anew"];
      } else {
        answer.body.destroy();
        why = `the server answered ${String(answer.status)}`;
        if ([401, 403, 404, 407, 410, 451].includes(answer.status)) throw new NotFetched(`${what}: ${new URL(url).host} answered ${String(answer.status)}${answer.status === 407 ? " (the proxy asks for a name and a password)" : ""}`);
      }
    } catch (error: unknown) {
      if (error instanceof NotFetched) throw error;
      why = reason(error);
    }
    failed = size() > before ? 1 : failed + 1;
    if (failed >= patience.tries) throw new NotFetched(`${what}: ${why}. ${roomText(size())} has come and is kept`);
    const pause = Math.min(FIRST_PAUSE_MS * 2 ** (failed - 1), patience.longestPauseMs);
    say(`  ${what}: the connection broke at ${far()} (${why}). JUNO goes on from there in ${String(Math.ceil(pause / 1_000))} s.`);
    await net.pause(pause, told);
  }
}

/** The files of a folder of downloads that are not `wanted` any more go: a newer JUNO names others. */
export function forgetOthers(folder: string, wanted: readonly string[]): void {
  if (!existsSync(folder)) return;
  for (const name of readdirSync(folder)) if (!wanted.some((each) => name === each || name === `${each}.part`)) rmSync(join(folder, name), { recursive: true, force: true });
}

/** The one that fetches writes its number here, for as long as it is at work. */
const lockOf = (juno: string): string => join(juno, "fetching.lock");
/** How often it shows that it lives, and looks whether it is told to end; and how long without a sign means that it is gone. */
const BEAT_MS = 1_000;
const SILENT_MS = 60_000;
/** How often JUNO looks whether the one it told to end has ended: a minute in all, longer than taking an archive apart takes. */
const LOOKS = 60;

/** Who fetches for the JUNO in `juno` now; null: nobody. */
function holder(juno: string): number | null {
  try {
    const [there, pid] = [statSync(lockOf(juno)), Number(readFileSync(lockOf(juno), "utf8"))];
    return Date.now() - there.mtimeMs < SILENT_MS && Number.isSafeInteger(pid) && pid > 0 && platform().processes.isRunning(pid) !== false ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Runs `work` as the only one that fetches for the JUNO in the folder `juno`; null, and nothing is done, while another
 * program of JUNO's does. `told` ends the work when another part of JUNO needs it to (`fetchingEnded`).
 */
export async function alone<T>(juno: string, work: (told: AbortSignal) => Promise<T>): Promise<T | null> {
  mkdirSync(dirname(lockOf(juno)), { recursive: true, mode: 0o700 });
  const mine = (): boolean => {
    try {
      return readFileSync(lockOf(juno), "utf8") === String(process.pid);
    } catch (error: unknown) {
      // A scanner may hold it for a moment; only one that is gone is a word to end.
      return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  };
  if (holder(juno) !== null) return null;
  rmSync(lockOf(juno), { force: true });
  try {
    writeFileSync(lockOf(juno), String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return null;
  }
  const end = new AbortController();
  const beat = setInterval(() => {
    if (!mine()) end.abort(new ToldToEnd());
    else
      try {
        utimesSync(lockOf(juno), new Date(), new Date());
      } catch {
        // The next beat shows it.
      }
  }, BEAT_MS);
  try {
    return await work(end.signal);
  } finally {
    clearInterval(beat);
    if (mine()) rmSync(lockOf(juno), { force: true });
  }
}

/** Has the program that fetches for the JUNO in `juno` end, and waits for it; whether none does any more. What has come stays. */
export async function fetchingEnded(juno: string): Promise<boolean> {
  const pid = holder(juno);
  rmSync(lockOf(juno), { force: true });
  if (pid === null || pid === process.pid) return true;
  for (let looks = 0; looks < LOOKS; looks += 1) {
    if (platform().processes.isRunning(pid) === false) return true;
    await sleep(BEAT_MS);
  }
  return false;
}

type Run = (program: string, argv: readonly string[]) => Promise<ProgramResult>;

/** The proxy for `url`, as Node's own agents take it: the environment's word first, then what this system is set to; null: none. */
export async function systemProxy(url: string, run: Run, env: Readonly<Record<string, string | undefined>> = process.env): Promise<Record<string, string> | null> {
  const given = env["HTTPS_PROXY"] ?? env["https_proxy"] ?? env["ALL_PROXY"] ?? env["all_proxy"];
  const not = env["NO_PROXY"] ?? env["no_proxy"];
  const both = (proxy: string): Record<string, string> => ({ HTTPS_PROXY: proxy, HTTP_PROXY: proxy, ...(not === undefined ? {} : { NO_PROXY: not }) });
  if (given !== undefined && given !== "") return both(given);
  const asked = platform().setup.proxy(url);
  const [program = "", ...argv] = asked.argv;
  const ran = await run(program, argv).catch(() => null);
  const proxy = ran?.code === 0 ? asked.read(ran.stdout) : null;
  return proxy === null ? null : both(proxy);
}

/** The network itself. `proxy`: as `systemProxy` answers it. `opened`: how long a connection may take to answer. */
export function systemNet(proxy: Readonly<Record<string, string>> | null, opened: number, lookup?: http.RequestOptions["lookup"]): Net {
  const options = { keepAlive: true, ...(proxy === null ? {} : { proxyEnv: { ...proxy } }) };
  // A company's proxy may sign with its own authority, which the system knows.
  const agents = { "http:": new http.Agent(options), "https:": new https.Agent({ ...options, ca: [...getCACertificates("default"), ...getCACertificates("system")] }) };
  const ask = (url: URL, from: number, hops: number, told?: AbortSignal): Promise<NetAnswer> =>
    new Promise((resolve, reject) => {
      const secure = url.protocol === "https:";
      const ended = (): void => {
        clearTimeout(timer);
        told?.removeEventListener("abort", stop);
      };
      const request = (secure ? https : http).get(url, { agent: secure ? agents["https:"] : agents["http:"], headers: { "user-agent": "juno", ...(from > 0 ? { range: `bytes=${String(from)}-` } : {}) }, ...(lookup === undefined ? {} : { lookup }) }, (answer) => {
        const { statusCode: status = 0, headers } = answer;
        ended();
        if (status >= 300 && status < 400 && headers.location !== undefined) {
          answer.resume();
          const next = new URL(headers.location, url);
          if (hops >= REDIRECTS || (secure && next.protocol !== "https:")) reject(new Error(`${url.host} led nowhere JUNO goes`));
          else ask(next, from, hops + 1, told).then(resolve, reject);
          return;
        }
        const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(headers["content-range"] ?? "");
        const length = headers["content-length"];
        resolve({ status, from: status === 206 && range !== null ? Number(range[1]) : 0, total: range !== null ? Number(range[2]) : length === undefined ? null : Number(length), body: answer });
      });
      // The whole way to an answer has one end: a proxy that takes the connection and says nothing is as dead as a server.
      const give = (why: Error): void => {
        ended();
        request.destroy(why);
        reject(why);
      };
      const stop = (): void => give(new ToldToEnd());
      const timer = setTimeout(() => give(new Error(`${url.host} did not answer for ${String(opened / 1_000)} s`)), opened);
      told?.addEventListener("abort", stop, { once: true });
      request.on("error", (error) => {
        ended();
        reject(error);
      });
    });
  return {
    open: (url, from, told) => ask(new URL(url), from, 0, told),
    pause: (milliseconds, told) => sleep(milliseconds, undefined, told === undefined ? {} : { signal: told }).catch(() => told?.throwIfAborted()),
  };
}

/** A small text by `url`, asked for as patiently as a file. */
export async function fetchText(url: string, { net, patience, say, told }: { readonly net: Net; readonly patience: Patience; readonly say: (line: string) => void; readonly told?: AbortSignal }): Promise<string> {
  for (let failed = 1; ; failed += 1) {
    told?.throwIfAborted();
    let why: string;
    try {
      const { status, body } = await net.open(url, 0, told);
      const timer = setTimeout(() => body.destroy(new Error("nothing came")), patience.stallMs);
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of body) chunks.push(chunk as Buffer);
        if (status === 200) return Buffer.concat(chunks).toString("utf8");
      } finally {
        clearTimeout(timer);
      }
      why = `${new URL(url).host} answered ${String(status)}`;
      if (status >= 400 && status < 500) throw new NotFetched(why);
    } catch (error: unknown) {
      if (error instanceof NotFetched) throw error;
      why = reason(error);
    }
    if (failed >= patience.tries) throw new NotFetched(why);
    const pause = Math.min(FIRST_PAUSE_MS * 2 ** (failed - 1), patience.longestPauseMs);
    say(`  ${why}. JUNO tries again in ${String(Math.ceil(pause / 1_000))} s.`);
    await net.pause(pause, told);
  }
}
