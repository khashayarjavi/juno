import type { Media } from "../../../documents/src/index.js";
import type { Message } from "../conversation.js";

/**
 * A provider's form (Phase 3A Increment 3A.9): how one kind of provider is asked for a turn, and how its answer is read.
 * It knows neither a key nor a network: `turn.ts` sends what it writes and hands it each event of the stream.
 */

/** One tool as a model is told of it: its input is a JSON Schema. */
export type Offered = { readonly name: string; readonly description: string; readonly input: Readonly<Record<string, unknown>> };

export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** Every value a turn is asked with; null leaves it to the provider. */
export type Sampling = { readonly temperature: number | null; readonly topP: number | null; readonly output: number | null; /** For a provider that must be told how much may be written, where `output` leaves it open. */ readonly outputTold: number; readonly effort: Effort | null };

/** A message as a form is given it: what was said, with his files resolved for this model. */
export type Sent = Exclude<Message, { role: "user" }> | { readonly role: "user"; readonly text: string; readonly media?: readonly Media[] };

export type Asked = {
  readonly model: string;
  readonly system: string;
  readonly messages: readonly Sent[];
  readonly tools: readonly Offered[];
  /** False: the model must answer in words, whatever it was offered. */
  readonly mayCall: boolean;
  readonly sampling: Sampling;
};

/** A call as it came: its words are not read yet, since a weak model may have written them wrong. */
export type RawCall = { readonly id: string; readonly name: string; readonly text: string };
export type Usage = { readonly tokens_in: number; readonly tokens_out: number; readonly tokens_cached: number };

export type Answer = {
  readonly text: string;
  readonly calls: readonly RawCall[];
  readonly usage: Usage | null;
  /** Why it ended: it was done, it wrote as much as it may, or the provider withheld the rest. Null: the stream was cut. */
  readonly end: "done" | "length" | "withheld" | null;
  /** What this provider wants back with the answer in every later turn. */
  readonly kept?: unknown;
};

/** What the provider said inside a stream it had begun well. */
export class StreamFailure extends Error {
  override readonly name = "StreamFailure";
  readonly code: string | number | null;
  constructor(code: string | number | null, said: string) {
    super(said);
    this.code = code;
  }
}

/** Reads one answer, event by event. */
export interface Reading {
  /** Takes one event's data, and answers the words the user may be shown at once. */
  take(event: Readonly<Record<string, unknown>>): string;
  /** The whole answer, once the stream has ended. */
  answer(): Answer;
}

export interface Form {
  readonly name: string;
  /** What it keeps with an answer holds the answer's calls as they came: once JUNO put one right, it no longer fits. */
  readonly keepsCalls: boolean;
  /** The way to the model below the provider's address, and what is sent. */
  ask(asked: Asked): { readonly path: string; readonly body: Readonly<Record<string, unknown>> };
  /** The headers a key goes in, with those every request of this form carries. */
  key(key: string): Readonly<Record<string, string>>;
  read(): Reading;
}

export const table = (value: unknown): Readonly<Record<string, unknown>> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
export const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);

/** The provider's own error in an event, however it writes it. */
export function failed(event: Readonly<Record<string, unknown>>): void {
  if (event["error"] === undefined || event["error"] === null) return;
  const error = table(event["error"]);
  const code = error["code"] ?? error["status"] ?? error["type"];
  throw new StreamFailure(typeof code === "string" || typeof code === "number" ? code : null, text(error["message"]) || JSON.stringify(event["error"]));
}
