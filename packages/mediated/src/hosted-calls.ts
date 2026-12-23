import { resolve } from "node:path";
import { canonicalJson } from "../../journal/src/index.js";
import type { HookDecision } from "./session.js";

/**
 * The conversations of Claude Code that JUNO itself is running (engine `claude-sdk`), as the guest hook sees them (Phase 2
 * Increment 2.9 item 1; D-659). Where the operator installed `juno hook install`, Claude Code runs that hook in every
 * conversation, JUNO's own included, whatever settings JUNO starts it with; and it runs it BEFORE the engine's own
 * interception, and again when it settles the call's input (a relative path made whole). So each call of a hosted
 * conversation reaches JUNO two or three times, the first ones naming only Claude Code's conversation id.
 *
 * The guest hook's question is never waved through because of an id, and never judged apart: it is answered by the
 * engine's one judgement of that call, which the engine's own interception then uses too. And it is answered only for a
 * call the engine saw in the output of the very program it started: the call's id, its tool and its whole input; and only
 * as often as Claude Code asks about one call (`#decide`), so one judgement never lets a call run twice. So a
 * Claude Code started by hand with a hosted conversation's id gains nothing: its calls are not in that output, and they
 * are denied when the run ends, or when its own hook gives up, whichever is first.
 */
export type HostedConversation = {
  /** The model asked for this call in the conversation's own output. */
  readonly seen: (call: { readonly id: string; readonly tool: string; readonly input: unknown }) => void;
  /** The call is over without a result of its own: nothing more is answered for it. */
  readonly over: (id: string) => void;
  /** The conversation's run ended: nothing more of it is answered. */
  readonly end: () => void;
};

/** The engine's one judgement of a call of its conversation, as the program is told it: a call JUNO rebuilt runs as rebuilt. */
export type HostedJudge = (input: Readonly<Record<string, unknown>>, asker?: AbortSignal) => Promise<HookDecision>;

/** Why a call did not run whose asker stopped waiting for JUNO's answer (D-700), in the words of every engine and guest. */
export const ASKER_GONE = "nobody was waiting for JUNO's answer to this call any more, so the call did not run";

type Asked = { readonly input: Readonly<Record<string, unknown>>; readonly id: string; readonly asker: AbortSignal | undefined; readonly answer: (decision: HookDecision | Promise<HookDecision>) => void };
type Live = { readonly judge: HostedJudge; readonly seen: Map<string, { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }>; /** Each call answered already, and the one input it may still be asked about with, or null. */ readonly answered: Map<string, string | null>; readonly ran: Set<string>; waiting: Asked[] };

const deny = (reason: string): HookDecision => ({ decision: "deny", reason });
const record = (value: unknown): Readonly<Record<string, unknown>> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** Claude Code's fields that hold one path, and those that hold a count, which a model may write as text. */
const PATH_FIELDS: ReadonlySet<string> = new Set(["file_path", "path"]);
const COUNT_FIELDS: ReadonlySet<string> = new Set(["offset", "limit", "timeout", "head_limit", "-A", "-B", "-C", "context"]);

/**
 * Why a call's path cannot be judged, or null. Claude Code takes the white space off both ends of a path before it opens
 * it (seen on 2.1.356: " /etc/x" opens /etc/x), so JUNO would judge one path and Claude Code open another. Such a call is
 * refused, never guessed at (review round 1 of PR #135).
 */
export function unclearPath(input: unknown): string | null {
  const unclear = Object.entries(record(input)).some(([field, value]) => (PATH_FIELDS.has(field) || field === "notebook_path") && typeof value === "string" && (value !== value.trim() || value.includes("\0")));
  return unclear ? "the call's path begins or ends with white space, which Claude Code would drop, so JUNO cannot judge the path it would open; name the path without it" : null;
}

/**
 * THE input of a call as Claude Code settles it before the call runs (read from Claude Code 2.1.356 itself, D-659): a
 * relative path is whole, from the call's folder, and a count written as text is a number. A path from the account's home
 * (`~`), or one with white space at an end (`unclearPath`), stays as written: it is outside every workspace either way.
 */
export function settledInput(input: unknown, cwd: unknown): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(countsSettled(input)).map(([field, value]) => {
    const whole = PATH_FIELDS.has(field) && typeof value === "string" && value !== "" && value === value.trim() && !value.startsWith("~") && typeof cwd === "string";
    return [field, whole ? resolve(cwd, value) : value];
  }));
}

/** The first half of it: Claude Code has read the counts, and not yet made a path whole. */
function countsSettled(input: unknown): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(record(input)).map(([field, value]) => [field, COUNT_FIELDS.has(field) && typeof value === "string" && /^(0|[1-9]\d{0,8})$/.test(value) ? Number(value) : value]));
}

/** Whether two inputs of one call are the same call, once Claude Code has settled them. */
export function sameCall(one: unknown, other: unknown, cwd: unknown): boolean {
  return canonicalJson(settledInput(one, cwd)) === canonicalJson(settledInput(other, cwd));
}

export class HostedCalls {
  readonly #live = new Map<string, Live>();
  /** Every session JUNO's engines ran in this service: a guest hook never speaks for one. */
  readonly #runs = new Set<string>();

  /** The engine starts, or goes on with, `conversation` for its session `run`; `judge` is its one judgement of a call. */
  host(run: string, conversation: string, judge: HostedJudge): HostedConversation {
    if (this.#live.has(conversation)) throw new Error(`the conversation ${conversation} is running already`);
    this.#runs.add(run);
    const live: Live = { judge, seen: new Map(), answered: new Map(), ran: new Set(), waiting: [] };
    this.#live.set(conversation, live);
    return {
      seen: ({ id, tool, input }) => {
        live.seen.set(id, { tool, input: record(input) });
        const asked = live.waiting.filter((waiting) => waiting.id === id);
        live.waiting = live.waiting.filter((waiting) => waiting.id !== id);
        for (const { input: question, asker, answer } of asked) answer(this.#answered(live, id, question, asker));
      },
      over: (id) => void live.answered.set(id, null),
      end: () => {
        if (this.#live.get(conversation) === live) this.#live.delete(conversation);
        for (const { answer } of live.waiting) answer(deny("JUNO's own session never asked for this call, so it is blocked (§4.3)"));
        live.waiting = [];
      },
    };
  }

  /** What the guest hook is told, or null when `input` is not of a conversation JUNO is running: then it is judged as any guest's. */
  answer(event: unknown, given: unknown, asker?: AbortSignal): Promise<HookDecision | { readonly recorded: boolean }> | null {
    const input = record(given);
    const { session_id: conversation, tool_use_id: id } = input;
    if (typeof conversation !== "string") return null;
    const asks = event === "PreToolUse";
    if (this.#runs.has(conversation)) return Promise.resolve(asks ? deny("this is a session of JUNO's own, which only JUNO's engine speaks for, so the call is blocked (§4.3)") : { recorded: false });
    const live = this.#live.get(conversation);
    if (live === undefined) return null;
    // A result: the engine's own hook gives it to the kernel, which journals it once. The call is over.
    if (!asks) {
      if (typeof id === "string" && live.answered.has(id)) live.answered.set(id, null);
      return Promise.resolve({ recorded: typeof id === "string" && live.ran.has(id) });
    }
    if (typeof id !== "string") return Promise.resolve(deny("the call has no tool use id, so JUNO blocks it"));
    if (live.seen.has(id)) return this.#answered(live, id, input, asker);
    return new Promise((answer) => live.waiting.push({ id, input, asker, answer }));
  }

  /** The decision; whatever goes wrong while it is made blocks the call, and never stops the service. */
  #answered(live: Live, id: string, input: Readonly<Record<string, unknown>>, asker: AbortSignal | undefined): Promise<HookDecision> {
    return this.#decide(live, id, input, asker).catch((error: unknown) => deny(`JUNO failed while judging the call, so it is blocked: ${error instanceof Error ? error.message : String(error)}`));
  }

  /**
   * Claude Code asks about a call once, with the input as the model wrote it (its counts read). Only for a file's own
   * path that is not whole (`file_path`: Read, Write, Edit) does it ask once more, with the path made whole, before the
   * call can run; a search is never asked about again. So exactly those questions are answered, each once: any other
   * spelling of the same call, or the same one again, is somebody else's (review round 1 of PR #135).
   */
  async #decide(live: Live, id: string, input: Readonly<Record<string, unknown>>, asker: AbortSignal | undefined): Promise<HookDecision> {
    const seen = live.seen.get(id);
    if (seen === undefined || seen.tool !== input["tool_name"] || !sameCall(seen.input, input["tool_input"], input["cwd"])) return deny("JUNO's own session asked for another call under this id, not this one, so it is blocked (§4.3)");
    const asked = canonicalJson(record(input["tool_input"]));
    const whole = canonicalJson(settledInput(seen.input, input["cwd"]));
    const next = live.answered.get(id);
    if (next === undefined ? ![canonicalJson(seen.input), canonicalJson(countsSettled(seen.input)), whole].includes(asked) : next !== asked) return deny("this call was already answered once, or is written in another way, so it is blocked (§4.3)");
    const file = record(input["tool_input"])["file_path"];
    live.answered.set(id, next === undefined && typeof file === "string" && file !== settledInput({ file_path: file }, input["cwd"])["file_path"] ? whole : null);
    const decision = await live.judge(input, asker);
    if (decision.decision !== "deny") live.ran.add(id);
    return decision;
  }
}
