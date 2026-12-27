import { type Answer, type Asked, type Form, type RawCall, type Reading, type Sent, type Usage, count, failed, list, table, text } from "./form.js";

/**
 * The form most providers and every local server speak: OpenAI's chat completions (POST /chat/completions, server-sent
 * events). Fields beside it (OpenRouter's, Groq's, Google's `extra_content`) are read where a provider sends them.
 */

/** What a provider of this form wants back with an answer: its reasoning, where it sends that, and what stood beside a call. */
type Kept = { readonly reasoning_content?: string; readonly reasoning_details?: readonly unknown[]; readonly extra?: Readonly<Record<string, unknown>> };

function messageOf(message: Sent): Readonly<Record<string, unknown>> {
  switch (message.role) {
    case "user":
      return { role: "user", content: message.media === undefined ? message.text : [...message.media.map((each) => ({ type: "image_url", image_url: { url: `data:${each.media};base64,${each.data}` } })), { type: "text", text: message.text }] };
    case "tool":
      return { role: "tool", tool_call_id: message.call, content: message.text };
    case "assistant": {
      const { extra = {}, ...reasoning } = (message.kept ?? {}) as Kept;
      return {
        role: "assistant",
        ...reasoning,
        content: message.text === "" && message.calls.length > 0 ? null : message.text,
        ...(message.calls.length === 0 ? {} : { tool_calls: message.calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) }, ...(extra[call.id] === undefined ? {} : { extra_content: extra[call.id] }) })) }),
      };
    }
  }
}

function usageOf(given: unknown): Usage | null {
  if (typeof given !== "object" || given === null) return null;
  const usage = table(given);
  const cached = count(table(usage["prompt_tokens_details"])["cached_tokens"]);
  return { tokens_in: Math.max(0, count(usage["prompt_tokens"]) - cached), tokens_out: count(usage["completion_tokens"]), tokens_cached: cached };
}

class OpenAiReading implements Reading {
  #text = "";
  readonly #calls: { id: string; name: string; text: string; extra?: Readonly<Record<string, unknown>> }[] = [];
  /** By the number the provider gives a call; some give none, or the same to each, and tell calls apart by their id. */
  readonly #byIndex = new Map<number, number>();
  #reasoning = "";
  readonly #details: unknown[] = [];
  #usage: Usage | null = null;
  #end: Answer["end"] = null;

  take(event: Readonly<Record<string, unknown>>): string {
    failed(event);
    this.#usage = usageOf(event["usage"]) ?? usageOf(table(event["x_groq"])["usage"]) ?? this.#usage;
    const choice = table(list(event["choices"])[0]);
    failed(choice);
    const delta = table(choice["delta"] ?? choice["message"]);
    const said = text(delta["content"]);
    this.#text += said;
    this.#reasoning += text(delta["reasoning_content"]);
    this.#details.push(...list(delta["reasoning_details"]));
    for (const each of list(delta["tool_calls"])) this.#call(table(each));
    const end = choice["finish_reason"];
    if (typeof end === "string" && end !== "") this.#end = end === "length" ? "length" : end === "content_filter" ? "withheld" : "done";
    return said;
  }

  #call(part: Readonly<Record<string, unknown>>): void {
    const about = table(part["function"]);
    const [id, name] = [text(part["id"]), text(about["name"])];
    const index = typeof part["index"] === "number" ? part["index"] : null;
    let at = index === null ? (id === "" ? this.#calls.length - 1 : this.#calls.findIndex((call) => call.id === id)) : (this.#byIndex.get(index) ?? -1);
    // A second call under the number of the first: Ollama and others number every call 0.
    if (at >= 0 && id !== "" && name !== "" && this.#calls[at]?.id !== "" && this.#calls[at]?.id !== id) at = -1;
    if (at < 0) {
      at = this.#calls.push({ id: "", name: "", text: "" }) - 1;
      if (index !== null) this.#byIndex.set(index, at);
    }
    const call = this.#calls[at];
    if (call === undefined) return;
    if (id !== "") call.id = id;
    if (name !== "" && call.name === "") call.name = name;
    const given = about["arguments"];
    // Some local servers send the arguments as an object, not as its text.
    call.text += typeof given === "string" ? given : given === undefined || given === null ? "" : JSON.stringify(given);
    if (typeof part["extra_content"] === "object" && part["extra_content"] !== null) call.extra = table(part["extra_content"]);
  }

  answer(): Answer {
    const extra = Object.fromEntries(this.#calls.flatMap((call) => (call.extra === undefined ? [] : [[call.id, call.extra]])));
    const kept: Kept = { ...(this.#reasoning === "" ? {} : { reasoning_content: this.#reasoning }), ...(this.#details.length === 0 ? {} : { reasoning_details: this.#details }), ...(Object.keys(extra).length === 0 ? {} : { extra }) };
    return { text: this.#text, calls: this.#calls.map(({ id, name, text: said }): RawCall => ({ id, name, text: said })), usage: this.#usage, end: this.#end, ...(Object.keys(kept).length === 0 ? {} : { kept }) };
  }
}

export const openAiForm: Form = {
  name: "openai",
  keepsCalls: false,
  ask: ({ model, system, messages, tools, mayCall, sampling }: Asked) => ({
    path: "/chat/completions",
    body: {
      model,
      messages: [{ role: "system", content: system }, ...messages.map(messageOf)],
      stream: true,
      stream_options: { include_usage: true },
      ...(tools.length === 0 ? {} : { tools: tools.map(({ name, description, input }) => ({ type: "function", function: { name, description, parameters: input } })), tool_choice: mayCall ? "auto" : "none" }),
      ...(sampling.temperature === null ? {} : { temperature: sampling.temperature }),
      ...(sampling.topP === null ? {} : { top_p: sampling.topP }),
      ...(sampling.output === null ? {} : { max_completion_tokens: sampling.output }),
      ...(sampling.effort === null ? {} : { reasoning_effort: sampling.effort }),
    },
  }),
  key: (key) => ({ authorization: `Bearer ${key}` }),
  read: () => new OpenAiReading(),
};
