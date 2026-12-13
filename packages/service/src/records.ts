import { z } from "zod";
import { ENGINE_STATES } from "../../engine/src/index.js";

/**
 * The session manager's journal records and THE replay of them (Phase 1 Increment 1.2 items 2 and 3; D-516).
 *
 * Every fact the Service API answers about a project or a session is derived here, from the journal's notes, by one
 * function each (D-413): a project's settings (`projectsOf`), a session's state (`sessionView`), what it may do next
 * (`continuation`), and what a park offers (`parkOffer`). The manager applies each note it writes through the same
 * replay a restart uses, and keeps no state the replay does not derive (spec §0.7, "live state is replay").
 */

/**
 * JUNO's own records (their names start with `juno.`, D-202): the service's index (its projects, and the name of every
 * session), and one per session.
 */
export const INDEX_RECORD = "juno.service.index";
export const SESSION_RECORD_PREFIX = "juno.service.session.";

/** The record of a session. */
export function sessionRecord(id: string): string {
  return `${SESSION_RECORD_PREFIX}${id}`;
}

/** A session or project id: lower-case letters, digits and `-`, starting with a letter (never `juno`, D-202). */
export const ID = /^[a-z][a-z0-9-]{0,62}$/;

const Values = z.record(z.string(), z.unknown());
const EngineEventNote = z.record(z.string(), z.unknown()).and(z.object({ type: z.string() }));

/** What a session can be in: the engine's states, and the service's own two. */
export const SESSION_STATES = [...ENGINE_STATES, "interrupted", "damaged"] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/** The notes the service writes (each a journal note's payload; their types are placed in `ENTRY_PLACEMENT`). */
export const ServiceNote = z.discriminatedUnion("type", [
  /** In the index: a session's record named, before its first note is written. */
  z.strictObject({ type: z.literal("service_listed"), id: z.string().regex(ID) }),
  /** A project added: its id, name and workspace folder. */
  z.strictObject({ type: z.literal("service_project"), id: z.string().regex(ID), name: z.string().min(1).max(200), path: z.string().startsWith("/") }),
  /** Parameter values set at a project's or a session's layer through the API, and the session's effective set after. */
  z.strictObject({ type: z.literal("service_values"), scope: z.enum(["project", "session"]), target: z.string().regex(ID), values: Values, effective: Values.optional() }),
  /** A session created, with its effective parameters (architecture §5.2: every session journals them). */
  z.strictObject({ type: z.literal("service_session"), id: z.string().regex(ID), project: z.string().regex(ID), engine: z.string().min(1), model: z.string().min(1), profile: z.string().nullable(), effective: Values }),
  /** An engine run started for the session (at its creation, or on a resume), or refused by the engine. */
  z.strictObject({ type: z.literal("service_run"), run: z.string().min(1), cause: z.enum(["created", "resumed"]), refused: z.string().nullable() }),
  /** The operator's input, sent to the engine. */
  z.strictObject({ type: z.literal("service_input"), text: z.string() }),
  /** One event the engine reported (the contract's `EngineEvent`), in order. */
  z.strictObject({ type: z.literal("service_event"), event: EngineEventNote }),
  /** Where the engine's send, resume or stop ended. */
  z.strictObject({ type: z.literal("service_outcome"), state: z.enum(ENGINE_STATES), reason: z.string().nullable() }),
  /** The operator's decision on the session: resume a park (with grants), or stop. */
  z.strictObject({ type: z.literal("service_decision"), decision: z.enum(["resume", "stop"]), grants: z.array(z.string().min(1)) }),
  /** The service started again while the session had an engine run: the run is gone, and the session waits for a resume. */
  z.strictObject({ type: z.literal("service_interrupted"), reason: z.string() }),
]);
export type ServiceNote = z.infer<typeof ServiceNote>;

/** One note as the journal holds it: its sequence number in its record, and its payload. */
export type NoteEntry = { readonly seq: number; readonly note: ServiceNote };

/** A project, as the replay of the projects record derives it. */
export type ProjectView = { readonly id: string; readonly name: string; readonly path: string; readonly values: Readonly<Record<string, unknown>> };

/** THE sessions the index names (D-413), in the order they were created. */
export function sessionsOf(entries: readonly NoteEntry[]): string[] {
  return [...new Set(entries.flatMap(({ note }) => (note.type === "service_listed" ? [note.id] : [])))];
}

/** THE projects (D-413): the replay of the index, in the order they were added. */
export function projectsOf(entries: readonly NoteEntry[]): ProjectView[] {
  const projects = new Map<string, { id: string; name: string; path: string; values: Record<string, unknown> }>();
  for (const { note } of entries) {
    if (note.type === "service_project" && !projects.has(note.id)) projects.set(note.id, { id: note.id, name: note.name, path: note.path, values: {} });
    if (note.type === "service_values" && note.scope === "project") {
      const project = projects.get(note.target);
      if (project !== undefined) project.values = { ...project.values, ...note.values };
    }
  }
  return [...projects.values()];
}

/** A session, as the replay of its record derives it. */
export type SessionView = {
  readonly id: string;
  readonly project: string;
  readonly engine: string;
  readonly model: string;
  readonly profile: string | null;
  readonly state: SessionState;
  /** Why it is in that state (a park's, an end's, a stop's or a failure's reason), when there is one. */
  readonly reason: string | null;
  /** The engine runs started for it; the last is the live one while the session is live. */
  readonly runs: readonly string[];
  /** The session layer's own parameter values, set through the API. */
  readonly values: Readonly<Record<string, unknown>>;
  /** Its effective parameters, as last journalled. */
  readonly effective: Readonly<Record<string, unknown>>;
  /** The last entry's sequence number in its record. */
  readonly seq: number;
};

/**
 * THE state of a session (D-413): the replay of its record. Its first note must create it; a record that does not
 * replay (unreadable, or out of order) is `damaged`, and a damaged session may do nothing (fail closed).
 */
export function sessionView(entries: readonly NoteEntry[]): SessionView | null {
  const first = entries[0]?.note;
  if (first?.type !== "service_session") return null;
  let state: SessionState = "ready";
  let reason: string | null = null;
  const runs: string[] = [];
  let values: Record<string, unknown> = {};
  let effective: Readonly<Record<string, unknown>> = first.effective;
  for (const { note } of entries.slice(1)) {
    switch (note.type) {
      case "service_run":
        if (note.refused === null) runs.push(note.run);
        [state, reason] = note.refused === null ? ["ready", null] : ["failed", note.refused];
        break;
      case "service_input":
        state = "running";
        reason = null;
        break;
      case "service_decision":
        if (note.decision === "resume") [state, reason] = ["running", null];
        break;
      case "service_outcome":
        [state, reason] = [note.state, note.reason];
        break;
      case "service_interrupted":
        [state, reason] = ["interrupted", note.reason];
        break;
      case "service_values":
        values = { ...values, ...note.values };
        if (note.effective !== undefined) effective = note.effective;
        break;
      case "service_event":
        break;
      default:
        // A note that belongs to no session's record (a project's, or a second creation).
        [state, reason] = ["damaged", `the session's record holds a ${note.type} note out of place`];
    }
    if (state === "damaged") break;
  }
  return { id: first.id, project: first.project, engine: first.engine, model: first.model, profile: first.profile, state, reason, runs, values, effective, seq: entries.at(-1)?.seq ?? 0 };
}

/** The states in which a session holds a live engine run (D-516: after a start of the service, none does). */
export const LIVE_STATES: readonly SessionState[] = ["ready", "running", "parked", "ended"];

/** THE rule whether a session holds a live engine run (D-413, D-516). */
export function holdsRun(view: SessionView): boolean {
  return LIVE_STATES.includes(view.state);
}

/**
 * What a session may do next, with the reason for each "no": `send` input; `stop` now, or at the running turn's next
 * safe point; `resume` a park with the operator's decision, or by a new engine run.
 */
export type Continuation = { readonly send: boolean; readonly stop: "now" | "at_safe_point" | false; readonly resume: "park" | "new_run" | false; readonly why: string };

/**
 * THE rule of what a session may do next (D-413; plan item 3, "whether it can continue"): send input when it is ready
 * or has ended its last turn; stop while it has a live run; resume a park (with the operator's decision), or start a new
 * run after an interruption, a stop, a failure or a refusal. A running session takes no input until its turn ends, and
 * a damaged one does nothing.
 */
export function continuation(view: SessionView): Continuation {
  switch (view.state) {
    case "ready":
    case "ended":
      return { send: true, stop: "now", resume: false, why: `the session is ${view.state}: it takes input` };
    case "running":
      return { send: false, stop: "at_safe_point", resume: false, why: "the session is running: it takes input once its turn ends" };
    case "parked":
      return { send: false, stop: "now", resume: "park", why: `the session is parked (${view.reason ?? "no reason given"}): the operator resumes it or stops it` };
    case "interrupted":
    case "stopped":
    case "failed":
    case "refused":
      return { send: false, stop: false, resume: "new_run", why: `the session is ${view.state}${view.reason === null ? "" : ` (${view.reason})`}: resume starts a new engine run` };
    case "damaged":
      return { send: false, stop: false, resume: false, why: `the session's record does not replay (${view.reason ?? "unknown"}), so it does nothing (fail closed)` };
  }
}

/** What the operator may decide on a park. */
export type ParkOffer = { readonly session: string; readonly project: string; readonly reason: string; readonly decisions: readonly ("resume" | "stop")[]; readonly resume_takes: string };

/** THE offer of a park (D-413; plan item 3, "what a park offers"): null for a session that is not parked. */
export function parkOffer(view: SessionView): ParkOffer | null {
  const allowed = continuation(view);
  if (allowed.resume !== "park") return null;
  return {
    session: view.id,
    project: view.project,
    reason: view.reason ?? "no reason given",
    decisions: ["resume", ...(allowed.stop === false ? [] : (["stop"] as const))],
    resume_takes: "the ids of the operator-signed grants to bring in, if any",
  };
}
