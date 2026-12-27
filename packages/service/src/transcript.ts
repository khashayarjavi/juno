import type { NoteEntry } from "./records.js";
import { toolTarget } from "./view.js";

/**
 * THE words in which a conversation is handed to a model that has not heard it (D-413; D-544, D-766): what the operator
 * wrote, what the model answered and each tool it used, in order, each a line `operator: ...`, `model: ...` or
 * `tool: ...`. The newest are kept whole up to `bytes` (UTF-8), the oldest left out first, with a count of them. A line
 * that is longer than the whole room, such as a pasted file, keeps its end.
 */
export function transcript(entries: readonly NoteEntry[], bytes: number): string {
  const lines: string[] = [];
  for (const { note } of entries) {
    if (note.type === "service_input") lines.push(`operator: ${note.skill === undefined ? "" : `(with the skill ${note.skill.name}) `}${note.files === undefined ? "" : `(with the files ${note.files.map(({ name }) => name).join(", ")}) `}${note.text}`);
    if (note.type !== "service_event") continue;
    const { type, text, tool, input } = note.event as { readonly type: string; readonly text?: unknown; readonly tool?: unknown; readonly input?: unknown };
    if (type === "text" && typeof text === "string") lines.push(`model: ${text}`);
    if (type === "tool_call" && typeof tool === "string") lines.push(["tool:", tool, toolTarget(input) ?? ""].join(" ").trimEnd());
  }
  const kept: string[] = [];
  let used = 0;
  for (const line of lines.toReversed()) {
    const size = Buffer.byteLength(line, "utf8") + 1;
    if (used + size > bytes) {
      if (size > bytes && bytes > used) kept.unshift(endOf(line, bytes - used));
      break;
    }
    kept.unshift(line);
    used += size;
  }
  const dropped = lines.length - kept.length;
  return [...(dropped === 0 ? [] : [`(${String(dropped)} earlier line(s) left out)`]), ...kept].join("\n");
}

/** The end of `line` in at most `bytes`, beginning at a whole character. */
function endOf(line: string, bytes: number): string {
  const all = Buffer.from(line, "utf8");
  let at = all.length - bytes;
  while (at < all.length && ((all[at] ?? 0) & 0xc0) === 0x80) at += 1;
  return `(...) ${all.subarray(at).toString("utf8")}`;
}
