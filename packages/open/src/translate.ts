import { isAbsolute, resolve } from "node:path";

/**
 * OpenCode's tool calls, in the terms of the kernel's tool table (Phase 0 Increment 0.5; D-499). Engine `open` is judged
 * by the same judgement as Claude Code's calls (mode C, `MediatedSessions.preToolUse`; its table: Read, Glob, Grep,
 * Write, Edit, Patch, TodoWrite, WebFetch, WebSearch, Bash, Phase 1 Increment 1.4, D-525), so a call of OpenCode's is
 * translated, field by field, into the table's terms, and what runs is translated back from what the kernel judged. The
 * translation decides nothing: anything it does not know reaches the kernel in a form the kernel refuses.
 *   - A tool not in `TRANSLATIONS` keeps its name behind the prefix `opencode:`, which no table entry and no MCP name
 *     (`mcp__`) can carry: the kernel refuses it as an unknown capability.
 *   - A field not in its tool's map keeps its name behind the same prefix: the table refuses an unknown field. It can
 *     never land on a field the table judges (a model's `file_path` beside `path` is judged as `opencode:file_path`).
 *   - A path field is made absolute against the session's working folder, which is where OpenCode resolves it; on an
 *     allow, OpenCode is handed the absolute path the kernel judged, so it runs exactly that.
 *   - A tool of the session's own tool server (Phase 2 Increment 2.4) is OpenCode's `<server>_<tool>`; it reaches the
 *     kernel as `mcp__<server>__<tool>`, its input whole, and the kernel refuses each it did not register.
 * Tool names and fields are OpenCode 2.5.1's, read from the tool definitions its server sends the model (2026-12-13;
 * `grep`, `patch`, `websearch` 2026-12-17; `todowrite` from the program's own schema: 2.5.1 does not offer it to the
 * default agent).
 */

type Translation = {
  /** The tool table's name for it. */
  readonly tool: string;
  /** OpenCode's field → the table's field. */
  readonly fields: Readonly<Record<string, string>>;
  /** The table's fields that are paths, made absolute against the working folder. */
  readonly paths: readonly string[];
  /** A path field OpenCode defaults to the working folder when it is absent: the kernel judges the folder. */
  readonly defaultsToFolder?: string;
};

export const TRANSLATIONS: Readonly<Record<string, Translation>> = Object.freeze({
  // `read` also lists a directory (its path names one); the table reads either as the tree at that path (D-525).
  read: { tool: "Read", fields: { path: "file_path", offset: "offset", limit: "limit" }, paths: ["file_path"] },
  glob: { tool: "Glob", fields: { pattern: "pattern", path: "path", hidden: "hidden", limit: "limit" }, paths: ["path"], defaultsToFolder: "path" },
  grep: { tool: "Grep", fields: { pattern: "pattern", path: "path", include: "glob", literal: "literal", caseSensitive: "case_sensitive", limit: "head_limit" }, paths: ["path"], defaultsToFolder: "path" },
  write: { tool: "Write", fields: { path: "file_path", content: "content" }, paths: ["file_path"] },
  edit: { tool: "Edit", fields: { path: "file_path", oldString: "old_string", newString: "new_string", replaceAll: "replace_all" }, paths: ["file_path"] },
  // The paths inside a patch are read by the kernel (D-527); on an allow it is handed the patch written with absolute paths.
  patch: { tool: "Patch", fields: { patchText: "patch_text" }, paths: [] },
  todowrite: { tool: "TodoWrite", fields: { todos: "todos" }, paths: [] },
  webfetch: { tool: "WebFetch", fields: { url: "url", format: "format", timeout: "timeout" }, paths: [] },
  websearch: { tool: "WebSearch", fields: { query: "query" }, paths: [] },
  shell: { tool: "Bash", fields: { command: "command", timeout: "timeout", background: "run_in_background" }, paths: [] },
});

/** The prefix of a tool or field the table does not know. */
export const UNTRANSLATED = "opencode:";

/** One tool call as OpenCode hands it to the governor plugin (`execute.before`). */
export type OpenCall = { readonly tool: string; readonly input: unknown };

export type Translated = {
  /** The table's tool name, or `opencode:<tool>`. */
  readonly tool_name: string;
  readonly tool_input: Readonly<Record<string, unknown>>;
};

/** The tool server's own name of a tool OpenCode calls `<server>_<tool>` (observed on 2.5.1, 2026-12-22), or null. */
function servedTool(tool: string, server: string | null): string | null {
  return server !== null && tool.startsWith(`${server}_`) ? tool.slice(server.length + 1) : null;
}

/** An OpenCode call in the table's terms. A non-object input is judged as an empty one (the table refuses it). */
export function toKernel(call: OpenCall, folder: string, server: string | null = null): Translated {
  const input = typeof call.input === "object" && call.input !== null && !Array.isArray(call.input) ? (call.input as Record<string, unknown>) : {};
  const served = servedTool(call.tool, server);
  if (served !== null) return { tool_name: `mcp__${String(server)}__${served}`, tool_input: { ...input } };
  const translation = Object.hasOwn(TRANSLATIONS, call.tool) ? TRANSLATIONS[call.tool] : undefined;
  if (translation === undefined) return { tool_name: `${UNTRANSLATED}${call.tool}`, tool_input: { ...input } };
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(input)) {
    const named = Object.hasOwn(translation.fields, field) ? translation.fields[field] : undefined;
    out[named ?? `${UNTRANSLATED}${field}`] = value;
  }
  if (translation.defaultsToFolder !== undefined && !(translation.defaultsToFolder in out)) out[translation.defaultsToFolder] = folder;
  for (const path of translation.paths) {
    const value = out[path];
    if (typeof value === "string" && !isAbsolute(value)) out[path] = resolve(folder, value);
  }
  return { tool_name: translation.tool, tool_input: out };
}

/**
 * What OpenCode runs for an allowed call: the input the kernel judged, back in OpenCode's terms. Null when it cannot be
 * translated back (a field with no OpenCode name), so the call is denied rather than run as something else.
 */
export function fromKernel(tool: string, judged: Readonly<Record<string, unknown>>, server: string | null = null): Record<string, unknown> | null {
  if (servedTool(tool, server) !== null) return { ...judged };
  const translation = Object.hasOwn(TRANSLATIONS, tool) ? TRANSLATIONS[tool] : undefined;
  if (translation === undefined) return null;
  const back = new Map(Object.entries(translation.fields).map(([open, table]) => [table, open]));
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(judged)) {
    const named = back.get(field);
    // The table's Bash `description` has no OpenCode field; it is a label, never part of what runs.
    if (named === undefined) {
      if (translation.tool === "Bash" && field === "description") continue;
      return null;
    }
    out[named] = value;
  }
  return out;
}
