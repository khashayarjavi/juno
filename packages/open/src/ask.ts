import { type Clock, machineClock, unlessAborted } from "./clock.js";
import { type Answer, type Asked, type Form, StreamFailure } from "./forms/form.js";
import { failureKind, withoutSecrets } from "../../engine/src/index.js";
import { type Proxy, type Send, events } from "./send.js";
import { WORDS, notice } from "./words.js";

/**
 * One answer of a model (Phase 3A Increment 3A.9): asked, read as it comes, and asked again where the provider is busy, at
 * its limit or cut off. A free tier's wait is waited out and said; one longer than the user allows ends the turn at once.
 */
export type Limits = { readonly retries: number; readonly retrySeconds: number; readonly waitSeconds: number; readonly stallSeconds: number; readonly connectSeconds: number; readonly firstSeconds: number; readonly silentRetries: number; readonly silenceToldSeconds: number; readonly lineCheckSeconds: number };
export type To = { readonly form: Form; readonly base: string; readonly headers: Readonly<Record<string, string>>; readonly model: string; /** It is on this computer: nothing is known of how long it thinks. */ readonly own: boolean; /** What of it is never shown, whatever the provider repeats. */ readonly secrets: readonly string[] };
export type Told = {
  /** The words that came so far of this answer; "" when it begins anew. */
  readonly partial: (text: string) => void;
  readonly notice: (text: string) => void;
  /** The provider said its limit is reached for this key (D-799). */
  readonly limit?: () => void;
};
/** The ways a question may take, and where each one is written down (D-768). */
export type Ways = {
  /** This system's proxy for an address, or null. */
  readonly proxy: (url: string) => Promise<Proxy | null>;
  /** The way that answered last, by the provider's address. */
  readonly last: Map<string, "direct" | "proxy">;
  /** JUNO's own log: when a question connected, was first answered and ended. Never a word of it, and no key. */
  readonly log: (line: string) => void;
};
export const ONE_WAY: Ways = { proxy: () => Promise.resolve(null), last: new Map(), log: () => undefined };

/** Why a provider gave no answer. */
export class AskFailed extends Error {
  override readonly name = "AskFailed";
  readonly code: string | number | null;
  /** The conversation is longer than the model takes. */
  readonly overflow: boolean;
  /** The provider refused the request itself, whatever is asked again. */
  readonly refused: boolean;
  /** What was sent with the question and is never shown: the key it went with, whatever key is set by now. */
  secrets: readonly string[] = [];
  constructor(code: string | number | null, said: string, refused: boolean) {
    super(said);
    this.code = code;
    // A model the key has no use of, or a key that is none, is not there a minute later either.
    this.refused = refused || ["payment", "sign_in", "model"].includes(failureKind({ code, said }) ?? "");
    const lower = said.toLowerCase();
    this.overflow = WORDS.overflow.some((words) => lower.includes(words)) || code === 413;
  }
}

const AGAIN = new Set<string | number>([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529, "overloaded_error", "api_error", "rate_limit_error", "rate_limit_exceeded", "server_error", "timeout_error", "UNAVAILABLE", "INTERNAL", "RESOURCE_EXHAUSTED", "DEADLINE_EXCEEDED"]);
const SAID_BYTES = 64 * 1024;

/** How many seconds a provider asks to be left alone: by its headers, else by its words; null when it names no time. */
export function waitOf(headers: Readonly<Record<string, string | undefined>>, said: string, now = Date.now()): number | null {
  const ms = Number(headers["retry-after-ms"] ?? Number.NaN);
  if (Number.isFinite(ms) && ms >= 0) return ms / 1000;
  const after = headers["retry-after"];
  if (after !== undefined) {
    const seconds = Number(after);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds;
    const at = Date.parse(after);
    if (!Number.isNaN(at)) return Math.max(0, (at - now) / 1000);
  }
  // Google's `"retryDelay": "32s"`; Groq's "try again in 1m26.4s" or "in 740ms".
  const words = /"retryDelay"\s*:\s*"([\d.]+s)"/.exec(said)?.[1] ?? /(?:try again|retry) (?:in|after) ((?:\d+(?:\.\d+)?\s?(?:ms|h|m|s)[a-z]*\s*)+)/i.exec(said)?.[1];
  if (words === undefined) return null;
  const unit: Readonly<Record<string, number>> = { ms: 0.001, s: 1, m: 60, h: 3600 };
  return [...words.matchAll(/(\d+(?:\.\d+)?)\s?(ms|h|m|s)/gi)].reduce((sum, [, amount, name]) => sum + Number(amount) * (unit[name?.toLowerCase() ?? ""] ?? 0), 0);
}

const pause = (seconds: number, signal: AbortSignal, clock: Clock): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("stopped"));
    const over = (): void => {
      off();
      reject(new Error("stopped"));
    };
    const off = clock.after(seconds * 1000, () => {
      signal.removeEventListener("abort", over);
      resolve();
    });
    signal.addEventListener("abort", over, { once: true });
  });

/** One try: by which way, how long its first sign of life may take, and whether another try follows. */
type Try = { readonly proxy: Proxy | null; readonly firstSeconds: number; readonly again: boolean };
/** When a try connected and was first answered, in ms from its start. */
type Times = { connected: number | null; answered: number | null };

/** Asks once. `heard`: something came, so the line is alive. */
async function once(to: To, asked: Asked, send: Send, limits: Limits, how: Try, times: Times, signal: AbortSignal, told: Told, time: Clock): Promise<Answer> {
  const line = new AbortController();
  const from = time.now();
  let stalled: number | null = null;
  let off = (): void => undefined;
  let quiet = (): void => undefined;
  const within = (seconds: number): void => {
    off();
    off = time.after(seconds * 1000, () => {
      stalled = seconds;
      line.abort();
    });
  };
  const heard = (): void => {
    quiet();
    within(limits.stallSeconds);
  };
  const tell = (after: number, waited: number): void => {
    if (waited >= how.firstSeconds) return;
    quiet = time.after(after * 1000, () => {
      told.notice(notice(how.again ? "silent" : "silent_last", { model: to.model, waited, most: how.firstSeconds }));
      tell(waited, waited * 2);
    });
  };
  const both = AbortSignal.any([signal, line.signal]);
  const { path, body } = to.form.ask(asked);
  within(how.firstSeconds);
  tell(limits.silenceToldSeconds, limits.silenceToldSeconds);
  try {
    const connected = (): void => void (times.connected = time.now() - from);
    const answer = await send(`${to.base}${path}`, { headers: to.headers, body: JSON.stringify(body), signal: both, line: { connectMs: limits.connectSeconds * 1000, checkMs: limits.lineCheckSeconds * 1000, proxy: how.proxy, connected } });
    times.answered = time.now() - from;
    heard();
    if (answer.status < 200 || answer.status >= 300) {
      const pieces: Uint8Array[] = [];
      let bytes = 0;
      for await (const piece of answer.body) {
        heard();
        pieces.push(piece);
        bytes += piece.length;
        if (bytes > SAID_BYTES) break;
      }
      const said = Buffer.concat(pieces).toString("utf8") || `HTTP ${String(answer.status)}`;
      throw Object.assign(new AskFailed(answer.status, said, !AGAIN.has(answer.status)), { wait: waitOf(answer.headers, said) });
    }
    const reading = to.form.read();
    let text = "";
    let done = false;
    const alive = async function* (): AsyncGenerator<Uint8Array> {
      for await (const piece of answer.body) {
        heard();
        yield piece;
      }
    };
    for await (const event of events(alive())) {
      if (event === null) {
        done = true;
        break;
      }
      const words = reading.take(event);
      if (words !== "") told.partial((text += words));
    }
    const read = reading.answer();
    // A server that says it is done, and not why, is done.
    const end = read.end ?? (done ? "done" : null);
    if (end === null) throw new AskFailed("cut", "the answer was cut off", false);
    return { ...read, end };
  } catch (error: unknown) {
    if (error instanceof AskFailed || signal.aborted) throw error;
    if (stalled !== null) throw new AskFailed("stalled", `nothing came for ${String(stalled)} s`, false);
    if (error instanceof StreamFailure) throw Object.assign(new AskFailed(error.code, error.message, error.code !== null && !AGAIN.has(error.code)), { wait: waitOf({}, error.message) });
    // An event that is no JSON: the parser's own words quote a piece of it, whatever it holds.
    if (error instanceof SyntaxError) throw new AskFailed("cut", "the answer does not read", false);
    // The line: no address, a connection refused or lost.
    const code = (error as NodeJS.ErrnoException).code;
    throw new AskFailed(code ?? "cut", `${error instanceof Error ? error.message : String(error)}${code === undefined || (error as Error).message.includes(code) ? "" : ` (${code})`}`, false);
  } finally {
    off();
    quiet();
    line.abort();
  }
}

/** Failures of the line, not of the provider: there the other way may lead. */
const ofLine = (error: AskFailed): boolean => typeof error.code !== "number" && !AGAIN.has(error.code ?? "");

export async function ask(to: To, asked: Asked, send: Send, limits: Limits, signal: AbortSignal, told: Told, clock: Clock = machineClock, ways: Ways = ONE_WAY): Promise<Answer> {
  const { host } = new URL(to.base);
  const first = to.own ? limits.stallSeconds : Math.min(limits.firstSeconds, limits.stallSeconds);
  const retries = Math.max(limits.retries, limits.silentRetries);
  // The system is asked for its proxy only where a question goes through it, and has as long for its answer as a line to stand.
  const systems = async (): Promise<Proxy | null> => {
    const late = new AbortController();
    const off = clock.after(limits.connectSeconds * 1000, () => { late.abort(); });
    try {
      return await unlessAborted(AbortSignal.any([signal, late.signal]), ways.proxy(to.base));
    } finally {
      off();
    }
  };
  let proxy = ways.last.get(host) === "proxy" ? await systems() : null;
  let silences = 0;
  for (let tries = 0; ; tries += 1) {
    told.partial("");
    const by = proxy;
    const how: Try = { proxy: by, firstSeconds: Math.min(first * 2 ** silences, limits.stallSeconds), again: silences < limits.silentRetries };
    const times: Times = { connected: null, answered: null };
    const from = clock.now();
    const at = new Date(from).toISOString();
    const log = (end: string): void => {
      const after = (ms: number | null): string => (ms === null ? "never" : `after ${String(Math.round(ms))} ms`);
      ways.log(`${at} model request: ${host} ${to.model}, try ${String(tries + 1)}, ${by === null ? "direct" : "through the system's proxy"}, ${String(asked.messages.length)} messages, ${String(asked.tools.length)} tools; connected ${after(times.connected)}, first answered ${after(times.answered)}, ended ${after(clock.now() - from)}: ${end}`);
    };
    try {
      const answer = await once(to, asked, send, limits, how, times, signal, told, clock);
      ways.last.set(host, by === null ? "direct" : "proxy");
      log("answered");
      return answer;
    } catch (error: unknown) {
      told.partial("");
      if (error instanceof AskFailed) error.secrets = to.secrets;
      if (!signal.aborted && error instanceof AskFailed && failureKind({ code: error.code, said: error.message }) === "quota") told.limit?.();
      // The code alone, and only one that is none of a provider's own sentences: those may repeat what it was sent.
      log(signal.aborted ? "stopped" : error instanceof AskFailed && /^\w{1,40}$/.test(String(error.code)) ? `failed (${String(error.code)})` : "failed");
      // A model that takes tools only with its reasoning off says so: it is asked once more that way (D-782).
      if (!signal.aborted && error instanceof AskFailed && error.code === 400 && asked.tools.length > 0 && asked.sampling.effort !== "none" && WORDS.effort_with_tools.some((word) => error.message.toLowerCase().includes(word))) {
        asked = { ...asked, sampling: { ...asked.sampling, effort: "none" } };
        continue;
      }
      if (signal.aborted || !(error instanceof AskFailed) || error.refused || error.overflow || tries >= retries) throw error;
      const silent = error.code === "stalled" && times.answered === null;
      if (silent ? silences >= limits.silentRetries : tries >= limits.retries) throw error;
      if (silent) silences += 1;
      // An address of this computer's own needs no proxy; any other is asked the other way once this one led nowhere.
      if (ofLine(error) && !to.own) proxy = by === null ? await systems() : null;
      if (signal.aborted) throw error;
      const named = (error as { wait?: number | null }).wait ?? null;
      const seconds = named ?? Math.min(limits.retrySeconds * 2 ** tries, limits.waitSeconds);
      if (seconds > limits.waitSeconds) throw error;
      const why = error.code === 429 || error.code === "RESOURCE_EXHAUSTED" || String(error.code).startsWith("rate_limit") ? "limit" : ofLine(error) ? "line" : "busy";
      told.notice(named !== null || why !== "line" ? notice("waiting", { model: to.model, seconds: Math.ceil(seconds), why: notice(why) }) : notice("again", { model: to.model, why: withoutSecrets(error.message, to.secrets).slice(0, 200) }));
      await pause(seconds, signal, clock);
    }
  }
}
