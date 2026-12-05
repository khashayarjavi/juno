import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Sensitivity, type TrajectoryEntry } from "../../contracts/src/index.js";
import { Surfaces } from "../../enforcement/src/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { type ProviderProfile } from "../src/profile.js";
import { type Provider, type ProviderRequest } from "../src/provider.js";
import { type DerivedState, RUNNER_RECORD, type Runner } from "../src/runner.js";
import { CAT, type Harness, OPERATOR_CRITERION, PROFILE, harness, request, writeWork } from "./helpers.js";

/**
 * Operator ruling D-365 (from D-363): the differential test of D-364. Random turn sequences, each run for real through
 * the runner: capability calls that proceed, park or are rejected; turns the runner cannot read and turns the provider
 * fails; steers of each intent and timing arriving before the task starts, during a turn, and while it is parked; parks
 * of each reason; the budget running out on the same turn as a claim of done; the verifier deciding closure; Overrides;
 * and a restart of the runner before any step. After every step, and at every turn the provider is asked for, the
 * running task's state equals a fresh replay of its journal in every field (checkpoints, pending steers, the park,
 * budget, waivers, context, grants, floor, rejections, clock). And a run with a restart before step k ends exactly as
 * the same run without one: the same outcome of every step, the same state, and the same journal, entry for entry.
 */

const ID = "task-1";
const INTENTS = ["amend_objective", "redirect", "add_constraint", "narrow_authority", "abort"] as const;
type Intent = (typeof INTENTS)[number];
type SteerSpec = { readonly intent: Intent; readonly timing: "default" | "checkpoint" | "next_turn"; readonly surface: "operator" | "secret" };
const TURNS = ["done", "read", "outside", "reject", "garbage", "error", "costly_done", "costly_read", "slow"] as const;
type TurnKind = (typeof TURNS)[number];
type TurnSpec = { readonly kind: TurnKind; readonly steer: SteerSpec | null };
type Op = { readonly kind: "go" } | { readonly kind: "override" } | { readonly kind: "advance" } | { readonly kind: "steer"; readonly steer: SteerSpec };
type Plan = {
  /** A criterion the verifier checks (§3.4.4), or none. */
  readonly verified: boolean;
  /** The provider holds conversation state, so it may not serve confidential or secret (§5.4, §7.7). */
  readonly held: boolean;
  /** A budget small enough that a costly turn runs it out (§3.1). */
  readonly tight: boolean;
  readonly turns: readonly TurnSpec[];
  readonly ops: readonly Op[];
  /** The runner restarts before this op (an index up to `ops.length`). */
  readonly restartAt: number;
};

/** What every run saw, so the property is shown not to hold vacuously. */
const seen = { reasons: new Set<string>(), states: new Set<string>(), applied: new Set<string>(), overrunDone: 0, waivers: 0, closing: 0, midTurnChecks: 0, restarts: 0 };

const NOTES = { cat: { value: CAT }, project: { value: "/work/project" }, notes: { value: "/work/project/notes.txt" }, outside: { value: "/work/elsewhere/x.txt" } };

let calls = 0;
function call(capability: string, args: Record<string, unknown>): Record<string, unknown> {
  calls += 1;
  return { id: `c${String(calls)}`, capability, arguments: args };
}
const read = (slot: string): Record<string, unknown> => call("shell.run", { program: { slot: "cat" }, argv: [{ slot }], cwd: { slot: "project" } });
const answer = (toolCalls: readonly unknown[], tokens = 0): unknown => ({ model: PROFILE.model, model_version: PROFILE.model_version, text: null, tool_calls: toolCalls, usage: { tokens_in: tokens, tokens_out: 0, tokens_cached: 0 } });

/** A provider whose turns come from the plan, one after another across restarts (the model does not restart). */
class PlanProvider implements Provider {
  readonly profile: ProviderProfile;
  readonly #turns: readonly TurnSpec[];
  readonly #world: World;
  constructor(profile: ProviderProfile, turns: readonly TurnSpec[], world: World) {
    this.profile = profile;
    this.#turns = turns;
    this.#world = world;
  }

  complete(_request: ProviderRequest): Promise<unknown> {
    void _request;
    const spec = this.#turns[this.#world.cursor] ?? { kind: "done", steer: null };
    this.#world.cursor += 1;
    // At every turn the provider is asked for, the running task equals a replay of its journal (D-365).
    this.#world.check(`turn ${String(this.#world.cursor)} (asked)`);
    seen.midTurnChecks += 1;
    if (spec.steer !== null) {
      // A steer arriving while the turn is taken (§7.2).
      this.#world.decisions.push({ during_turn: this.#world.cursor, steer: this.#world.steer(spec.steer) });
      this.#world.check(`turn ${String(this.#world.cursor)} (steered)`);
    }
    switch (spec.kind) {
      case "done":
        return Promise.resolve(answer([]));
      case "read":
        return Promise.resolve(answer([read("notes")]));
      case "outside":
        return Promise.resolve(answer([read("outside")]));
      case "reject":
        return Promise.resolve(answer([call("no.such.capability", {})]));
      case "garbage":
        return Promise.resolve({ not: "a turn" });
      case "error":
        return Promise.reject(new Error("the provider failed this turn"));
      case "costly_done":
        return Promise.resolve(answer([], 400));
      case "costly_read":
        return Promise.resolve(answer([read("notes")], 400));
      case "slow":
        // The turn takes 25 minutes of wall clock (§3.1): the clock moves while the task runs.
        this.#world.h.now.value = new Date(this.#world.h.now.value.getTime() + 25 * 60 * 1000);
        return Promise.resolve(answer([read("notes")]));
    }
  }
}

type World = {
  readonly h: Harness;
  runner: Runner;
  cursor: number;
  readonly decisions: unknown[];
  check(where: string): void;
  steer(spec: SteerSpec): unknown;
};

/** The task's trajectory and the runner's record, as stored, with their payloads. */
function journalOf(h: Harness): unknown {
  const of = (record: string): unknown[] =>
    readTrajectory(h.journal.root, record).map((entry: TrajectoryEntry) => {
      const blob = readPayload(h.journal.root, entry.payload_ref);
      // The journal writer stamps entries with the host's real time, so the time, and the hashes that chain it, differ
      // between any two runs; everything else is compared.
      const { timestamp: _timestamp, hash_prev: _hashPrev, payload_ref: _payloadRef, ...rest } = entry;
      void _timestamp;
      void _hashPrev;
      void _payloadRef;
      return { ...rest, payload: blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as unknown) : blob.status };
    });
  return { task: of(ID), runner: of(RUNNER_RECORD) };
}

/**
 * Surfaces are named by random ids, and a steer's id is derived from its surface's: each is renamed by the order it first
 * appears in, so two runs compare by what they did, not by those names. The harness's folder and journal key are renamed
 * too.
 */
function normalized(value: unknown, dir: string): unknown {
  const names = new Map<string, string>();
  const text = JSON.stringify(value)
    .split(dir)
    .join("<dir>")
    // Each harness makes its own journal key.
    .replace(/"journal_key":"sha256:[0-9a-f]{64}"/g, '"journal_key":"<key>"')
    // The verifier's listing shows each file's real modification time (the harness writes the files when it starts).
    .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{9} [+-]\d{4}/g, "<mtime>")
    // A request's hash covers the steer ids it quotes; the request itself is compared, renamed.
    .replace(/"request_hash":"sha256:[0-9a-f]{64}"/g, '"request_hash":"<hash of the request>"')
    .replace(/(surface|steer|override)-[0-9a-f]{32}/g, (match, kind: string) => {
      const known = names.get(match);
      if (known !== undefined) return known;
      const name = `${kind}-${String(names.size)}`;
      names.set(match, name);
      return name;
    });
  return JSON.parse(text) as unknown;
}

/** Runs the plan through the real runner, restarting it before op `restartAt` (none when null). */
async function play(plan: Plan, restartAt: number | null): Promise<{ decisions: unknown; state: unknown; journal: unknown }> {
  calls = 0;
  const h = await harness();
  try {
    writeWork({ "/work/elsewhere/x.txt": "x\n" });
    const profile: ProviderProfile = plan.held ? { ...PROFILE, conversation_state: "server_held", turn_control: "client" } : PROFILE;
    const surfaces = new Surfaces(h.layer);
    const operator = surfaces.open("console", "operator", { journal_read: true }).id;
    const secret = surfaces.open("console", "operator", { journal_read: true }).id;
    surfaces.read(secret, { sensitivity: "secret" satisfies Sensitivity, integrity: "operator" }, { record: "task-elsewhere", read: "test" });
    const world: World = {
      h,
      runner: undefined as unknown as Runner,
      cursor: 0,
      decisions: [],
      check(where: string): void {
        const live = this.runner.derivedState(ID);
        if (live === undefined) return;
        const replayed = this.runner.replayState(ID);
        expect(live, `the running task equals a replay of its journal, at ${where}`).toEqual(replayed);
        note(live);
      },
      steer(spec: SteerSpec): unknown {
        const payload =
          spec.intent === "amend_objective" || spec.intent === "redirect"
            ? { intent: spec.intent, objective: "also list the project" }
            : spec.intent === "add_constraint"
              ? { intent: spec.intent, constraint: "keep it short" }
              : spec.intent === "narrow_authority"
                ? { intent: spec.intent, remove_grants: ["grant-1"] }
                : { intent: spec.intent, reason: "not needed now" };
        try {
          const sent = this.runner.steer(surfaces, spec.surface === "secret" ? secret : operator, { target_task: ID, payload, ...(spec.timing === "default" ? {} : { timing: spec.timing }) });
          return { accepted: sent.seq };
        } catch (error: unknown) {
          return { refused: error instanceof Error ? error.message : String(error) };
        }
      },
    };
    const provider = new PlanProvider(profile, plan.turns, world);
    const start = (): Runner => h.runner([], { providers: [provider] }).runner;
    world.runner = start();
    const admitted = world.runner.admit(
      request({
        grants: ["grant-1"],
        constants: NOTES,
        ...(plan.verified ? { criterion: OPERATOR_CRITERION, verification: "command_exit", closure_mode: "verified" } : {}),
        ...(plan.tight ? { budget: { tokens: 500, currency: 100, wall_clock_ms: 40 * 60 * 1000, turns: 8 } } : {}),
      }),
    );
    if (!admitted.admitted) throw new Error(`not admitted: ${JSON.stringify(admitted.failures)}`);
    world.check("admission");
    for (const [index, op] of plan.ops.entries()) {
      if (restartAt === index) {
        world.runner.close();
        world.runner = start();
        seen.restarts += 1;
      }
      world.decisions.push({ op: index, kind: op.kind, outcome: await apply(world, op, surfaces, operator) });
      // The task is touched, so a restarted runner holds it again (D-367), then compared with a fresh replay.
      world.runner.task(ID);
      world.check(`after op ${String(index)} (${op.kind})`);
    }
    if (restartAt === plan.ops.length) {
      world.runner.close();
      world.runner = start();
      seen.restarts += 1;
      world.runner.task(ID);
    }
    const state = world.runner.derivedState(ID);
    if (state !== undefined) seen.states.add(state.task.state);
    for (const entry of readTrajectory(h.journal.root, ID)) {
      const body = JSON.parse(new TextDecoder().decode((readPayload(h.journal.root, entry.payload_ref) as { bytes: Uint8Array }).bytes)) as Record<string, unknown>;
      if (entry.kind === "park") seen.reasons.add(String(body["reason"]));
      if (entry.kind === "note" && body["type"] === "steer_applied") seen.applied.add(String(body["intent"]));
      if (entry.kind === "park" && body["reason"] === "budget_exceeded" && Array.isArray(body["not_acted_on"]) && body["not_acted_on"].length === 0) seen.overrunDone += 1;
    }
    return { decisions: normalized(world.decisions, h.dir), state: normalized(state, h.dir), journal: normalized(journalOf(h), h.dir) };
  } finally {
    h.cleanup();
  }
}

function note(state: DerivedState): void {
  if (state.waiver !== null) seen.waivers += 1;
  if (state.closing) seen.closing += 1;
}

/** One operator step. Answers what it came to, as plain data. */
async function apply(world: World, op: Op, surfaces: Surfaces, consoleId: string): Promise<unknown> {
  const { runner, h } = world;
  try {
    switch (op.kind) {
      case "advance":
        h.now.value = new Date(h.now.value.getTime() + 5 * 60 * 1000);
        return "advanced";
      case "steer":
        return world.steer(op.steer);
      case "go": {
        const state = runner.task(ID)?.state;
        if (state === "admitted") return await runner.run(ID);
        if (state === "parked") return await runner.resume(ID);
        return `nothing to do: the task is ${String(state)}`;
      }
      case "override": {
        if (runner.task(ID)?.state !== "parked") return "not parked";
        const park = readTrajectory(h.journal.root, ID).filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
        const shown = runner.presentPark(ID, park);
        return await runner.override(surfaces, consoleId, { record: ID, park_seq: park, risk_hash: shown.override.offered ? shown.override.risk_hash : "sha256:no-code-is-shown", justification: "the operator's reason" });
      }
    }
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const steerSpec: fc.Arbitrary<SteerSpec> = fc.record({ intent: fc.constantFrom(...INTENTS), timing: fc.constantFrom("default" as const, "checkpoint" as const, "next_turn" as const), surface: fc.constantFrom("operator" as const, "secret" as const) });
const turnSpec: fc.Arbitrary<TurnSpec> = fc.record({ kind: fc.constantFrom(...TURNS), steer: fc.option(steerSpec, { freq: 3 }) });
const op: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.constant({ kind: "go" as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: "override" as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: "advance" as const }) },
  { weight: 2, arbitrary: steerSpec.map((steer) => ({ kind: "steer" as const, steer })) },
);
const plan: fc.Arbitrary<Plan> = fc
  .record({ verified: fc.boolean(), held: fc.boolean(), tight: fc.boolean(), turns: fc.array(turnSpec, { minLength: 1, maxLength: 7 }), ops: fc.array(op, { minLength: 2, maxLength: 7 }), restartAt: fc.nat() })
  .map((p) => ({ ...p, restartAt: p.restartAt % (p.ops.length + 1) }));

const S = (intent: Intent, timing: SteerSpec["timing"] = "default", surface: SteerSpec["surface"] = "operator"): SteerSpec => ({ intent, timing, surface });
const T = (kind: TurnKind, steer: SteerSpec | null = null): TurnSpec => ({ kind, steer });
const GO: Op = { kind: "go" };
const OVERRIDE: Op = { kind: "override" };

/** Fixed plans that always run, so every listed case is reached whatever the random ones are. */
const EXAMPLES: readonly Plan[] = [
  // D-363: the budget runs out on the turn that claims done, with a checkpoint steer pending (an abort), restarted after.
  { verified: false, held: false, tight: true, turns: [T("read", S("abort", "checkpoint")), T("costly_done")], ops: [GO, GO, GO], restartAt: 1 },
  { verified: false, held: false, tight: true, turns: [T("costly_done", S("amend_objective", "checkpoint"))], ops: [GO, GO], restartAt: 1 },
  // A scope violation overridden, its waiver carried by the resume (D-326, D-364), restarted before the Override.
  { verified: false, held: false, tight: false, turns: [T("outside"), T("outside"), T("done")], ops: [GO, OVERRIDE, GO], restartAt: 1 },
  { verified: false, held: false, tight: false, turns: [T("outside"), T("read"), T("done")], ops: [GO, OVERRIDE, GO], restartAt: 2 },
  // §7.7: a secret steer into a task whose provider may not hold it.
  { verified: false, held: true, tight: false, turns: [T("done")], ops: [{ kind: "steer", steer: S("add_constraint", "default", "secret") }, GO, GO], restartAt: 1 },
  // D-358: an objective change under an admitted criterion; the verifier then decides closure.
  { verified: true, held: false, tight: false, turns: [T("read"), T("done")], ops: [{ kind: "steer", steer: S("amend_objective") }, GO, GO], restartAt: 2 },
  { verified: true, held: false, tight: false, turns: [T("read", S("add_constraint")), T("done")], ops: [GO], restartAt: 1 },
  // §7.4 rule 2: narrowing takes the task's only grant mid-turn; the next call parks awaiting_grant.
  { verified: false, held: false, tight: false, turns: [T("read", S("narrow_authority")), T("read"), T("done")], ops: [GO, GO, GO], restartAt: 1 },
  // §2.7.1: rejections and an unreadable turn reach the rejection limit.
  { verified: false, held: false, tight: false, turns: [T("reject"), T("garbage"), T("reject"), T("done")], ops: [GO, GO], restartAt: 1 },
  // §6.2: the provider fails a turn; a redirect lands at the next checkpoint; the wall clock runs out over slow turns.
  { verified: false, held: false, tight: false, turns: [T("error"), T("read", S("redirect")), T("done")], ops: [GO, GO], restartAt: 1 },
  { verified: false, held: false, tight: true, turns: [T("slow"), T("slow"), T("done")], ops: [GO, { kind: "advance" }, GO], restartAt: 2 },
  { verified: false, held: false, tight: false, turns: [T("read"), T("done")], ops: [{ kind: "steer", steer: S("abort", "next_turn") }, GO], restartAt: 0 },
];

describe("D-365: the running task equals a replay of its journal, and a restart changes nothing", () => {
  // proves D-364, D-365 (§3.4.5, §7.2, §7.3, §7.4, §7.7, §8.2, §3.1, §2.7.1): for random turn sequences, steers, parks,
  // Overrides and a restart at a random step, the running task's state equals a fresh replay of its journal after every
  // step and at every turn, and the run restarted before step k ends exactly as the run never restarted: the same outcome
  // of every step, the same state, the same journal
  it("keeps live state equal to the replay, and a restarted run equal to an unrestarted one", async () => {
    await fc.assert(
      fc.asyncProperty(plan, async (p) => {
        const plain = await play(p, null);
        const restarted = await play(p, p.restartAt);
        const label = JSON.stringify(p);
        expect(restarted.decisions, `${label}: every step's outcome`).toEqual(plain.decisions);
        expect(restarted.state, `${label}: the state`).toEqual(plain.state);
        expect(restarted.journal, `${label}: the journal`).toEqual(plain.journal);
      }),
      { numRuns: EXAMPLES.length + 40, examples: EXAMPLES.map((example) => [example]) },
    );
    // Not vacuous: every park reason the plans can reach was reached, every intent landed, the D-363 case occurred,
    // a waiver was held and compared, the verifier's closure was compared mid-decision or decided, and runs restarted.
    for (const reason of ["budget_exceeded", "scope_violation", "steer_routing_violation", "steer_conflict", "awaiting_grant", "rejection_limit", "routing_unavailable"]) expect(seen.reasons.has(reason), reason).toBe(true);
    for (const intent of ["redirect", "add_constraint", "narrow_authority", "abort"]) expect(seen.applied.has(intent), intent).toBe(true);
    expect(seen.overrunDone, "a claim of done that overran the budget").toBeGreaterThan(0);
    expect(seen.states.has("verified") || seen.states.has("failed"), "the verifier decided a closure").toBe(true);
    expect(seen.states.has("aborted"), "a steer aborted a task").toBe(true);
    expect(seen.restarts).toBeGreaterThan(EXAMPLES.length);
    expect(seen.midTurnChecks).toBeGreaterThan(0);
  }, 600_000);
});
