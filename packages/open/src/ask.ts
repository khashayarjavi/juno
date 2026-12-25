import { type Clock, machineClock } from "./clock.js";
import { type Answer, type Asked, type Form, StreamFailure } from "./forms/form.js";
import { failureKind, withoutSecrets } from "../../engine/src/index.js";
import { type Send, events } from "./send.js";
import { WORDS, notice } from "./words.js";

/**
 * One answer of a model (Phase 3A Increment 3A.9): asked, read as it comes, and asked again where the provider is busy, at
 * its limit or cut off. A free tier's wait is waited out and said; one longer than the user allows ends the turn at once.
 */
export type Limits = { readonly retries: number; readonly retrySeconds: number; readonly waitSeconds: number; readonly stallSeconds: number };
export type To = { readonly form: Form; readonly base: string; readonly headers: Readonly<Record<string, string>>; readonly model: string; /** What of it is never shown, whatever the provider repeats. */ readonly secrets: readonly string[] };
export type Told = {
  /** The words that came so far of this answer; "" when it begins anew. */
  readonly partial: (text: string) => void;
  readonly notice: (text: string) => void;
};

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

/** Asks once. `heard`: something came, so the line is alive. */
async function once(to: To, asked: Asked, send: Send, stallSeconds: number, signal: AbortSignal, told: Told, time: Clock): Promise<Answer> {
  const line = new AbortController();
  let stalled = false;
  let off = (): void => undefined;
  const heard = (): void => {
    off();
    off = time.after(stallSeconds * 1000, () => {
      stalled = true;
      line.abort();
    });
  };
  const both = AbortSignal.any([signal, line.signal]);
  const { path, body } = to.form.ask(asked);
  heard();
  try {
    const answer = await send(`${to.base}${path}`, { headers: to.headers, body: JSON.stringify(body), signal: both });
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
    if (stalled) throw new AskFailed("stalled", `nothing came for ${String(stallSeconds)} s`, false);
    if (error instanceof StreamFailure) throw Object.assign(new AskFailed(error.code, error.message, error.code !== null && !AGAIN.has(error.code)), { wait: waitOf({}, error.message) });
    // An event that is no JSON: the parser's own words quote a piece of it, whatever it holds.
    if (error instanceof SyntaxError) throw new AskFailed("cut", "the answer does not read", false);
    // The line: no address, a connection refused or lost.
    const code = (error as NodeJS.ErrnoException).code;
    throw new AskFailed(code ?? "cut", `${error instanceof Error ? error.message : String(error)}${code === undefined || (error as Error).message.includes(code) ? "" : ` (${code})`}`, false);
  } finally {
    off();
    line.abort();
  }
}

export async function ask(to: To, asked: Asked, send: Send, limits: Limits, signal: AbortSignal, told: Told, clock: Clock = machineClock): Promise<Answer> {
  for (let tries = 0; ; tries += 1) {
    told.partial("");
    try {
      return await once(to, asked, send, limits.stallSeconds, signal, told, clock);
    } catch (error: unknown) {
      told.partial("");
      if (error instanceof AskFailed) error.secrets = to.secrets;
      if (signal.aborted || !(error instanceof AskFailed) || error.refused || error.overflow || tries >= limits.retries) throw error;
      const named = (error as { wait?: number | null }).wait ?? null;
      const seconds = named ?? Math.min(limits.retrySeconds * 2 ** tries, limits.waitSeconds);
      if (seconds > limits.waitSeconds) throw error;
      const why = error.code === 429 || error.code === "RESOURCE_EXHAUSTED" || String(error.code).startsWith("rate_limit") ? "limit" : typeof error.code === "number" || AGAIN.has(error.code ?? "") ? "busy" : "line";
      told.notice(named !== null || why !== "line" ? notice("waiting", { model: to.model, seconds: Math.ceil(seconds), why: notice(why) }) : notice("again", { model: to.model, why: withoutSecrets(error.message, to.secrets).slice(0, 200) }));
      await pause(seconds, signal, clock);
    }
  }
}
