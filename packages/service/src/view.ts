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

export type EntryView =
  | { readonly seq: number; readonly kind: "created"; readonly project: string; readonly engine: string; readonly model: string; readonly profile: string | null }
  | { readonly seq: number; readonly kind: "run"; readonly run: string; readonly cause: "created" | "resumed"; readonly refused: readonly string[] | null }
  | { readonly seq: number; readonly kind: "input"; readonly lines: readonly string[] }
  | { readonly seq: number; readonly kind: "text"; readonly lines: readonly string[] }
  | { readonly seq: number; readonly kind: "tool_call"; readonly call: string; readonly tool: string; readonly diff: DiffView | null; readonly input_omitted: boolean }
  | { readonly seq: number; readonly kind: "decision"; readonly tool: string; readonly decision: string; readonly reason: string | null }
  | { readonly seq: number; readonly kind: "tool_result"; readonly tool: string }
  | { readonly seq: number; readonly kind: "usage"; readonly tokens_in: number; readonly tokens_out: number; readonly tokens_cached: number }
  | { readonly seq: number; readonly kind: "parked"; readonly reason: string; readonly target: { readonly field: string; readonly value: string } | null }
  | { readonly seq: number; readonly kind: "outcome"; readonly state: string; readonly reason: string | null }
  | { readonly seq: number; readonly kind: "operator"; readonly decision: string; readonly grants: readonly string[] }
  | { readonly seq: number; readonly kind: "values"; readonly values: Readonly<Record<string, string>> }
  | { readonly seq: number; readonly kind: "interrupted"; readonly reason: string };

/** Text as lines a screen may show (D-249). */
export function screenLines(text: string): string[] {
  return text.split("\n").map(displayLine);
}

const one = (text: string): string => screenLines(text).join("\\n");
const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * THE diff of a proposed call, in the kernel's tool table's terms (D-534): an Edit's old text removed and new text added;
 * a Write's whole content added (what it replaces is not read: the service reads no workspace file); a Patch's own
 * lines, its file headings as headings. Any other tool changes no file, so it has none. At most `maxLines` lines are
 * given; the rest are counted in `hidden`.
 */
export function toolDiff(input: unknown, maxLines: number): DiffView | null {
  if (typeof input !== "object" || input === null) return null;
  const { tool, fields } = input as { tool?: unknown; fields?: unknown };
  if (typeof tool !== "string" || typeof fields !== "object" || fields === null) return null;
  const field = (name: string): string | null => str((fields as Record<string, unknown>)[name]);
  const lines: DiffLine[] = [];
  let file: string | null = null;
  const add = (op: DiffLine["op"], text: string): void => {
    for (const line of screenLines(text)) lines.push({ op, text: line });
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
  return { file: file === null ? null : one(file), lines: shown, hidden: lines.length - shown.length };
}

type EventNote = Readonly<Record<string, unknown>>;

/**
 * Each engine event's view, by the event's type (the contract's `EngineEvent`). An event of a type not here (`done`,
 * which the outcome after it reports) shows nothing of its own.
 */
const EVENT_VIEWS: Readonly<Record<string, (seq: number, event: EventNote, maxDiffLines: number) => EntryView>> = {
  text: (seq, event) => ({ seq, kind: "text", lines: screenLines(str(event["text"]) ?? "") }),
  tool_call: (seq, event, maxDiffLines) => ({ seq, kind: "tool_call", call: one(str(event["call"]) ?? ""), tool: toolOf(event), diff: toolDiff(event["input"], maxDiffLines), input_omitted: event["input_omitted"] === true }),
  tool_decision: (seq, event) => ({ seq, kind: "decision", tool: toolOf(event), decision: one(str(event["decision"]) ?? "deny"), reason: reasonOf(event) }),
  tool_result: (seq, event) => ({ seq, kind: "tool_result", tool: toolOf(event) }),
  usage: (seq, event) => ({ seq, kind: "usage", tokens_in: num(event["tokens_in"]), tokens_out: num(event["tokens_out"]), tokens_cached: num(event["tokens_cached"]) }),
  parked: (seq, event) => {
    const target = event["target"];
    const named = typeof target === "object" && target !== null ? (target as Record<string, unknown>) : null;
    const [field, value] = [str(named?.["field"]), str(named?.["value"])];
    return { seq, kind: "parked", reason: reasonOf(event) ?? "parked", target: field === null || value === null ? null : { field: one(field), value: one(value) } };
  },
};

function toolOf(event: EventNote): string {
  return one(str(event["tool"]) ?? "unknown");
}

function reasonOf(event: EventNote): string | null {
  const reason = str(event["reason"]);
  return reason === null ? null : one(reason);
}

/**
 * THE view of one note (D-413): what a surface shows for it, or null for a note that shows nothing of its own (an
 * engine's `done`, which the outcome after it reports; a session's listing in the index).
 */
export function entryView(entry: NoteEntry, maxDiffLines: number): EntryView | null {
  const { seq, note } = entry;
  switch (note.type) {
    case "service_session":
      return { seq, kind: "created", project: note.project, engine: one(note.engine), model: one(note.model), profile: note.profile === null ? null : one(note.profile) };
    case "service_run":
      return { seq, kind: "run", run: note.run, cause: note.cause, refused: note.refused === null ? null : screenLines(note.refused) };
    case "service_input":
      return { seq, kind: "input", lines: screenLines(note.text) };
    case "service_outcome":
      return { seq, kind: "outcome", state: note.state, reason: note.reason === null ? null : one(note.reason) };
    case "service_decision":
      return { seq, kind: "operator", decision: note.decision, grants: note.grants.map(one) };
    case "service_values":
      return { seq, kind: "values", values: Object.fromEntries(Object.entries(note.values).map(([id, value]) => [one(id), one(JSON.stringify(value) ?? "null")])) };
    case "service_interrupted":
      return { seq, kind: "interrupted", reason: one(note.reason) };
    case "service_event": {
      const view = Object.hasOwn(EVENT_VIEWS, note.event.type) ? EVENT_VIEWS[note.event.type] : undefined;
      return view === undefined ? null : view(seq, note.event, maxDiffLines);
    }
    default:
      return null;
  }
}
