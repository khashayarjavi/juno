import type { Duplex } from "node:stream";
import type { EffectiveParameters, Parameter } from "../../config/src/index.js";

/**
 * The Engine contract (layer L2; spec/architecture.md §4.1; Phase 0 Increment 0.3 item 1; D-489). An engine runs the
 * low-level agent loop of one session: it sends turns to a model, receives tool calls, runs the tools the kernel
 * allows, and reports what happened. JUNO's own loop (`native`) is the first engine; `claude-sdk` and `open` follow.
 *
 * Versioned: a change that a conforming engine could fail is a new major version; an engine names the version it
 * implements in `describe().contract`, and registration refuses another major (`EngineRegistry`).
 */
export const ENGINE_CONTRACT_VERSION = "1.10.0";

/** The major version of a contract version string (`"1.0.0"` → 1), or null when it is not one. */
export function contractMajor(version: string): number | null {
  const match = /^(\d+)\.\d+\.\d+$/.exec(version);
  return match === null ? null : Number(match[1]);
}

/**
 * What the kernel decided on one tool call (architecture §4.1 `interceptToolCall`): `allow` (the call may run, once),
 * `deny` (it never runs; the session goes on), `park` (it does not run; the session waits for the operator).
 */
export const KERNEL_DECISIONS = ["allow", "deny", "park"] as const;
export type KernelDecision = (typeof KERNEL_DECISIONS)[number];

/**
 * THE mapping of the kernel's verdict outcome (`proceed`, `reject`, `park`; spec §2.5) to the contract's decision (D-413;
 * BACKLOG B-46, Phase 0 Increment 0.5): `proceed` is `allow`, `park` is `park`, and anything else, `reject` or an outcome
 * the engine cannot read, is `deny` (fail closed). Every engine reads a verdict through this one function.
 */
export function kernelDecisionOf(outcome: unknown): KernelDecision {
  return outcome === "proceed" ? "allow" : outcome === "park" ? "park" : "deny";
}

/** `describe()`: what an engine is, and its tunables, registered in the Parameter Registry (architecture §5.2). */
export type EngineDescription = {
  /** Stable lower-case name: `native`, `claude-sdk`, `open`, ... */
  readonly name: string;
  /** The engine's own version (`MAJOR.MINOR.PATCH`). */
  readonly version: string;
  /** The contract version it implements: `ENGINE_CONTRACT_VERSION` when it was built. */
  readonly contract: string;
  /** The models or providers a session may name. */
  readonly models: readonly string[];
  /**
   * `interceptToolCall`, in one plain sentence: where, in this engine, every tool call is handed to the kernel before
   * it runs. The conformance suite proves it from the kernel's own record (D-489), never from this sentence.
   */
  readonly interceptToolCall: string;
  /** Every parameter the engine reads (architecture §5.2); the conformance suite proves each is applied. */
  readonly parameters: readonly Parameter[];
  /**
   * Optional (contract 1.3, Phase 2 Increment 2.2): the engine gives the model a session's `instructions` and its own
   * Read tool reads absolute paths. JUNO offers skills only on an engine that says so.
   */
  readonly instructions?: true;
  /** Optional (contract 1.4, Phase 2 Increment 2.4): the engine offers its model a session's `tools`, and no other tool server's. */
  readonly tools?: true;
  /**
   * Optional (contract 1.8, D-766): the engine goes on with a session's `conversation` in a new run, after a stop, a
   * restart or a switch away and back; and gives its model `earlier` where its own record of it is not there.
   */
  readonly conversations?: true;
  /**
   * Optional (contract 1.9, D-783): the engine gives its model the files of an input (`send`'s `files`), read through the
   * session's `file`; a file's content reaches the model as data, never as an instruction.
   */
  readonly files?: true;
  /** Optional (contract 1.9): of `models`, which are known to see a picture (true) or not to (false); one not named is not known. */
  readonly sees?: Readonly<Record<string, boolean>>;
  /** Optional (contract 1.9): of `models`, which take a PDF as it is; the others are given its text. */
  readonly takes_pdf?: readonly string[];
  /** Optional (contract 1.5, D-663): which of `models` are known to need payment, so he sees it before he picks one. */
  readonly paid?: readonly string[];
};

/** `start(session, config)`: one session's request. */
export type EngineSessionSpec = {
  /** The session's id, unique on its journal. */
  readonly id: string;
  /** The model or provider the session runs on: one of `describe().models`. */
  readonly model: string;
  /**
   * The rest of the session's effective configuration, as this engine reads it (its tools, workspace, budget and
   * authority). Checked by the engine, which refuses a session it cannot run as asked.
   */
  readonly settings: Readonly<Record<string, unknown>>;
  /**
   * Optional (contract 1.2, D-541): the session's own effective parameters for this run (the operator's, the project's
   * and the session's layers, with its profile), resolved by the hosting service over a registry that holds the engine's
   * parameters. An engine reads its parameters from these when given, else from its own construction's.
   */
  readonly parameters?: EffectiveParameters;
  /**
   * Optional (contract 1.3): JUNO's standing instructions for the session, beside the engine's own: the skills it may
   * use. Read anew before each input and each resume, so what the operator turned off is gone from the next one. Empty
   * when there is nothing to say.
   */
  readonly instructions?: () => string;
  /**
   * Optional (contract 1.6, D-757): the conversation this session goes on with, by the service's id for it: the same in
   * every run of it, so an engine that keeps conversations itself goes on where the last run ended, also after JUNO was
   * started again. An engine that keeps none passes over it.
   */
  readonly conversation?: string;
  /**
   * Optional (contract 1.8, D-766), for an engine that says `conversations`. `kept`: the name the engine gave its own
   * record of this conversation, by its last `kept` event. `earlier`: JUNO's own record of what this engine's model has
   * said and heard in it before the input under way, in words for a model; "" when there is nothing before. It is for an
   * engine whose own record is not there: it gives these words to its model, and says so with a `notice`.
   */
  readonly kept?: string;
  readonly earlier?: () => string;
  /**
   * Optional (contract 1.9, D-783), for an engine that says `files`. `file`: an attached file by its id, or null when JUNO
   * keeps it no longer. `earlierFiles`: the files of `earlier`'s inputs, for a model whose engine has no record of them.
   */
  readonly file?: (id: string) => GivenFile | null;
  readonly earlierFiles?: () => readonly string[];
  /**
   * Optional (contract 1.4): the one MCP server the engine starts for the session, over standard input and output. It is
   * JUNO's own: it offers the tools the operator approved, and runs a call only after the kernel allowed that call. The
   * engine calls its tools `mcp__<name>__<tool>` to the kernel, whatever it calls them to its model.
   */
  readonly tools?: {
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
    /** The same server without its program, for an engine in a box that reaches JUNO by one address alone (3A.5). */
    readonly connect?: () => Duplex;
  };
};

/**
 * An attached file as an engine is given it (contract 1.9, D-783). A `picture` or a `pdf` goes to a model that takes it as
 * it is; `text` is the text in it (null for a picture, and for a PDF with none). `only`: the one place this file may go
 * (`destinationOf`), for a file in which JUNO saw a secret and he said yes for that place; null: any model of the session.
 */
export type GivenFile = {
  readonly id: string;
  readonly name: string;
  readonly kind: "picture" | "pdf" | "text";
  readonly media: string;
  readonly bytes: () => Uint8Array;
  readonly text: string | null;
  readonly cut: boolean;
  readonly only: string | null;
};

/** THE place a model's words go to (contract 1.9, D-783): its provider, for an engine whose models are `<provider>/<model>`. */
export function destinationOf(engine: string, model: string): string {
  const slash = model.indexOf("/");
  return slash > 0 ? `${engine}/${model.slice(0, slash)}` : engine;
}

/**
 * Where a session is: `ready` (started, no input yet), `running`, `parked` (waiting for the operator), `ended` (the
 * model finished), `stopped` (the operator stopped it), `failed`, or `refused` (its input was not admitted).
 */
export const ENGINE_STATES = ["ready", "running", "parked", "ended", "stopped", "failed", "refused"] as const;
export type EngineState = (typeof ENGINE_STATES)[number];

export type EngineOutcome = {
  readonly session: string;
  readonly state: EngineState;
  /** Why it parked, ended, stopped, failed or was refused. */
  readonly reason: string | null;
  /**
   * Optional (contract 1.5, D-663): with `failed`, only this turn failed (the model gave no answer): the conversation is
   * whole, and the session takes the operator's next input.
   */
  readonly goes_on?: true;
};

/** `events()`: what a session reports, in the order it happened. */
export type EngineEvent =
  | { readonly type: "text"; readonly text: string }
  /**
   * The model proposed a tool call. `input`, when the engine gives it (contract 1.1, D-533): the call in the kernel's tool
   * table's terms, as proposed (before the kernel judged it), so the service can show what it would do (a file's diff).
   */
  | { readonly type: "tool_call"; readonly call: string; readonly tool: string; readonly input?: ToolCallInput }
  /** The kernel's decision on a tool call, which the engine obeyed. */
  | { readonly type: "tool_decision"; readonly tool: string; readonly decision: KernelDecision; readonly reason: string | null }
  /**
   * A call the model asked for that did not run although the kernel did not say so (contract 1.5, D-664): the engine, its
   * program or another guard blocked it, and why. Never a kernel decision, which is always a `tool_decision`.
   */
  | { readonly type: "tool_blocked"; readonly call: string; readonly tool: string; readonly reason: string }
  /** The kernel allowed the reading of a skill's file (contract 1.3): which skill, at which content hash, and the file. */
  | { readonly type: "skill"; readonly skill: string; readonly version: string; readonly hash: string; readonly file: string }
  /** An allowed tool call ran. */
  | { readonly type: "tool_result"; readonly tool: string }
  /** The engine keeps a record of its own of this conversation, under this name (contract 1.8, D-766): the service gives it back as `kept`. */
  | { readonly type: "kept"; readonly as: string }
  /** What the engine did on its own that he should know of (contract 1.6): it waits for a provider, it shortened the conversation. In plain words. */
  | { readonly type: "notice"; readonly text: string }
  /** The model's own list of steps, whole, as it is now (contract 1.6). */
  | { readonly type: "todos"; readonly todos: readonly { readonly content: string; readonly status: "pending" | "in_progress" | "completed" | "cancelled" }[] }
  /** One model turn's tokens. */
  | { readonly type: "usage"; readonly tokens_in: number; readonly tokens_out: number; readonly tokens_cached: number }
  /**
   * The session parked. `target`, when the kernel's park names one (D-522): the field and the exact value a grant would
   * have to allow, such as a command its trust level does not list, so the service can say what would allow it.
   */
  | { readonly type: "parked"; readonly reason: string; readonly target?: ParkTarget }
  | { readonly type: "done"; readonly state: EngineState; readonly reason: string | null };

/**
 * What a park names (D-522, D-764): the field and exact value a grant would have to allow. For a command: `cwd`, the folder
 * it would run in, as the kernel names it; and `never`, why no approval opens it, when none does.
 */
export type ParkTarget = { readonly field: string; readonly value: string; readonly cwd?: string; readonly never?: string };

/** What he answered to a held call (contract 1.7, D-764): `allowed`, or `declined`, so the work goes on without it. `call`: the command or address, where the park named one. */
export const HELD_ANSWERS = ["allowed", "declined"] as const;
export type HeldAnswer = { readonly answer: (typeof HELD_ANSWERS)[number]; readonly call: string | null };

/** A tool call in the kernel's tool table's terms: the table's tool name and its input's fields. */
export type ToolCallInput = { readonly tool: string; readonly fields: Readonly<Record<string, unknown>> };

/** `usage()`: what the session has spent, for budgets (tokens counts input, output and cached tokens). */
export type EngineUsage = { readonly tokens: number; readonly currency: number; readonly turns: number };

/** A running session (architecture §4.1 `send`, `events`, `stop`, `resume`, `usage`). */
export interface EngineSession {
  readonly id: string;
  /**
   * Sends the operator's input and runs until the session parks, ends, stops or fails. `files` (contract 1.9): the ids of
   * the files attached to it, for an engine that says `files`.
   */
  send(input: string, files?: readonly string[]): Promise<EngineOutcome>;
  /** Everything the session has reported so far. */
  events(): readonly EngineEvent[];
  /**
   * Optional (contract 1.1, D-533): calls `listener` after each event the session reports, as it reports it, so a client
   * sees a turn while it runs; returns the listener's removal. An engine without it is read when each call returns.
   */
  observe?(listener: () => void): () => void;
  /**
   * Stops the session: no tool call starts after it returns, and the session ends `stopped` at its next safe point. A
   * call already running is not interrupted.
   */
  stop(): Promise<EngineOutcome>;
  /**
   * Resumes a parked session with what the operator decided (for example a grant), in the engine's own terms. Contract
   * 1.7: `answered` (`HeldAnswer`), where he answered the held call itself; an engine that can tells its model.
   */
  resume(state: Readonly<Record<string, unknown>>): Promise<EngineOutcome>;
  /**
   * Optional (contract 1.2, D-542): changes the model the session uses, in place, from its next model call on: one of
   * the engine's `describe().models`. Refused (rejected) while the session is running. An engine without it switches a
   * model only by a new session, which the service starts (Phase 1 Increment 1.6 item 2).
   */
  switchModel?(model: string): Promise<void>;
  /**
   * Optional (contract 1.6, D-757): what the operator says while the session runs, for the model's next turn. False: the
   * session is at rest, so his words are to be sent.
   */
  steer?(input: string): boolean;
  /** Optional (contract 1.6): the words of the answer being written now; `observe`'s listener is told as they come. */
  partial?(): string;
  usage(): EngineUsage;
}

/**
 * An engine. Besides these operations, the contract's one mandatory duty (`interceptToolCall`): every tool call the
 * engine is about to run is handed to JUNO's kernel first, and the engine obeys the decision. An engine that cannot
 * guarantee it is not registered (CLAUDE.md rule 9).
 */
export interface Engine {
  describe(): EngineDescription;
  start(session: EngineSessionSpec): Promise<EngineSession>;
  /**
   * Optional (contract 1.10, D-794): destroys the engine's own record of a conversation he deleted: everything it keeps
   * under any of these names (a session's `conversation`, and each it reported `kept` as). Rejects, in words, when
   * something of it stays. An engine that keeps no record of its own leaves it out.
   */
  forget?(names: readonly string[]): Promise<void>;
}

export class EngineError extends Error {
  override readonly name = "EngineError";
}

/**
 * A switch of model that only a new run of the engine can serve (D-595): the run that lives was started before the
 * operator added that model. The service then continues the session in a new one, as it does for another engine (D-544).
 */
export class NeedsNewRun extends Error {
  override readonly name = "NeedsNewRun";
}
