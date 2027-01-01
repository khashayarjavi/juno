import { displayLine } from "../../journal/src/index.js";
import type { NoteEntry } from "./records.js";

/**
 * THE view of a session's journal notes, as every surface shows them (Phase 1 Increment 1.5 item 2; D-534). A surface
 * (the TUI, later the desktop app) renders these and decides nothing: what a note means, what a proposed file change
 * would do (its diff), and which text may reach a screen are decided here, once (D-413; architecture §3 "no logic lives
 * in a surface").
 *
 * Every text that came from the model, a workspace or the operator is split into lines, and each line has every
 * character a terminal may act on escaped (`displayLine`, D-249), so nothing a model writes can move a cursor, clear a
 * screen or look like JUNO's own words on the operator's terminal.
 */

/** One line of a diff: `+` added, `-` removed, `@` a heading (a file, a hunk). */
export type DiffLine = { readonly op: "+" | "-" | "@"; readonly text: string };

/** What a proposed file change would do: the file (null when it names several), its lines, and how many were cut. */
export type DiffView = { readonly file: string | null; readonly lines: readonly DiffLine[]; readonly hidden: number };

/** How far a step of the model's own list is. */
export const STEP_STATES = ["pending", "in_progress", "completed", "cancelled"] as const;
export type StepState = (typeof STEP_STATES)[number];

export type EntryView =
  | { readonly seq: number; readonly kind: "created"; readonly project: string; readonly engine: string; readonly model: string; readonly profile: string | null; readonly agent: { readonly name: string; readonly title: string; readonly version: string } | null }
  | { readonly seq: number; readonly kind: "run"; readonly run: string; readonly cause: "created" | "resumed"; readonly refused: readonly string[] | null }
  | { readonly seq: number; readonly kind: "input"; readonly lines: readonly string[]; readonly skill?: string; readonly files?: readonly string[] }
  | { readonly seq: number; readonly kind: "text"; readonly lines: readonly string[] }
  | { readonly seq: number; readonly kind: "tool_call"; readonly call: string; readonly tool: string; /** What it is about: its file, command, pattern or address. */ readonly target: string | null; readonly diff: DiffView | null; readonly input_omitted: boolean }
  | { readonly seq: number; readonly kind: "decision"; readonly tool: string; /** The tool as the model names it, where `tool` is the kernel's name for what it may do; absent where `tool` is the model's name already. */ readonly called?: string; readonly decision: string; readonly reason: string | null }
  | { readonly seq: number; readonly kind: "tool_result"; readonly tool: string; readonly called?: string }
  | { readonly seq: number; readonly kind: "usage"; readonly tokens_in: number; readonly tokens_out: number; readonly tokens_cached: number }
  | { readonly seq: number; readonly kind: "park"; readonly reason: string; readonly target: { readonly field: string; readonly value: string } | null }
  | { readonly seq: number; readonly kind: "outcome"; readonly state: string; readonly reason: string | null }
  | { readonly seq: number; readonly kind: "operator"; readonly decision: string; readonly grants: readonly string[] }
  | { readonly seq: number; readonly kind: "values"; readonly values: Readonly<Record<string, string>> }
  | { readonly seq: number; readonly kind: "interruption"; readonly reason: string }
  /** A route worth the operator's attention (Increment 1.6, D-545): a fallback, or a refusal; a plain route shows nothing. */
  | { readonly seq: number; readonly kind: "route"; readonly asked: string; readonly chosen: string | null; readonly why: string }
  | { readonly seq: number; readonly kind: "switched"; readonly model: string; readonly live: boolean }
  | { readonly seq: number; readonly kind: "handoff"; readonly from: string | null; readonly to: string | null }
  /** The operator's undo (Increment 1.7, D-547): its outcome, its reason, and each file put back or removed. */
  /** The skills the model starts with, and the ones left off its list (Phase 2 Increment 2.2). */
  | { readonly seq: number; readonly kind: "skills"; readonly listed: readonly string[]; readonly left_off: readonly string[]; readonly bytes: number }
  /** A file of a skill the kernel let the model open. */
  | { readonly seq: number; readonly kind: "skill"; readonly skill: string; readonly version: string; readonly file: string }
  /** A system's reference document (Phase 2 Increment 2.6): opened, given whole, not given for want of room, or gone. */
  | { readonly seq: number; readonly kind: "document"; readonly title: string; readonly version: string; readonly outcome: string; readonly model: string; readonly need: number; readonly context: number; readonly fits: readonly string[] }
  /** A plugin that failed, was skipped, was turned off, or was sent nothing (Phase 2 Increment 2.5). */
  | { readonly seq: number; readonly kind: "plugin"; readonly plugin: string; readonly outcome: string; readonly why: string }
  /** A plugin's own words: added to the model's instructions, or (with `tool`) shown for a tool's result. */
  | { readonly seq: number; readonly kind: "plugin_words"; readonly plugin: string; readonly tool: string | null; readonly lines: readonly string[]; readonly hidden: number }
  /** What the engine tells him while it works: a wait, a shortened conversation (Phase 3A Increment 3A.9). */
  | { readonly seq: number; readonly kind: "notice"; readonly lines: readonly string[] }
  /** The model's list of steps, whole each time it changes. */
  | { readonly seq: number; readonly kind: "todos"; readonly steps: readonly { readonly text: string; readonly state: StepState }[] }
  | { readonly seq: number; readonly kind: "undo"; readonly outcome: string; readonly reason: string | null; readonly files: readonly { readonly path: string; readonly removed: boolean }[] };

/** How text that is not JUNO's own is written for one kind of screen: as its lines, or on one line. */
export type Words = { readonly lines: (text: string) => string[]; readonly one: (text: string) => string };
const wordsWith = (line: (text: string) => string): Words => {
  const lines = (text: string): string[] => text.split("\n").map(line);
  return { lines, one: (text) => lines(text).join("\\n") };
};

/** For a terminal: every character it may act on is escaped (D-249). */
const TERMINAL = wordsWith(displayLine);

/**
 * What a page may show as it is, where a terminal may not (D-1003): a tab, the zero-width non-joiner between
 * two letters of the Arabic script (the first with its vowel marks), without which Farsi is misspelt, and the joiner inside one emoji. Anywhere else those
 * two show nothing and could make one name look like another, so they stay escaped, as every direction override does.
 * It finds the joiner first and only then looks behind it: looked behind at every place, a long run of marks a model
 * writes would hold the service for minutes.
 */
const ON_A_PAGE = /(\t|\u200c(?<=(?=\p{L})\p{Script=Arabic}\p{M}*\u200c)(?=(?=\p{L})\p{Script=Arabic})|(?<=\p{Extended_Pictographic}\p{Emoji_Modifier}?\uFE0F?)\u200d(?=\p{Extended_Pictographic}))/u;

/** For a page (the desktop app). */
const PAGE = wordsWith((text) => text.split(ON_A_PAGE).map((part, index) => (index % 2 === 1 ? part : displayLine(part))).join(""));

/** THE words of each kind of screen a client may ask for. */
export const SCREENS = Object.freeze({ terminal: TERMINAL, page: PAGE });
export type Screen = keyof typeof SCREENS;

/** Text as lines a terminal may show (D-249). */
export function screenLines(text: string): string[] {
  return TERMINAL.lines(text);
}

const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * THE diff of a proposed call, in the kernel's tool table's terms (D-534): an Edit's old text removed and new text added;
 * a Write's whole content added (what it replaces is not read: the service reads no workspace file); a Patch's own
 * lines, its file headings as headings. Any other tool changes no file, so it has none. At most `maxLines` lines are
 * given; the rest are counted in `hidden`.
 */
export function toolDiff(input: unknown, maxLines: number, words: Words = TERMINAL): DiffView | null {
  if (typeof input !== "object" || input === null) return null;
  const { tool, fields } = input as { tool?: unknown; fields?: unknown };
  if (typeof tool !== "string" || typeof fields !== "object" || fields === null) return null;
  const field = (name: string): string | null => str((fields as Record<string, unknown>)[name]);
  const lines: DiffLine[] = [];
  let file: string | null = null;
  const add = (op: DiffLine["op"], text: string): void => {
    for (const line of words.lines(text)) lines.push({ op, text: line });
  };
  switch (tool) {
    case "Edit": {
      const [old, replacement] = [field("old_string"), field("new_string")];
      if (old === null || replacement === null) return null;
      file = field("file_path");
      if (old !== "") add("-", old);
      if (replacement !== "") add("+", replacement);
      break;
    }
    case "Write": {
      const content = field("content");
      if (content === null) return null;
      file = field("file_path");
      add("+", content);
      break;
    }
    case "Patch": {
      const patch = field("patch_text");
      if (patch === null) return null;
      for (const line of patch.split("\n")) {
        if (line.startsWith("*** Begin Patch") || line.startsWith("*** End Patch") || line === "") continue;
        if (line.startsWith("***") || line.startsWith("@@")) add("@", line);
        else if (line.startsWith("+") || line.startsWith("-")) add(line[0] as "+" | "-", line.slice(1));
        // A context line (a leading space) is not a change.
      }
      break;
    }
    default:
      return null;
  }
  const shown = lines.slice(0, Math.max(0, maxLines));
  return { file: file === null ? null : words.one(file), lines: shown, hidden: lines.length - shown.length };
}

/** The input fields that say what a call is about, for each tool of the kernel's table (D-534), in the order shown. */
const TARGET_FIELDS: Readonly<Record<string, readonly string[]>> = { Read: ["file_path"], Write: ["file_path"], Edit: ["file_path"], Glob: ["pattern", "path"], Grep: ["pattern", "path"], Bash: ["command"], WebFetch: ["url"], WebSearch: ["query"] };

/** THE target of a proposed call (D-664): its file or command, a patch's files, or, for a tool server's tool, what it is given. */
export function toolTarget(input: unknown, words: Words = TERMINAL): string | null {
  if (typeof input !== "object" || input === null) return null;
  const { tool, fields } = input as { tool?: unknown; fields?: unknown };
  if (typeof tool !== "string" || typeof fields !== "object" || fields === null) return null;
  const given = fields as Record<string, unknown>;
  if (tool === "Patch") return words.one([...(str(given["patch_text"]) ?? "").matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(([, file]) => file ?? "").join(", ")) || null;
  if (tool.startsWith("mcp__")) return Object.keys(given).length === 0 ? null : words.one(JSON.stringify(given));
  const named = (Object.hasOwn(TARGET_FIELDS, tool) ? (TARGET_FIELDS[tool] ?? []) : []).flatMap((field) => str(given[field]) ?? []).filter((value) => value !== "");
  return named.length === 0 ? null : words.one(named.join("  "));
}

type EventNote = Readonly<Record<string, unknown>>;

/**
 * Each engine event's view, by the event's type (the contract's `EngineEvent`). An event of a type not here (`done`,
 * which the outcome after it reports) shows nothing of its own.
 */
const EVENT_VIEWS: Readonly<Record<string, (seq: number, event: EventNote, words: Words, maxDiffLines: number) => EntryView>> = {
  text: (seq, event, words) => ({ seq, kind: "text", lines: words.lines(str(event["text"]) ?? "") }),
  tool_call: (seq, event, words, maxDiffLines) => ({ seq, kind: "tool_call", call: words.one(str(event["call"]) ?? ""), tool: toolOf(event, words), target: str(event["target"]) ?? toolTarget(event["input"], words), diff: toolDiff(event["input"], maxDiffLines, words), input_omitted: event["input_omitted"] === true }),
  tool_decision: (seq, event, words) => ({ seq, kind: "decision", tool: toolOf(event, words), ...calledOf(event), decision: words.one(str(event["decision"]) ?? "deny"), reason: reasonOf(event, words) }),
  // Whichever guard decided, he sees one thing: the call was denied, and why (D-664).
  tool_blocked: (seq, event, words) => ({ seq, kind: "decision", tool: toolOf(event, words), ...calledOf(event), decision: "deny", reason: reasonOf(event, words) }),
  skill: (seq, event, words) => ({ seq, kind: "skill", skill: words.one(str(event["skill"]) ?? "?"), version: words.one(str(event["version"]) ?? "?"), file: words.one(str(event["file"]) ?? "?") }),
  tool_result: (seq, event, words) => ({ seq, kind: "tool_result", tool: toolOf(event, words), ...calledOf(event) }),
  notice: (seq, event, words) => ({ seq, kind: "notice", lines: words.lines(str(event["text"]) ?? "") }),
  todos: (seq, event, words) => ({
    seq,
    kind: "todos",
    steps: (Array.isArray(event["todos"]) ? (event["todos"] as unknown[]) : []).map((step) => {
      const { content, status } = (typeof step === "object" && step !== null ? step : {}) as Record<string, unknown>;
      return { text: words.one(str(content) ?? ""), state: STEP_STATES.find((known) => known === status) ?? "pending" };
    }),
  }),
  usage: (seq, event) => ({ seq, kind: "usage", tokens_in: num(event["tokens_in"]), tokens_out: num(event["tokens_out"]), tokens_cached: num(event["tokens_cached"]) }),
  parked: (seq, event, words) => {
    const target = event["target"];
    const named = typeof target === "object" && target !== null ? (target as Record<string, unknown>) : null;
    const [field, value] = [str(named?.["field"]), str(named?.["value"])];
    return { seq, kind: "park", reason: reasonOf(event, words) ?? "parked", target: field === null || value === null ? null : { field: words.one(field), value: words.one(value) } };
  },
};

function toolOf(event: EventNote, words: Words): string {
  return words.one(str(event["tool"]) ?? "unknown");
}

/**
 * The tool each capability of the kernel's tool table is for, as the model names it. The table is the kernel's own
 * (`packages/mediated`), which this layer does not import; `page-api.test.ts` holds the two together.
 */
export const CALLED: Readonly<Record<string, string>> = Object.freeze({ "cc.read": "Read", "cc.glob": "Glob", "cc.grep": "Grep", "cc.write": "Write", "cc.edit": "Edit", "cc.patch": "Patch", "cc.todo": "TodoWrite", "cc.webfetch": "WebFetch", "cc.websearch": "WebSearch", "cc.bash": "Bash" });

/** The kernel narrows an ability by a further word (`cc.bash.read`): it is the same tool's. */
function calledOf(event: EventNote): { readonly called?: string } {
  const ability = (str(event["tool"]) ?? "").split(".").slice(0, 2).join(".");
  return Object.hasOwn(CALLED, ability) ? { called: CALLED[ability] ?? "" } : {};
}

function reasonOf(event: EventNote, words: Words): string | null {
  const reason = str(event["reason"]);
  return reason === null ? null : words.one(reason);
}

/** A journalled route's view (D-545): shown only when it fell back or chose nothing. */
function routeView(seq: number, route: Readonly<Record<string, unknown>>, words: Words): EntryView | null {
  const key = (value: unknown): string | null => {
    if (typeof value !== "object" || value === null) return null;
    const { engine, model } = value as Record<string, unknown>;
    return typeof engine === "string" && typeof model === "string" ? words.one(`${engine}/${model}`) : null;
  };
  const chosen = key(route["chosen"]);
  if (chosen !== null && route["fallback"] !== true) return null;
  const refusals = Array.isArray(route["refusals"]) ? (route["refusals"] as unknown[]) : [];
  const why = refusals.map((refusal) => `${key(refusal) ?? "?"}: ${str((refusal as Record<string, unknown> | null)?.["reason"]) ?? "?"}`).join("; ");
  return { seq, kind: "route", asked: key(route["asked"]) ?? "?", chosen, why: words.one(why) };
}

/**
 * THE view of one note (D-413): what a surface shows for it, or null for a note that shows nothing of its own (an
 * engine's `done`, which the outcome after it reports; a session's listing in the index).
 */
export function entryView(entry: NoteEntry, maxDiffLines: number, words: Words = TERMINAL): EntryView | null {
  const { seq, note } = entry;
  switch (note.type) {
    case "service_session":
      return { seq, kind: "created", project: note.project, engine: words.one(note.engine), model: words.one(note.model), profile: note.profile === null ? null : words.one(note.profile), agent: note.agent === undefined ? null : { name: note.agent.name, title: words.one(note.agent.title), version: note.agent.version } };
    case "service_run":
      return { seq, kind: "run", run: note.run, cause: note.cause, refused: note.refused === null ? null : words.lines(note.refused) };
    case "service_input":
      return { seq, kind: "input", lines: note.skill === undefined || note.text !== "" ? words.lines(note.text) : [], ...(note.skill === undefined ? {} : { skill: words.one(note.skill.name) }), ...(note.files === undefined ? {} : { files: note.files.map(({ name }) => words.one(name)) }) };
    case "service_skills":
      return note.listed.length + note.left_off.length === 0 ? null : { seq, kind: "skills", listed: note.listed.map(({ name }) => words.one(name)), left_off: note.left_off.map(({ name }) => words.one(name)), bytes: note.bytes };
    case "service_document":
      return { seq, kind: "document", title: words.one(note.title), version: words.one(note.version), outcome: note.outcome, model: words.one(note.model), need: note.need, context: note.context, fits: note.fits.map(words.one) };
    case "service_plugin":
      return { seq, kind: "plugin", plugin: note.plugin, outcome: note.outcome, why: words.one(note.why) };
    case "service_plugin_words": {
      const lines = words.lines(note.text);
      return { seq, kind: "plugin_words", plugin: note.plugin, tool: note.tool === null ? null : words.one(note.tool), lines: lines.slice(0, maxDiffLines), hidden: Math.max(0, lines.length - maxDiffLines) };
    }
    case "service_outcome":
      return { seq, kind: "outcome", state: note.state, reason: note.reason === null ? null : words.one(note.reason) };
    case "service_decision":
      return { seq, kind: "operator", decision: note.decision, grants: note.grants.map(words.one) };
    case "service_values":
      return { seq, kind: "values", values: Object.fromEntries(Object.entries(note.values).map(([id, value]) => [words.one(id), words.one(JSON.stringify(value) ?? "null")])) };
    case "service_interrupted":
      return { seq, kind: "interruption", reason: words.one(note.reason) };
    case "service_route":
      return routeView(seq, note.route, words);
    case "service_switched":
      return { seq, kind: "switched", model: words.one(note.model), live: note.live };
    case "service_renamed":
      return null;
    case "service_handoff":
      return { seq, kind: "handoff", from: note.from ?? null, to: note.to ?? null };
    case "service_undo":
      return { seq, kind: "undo", outcome: note.outcome, reason: note.reason === null ? null : words.one(note.reason), files: note.files.map((file) => ({ path: words.one(file.path), removed: file.removed })) };
    case "service_event": {
      const view = Object.hasOwn(EVENT_VIEWS, note.event.type) ? EVENT_VIEWS[note.event.type] : undefined;
      return view === undefined ? null : view(seq, note.event, words, maxDiffLines);
    }
    default:
      return null;
  }
}
