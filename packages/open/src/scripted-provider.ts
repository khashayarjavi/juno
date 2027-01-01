import type { Line, Send, Sent } from "./send.js";
import { WORDS } from "./words.js";

/**
 * A scripted provider (D-002; Phase 3A Increment 3A.9): it answers in the form most providers speak, by no network and
 * with no model. It plays its answers in order; a question that offers no tools, or comes after the last, is told "done".
 */
export type ScriptedAnswer = {
  readonly text?: string;
  /** `input`: an object, the very words a weak model wrote, or what it makes of the question. */
  readonly calls?: readonly { readonly id: string; readonly name: string; readonly input: unknown }[];
  /** What it says it counted; left out: it counts nothing, as some servers do. */
  readonly usage?: { readonly tokens_in: number; readonly tokens_out: number; readonly tokens_cached: number };
  /** The answer waits for this. */
  readonly held?: () => Promise<void>;
  /** An answer that is none: a status with its words and headers. */
  readonly refuses?: { readonly status: number; readonly says: string; readonly headers?: Readonly<Record<string, string>> };
  /** The stream breaks off before its end. */
  readonly cut?: true;
  /** The stream says this error in place of an answer. */
  readonly fails?: string;
  /** Nothing ever comes. */
  readonly silent?: true;
  readonly end?: "stop" | "length" | "content_filter";
};
/** One question, as the provider was asked it. */
export type AskedOf = { readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly body: Readonly<Record<string, unknown>>; /** How its line was to be made. */ readonly line: Line | undefined };

export class ScriptedProvider {
  readonly asked: AskedOf[] = [];
  readonly #answers: ScriptedAnswer[];

  constructor(answers: readonly ScriptedAnswer[]) {
    this.#answers = [...answers];
  }

  /** The next question is refused so. */
  refuse(refuses: NonNullable<ScriptedAnswer["refuses"]>): void {
    this.#answers.push({ refuses });
  }

  readonly send: Send = async (url, { headers, body, signal, line }): Promise<Sent> => {
    line?.connected();
    const question = JSON.parse(body) as Record<string, unknown>;
    this.asked.push({ url, headers, body: question, line });
    const mayCall = Array.isArray(question["tools"]) && question["tool_choice"] !== "none";
    // JUNO's one small question (D-779): a model that works uses the tool it is offered, unless the script says otherwise.
    const tried = Array.isArray(question["tools"]) && question["tools"].length === 1 && (question["tools"] as { function?: { name?: string } }[])[0]?.function?.name === WORDS.trial.tool.name;
    const answer = this.#answers.length > 0 && (mayCall || this.#answers[0]?.refuses !== undefined || this.#answers[0]?.text !== undefined) ? (this.#answers.shift() ?? {}) : tried ? { calls: [{ id: "tried", name: WORDS.trial.tool.name, input: { word: "ready" } }] } : { text: "done" };
    const gone = new Promise<never>((_resolve, reject) => {
      if (signal.aborted) reject(new Error("the question was called off"));
      signal.addEventListener("abort", () => reject(new Error("the question was called off")), { once: true });
    });
    gone.catch(() => undefined);
    if (answer.silent === true) return gone;
    if (answer.held !== undefined) await Promise.race([answer.held(), gone]);
    if (answer.refuses !== undefined) return { status: answer.refuses.status, headers: answer.refuses.headers ?? {}, body: pieces([answer.refuses.says]) };
    return { status: 200, headers: { "content-type": "text/event-stream" }, body: pieces(streamed({ ...answer, calls: (answer.calls ?? []).map(({ input, ...each }) => ({ ...each, input: typeof input === "function" ? (input as (asked: AskedOf) => unknown)({ url, headers, body: question, line }) : input })) })) };
  };
}

async function* pieces(texts: readonly string[]): AsyncGenerator<Uint8Array> {
  for (const text of texts) {
    await Promise.resolve();
    yield Buffer.from(text, "utf8");
  }
}

/** One answer as the events of its stream, as OpenAI's chat completions write them. */
export function streamed({ text = "", calls = [], usage = { tokens_in: 0, tokens_out: 0, tokens_cached: 0 }, cut, end, fails }: ScriptedAnswer): readonly string[] {
  if (fails !== undefined) return [`data: ${JSON.stringify({ error: { message: fails } })}\n\n`];
  const event = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`;
  const chunk = (delta: unknown, finish: string | null, more: Readonly<Record<string, unknown>> = {}): string => event({ id: "scripted", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }], ...more });
  const words = text.match(/[\s\S]{1,12}/g) ?? [];
  const said = [
    ...words.map((content) => chunk({ content }, null)),
    ...calls.flatMap(({ id, name, input }, index) => {
      const given = typeof input === "string" ? input : JSON.stringify(input);
      const half = Math.floor(given.length / 2);
      return [chunk({ tool_calls: [{ index, id, type: "function", function: { name, arguments: given.slice(0, half) } }] }, null), chunk({ tool_calls: [{ index, function: { arguments: given.slice(half) } }] }, null)];
    }),
  ];
  if (cut === true) return said.slice(0, Math.max(1, said.length - 1));
  const counted = { prompt_tokens: usage.tokens_in + usage.tokens_cached, completion_tokens: usage.tokens_out, prompt_tokens_details: { cached_tokens: usage.tokens_cached } };
  return [...said, chunk({}, end ?? (calls.length > 0 ? "tool_calls" : "stop")), event({ choices: [], usage: counted }), "data: [DONE]\n\n"];
}
