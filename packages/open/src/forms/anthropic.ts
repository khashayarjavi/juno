import { type Answer, type Asked, type Effort, type Form, type RawCall, type Reading, type Sent, type Usage, count, failed, list, table, text } from "./form.js";

/**
 * Anthropic's own form, for a paid key: the Messages API (POST /messages, server-sent events), version 2026-10-21. That
 * version has no temperature and no top_p: how a Claude works is set by its effort alone. (Claude on the operator's plan
 * is engine claude-sdk's, never this form's.)
 */
const VERSION = "2026-10-21";
const LEVELS: Readonly<Record<Effort, string>> = { none: "low", minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };

type Block = Record<string, unknown>;
const POINT = { cache_control: { type: "ephemeral" } };

/** An answer goes back as it came, with its signed thoughts: the provider checks them against what stood before. */
function said(message: Extract<Sent, { role: "assistant" }>): readonly Block[] {
  if (message.kept !== undefined) return list(message.kept) as readonly Block[];
  return [...(message.text === "" ? [] : [{ type: "text", text: message.text }]), ...message.calls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.input }))];
}

/** The messages, with everything between two answers in one, as this form wants a turn's results. */
function messagesOf(messages: readonly Sent[]): readonly { readonly role: string; readonly content: readonly Block[] }[] {
  const turns: { role: "user" | "assistant"; content: Block[] }[] = [];
  for (const message of messages) {
    const role = message.role === "assistant" ? "assistant" : "user";
    const blocks: readonly Block[] = message.role === "assistant" ? said(message) : message.role === "tool" ? [{ type: "tool_result", tool_use_id: message.call, content: message.text === "" ? [] : [{ type: "text", text: message.text }], ...(message.failed ? { is_error: true } : {}) }] : [...(message.media ?? []).map((each) => ({ type: each.kind === "pdf" ? "document" : "image", source: { type: "base64", media_type: each.media, data: each.data }, ...(each.kind === "pdf" ? { title: each.name } : {}) })), { type: "text", text: message.text }];
    if (blocks.length === 0) continue;
    const last = turns.at(-1);
    if (last?.role === role) last.content.push(...blocks);
    else turns.push({ role, content: [...blocks] });
  }
  // What stands before the newest message is read from the provider's cache the next time.
  const last = turns.at(-1);
  const block = last?.content.at(-1);
  if (last?.role === "user" && block !== undefined) last.content.splice(-1, 1, { ...block, ...POINT });
  return turns;
}

class AnthropicReading implements Reading {
  /** Each block of the answer, with a call's input as the words it came in. */
  readonly #blocks = new Map<number, { readonly block: Block; input: string }>();
  #usage: Usage | null = null;
  #end: Answer["end"] = null;

  #count(given: unknown): void {
    if (typeof given !== "object" || given === null) return;
    const usage = table(given);
    const before = this.#usage;
    // The last event may say only what was written; what was read then stands as the first event said.
    this.#usage = {
      tokens_in: usage["input_tokens"] === undefined ? (before?.tokens_in ?? 0) : count(usage["input_tokens"]) + count(usage["cache_creation_input_tokens"]),
      tokens_out: usage["output_tokens"] === undefined ? (before?.tokens_out ?? 0) : count(usage["output_tokens"]),
      tokens_cached: usage["cache_read_input_tokens"] === undefined ? (before?.tokens_cached ?? 0) : count(usage["cache_read_input_tokens"]),
    };
  }

  take(event: Readonly<Record<string, unknown>>): string {
    failed(event);
    const index = typeof event["index"] === "number" ? event["index"] : 0;
    switch (event["type"]) {
      case "message_start":
        this.#count(table(event["message"])["usage"]);
        return "";
      case "content_block_start": {
        const block = { ...table(event["content_block"]) };
        this.#blocks.set(index, { block, input: "" });
        return block["type"] === "text" ? text(block["text"]) : "";
      }
      case "content_block_delta": {
        const held = this.#blocks.get(index);
        if (held === undefined) return "";
        const delta = table(event["delta"]);
        const more = (field: string): string => {
          const words = text(delta[field]);
          held.block[field] = text(held.block[field]) + words;
          return words;
        };
        if (delta["type"] === "text_delta") return more("text");
        if (delta["type"] === "thinking_delta") more("thinking");
        else if (delta["type"] === "signature_delta") more("signature");
        else if (delta["type"] === "input_json_delta") held.input += text(delta["partial_json"]);
        return "";
      }
      case "message_delta": {
        this.#count(event["usage"]);
        const reason = table(event["delta"])["stop_reason"];
        if (typeof reason === "string") this.#end = reason === "max_tokens" || reason === "model_context_window_exceeded" ? "length" : reason === "refusal" ? "withheld" : "done";
        return "";
      }
      default:
        return "";
    }
  }

  answer(): Answer {
    const held = [...this.#blocks.entries()].sort(([a], [b]) => a - b).map(([, each]) => each);
    const calls: RawCall[] = [];
    let whole = true;
    const kept = held.flatMap(({ block, input }): Block[] => {
      if (block["type"] === "text") return text(block["text"]) === "" ? [] : [block];
      if (block["type"] !== "tool_use") return [block];
      const words = input === "" ? JSON.stringify(table(block["input"])) : input;
      calls.push({ id: text(block["id"]), name: text(block["name"]), text: words });
      try {
        return [{ ...block, input: table(JSON.parse(words)) }];
      } catch {
        // Cut off in the middle of a call: what is sent back is made from what was read of it.
        whole = false;
        return [];
      }
    });
    return { text: held.map(({ block }) => (block["type"] === "text" ? text(block["text"]) : "")).join(""), calls, usage: this.#usage, end: this.#end, ...(whole && kept.length > 0 ? { kept } : {}) };
  }
}

export const anthropicForm: Form = {
  name: "anthropic",
  keepsCalls: true,
  ask: ({ model, system, messages, tools, mayCall, sampling }: Asked) => ({
    path: "/messages",
    body: {
      model,
      max_tokens: sampling.output ?? sampling.outputTold,
      system: [{ type: "text", text: system, ...POINT }],
      messages: messagesOf(messages),
      stream: true,
      ...(tools.length === 0 ? {} : { tools: tools.map(({ name, description, input }) => ({ name, description, input_schema: input })), tool_choice: { type: mayCall ? "auto" : "none" } }),
      ...(sampling.effort === null ? {} : { output_config: { effort: LEVELS[sampling.effort] } }),
    },
  }),
  key: (key) => ({ "x-api-key": key, "anthropic-version": VERSION }),
  read: () => new AnthropicReading(),
};
