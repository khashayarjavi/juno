import type { LoadedDocument } from "./extensions.js";
import type { NoteEntry, ServiceNote } from "./records.js";

/**
 * A system's reference documents in a session (layer L5; Phase 2 Increment 2.6 item 2), whichever engine runs it. An
 * engine's own reading tool cuts a long file, so a document is never read through it: the model opens the document, and
 * at the end of that turn JUNO puts the whole text, unchanged, in the session's standing instructions and has it go on.
 */

export type DocumentNote = Extract<ServiceNote, { type: "service_document" }>;

/** A document as its notes and its files name it. */
export function documentKey({ system, name, hash }: Pick<LoadedDocument, "system" | "name" | "hash">): string {
  return `${system}/${name}/${hash}`;
}

/** THE state of each document of a session's run now (D-413): its last note since that run began. A new run has read none. */
export function documentsNow(entries: readonly NoteEntry[]): readonly DocumentNote[] {
  const now = new Map<string, DocumentNote>();
  for (const { note } of entries) {
    if (note.type === "service_run") now.clear();
    if (note.type === "service_document") now.set(documentKey(note), note);
  }
  return [...now.values()];
}

/** The room a model has, and what of it is wanted, in tokens. */
export type Room = { readonly need: number; readonly context: number; readonly fits: boolean };

/** What takes room in a run already: `used`, the tokens the model's last answer said its context holds; `counted`, the bytes of the documents it had then; `since`, those of the ones given after it. */
export type Taken = { readonly used: number; readonly counted: number; readonly since: number };

export function takenBy(entries: readonly NoteEntry[]): Taken {
  let used = 0;
  let answered = -1;
  for (const { seq, note } of entries) {
    if (note.type === "service_run") [used, answered] = [0, seq];
    if (note.type !== "service_event" || note.event.type !== "usage") continue;
    answered = seq;
    used = ["tokens_in", "tokens_cached", "tokens_out"].map((field) => note.event[field]).reduce((sum: number, count) => sum + (typeof count === "number" && Number.isFinite(count) ? count : 0), 0);
  }
  const given = documentsNow(entries).filter(({ outcome }) => outcome === "given");
  const bytes = (notes: readonly DocumentNote[]): number => notes.reduce((sum, note) => sum + note.bytes, 0);
  const later = entries.filter(({ seq }) => seq > answered).map(({ note }) => note);
  const since = given.filter((note) => later.includes(note));
  return { used, counted: bytes(given.filter((note) => !since.includes(note))), since: bytes(since) };
}

/**
 * THE rule whether documents fit (D-413; plan item 2). `wanted`: the bytes of the ones asked for; `working`: the room the
 * work itself keeps. A provider that miscounts never makes room: the documents given already count at least as their size.
 */
export function roomFor({ used, counted, since, wanted, bytesPerToken, working, context }: Taken & { readonly wanted: number; readonly bytesPerToken: number; readonly working: number; readonly context: number }): Room {
  const tokens = (bytes: number): number => Math.ceil(bytes / bytesPerToken);
  const need = Math.max(used, tokens(counted)) + tokens(since) + tokens(wanted) + working;
  return { need, context, fits: need <= context };
}
