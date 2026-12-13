import { z } from "zod";
import type { TaskState, TrajectoryEntry } from "../../contracts/src/index.js";
import { type Engine, type EngineDescription, ENGINE_CONTRACT_VERSION, EngineError, type EngineEvent, type EngineOutcome, type EngineSession, type EngineSessionSpec, type EngineState, type EngineUsage, type KernelDecision } from "../../engine/src/index.js";
import type { SessionLayer, Surfaces } from "../../enforcement/src/index.js";
import { RUNNER_PARAMETERS } from "./parameters.js";
import type { RunOutcome, Runner } from "./runner.js";

/**
 * Engine `native` (spec/architecture.md §4.2; Phase 0 Increment 0.3 item 3; D-493): JUNO's own loop (mode A, spec
 * §4.3), wrapped behind the Engine contract. A session is one task of the runner: its first input is the task's
 * objective; `stop()` is the operator's abort steer (§7.3); `resume` is the runner's resume (§6.3) with the grants the
 * operator brings in.
 *
 * `interceptToolCall`: the runner hands every call the model proposes to the enforcement boundary (`authorize`) before
 * anything runs, and runs an allowed call only through the boundary (`perform`) with the authorization it issued. This
 * wrapper adds no path to a tool; it only translates.
 */
export const NATIVE_ENGINE_VERSION = "1.0.0";

export type NativeEngineOptions = {
  /** The runner the host built on its session layer: the engine's one loop. */
  readonly runner: Runner;
  /** The same session layer, whose journal the engine reads its sessions' events from. */
  readonly layer: SessionLayer;
  /** The operator's console: the surface `stop()` sends its abort steer from (§7.4: a steer is composed there only). */
  readonly surfaces: Surfaces;
  readonly console: string;
};

/** What `resume` takes: the grants the operator adds to the task and drops from it (§6.3). */
const NativeResume = z.strictObject({ grants: z.array(z.string()).optional(), remove_grants: z.array(z.string()).optional() });

/** The runner's task states, as the contract's session states. */
const STATE_OF: Readonly<Record<TaskState, EngineState>> = {
  draft: "ready",
  admitted: "ready",
  running: "running",
  parked: "parked",
  complete_unverified: "ended",
  verified: "ended",
  accepted: "ended",
  aborted: "stopped",
  failed: "failed",
};

export class NativeEngine implements Engine {
  readonly #options: NativeEngineOptions;

  constructor(options: NativeEngineOptions) {
    this.#options = options;
  }

  describe(): EngineDescription {
    return {
      name: "native",
      version: NATIVE_ENGINE_VERSION,
      contract: ENGINE_CONTRACT_VERSION,
      models: this.#options.runner.models(),
      interceptToolCall: "JUNO's own loop hands every proposed call to the enforcement boundary's authorize before it runs, and runs an allowed call only through the boundary's perform",
      parameters: RUNNER_PARAMETERS,
    };
  }

  start(session: EngineSessionSpec): Promise<EngineSession> {
    if (!this.#options.runner.models().includes(session.model)) return Promise.reject(new EngineError(`engine native has no model ${session.model}`));
    return Promise.resolve(new NativeSession(this.#options, session));
  }
}

class NativeSession implements EngineSession {
  readonly id: string;
  readonly #options: NativeEngineOptions;
  readonly #spec: EngineSessionSpec;
  readonly #events: EngineEvent[] = [];
  #admitted = false;
  /** Stopped before any input: nothing was admitted, and nothing will be. */
  #stoppedEarly = false;
  #unobserve: (() => void) | null = null;

  constructor(options: NativeEngineOptions, spec: EngineSessionSpec) {
    this.id = spec.id;
    this.#options = options;
    this.#spec = spec;
  }

  async send(input: string): Promise<EngineOutcome> {
    if (this.#stoppedEarly) return this.#outcome("stopped", "stopped before any input");
    // The own loop takes its operator input once, as the task's objective (§5); input to a task already admitted is a
    // steer (§7), which a later phase wires (BACKLOG B-33).
    if (this.#admitted) throw new EngineError(`session ${this.id} already has its input; engine native takes later input as a steer (not yet wired)`);
    const { runner, layer } = this.#options;
    const settings = this.#spec.settings;
    const policy = typeof settings["model_policy"] === "object" && settings["model_policy"] !== null ? settings["model_policy"] : {};
    // The task is the runner's to admit: every check of §5 applies, and a refusal is the session's outcome.
    const admission = await runner.admit({ ...settings, id: this.id, objective: input, model_policy: { ...policy, permitted_providers: [this.#spec.model] } });
    if (!admission.admitted) return this.#outcome("refused", admission.failures.map((failure) => failure.check).join(", "));
    this.#admitted = true;
    this.#unobserve = layer.observeEntries((entry, payload) => {
      if (entry.task_id === this.id) this.#observe(entry, payload);
    });
    return this.#ran(await runner.run(this.id));
  }

  events(): readonly EngineEvent[] {
    return [...this.#events];
  }

  async stop(): Promise<EngineOutcome> {
    if (!this.#admitted) {
      this.#stoppedEarly = true;
      return this.#outcome("stopped", "stopped before any input");
    }
    const { runner, surfaces, console: consoleId } = this.#options;
    const task = runner.task(this.id);
    if (task !== undefined && STATE_OF[task.state] !== "running" && STATE_OF[task.state] !== "ready") return this.#current();
    // §7.3: the abort lands at the task's next turn boundary; the calls of the step not yet made are abandoned (§7.2).
    await runner.steer(surfaces, consoleId, { target_task: this.id, payload: { intent: "abort", reason: "the operator stopped the session" } });
    return this.#current();
  }

  async resume(state: Readonly<Record<string, unknown>>): Promise<EngineOutcome> {
    if (!this.#admitted) throw new EngineError(`session ${this.id} has had no input; there is nothing to resume`);
    const parsed = NativeResume.safeParse(state);
    if (!parsed.success) throw new EngineError(`engine native resumes with { grants?, remove_grants? }: ${parsed.error.message}`);
    return this.#ran(await this.#options.runner.resume(this.id, { ...(parsed.data.grants === undefined ? {} : { grants: parsed.data.grants }), ...(parsed.data.remove_grants === undefined ? {} : { remove_grants: parsed.data.remove_grants }) }));
  }

  usage(): EngineUsage {
    const spent = this.#admitted ? this.#options.runner.spent(this.id) : undefined;
    return spent === undefined ? { tokens: 0, currency: 0, turns: 0 } : { tokens: spent.tokens, currency: spent.currency, turns: spent.turns };
  }

  #ran(outcome: RunOutcome): EngineOutcome {
    const state = STATE_OF[outcome.state];
    if (state !== "running" && state !== "parked") this.#close();
    return this.#outcome(state, outcome.reason);
  }

  #current(): EngineOutcome {
    const task = this.#options.runner.task(this.id);
    return task === undefined ? this.#outcome("ready", null) : this.#outcome(STATE_OF[task.state], null);
  }

  #outcome(state: EngineState, reason: string | null): EngineOutcome {
    return { session: this.id, state, reason };
  }

  #close(): void {
    this.#unobserve?.();
    this.#unobserve = null;
  }

  /** One entry of the task's journal record, as the contract's events. It never throws: a throw would fail the write (D-364). */
  #observe(entry: TrajectoryEntry, bytes: Uint8Array): void {
    try {
      const body = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      for (const event of eventsOf(entry, body)) this.#events.push(event);
    } catch {
      // An entry the engine cannot read is not reported; the journal still holds it.
    }
  }
}

const TurnBody = z.object({ response: z.object({ text: z.string().nullable(), tool_calls: z.array(z.object({ id: z.string(), capability: z.string() })) }).nullable() });
const CallBody = z.object({ capability: z.string(), verdict: z.object({ outcome: z.enum(["proceed", "reject", "park"]), reason: z.string().optional() }) });
const ResultBody = z.object({ capability: z.string() });
const ParkBody = z.object({ reason: z.string() });
const StateBody = z.object({ type: z.literal("state"), to: z.string(), reason: z.string().nullable().optional() });

/** The boundary's verdicts, as the kernel's decisions of the contract. */
const DECISION_OF: Readonly<Record<"proceed" | "reject" | "park", KernelDecision>> = { proceed: "allow", reject: "deny", park: "park" };

function eventsOf(entry: TrajectoryEntry, body: unknown): EngineEvent[] {
  switch (entry.kind) {
    case "turn": {
      const turn = TurnBody.safeParse(body);
      const events: EngineEvent[] = [{ type: "usage", tokens_in: entry.cost.tokens_in, tokens_out: entry.cost.tokens_out, tokens_cached: entry.cost.tokens_cached }];
      if (!turn.success || turn.data.response === null) return events;
      if (turn.data.response.text !== null) events.push({ type: "text", text: turn.data.response.text });
      for (const call of turn.data.response.tool_calls) events.push({ type: "tool_call", call: call.id, tool: call.capability });
      return events;
    }
    case "capability_call": {
      const call = CallBody.safeParse(body);
      return call.success ? [{ type: "tool_decision", tool: call.data.capability, decision: DECISION_OF[call.data.verdict.outcome], reason: call.data.verdict.reason ?? null }] : [];
    }
    case "capability_result": {
      const result = ResultBody.safeParse(body);
      return result.success ? [{ type: "tool_result", tool: result.data.capability }] : [];
    }
    case "park": {
      const park = ParkBody.safeParse(body);
      return park.success ? [{ type: "parked", reason: park.data.reason }] : [];
    }
    case "note": {
      const state = StateBody.safeParse(body);
      if (!state.success || !(state.data.to in STATE_OF)) return [];
      const to = STATE_OF[state.data.to as TaskState];
      return to === "ended" || to === "stopped" || to === "failed" ? [{ type: "done", state: to, reason: state.data.reason ?? null }] : [];
    }
    default:
      return [];
  }
}
