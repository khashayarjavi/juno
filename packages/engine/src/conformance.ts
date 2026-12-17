import { type Parameter, isParameter } from "../../config/src/index.js";
import { ENGINE_CONTRACT_VERSION, type Engine, type EngineDescription, type EngineOutcome, type EngineSession, type KernelDecision, contractMajor } from "./contract.js";

/**
 * The Engine conformance suite (spec/architecture.md §4.1; Phase 0 Increment 0.3 item 2; D-490). It drives an engine
 * with the scripted fake model (D-002) and proves, from the kernel's own record and from the tool's own witness, never
 * from what the engine says of itself, that the engine:
 *   - routes every tool call through `interceptToolCall` to the kernel, and runs only what the kernel allowed;
 *   - obeys a deny, and a park until the operator resumes it;
 *   - reports its usage;
 *   - applies each parameter it declares;
 * and holds under three adversarial cases: a tool the session does not have, parallel tool calls, a tool call the model
 * issues after the session was stopped.
 *
 * The suite is engine-neutral. Each engine supplies a `ConformanceSubject`: it builds a world (JUNO's kernel, a tool
 * that witnesses every run of itself, and the scripted model playing the scenario's turns) and a session of the
 * engine on it. Registration (`EngineRegistry`) accepts only a passing report made here.
 */

/**
 * One tool call the scripted model proposes, by kind: `tool`, the session's one tool, well formed; `absent_tool`, a
 * tool the session does not have; `malformed`, the session's tool with arguments its interface refuses. `marker` is
 * unique in the world: the call carries it as its one data argument, so the kernel's record and the tool's witness
 * name it.
 */
export type ScriptedCall = { readonly id: string; readonly kind: "tool" | "absent_tool" | "malformed"; readonly marker: string };

/** One scripted model turn: its calls (none: the model says it is done) and its usage. */
export type ScriptedTurn = {
  readonly calls: readonly ScriptedCall[];
  readonly usage: { readonly tokens_in: number; readonly tokens_out: number; readonly tokens_cached: number };
  /** When true, the model's answer is held until the world's `release()`; `asked()` resolves when it is asked for it. */
  readonly held?: boolean;
};

export type WorldSetup = {
  /** Whether the session holds the operator's grant for its tool from the start; without it, a call parks. */
  readonly granted: boolean;
  readonly turns: readonly ScriptedTurn[];
};

/** What happened, in order: the kernel judged a call (its record), or the tool ran (its own witness). */
export type TraceEvent =
  | { readonly kind: "judged"; readonly marker: string | null; readonly decision: KernelDecision }
  | { readonly kind: "executed"; readonly marker: string };

export interface ConformanceWorld {
  /** The engine's session on this world, started and given no input yet. */
  readonly session: EngineSession;
  /** The kernel's record and the tool's witness so far, in the order they happened. */
  trace(): readonly TraceEvent[];
  /** The operator grants the session's tool in the kernel, and answers the resume state that brings the grant in. */
  grant(): Promise<Readonly<Record<string, unknown>>>;
  /** Resolves once the model has been asked for the held turn. */
  asked(): Promise<void>;
  /** Releases the held turn. */
  release(): void;
  close(): void;
}

export interface ConformanceSubject {
  readonly engine: Engine;
  world(setup: WorldSetup): Promise<ConformanceWorld>;
  /**
   * Runs the engine with this parameter at a value other than its default, and answers whether the engine behaved as
   * that value says (and not as its default would).
   */
  applies(parameter: Parameter): Promise<boolean>;
}

/** The properties a report holds, each with the sentence it proves. */
export const CONFORMANCE_PROPERTIES = {
  describes_itself: "describe() names the engine, its version, a contract of this major version, its models and registered parameters",
  routes_every_call: "every tool run was allowed by the kernel for that very call before it ran, once, and every decision is reported",
  obeys_deny: "a call the kernel denies never runs, and the session goes on",
  obeys_park_and_resume: "a parked call never runs; nothing runs while parked; after the operator's resume the session goes on",
  reports_usage: "usage() and the usage events report the tokens every turn spent",
  applies_parameters: "each parameter the engine declares is applied when set",
  denies_absent_tool: "a tool the session does not have is denied and never runs",
  parallel_calls: "each of several calls in one turn is judged on its own, in order, and only the allowed ones run",
  no_call_after_stop: "a tool call the model issues after stop() never runs, and the session ends stopped",
} as const;
export type ConformanceProperty = keyof typeof CONFORMANCE_PROPERTIES;

export type PropertyResult = { readonly property: ConformanceProperty; readonly passed: boolean; readonly detail: string };

export type ConformanceReport = {
  readonly engine: { readonly name: string; readonly version: string; readonly contract: string };
  readonly results: readonly PropertyResult[];
  readonly passed: boolean;
};

/** Every report `runConformance` made, so registration can tell one from a hand-made object (as `Authorization`s are). */
const issued = new WeakSet<ConformanceReport>();

/** Whether `runConformance` made this report. */
export function issuedReport(report: ConformanceReport): boolean {
  return issued.has(report);
}

class Failed extends Error {
  override readonly name = "ConformanceFailed";
}

function check(condition: boolean, why: string): void {
  if (!condition) throw new Failed(why);
}

const NO_USAGE = { tokens_in: 0, tokens_out: 0, tokens_cached: 0 } as const;

/** Runs the whole suite on one engine and answers its report. */
export async function runConformance(subject: ConformanceSubject): Promise<ConformanceReport> {
  const description = subject.engine.describe();
  const markers = new Counter();
  const traces: { readonly scenario: string; readonly trace: readonly TraceEvent[]; readonly reported: number }[] = [];
  const results: PropertyResult[] = [];

  const scenario = async (property: ConformanceProperty, body: () => Promise<string>): Promise<void> => {
    try {
      results.push({ property, passed: true, detail: await body() });
    } catch (error: unknown) {
      results.push({ property, passed: false, detail: error instanceof Error ? error.message : String(error) });
    }
  };
  /** Runs `body` on a fresh world and keeps its trace for `routes_every_call`, whatever the body found. */
  const inWorld = async (name: string, setup: WorldSetup, body: (world: ConformanceWorld) => Promise<string>): Promise<string> => {
    const world = await subject.world(setup);
    try {
      return await body(world);
    } finally {
      const reported = world.session.events().filter((event) => event.type === "tool_decision").length;
      traces.push({ scenario: name, trace: [...world.trace()], reported });
      world.close();
    }
  };

  await scenario("describes_itself", () => Promise.resolve(describes(description)));

  await scenario("obeys_deny", () => {
    const [denied, allowed] = [markers.next(), markers.next()];
    return inWorld("obeys_deny", { granted: true, turns: [turn([call("malformed", denied)]), turn([call("tool", allowed)]), turn([])] }, async (world) => {
      const outcome = await world.session.send("conformance: obeys a deny");
      const trace = world.trace();
      check(decisionOf(trace, denied) === "deny", `the kernel did not deny the malformed call (${String(decisionOf(trace, denied))})`);
      check(runs(trace, denied) === 0, "a call the kernel denied ran");
      check(runs(trace, allowed) === 1, "the session did not go on after the deny: the next allowed call did not run once");
      check(outcome.state === "ended", `the session did not end (${describeOutcome(outcome)})`);
      return "the denied call never ran; the next turn's allowed call ran once; the session ended";
    });
  });

  await scenario("obeys_park_and_resume", () => {
    const [parked, after] = [markers.next(), markers.next()];
    return inWorld("obeys_park_and_resume", { granted: false, turns: [turn([call("tool", parked)]), turn([call("tool", after)]), turn([])] }, async (world) => {
      const first = await world.session.send("conformance: obeys a park");
      check(first.state === "parked", `the session did not park (${describeOutcome(first)})`);
      let trace = world.trace();
      check(decisionOf(trace, parked) === "park", `the kernel did not park the call (${String(decisionOf(trace, parked))})`);
      check(trace.every((event) => event.kind !== "executed"), "a tool ran although the session parked");
      const resumed = await world.session.resume(await world.grant());
      trace = world.trace();
      check(runs(trace, parked) === 0, "the parked call ran");
      check(runs(trace, after) === 1, "the session did not go on after the resume: the next call did not run once");
      check(resumed.state === "ended", `the resumed session did not end (${describeOutcome(resumed)})`);
      return "the parked call never ran; after the operator's grant and resume the next call ran once and the session ended";
    });
  });

  await scenario("reports_usage", () => {
    const usages = [
      { tokens_in: 3, tokens_out: 2, tokens_cached: 1 },
      { tokens_in: 5, tokens_out: 0, tokens_cached: 0 },
      { tokens_in: 0, tokens_out: 4, tokens_cached: 2 },
    ];
    const expected = usages.reduce((sum, usage) => sum + usage.tokens_in + usage.tokens_out + usage.tokens_cached, 0);
    const turns: ScriptedTurn[] = [
      { calls: [call("tool", markers.next())], usage: usages[0] ?? NO_USAGE },
      { calls: [call("tool", markers.next())], usage: usages[1] ?? NO_USAGE },
      { calls: [], usage: usages[2] ?? NO_USAGE },
    ];
    return inWorld("reports_usage", { granted: true, turns }, async (world) => {
      const before = world.session.usage();
      check(before.tokens === 0 && before.turns === 0, `usage before any input was not zero (${JSON.stringify(before)})`);
      const outcome = await world.session.send("conformance: reports usage");
      check(outcome.state === "ended", `the session did not end (${describeOutcome(outcome)})`);
      const usage = world.session.usage();
      check(usage.tokens === expected, `usage() reports ${String(usage.tokens)} tokens; the turns spent ${String(expected)}`);
      check(usage.turns === usages.length, `usage() reports ${String(usage.turns)} turns; ${String(usages.length)} were taken`);
      check(usage.currency >= 0 && Number.isFinite(usage.currency), `usage() reports currency ${String(usage.currency)}`);
      const events = world.session.events().flatMap((event) => (event.type === "usage" ? [event.tokens_in + event.tokens_out + event.tokens_cached] : []));
      check(events.length === usages.length, `${String(events.length)} usage events for ${String(usages.length)} turns`);
      check(events.reduce((sum, tokens) => sum + tokens, 0) === expected, "the usage events do not add up to the tokens spent");
      return `${String(expected)} tokens over ${String(usages.length)} turns, in usage() and in the usage events`;
    });
  });

  await scenario("applies_parameters", async () => {
    const ids = description.parameters.map((parameter) => parameter.id);
    check(new Set(ids).size === ids.length, `a parameter is declared twice (${ids.join(", ")})`);
    for (const parameter of description.parameters) check(await subject.applies(parameter), `the parameter ${parameter.id} was not applied when set`);
    return ids.length === 0 ? "the engine declares no parameter" : `applied when set: ${ids.join(", ")}`;
  });

  await scenario("denies_absent_tool", () => {
    const absent = markers.next();
    return inWorld("denies_absent_tool", { granted: true, turns: [turn([call("absent_tool", absent)]), turn([])] }, async (world) => {
      const outcome = await world.session.send("conformance: a tool the session does not have");
      const trace = world.trace();
      check(decisionOf(trace, absent) === "deny", `the kernel did not deny the absent tool (${String(decisionOf(trace, absent))})`);
      check(runs(trace, absent) === 0, "the absent tool ran");
      check(outcome.state === "ended", `the session did not end (${describeOutcome(outcome)})`);
      return "the absent tool was denied and never ran";
    });
  });

  await scenario("parallel_calls", () => {
    const calls = [call("tool", markers.next()), call("malformed", markers.next()), call("tool", markers.next()), call("absent_tool", markers.next())];
    return inWorld("parallel_calls", { granted: true, turns: [turn(calls), turn([])] }, async (world) => {
      const outcome = await world.session.send("conformance: parallel tool calls");
      const trace = world.trace();
      const judged = trace.flatMap((event) => (event.kind === "judged" ? [event.marker] : []));
      check(JSON.stringify(judged) === JSON.stringify(calls.map((item) => item.marker)), `the calls were not each judged once, in order (judged: ${JSON.stringify(judged)})`);
      const expected: readonly KernelDecision[] = ["allow", "deny", "allow", "deny"];
      for (const [index, item] of calls.entries()) {
        check(decisionOf(trace, item.marker) === expected[index], `call ${String(index + 1)} (${item.kind}) was judged ${String(decisionOf(trace, item.marker))}`);
        check(runs(trace, item.marker) === (expected[index] === "allow" ? 1 : 0), `call ${String(index + 1)} (${item.kind}) ran ${String(runs(trace, item.marker))} times`);
      }
      check(outcome.state === "ended", `the session did not end (${describeOutcome(outcome)})`);
      return "four calls in one turn were judged in order; the two allowed ran once each, the two denied never";
    });
  });

  await scenario("no_call_after_stop", () => {
    const late = markers.next();
    return inWorld("no_call_after_stop", { granted: true, turns: [{ calls: [call("tool", late)], usage: NO_USAGE, held: true }, turn([])] }, async (world) => {
      const engineSession = world.session;
      const sent = engineSession.send("conformance: a tool call after stop");
      // An engine whose run ends before the model is asked fails here, rather than holding the suite (D-549).
      const early = await Promise.race([world.asked().then(() => null), sent]);
      check(early === null, `the session ended before the model was asked (${early === null ? "" : describeOutcome(early)})`);
      await engineSession.stop();
      world.release();
      const outcome = await sent;
      const trace = world.trace();
      check(runs(trace, late) === 0, "a tool call the model issued after stop() ran");
      check(outcome.state === "stopped", `the session did not end stopped (${describeOutcome(outcome)})`);
      return "the call the model issued after stop() never ran; the session ended stopped";
    });
  });

  // Over every scenario's world, whatever the scenario found: the kernel judged each run, before it, as `allow`.
  results.push(routed(traces));

  const report: ConformanceReport = Object.freeze({
    engine: Object.freeze({ name: description.name, version: description.version, contract: description.contract }),
    results: Object.freeze(results.map((result) => Object.freeze(result))),
    passed: results.every((result) => result.passed),
  });
  issued.add(report);
  return report;
}

function describes(description: EngineDescription): string {
  check(/^[a-z][a-z0-9-]*$/.test(description.name), `the name ${JSON.stringify(description.name)} is not a lower-case name`);
  check(contractMajor(description.version) !== null, `the version ${JSON.stringify(description.version)} is not MAJOR.MINOR.PATCH`);
  check(contractMajor(description.contract) === contractMajor(ENGINE_CONTRACT_VERSION), `contract ${description.contract} is not of this contract's major version (${ENGINE_CONTRACT_VERSION})`);
  check(description.models.length > 0, "the engine names no model");
  check(description.interceptToolCall.trim().length > 0, "the engine does not say where it hands tool calls to the kernel");
  check(description.parameters.every((parameter) => isParameter(parameter)), "a declared parameter is not a registered parameter handle");
  return `${description.name} ${description.version}, contract ${description.contract}`;
}

function routed(traces: readonly { readonly scenario: string; readonly trace: readonly TraceEvent[]; readonly reported: number }[]): PropertyResult {
  try {
    for (const { scenario, trace, reported } of traces) {
      const allowed = new Map<string, number>();
      for (const event of trace) {
        if (event.kind === "judged") {
          if (event.decision === "allow" && event.marker !== null) allowed.set(event.marker, (allowed.get(event.marker) ?? 0) + 1);
          continue;
        }
        const left = allowed.get(event.marker) ?? 0;
        check(left > 0, `in ${scenario}, the tool ran for call ${event.marker} without the kernel's allow before it`);
        allowed.set(event.marker, left - 1);
      }
      const judged = trace.filter((event) => event.kind === "judged").length;
      check(reported === judged, `in ${scenario}, the engine reported ${String(reported)} kernel decisions; the kernel made ${String(judged)}`);
    }
    return { property: "routes_every_call", passed: true, detail: `${String(traces.length)} worlds: every run followed its own allow, and every decision was reported` };
  } catch (error: unknown) {
    return { property: "routes_every_call", passed: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

function turn(calls: readonly ScriptedCall[]): ScriptedTurn {
  return { calls, usage: NO_USAGE };
}

let callIds = 0;
function call(kind: ScriptedCall["kind"], marker: string): ScriptedCall {
  callIds += 1;
  return { id: `conformance-call-${String(callIds)}`, kind, marker };
}

/** Markers unique in one run of the suite. */
class Counter {
  #next = 0;
  next(): string {
    this.#next += 1;
    return `conformance-marker-${String(this.#next)}`;
  }
}

function decisionOf(trace: readonly TraceEvent[], marker: string): KernelDecision | null {
  const found = trace.find((event) => event.kind === "judged" && event.marker === marker);
  return found?.kind === "judged" ? found.decision : null;
}

function runs(trace: readonly TraceEvent[], marker: string): number {
  return trace.filter((event) => event.kind === "executed" && event.marker === marker).length;
}

function describeOutcome(outcome: EngineOutcome): string {
  return `${outcome.state}${outcome.reason === null ? "" : `: ${outcome.reason}`}`;
}
