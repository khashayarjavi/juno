import type { DataClass } from "../../contracts/src/index.js";
import type { SessionLayer } from "../../enforcement/src/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { type NoteEntry, ServiceNote, sessionRecord } from "./records.js";

/**
 * The journal as the session manager reaches it (Phase 1 Increment 1.2 item 2; D-516): write a note to one of the
 * service's own records, read one back. The service's one journal (D-454) behind its session layer
 * in real use; the tests use the same layer on a test journal.
 */
export interface ServiceJournal {
  /** Writes one note, through the service's session layer (the one writer of its journal, D-221). */
  record(record: string, note: ServiceNote): number;
  /** A record's notes, in order. A note that is not one of the service's is refused (the caller fails closed). */
  read(record: string): readonly NoteEntry[];
}

/** The same journal as the session manager holds it, which alone may destroy what a conversation held. */
export interface ConversationJournal extends ServiceJournal {
  /** A record of the journal that does not verify, or null: while there is one, nothing is deleted (D-794). */
  unverified(): string | null;
  /** Whether this session's record was destroyed already (D-794). */
  erased(session: string): boolean;
  /**
   * D-794: destroys what the records of these sessions hold: each session's own, and the kernel's of each engine run of
   * it. Answers the file contents they named.
   */
  erase(sessions: readonly string[]): ReadonlySet<string>;
}

export class ServiceJournalError extends Error {
  override readonly name = "ServiceJournalError";
}

/** The operator's own words (input, decisions, settings) are `operator`; what an engine reported is `derived` (§1.2); what came from a plugin is `untrusted`. */
function dataClassOf(note: ServiceNote): DataClass {
  if (note.type === "service_plugin" || note.type === "service_plugin_words") return { sensitivity: "internal", integrity: "untrusted" };
  return note.type === "service_event" ? { sensitivity: "internal", integrity: "derived" } : { sensitivity: "internal", integrity: "operator" };
}

/** The service's journal on a session layer: notes written by the actor `juno.service`. */
export function layerJournal(layer: SessionLayer): ConversationJournal {
  const decoder = new TextDecoder();
  return {
    unverified: () => layer.unverified(),
    erased: (session) => layer.erased(sessionRecord(session)),
    erase: (sessions) => {
      // A run is named `<session>-r<n>`, and the kernel's record of it `session-<run>`.
      const runs = new Set(sessions.map((session) => `session-${session}-r`));
      return layer.erase(sessions.map(sessionRecord), (id) => runs.has(id.replace(/\d+$/, "")));
    },
    record: (record, note) => layer.append(record, "note", dataClassOf(note), ServiceNote.parse(note), { actor: "juno.service" }),
    read: (record) =>
      readTrajectory(layer.root, record).map((entry): NoteEntry => {
        const blob = readPayload(layer.root, entry.payload_ref);
        if (blob.status !== "present") throw new ServiceJournalError(`entry ${String(entry.seq)} of ${record} has no readable payload (${blob.status})`);
        const parsed = ServiceNote.safeParse(JSON.parse(decoder.decode(blob.bytes)));
        if (entry.kind !== "note" || !parsed.success) throw new ServiceJournalError(`entry ${String(entry.seq)} of ${record} is not a note of the service's`);
        return { seq: entry.seq, note: parsed.data };
      }),
  };
}
