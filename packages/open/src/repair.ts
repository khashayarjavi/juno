import type { Offered, RawCall } from "./forms/form.js";
import { WORDS, ofCall } from "./words.js";

/**
 * What a weak model writes wrongly (Phase 3A Increment 3A.9): THE reading of a model's calls (D-413). A form that has only
 * one meaning is put right: broken JSON around whole values, another common name for a tool or a field, a number written as
 * text, a call written as text. What has none is sent back to the model with what is wrong, and never runs. A
 * field nobody knows goes on as it is: the kernel refuses it (P4), and the model is told what it has.
 */
export type Read = { readonly id: string; readonly name: string; readonly input: Readonly<Record<string, unknown>>; /** It was put right. */ readonly repaired: boolean; /** Why it cannot run, for the model; null when the kernel may be asked. */ readonly wrong: string | null };

type Table = Record<string, unknown>;
const isTable = (value: unknown): value is Table => typeof value === "object" && value !== null && !Array.isArray(value);
const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The one JSON object `text` was meant to be, or why it is none. */
export function objectOf(text: string): { readonly value: Table; readonly repaired: boolean } | { readonly why: string } {
  const bare = text.trim();
  if (bare === "") return { value: {}, repaired: false };
  const read = (words: string): unknown => {
    try {
      let value: unknown = JSON.parse(words);
      // The object's text, written as a text once more.
      if (typeof value === "string") value = JSON.parse(value);
      return value;
    } catch {
      return undefined;
    }
  };
  const first = read(bare);
  if (isTable(first)) return { value: first, repaired: bare.startsWith('"') };
  for (const words of [unfenced(bare), mended(unfenced(bare))]) {
    const value = read(words);
    if (isTable(value)) return { value, repaired: true };
  }
  try {
    JSON.parse(bare);
    return { why: "it is not an object" };
  } catch (error: unknown) {
    return { why: error instanceof Error ? error.message.slice(0, 200) : "it is not JSON" };
  }
}

const FENCE = "```";

/** Without the fence or the words a model put around it. */
function unfenced(text: string): string {
  const opens = text.indexOf(FENCE);
  const closes = opens === -1 ? -1 : text.indexOf(FENCE, opens + FENCE.length);
  const fence = closes === -1 ? text : text.slice(opens + FENCE.length, closes);
  const start = fence.indexOf("{");
  return start < 0 ? fence : fence.slice(start).trim();
}

/**
 * Line breaks written as they are inside a text, a comma before a closing bracket, a word more after the end. Nothing is
 * closed that was left open: what was cut off is not guessed at.
 */
function mended(text: string): string {
  let out = "";
  let inside = false;
  let depth = 0;
  for (let at = 0; at < text.length; at += 1) {
    const sign = text[at] ?? "";
    if (inside) {
      if (sign === "\\") {
        const next = text[at + 1] ?? "";
        // A \ that starts no escape of JSON's (a Windows path, a pattern) is the sign itself.
        out += /["\\/bfnrtu]/.test(next) ? sign + next : `\\\\${next}`;
        at += 1;
      } else if (sign === "\n") out += "\\n";
      else if (sign === "\r") out += "\\r";
      else if (sign === "\t") out += "\\t";
      else {
        if (sign === '"') inside = false;
        out += sign;
      }
      continue;
    }
    if (sign === '"') inside = true;
    if (sign === "," && /^\s*[}\]]/.test(text.slice(at + 1))) continue;
    if (sign === "{" || sign === "[") depth += 1;
    out += sign;
    if (sign === "}" || sign === "]") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return out;
}

/** A value as its field wants it, where what was written can mean nothing else. */
function valueOf(value: unknown, schema: unknown): unknown {
  const type = isTable(schema) ? schema["type"] : undefined;
  if (typeof value === "string") {
    if ((type === "integer" || type === "number") && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value);
    if (type === "boolean" && /^(true|false)$/i.test(value.trim())) return value.trim().toLowerCase() === "true";
    if (type === "array" || type === "object") {
      try {
        const read: unknown = JSON.parse(value);
        if (type === "array" ? Array.isArray(read) : isTable(read)) return valueOf(read, schema);
      } catch {
        return value;
      }
    }
    return value;
  }
  if (type === "array" && Array.isArray(value) && isTable(schema)) return value.map((item) => fieldsOf(item, schema["items"], WORDS.aliases.fields["Edit"] ?? {}));
  if (type === "string" && (typeof value === "number" || typeof value === "boolean")) return String(value);
  return value;
}

/** An object's fields under the names its schema has, each value as its field wants it. An empty value for a field nobody needs is left out. */
function fieldsOf(value: unknown, schema: unknown, aliases: Readonly<Record<string, string>>): unknown {
  if (!isTable(value) || !isTable(schema) || !isTable(schema["properties"])) return value;
  const known = schema["properties"];
  const required = Array.isArray(schema["required"]) ? schema["required"] : [];
  const byPlain = new Map(Object.keys(known).map((name) => [plain(name), name]));
  const out: Table = {};
  for (const [name, given] of Object.entries(value)) {
    const named = Object.hasOwn(known, name) ? name : (byPlain.get(plain(name)) ?? aliases[plain(name)]);
    const field = named === undefined || !Object.hasOwn(known, named) || (named !== name && Object.hasOwn(value, named)) ? name : named;
    if (given === null && Object.hasOwn(known, field) && !required.includes(field)) continue;
    out[field] = Object.hasOwn(known, field) ? valueOf(given, known[field]) : given;
  }
  return out;
}

/** What is wrong with `value` for a schema of JUNO's own tools, or null. Unknown fields are the kernel's to refuse. */
function wrongWith(value: unknown, schema: unknown, at = ""): string | null {
  if (!isTable(schema)) return null;
  const where = at === "" ? "its input" : at;
  const type = schema["type"];
  const right = type === "string" ? typeof value === "string" : type === "boolean" ? typeof value === "boolean" : type === "integer" ? Number.isInteger(value) : type === "number" ? typeof value === "number" : type === "array" ? Array.isArray(value) : type === "object" ? isTable(value) : true;
  if (!right) return `${where} must be ${type === "integer" ? "a whole number" : type === "array" ? "a list" : type === "object" ? "an object" : `a ${String(type)}`}`;
  if (Array.isArray(schema["enum"]) && !schema["enum"].includes(value)) return `${where} must be one of ${schema["enum"].join(", ")}`;
  if (typeof schema["minimum"] === "number" && typeof value === "number" && value < schema["minimum"]) return `${where} must be ${String(schema["minimum"])} or more`;
  if (Array.isArray(value)) {
    if (typeof schema["minItems"] === "number" && value.length < schema["minItems"]) return `${where} is empty`;
    for (const [index, item] of value.entries()) {
      const wrong = wrongWith(item, schema["items"], `${where}[${String(index)}]`);
      if (wrong !== null) return wrong;
    }
  }
  if (!isTable(value) || !isTable(schema["properties"])) return null;
  for (const name of Array.isArray(schema["required"]) ? schema["required"] : []) if (typeof name === "string" && value[name] === undefined) return `${at === "" ? "" : `${at}.`}${name} is missing`;
  for (const [name, each] of Object.entries(schema["properties"])) {
    const wrong = value[name] === undefined ? null : wrongWith(value[name], each, at === "" ? name : `${at}.${name}`);
    if (wrong !== null) return wrong;
  }
  return null;
}

/** One call, read. `own`: the names of JUNO's own tools; another's input is its server's to judge. `cut`: the answer ended in the middle of it. */
export function readCall(call: RawCall, tools: readonly Offered[], own: ReadonlySet<string>, cut: boolean): Read {
  const names = tools.map(({ name }) => name).join(", ");
  const wanted = plain(call.name);
  const tool = tools.find(({ name }) => name === call.name) ?? tools.find(({ name }) => plain(name) === wanted) ?? tools.find(({ name }) => name === WORDS.aliases.tools[wanted]);
  const name = tool?.name ?? call.name;
  if (wanted === "") return { id: call.id, name: call.name, input: {}, repaired: false, wrong: ofCall("not_named", { tools: names }) };
  const read = objectOf(call.text);
  if ("why" in read) return { id: call.id, name, input: {}, repaired: false, wrong: cut ? ofCall("cut") : ofCall("not_json", { why: read.why }) };
  if (tool === undefined || !own.has(name)) return { id: call.id, name, input: read.value, repaired: read.repaired || name !== call.name, wrong: null };
  const input = fieldsOf(read.value, tool.input, WORDS.aliases.fields[name] ?? {}) as Table;
  const wrong = wrongWith(input, tool.input);
  const fields = Object.keys(isTable(tool.input["properties"]) ? tool.input["properties"] : {}).join(", ");
  return { id: call.id, name, input, repaired: read.repaired || name !== call.name || JSON.stringify(input) !== JSON.stringify(read.value), wrong: wrong === null ? null : cut ? ofCall("cut") : ofCall("wrong_input", { why: wrong, tool: name, fields }) };
}

/** How a model writes a call into its answer: between which signs, and whether the last end counts or the next. */
const WRITTEN = [
  { opens: "<tool_call>", closes: "</tool_call>", last: false },
  { opens: "<|tool_call|>", closes: "<|/tool_call|>", last: false },
  { opens: "[TOOL_CALLS]", closes: "]", last: true },
] as const;

/** `text` without what `take` took of the words between each pair of signs. It is read through once, whatever a model wrote. */
function without(text: string, { opens, closes, last }: (typeof WRITTEN)[number], take: (words: string) => boolean): string {
  let kept = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf(opens, at);
    const end = start === -1 ? -1 : last ? text.lastIndexOf(closes) : text.indexOf(closes, start + opens.length);
    if (end < start + opens.length) return kept + text.slice(at);
    // With a list the end belongs to the words; with a tag it does not.
    const words = text.slice(start + opens.length, last ? end + closes.length : end).trim();
    if (last && !words.startsWith("[")) return kept + text.slice(at);
    const after = end + closes.length;
    kept += text.slice(at, take(words) ? start : after);
    at = after;
  }
}

/**
 * Calls a model wrote into its answer as text, where its server did not read them: Hermes' and Mistral's forms, or an
 * answer that is nothing but one JSON object naming a tool it has. Null when there is none.
 */
export function writtenCalls(answer: string, tools: readonly Offered[]): { readonly text: string; readonly calls: readonly RawCall[] } | null {
  const calls: RawCall[] = [];
  const take = (words: string): boolean => {
    const read = words.startsWith("[") ? safely(words) : objectOf(words);
    const found = Array.isArray(read) ? read : isTable(read) && isTable(read["value"]) ? [read["value"]] : [];
    const good = found.filter(isTable).flatMap((each): RawCall[] => {
      const about = isTable(each["function"]) ? each["function"] : each;
      const name = about["name"] ?? about["tool"];
      const input = about["arguments"] ?? about["parameters"] ?? about["input"];
      return typeof name === "string" && input !== undefined ? [{ id: "", name, text: typeof input === "string" ? input : JSON.stringify(input) }] : [];
    });
    calls.push(...good);
    return good.length > 0;
  };
  let text = answer;
  for (const form of WRITTEN) text = without(text, form, take);
  if (calls.length === 0) {
    const whole = /^\s*(?:```(?:json)?\s*)?(\{[\s\S]*\})(?:\s*```)?\s*$/.exec(answer)?.[1];
    const names = new Set(tools.map(({ name }) => plain(name)));
    if (whole === undefined || !take(whole) || !calls.every(({ name }) => names.has(plain(name)))) return null;
    text = "";
  }
  return { text: text.trim(), calls };
}

function safely(words: string): unknown {
  try {
    return JSON.parse(words);
  } catch {
    return null;
  }
}
