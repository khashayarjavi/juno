import { type Answer, type Asked, type Effort, type Form, type RawCall, type Reading, type Sent, type Usage, count, failed, list, table, text } from "./form.js";

/** Gemini's own form, for a paid key: POST /models/<model>:streamGenerateContent, server-sent events. */
type Part = Readonly<Record<string, unknown>>;

const LEVELS: Readonly<Record<Effort, string>> = { none: "MINIMAL", minimal: "MINIMAL", low: "LOW", medium: "MEDIUM", high: "HIGH", xhigh: "XHIGH", max: "XHIGH" };
/** Gemini 3 refuses a call without its thought's signature; Google's documents name this one for a call another model made. */
const NO_SIGNATURE = "skip_thought_signature_validator";
/** Before the name of a call Gemini gave none: such a call's result goes back by its order, as Gemini wants it. */
const UNNAMED = "unnamed-";

const idOf = (id: string): { readonly id?: string } => (id.startsWith(UNNAMED) ? {} : { id });

function partsOf(message: Sent): readonly Part[] {
  switch (message.role) {
    case "user":
      return [...(message.media ?? []).map((each) => ({ inlineData: { mimeType: each.media, data: each.data } })), { text: message.text }];
    case "tool":
      return [{ functionResponse: { ...idOf(message.call), name: message.name, response: message.failed ? { error: message.text } : { output: message.text } } }];
    case "assistant":
      if (message.kept !== undefined) return list(message.kept) as readonly Part[];
      return [
        ...(message.text === "" ? [] : [{ text: message.text }]),
        // Only the first call of an answer carries a signature.
        ...message.calls.map((call, index) => ({ functionCall: { ...idOf(call.id), name: call.name, args: call.input }, ...(index === 0 ? { thoughtSignature: NO_SIGNATURE } : {}) })),
      ];
  }
}

function contentsOf(messages: readonly Sent[]): readonly { readonly role: string; readonly parts: readonly Part[] }[] {
  const contents: { role: string; parts: Part[]; readonly results: boolean }[] = [];
  for (const message of messages) {
    const parts = partsOf(message);
    if (parts.length === 0) continue;
    const role = message.role === "assistant" ? "model" : "user";
    const results = message.role === "tool";
    const last = contents.at(-1);
    // All results of one answer stand in one content, and nothing else with them.
    if (last?.role === role && last.results === results) last.parts.push(...parts);
    else contents.push({ role, parts: [...parts], results });
  }
  return contents.map(({ role, parts }) => ({ role, parts }));
}

class GeminiReading implements Reading {
  readonly #parts: Record<string, unknown>[] = [];
  readonly #calls: RawCall[] = [];
  #text = "";
  #usage: Usage | null = null;
  #end: Answer["end"] = null;

  take(event: Readonly<Record<string, unknown>>): string {
    failed(event);
    if (typeof event["usageMetadata"] === "object" && event["usageMetadata"] !== null) {
      const usage = table(event["usageMetadata"]);
      const cached = count(usage["cachedContentTokenCount"]);
      this.#usage = { tokens_in: Math.max(0, count(usage["promptTokenCount"]) + count(usage["toolUsePromptTokenCount"]) - cached), tokens_out: count(usage["candidatesTokenCount"]) + count(usage["thoughtsTokenCount"]), tokens_cached: cached };
    }
    if (typeof table(event["promptFeedback"])["blockReason"] === "string") this.#end = "withheld";
    const candidate = table(list(event["candidates"])[0]);
    let said = "";
    for (const each of list(table(candidate["content"])["parts"])) said += this.#part(table(each));
    const reason = candidate["finishReason"];
    // A call it wrote wrong ends the answer as done, with nothing in it: the turn asks again.
    if (typeof reason === "string") this.#end = reason === "MAX_TOKENS" ? "length" : reason === "STOP" || reason === "MALFORMED_FUNCTION_CALL" || reason === "UNEXPECTED_TOOL_CALL" ? "done" : "withheld";
    return said;
  }

  #part(part: Readonly<Record<string, unknown>>): string {
    const call = part["functionCall"];
    if (typeof call === "object" && call !== null) {
      const { id, name, args } = table(call);
      this.#calls.push({ id: text(id) === "" ? `${UNNAMED}${String(this.#calls.length)}` : text(id), name: text(name), text: JSON.stringify(table(args)) });
      this.#parts.push({ ...part });
      return "";
    }
    const words = text(part["text"]);
    const last = this.#parts.at(-1);
    // Pieces of one text are one part again, but a signed part is never joined with another.
    if (last !== undefined && typeof last["text"] === "string" && last["thoughtSignature"] === undefined && part["thoughtSignature"] === undefined && last["thought"] === part["thought"]) last["text"] += words;
    else if (words !== "" || part["thoughtSignature"] !== undefined) this.#parts.push({ ...part });
    if (part["thought"] === true) return "";
    this.#text += words;
    return words;
  }

  answer(): Answer {
    return { text: this.#text, calls: this.#calls, usage: this.#usage, end: this.#end, ...(this.#parts.length === 0 ? {} : { kept: this.#parts }) };
  }
}

export const geminiForm: Form = {
  name: "gemini",
  keepsCalls: true,
  ask: ({ model, system, messages, tools, mayCall, sampling }: Asked) => ({
    path: `/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
    body: {
      systemInstruction: { parts: [{ text: system }] },
      contents: contentsOf(messages),
      ...(tools.length === 0 ? {} : { tools: [{ functionDeclarations: tools.map(({ name, description, input }) => ({ name, description, parametersJsonSchema: input })) }], toolConfig: { functionCallingConfig: { mode: mayCall ? "AUTO" : "NONE" } } }),
      generationConfig: {
        ...(sampling.temperature === null ? {} : { temperature: sampling.temperature }),
        ...(sampling.topP === null ? {} : { topP: sampling.topP }),
        ...(sampling.output === null ? {} : { maxOutputTokens: sampling.output }),
        ...(sampling.effort === null ? {} : { thinkingConfig: { thinkingLevel: LEVELS[sampling.effort] } }),
      },
    },
  }),
  key: (key) => ({ "x-goog-api-key": key }),
  read: () => new GeminiReading(),
};
