/**
 * JSON with comments (D-483): the configuration file format. JSON as `JSON.parse` reads it, plus `//` line comments and
 * `/* *\/` block comments, which are blanked (each character replaced by a space, line breaks kept) before the text is
 * parsed, so every position `JSON.parse` reports is the position in the operator's own file. A key written twice in one
 * object is refused, where `JSON.parse` would silently keep the last (fail closed).
 */

export type JsoncResult = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: string };

/** Line and column (each from 1) of a position in `text`. */
function lineColumn(text: string, position: number): string {
  const before = text.slice(0, position);
  const line = before.split("\n").length;
  const column = position - before.lastIndexOf("\n");
  return `line ${String(line)}, column ${String(column)}`;
}

/**
 * The text with its comments blanked, or the reason it cannot be read: an unterminated comment or string, or a key
 * written twice in one object. One pass over the text, which tracks strings (a comment marker inside a string is text),
 * and the objects and arrays it is in, so it knows each object's keys.
 */
function blank(text: string): { readonly text: string } | { readonly reason: string } {
  const out: string[] = [];
  const stack: ({ readonly kind: "object"; readonly keys: Set<string> } | { readonly kind: "array" })[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? "";
    const next = text[index + 1] ?? "";
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") {
        out.push(text[index] === "\r" ? "\r" : " ");
        index += 1;
      }
      continue;
    }
    if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      if (end < 0) return { reason: `a comment that starts at ${lineColumn(text, index)} never ends` };
      for (let at = index; at < end + 2; at += 1) out.push(text[at] === "\n" || text[at] === "\r" ? (text[at] ?? "") : " ");
      index = end + 2;
      continue;
    }
    if (char === '"') {
      const start = index;
      index += 1;
      while (index < text.length && text[index] !== '"') {
        if (text[index] === "\n") return { reason: `a string that starts at ${lineColumn(text, start)} never ends on its line` };
        index += text[index] === "\\" ? 2 : 1;
      }
      if (index >= text.length) return { reason: `a string that starts at ${lineColumn(text, start)} never ends` };
      index += 1;
      const literal = text.slice(start, index);
      out.push(literal);
      // A string followed by a colon, inside an object, is that object's key.
      let after = index;
      while (after < text.length && /\s/.test(text[after] ?? "")) after += 1;
      const top = stack.at(-1);
      if (text[after] === ":" && top?.kind === "object") {
        let key: string;
        try {
          key = JSON.parse(literal) as string;
        } catch {
          return { reason: `the key at ${lineColumn(text, start)} is not a valid string` };
        }
        if (top.keys.has(key)) return { reason: `the key ${literal} is written twice in one object (the second at ${lineColumn(text, start)}); write it once` };
        top.keys.add(key);
      }
      continue;
    }
    if (char === "{") stack.push({ kind: "object", keys: new Set() });
    else if (char === "[") stack.push({ kind: "array" });
    else if (char === "}" || char === "]") stack.pop();
    out.push(char);
    index += 1;
  }
  return { text: out.join("") };
}

/** THE reading of a configuration file's text: its value, or why it cannot be read, with the line and column. */
export function parseJsonc(text: string): JsoncResult {
  const blanked = blank(text);
  if ("reason" in blanked) return { ok: false, reason: blanked.reason };
  try {
    return { ok: true, value: JSON.parse(blanked.text) as unknown };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const position = /at position (\d+)/.exec(message)?.[1];
    const where = position === undefined ? "" : ` (${lineColumn(text, Number(position))})`;
    return { ok: false, reason: `it is not valid JSON${where}: ${message.replace(/ at position \d+.*$/, "")}` };
  }
}
