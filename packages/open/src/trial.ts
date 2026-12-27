import { failureKind, withoutSecrets } from "../../engine/src/index.js";
import { AskFailed, type Limits, type To, type Ways, ask } from "./ask.js";
import { machineClock } from "./clock.js";
import type { Send } from "./send.js";
import { WORDS, filled } from "./words.js";

/**
 * THE trial of a model (D-413; D-779): one small real question that asks for a tool call, asked the way a conversation
 * asks (the same form, proxy and limits), and what he is told of how it went. No key is in what it answers.
 */
export type Trial = { readonly ok: boolean; readonly detail: string; /** What kind of failure, where it failed. */ readonly kind: string | null; /** The provider's HTTP status, where it refused. */ readonly status: number | null };

export type TrialOptions = { readonly send: Send; readonly seconds: number; readonly outputTold: number; readonly ways: Ways };

/** How much of a provider's own words he is shown. */
const SAID = 300;

export async function tryModel(to: To, options: TrialOptions): Promise<Trial> {
  const { seconds } = options;
  // Asked once, with no waiting out of a limit: he is at the screen and is told.
  const limits: Limits = { retries: 0, retrySeconds: 1, waitSeconds: 1, stallSeconds: seconds, connectSeconds: seconds, firstSeconds: seconds, silentRetries: 0, silenceToldSeconds: seconds, lineCheckSeconds: seconds };
  const words = WORDS.trial;
  const sampling = { temperature: null, topP: null, output: null, outputTold: options.outputTold, effort: null };
  try {
    const answer = await ask(to, { model: to.model, system: words.system, messages: [{ role: "user", text: words.say }], tools: [words.tool], mayCall: true, sampling }, options.send, limits, new AbortController().signal, { partial: () => undefined, notice: () => undefined }, machineClock, options.ways);
    const used = answer.calls.some((call) => call.name === words.tool.name);
    return { ok: used, detail: filled(used ? words.works : words.no_tool, { model: to.model }), kind: used ? null : "no_tool", status: null };
  } catch (error: unknown) {
    if (!(error instanceof AskFailed)) throw error;
    const said = withoutSecrets(error.message, to.secrets).replace(/\s+/g, " ").trim().slice(0, SAID);
    const kind = failureKind({ code: error.code, said: error.message }) ?? (error.code === "cut" || error.code === "stalled" || /^E[A-Z_]+$/.test(String(error.code)) ? "line" : "other");
    return { ok: false, detail: filled(words.failed[kind] ?? words.failed["other"] ?? "{said}", { model: to.model, said }), kind, status: typeof error.code === "number" ? error.code : null };
  }
}
