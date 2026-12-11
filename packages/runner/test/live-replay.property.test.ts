import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Sensitivity, type TrajectoryEntry } from "../../contracts/src/index.js";
import { GrantStore, LAYER_ACTOR, type SessionLayer, Surfaces, sessionEnd } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/layer.js";
import { TEST_ANCHOR } from "../../enforcement/test/test-keys.js";
import { AnchorReadBackError, JournalWriter, canonicalJson, readPayload, readTrajectory } from "../../journal/src/index.js";
import { type Adapter, CapabilityRegistry, loadRegistryEntry } from "../../registry/src/index.js";
import { type SourceRegistration } from "../src/admission.js";
import { type ProviderProfile } from "../src/profile.js";
import { type Provider, type ProviderRequest } from "../src/provider.js";
import { entriesFile } from "../../journal/src/layout.js";
import { type DerivedState, RUNNER_RECORD, Runner } from "../src/runner.js";
import { CAT, type Harness, OPERATOR_CRITERION, PROFILE, PROJECT_SOURCE, SHELL_RUN_FILE, grant, harness, hostResolver, request, standInAdapter, writeWork } from "./helpers.js";

/**
 * Operator ruling D-365 (from D-363): the differential test of D-364. Random turn sequences, each run for real through
 * the runner: capability calls that proceed, park or are rejected; turns the runner cannot read and turns the provider
 * fails; steers of each intent and timing arriving before the task starts, during a turn, and while it is parked; parks
 * of each reason; the budget running out on the same turn as a claim of done; the verifier deciding closure; Overrides;
 * the anchor destination lost while the task runs; the clock reaching the end of the task's time limit, with a clock
 * that moved during admission (D-370); and a restart before any step. A restart is a real one (D-369, from
 * round 6 of PR #79): the runner, the session layer, the grant store and the registry are dropped, and new ones are
 * opened on the same journal from disk. After every step, at every turn the provider is asked for, and at every call
 * the verifier or the model makes (so while the verifier decides closure too), the running task's state equals a fresh
 * replay of its journal in every field (checkpoints, pending steers, the park, budget, waivers, context, grants, floor,
 * rejections, clock, anchoring, a stop for good, the admission time the time limit runs from, the limits). And a run
 * with a restart before step k ends exactly as the same run without one: the same outcome of every step, the same
 * state, and the same journal, entry for entry.
 *
 * Operator ruling D-374 (from D-371): the journal holds several tasks (two, each op naming the one it acts on); a restart
 * touches none, some or all of them (only those are rebuilt: the others stay unheld until an op reaches them); and a
 * journal-wide entry arrives at any point: the layer's own stop of every session (an anchor that cannot be read back,
 * D-213, D-373), or that stop cut short by a crash (written journal-wide, nothing after it, the service then started
 * again). After every step every task the runner holds equals a fresh replay of its journal, both taken at one clock
 * reading; and a run restarted at step k still ends exactly as the same run without a restart, for every task.
 */

const ID = "task-1";
/** D-374: the tasks of the journal; an op names the one it acts on by its index. */
const IDS = ["task-1", "task-2"] as const;
type TaskIndex = 0 | 1;
const INTENTS = ["amend_objective", "redirect", "add_constraint", "narrow_authority", "abort"] as const;
type Intent = (typeof INTENTS)[number];
type SteerSpec = { readonly intent: Intent; readonly timing: "default" | "checkpoint" | "next_turn"; readonly surface: "operator" | "secret" };
const TURNS = ["done", "read", "outside", "reject", "garbage", "error", "costly_done", "costly_read", "slow", "literal_program", "secret_read", "read_twice"] as const;
type TurnKind = (typeof TURNS)[number];
type TurnSpec = { readonly kind: TurnKind; readonly steer: SteerSpec | null };
type Op =
  | { readonly kind: "go"; readonly t: TaskIndex }
  | { readonly kind: "override"; readonly t: TaskIndex }
  | { readonly kind: "advance" }
  | { readonly kind: "outage"; readonly t: TaskIndex }
  | { readonly kind: "ttl_edge"; readonly t: TaskIndex }
  | { readonly kind: "steer"; readonly t: TaskIndex; readonly steer: SteerSpec }
  /** D-374: the layer's stop of every session, journal-wide, as a run or resume of task `t` meets an anchor not read back. */
  | { readonly kind: "journal_stop"; readonly t: TaskIndex }
  /** D-374: the same stop cut short by a crash: journal-wide, nothing after it; the service then starts again. */
  | { readonly kind: "journal_stop_cut" }
  /** D-412: the second task is admitted now (a plan with `secondLater`), after anything before it, a journal-wide stop included. */
  | { readonly kind: "admit" };
/** D-374: the tasks a restart touches (rebuilds); the others stay unheld until an op reaches them. */
type Touch = "none" | "first" | "second" | "all";
type Plan = {
  /** A criterion the verifier checks (§3.4.4), or none. */
  readonly verified: boolean;
  /** The provider holds conversation state, so it may not serve confidential or secret (§5.4, §7.7). */
  readonly held: boolean;
  /** A budget small enough that a costly turn runs it out (§3.1). */
  readonly tight: boolean;
  /**
   * The task reads a confidential source too (never with a provider that holds conversation state, §5.4 check 5): every
   * call then reads above `shell.run`'s ceiling and parks sensitivity_ceiling, which an Override may waive (§8.2).
   */
  readonly confidential: boolean;
  readonly turns: readonly TurnSpec[];
  readonly ops: readonly Op[];
  /** The runner restarts before this op (an index up to `ops.length`). */
  readonly restartAt: number;
  /** D-374: the tasks that restart touches. */
  readonly touch: Touch;
  /**
   * D-409 (round 10 of PR #79): at the end, after any restart, the journal's own record stops verifying, and every task
   * is then run or resumed: held or not, each is judged alike (a restart after it is refused at start, so none follows).
   */
  readonly breakOwn?: boolean;
  /** D-412: the second task is not admitted at the start, only by an `admit` op. */
  readonly secondLater?: boolean;
};

/** What every run saw, so the property is shown not to hold vacuously. */
const seen = { reasons: new Set<string>(), states: new Set<string>(), applied: new Set<string>(), overrunDone: 0, waivers: new Set<string>(), closing: 0, stopped: 0, midTurnChecks: 0, callChecks: 0, restarts: 0, abandonedAfterCall: 0, ttlExpired: 0, touches: new Set<Touch>(), journalStops: 0, journalStopsCut: 0, stoppedJournalWideOnly: 0, secondTaskStates: new Set<string>(), unheldAtCheck: 0, brokenOwn: 0 };

const NOTES = {
  cat: { value: CAT },
  project: { value: "/work/project" },
  notes: { value: "/work/project/notes.txt" },
  outside: { value: "/work/elsewhere/x.txt" },
  // Material above `shell.run`'s input ceiling: reading it parks sensitivity_ceiling, which an Override may waive (§8.2).
  secretfile: { value: "/work/project/secret/s.txt", sensitivity: "confidential" },
};
const SECRET_SOURCE: SourceRegistration = { id: "secret", selector: { kind: "path", prefix: "/work/project/secret" }, data_class: { sensitivity: "confidential", integrity: "untrusted" } };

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

  async complete(_request: ProviderRequest): Promise<unknown> {
    void _request;
    const spec = this.#turns[this.#world.cursor] ?? { kind: "done", steer: null };
    this.#world.cursor += 1;
    // At every turn the provider is asked for, the running task equals a replay of its journal (D-365).
    this.#world.check(`turn ${String(this.#world.cursor)} (asked)`);
    seen.midTurnChecks += 1;
    if (spec.steer !== null && spec.kind === "read_twice") {
      // A steer arriving while the step's first call is made (§7.2): the call in flight is made, the rest abandoned.
      this.#world.armed = spec.steer;
    } else if (spec.steer !== null) {
      // A steer arriving while the turn is taken (§7.2).
      // D-456: a steer is received once its payload is scanned; the turn is answered after that.
      this.#world.decisions.push({ during_turn: this.#world.cursor, steer: await this.#world.steer(spec.steer) });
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
      // A costly turn alone spends more than a tight budget's 500 tokens (§3.1): it overruns on the turn itself.
      case "costly_done":
        return Promise.resolve(answer([], 600));
      case "costly_read":
        return Promise.resolve(answer([read("notes")], 600));
      case "slow":
        // The turn takes 25 minutes of wall clock (§3.1): the clock moves while the task runs.
        this.#world.h.now.value = new Date(this.#world.h.now.value.getTime() + 25 * 60 * 1000);
        return Promise.resolve(answer([read("notes")]));
      case "literal_program":
        // An instruction field filled with a literal the model wrote: parks integrity_floor (invariant 4).
        return Promise.resolve(answer([call("shell.run", { program: CAT, argv: [{ slot: "notes" }], cwd: { slot: "project" } })]));
      case "secret_read":
        return Promise.resolve(answer([read("secretfile")]));
      case "read_twice":
        return Promise.resolve(answer([read("notes"), read("notes")]));
    }
  }
}

/** The stand-in program, held until its gate file exists (D-456: a steer received during a call). */
const GATED_STAND_IN = `const fs = require("node:fs");
const [gate, code, ...rest] = process.argv.slice(1);
const timer = setInterval(() => {
  if (!fs.existsSync(gate)) return;
  clearInterval(timer);
  process.argv = [process.argv[0], ...rest];
  new Function("require", code)(require);
}, 5);`;

type World = {
  readonly h: Harness;
  runner: Runner;
  cursor: number;
  /** A steer to send while the next call is planned (§7.2: during a step, after its first call started). */
  armed: SteerSpec | null;
  readonly decisions: unknown[];
  check(where: string): void;
  restart(touch: Touch, crash?: (journalRecord: string) => void): Promise<void>;
  /** D-412: admits the second task now (once); answers the outcome. */
  admitSecond(): Promise<unknown>;
  /** The session layer the runner now runs on. */
  layer(): SessionLayer;
  steer(spec: SteerSpec, target?: string): Promise<unknown>;
};

/** Whether the journal holds a record of `id` (one admitted, or one a refusal named). */
function layoutHas(h: Harness, id: string): boolean {
  return existsSync(entriesFile(h.journal.root, id));
}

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
  // D-416: every record is compared without the anchoring layer's notes of a failed anchoring (whether a record's last
  // entries were yet copied off the host when an anchoring failed): a start anchors every record not yet anchored, by
  // design (§3.4.1, D-201), so a restart moves when a record is anchored, and nothing else. Every other entry (the
  // layer's `stopped` notes included) is compared, in order: by its place among them, not its seq, which those notes
  // shift.
  const compared = (record: string): unknown[] =>
    (of(record) as { actor: string; seq: number; payload: { type?: unknown } }[]).filter((entry) => !(entry.actor === "juno.anchoring" && entry.payload?.type === "anchor_failed")).map((entry, index) => ({ ...entry, seq: index }));
  return { tasks: IDS.map((id) => compared(id)), runner: compared(RUNNER_RECORD) };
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
    // A chain head's hash covers the entries' real times (as `hash_prev` does); its `seq` is compared.
    .replace(/"head":"sha256:[0-9a-f]{64}"/g, '"head":"<hash of the head>"')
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
  const work = join(h.dir, "work");
  let layer: SessionLayer = h.layer;
  let current: Runner | undefined;
  try {
    writeWork({ "/work/elsewhere/x.txt": "x\n", "/work/project/secret/s.txt": "s\n" });
    const profile: ProviderProfile = plan.held ? { ...PROFILE, conversation_state: "server_held", turn_control: "client" } : PROFILE;
    // The console is not the runner: it lives on across the runner's restart, with its surfaces.
    const surfaces = new Surfaces(h.layer);
    const operator = surfaces.open("console", "operator", { journal_read: true }).id;
    const secret = surfaces.open("console", "operator", { journal_read: true }).id;
    surfaces.read(secret, { sensitivity: "secret" satisfies Sensitivity, integrity: "operator" }, { record: "task-elsewhere", read: "test" });
    const world: World = {
      h,
      restart: () => Promise.resolve(),
      admitSecond: () => Promise.resolve(undefined),
      layer: () => layer,
      runner: undefined as unknown as Runner,
      cursor: 0,
      armed: null,
      decisions: [],
      check(where: string): void {
        // D-374: one clock reading for both snapshots.
        const at = h.now.value.getTime();
        for (const id of IDS) {
          const live = this.runner.derivedState(id, at);
          if (live === undefined) {
            seen.unheldAtCheck += 1;
            continue;
          }
          const replayed = this.runner.replayState(id, at);
          expect(live, `${id} equals a replay of its journal, at ${where}`).toEqual(replayed);
          note(live);
        }
      },
      async steer(spec: SteerSpec, target: string = ID): Promise<unknown> {
        const payload =
          spec.intent === "amend_objective" || spec.intent === "redirect"
            ? { intent: spec.intent, objective: "also list the project" }
            : spec.intent === "add_constraint"
              ? { intent: spec.intent, constraint: "keep it short" }
              : spec.intent === "narrow_authority"
                ? { intent: spec.intent, remove_grants: ["grant-1"] }
                : { intent: spec.intent, reason: "not needed now" };
        try {
          const sent = await this.runner.steer(surfaces, spec.surface === "secret" ? secret : operator, { target_task: target, payload, ...(spec.timing === "default" ? {} : { timing: spec.timing }) });
          return { accepted: sent.seq };
        } catch (error: unknown) {
          return { refused: error instanceof Error ? error.message : String(error) };
        }
      },
    };
    let gates = 0;
    const provider = new PlanProvider(profile, plan.turns, world);
    // Every call the model or the verifier makes is planned by the adapter: the task is compared there too, so while the
    // verifier decides closure (D-360) as well as at every other call.
    const checking: Adapter = {
      ...standInAdapter,
      plan: (capabilityCall) => {
        // Registration's conformance suite plans calls too, before the runner exists: only a real call is compared.
        if (!starting) {
          world.check("a call's planning");
          seen.callChecks += 1;
          const armed = world.armed;
          if (armed !== null) {
            world.armed = null;
            // D-456: a steer is received once its payload is scanned (in a worker). The call is held in flight (its
            // program waits for a gate) until the steer is received and the task compared, so the steer always lands
            // during the call, in every run alike.
            const decision: { during_call: number; steer?: unknown } = { during_call: world.cursor };
            world.decisions.push(decision);
            gates += 1;
            const gate = join(h.dir, `call-gate-${String(gates)}`);
            void world
              .steer(armed)
              .then((outcome) => {
                decision.steer = outcome;
                world.check("a call's planning (steered)");
              })
              .finally(() => {
                writeFileSync(gate, "");
              });
            const planned = standInAdapter.plan(capabilityCall);
            return { file: planned.file, args: ["-e", GATED_STAND_IN, gate, ...planned.args.slice(1)] };
          }
        }
        return standInAdapter.plan(capabilityCall);
      },
    };
    /** Starts a runner, as the service does at start: a registry, a grant store and a runner, all new, on `layer`. */
    let starting = false;
    // D-370: during admission the runner's clock moves on each reading (admission takes time on a real clock), so a
    // session timed from any reading but the one its journal records shows in the TTL boundary step.
    let ticking = false;
    const clock = (): Date => {
      if (ticking) h.now.value = new Date(h.now.value.getTime() + 250);
      return h.now.value;
    };
    const start = (): Runner => {
      const registry = new CapabilityRegistry();
      starting = true;
      const registered = registry.register(loadRegistryEntry(SHELL_RUN_FILE), [checking]);
      starting = false;
      if (!registered.registered) throw new Error("shell.run did not register");
      const grants = new GrantStore(TEST_ANCHOR);
      grants.add(grant());
      current = new Runner({ layer, registry, grants, providers: [provider], sources: [PROJECT_SOURCE, SECRET_SOURCE], clock, resolver: hostResolver(work) });
      return current;
    };
    /**
     * A real restart (D-369): everything in memory is dropped, and the layer is opened again from the journal on disk.
     * D-374: it touches the tasks `touch` names, and only those are rebuilt; `crash` is written while the service is down.
     */
    const restart = async (touch: Touch, crash?: (journalRecord: string) => void): Promise<void> => {
      world.runner.close();
      const own = layer.journalRecord;
      await layer.close();
      crash?.(own);
      layer = await openTestLayer("runner", { journal: join(h.dir, "journal"), workspaces: [work], state: [{ what: "the checkpoint store", path: join(h.dir, "checkpoints"), kind: "dir" }], anchoring: h.anchoring, clock: () => h.now.value });
      world.runner = start();
      seen.restarts += 1;
      seen.touches.add(touch);
      for (const [index, id] of IDS.entries()) if (touch === "all" || (touch === "first" && index === 0) || (touch === "second" && index === 1)) world.runner.task(id);
    };
    world.restart = restart;
    world.runner = start();
    // D-374: several tasks, admitted one after another (the second with the plain shape); D-412: the second, in a plan
    // with `secondLater`, only by an `admit` op, at any point.
    const admitTask = async (id: string): Promise<ReturnType<Runner["admit"]>> => {
      ticking = id === ID;
      const admitted = await world.runner.admit(
        request({
          id,
          grants: ["grant-1"],
          constants: id === ID && plan.confidential && !plan.held ? NOTES : { cat: NOTES.cat, project: NOTES.project, notes: NOTES.notes, outside: NOTES.outside },
          sources: id === ID && plan.confidential && !plan.held ? ["project", "secret"] : ["project"],
          ...(id === ID && plan.verified ? { criterion: OPERATOR_CRITERION, verification: "command_exit", closure_mode: "verified" } : {}),
          ...(plan.tight ? { budget: { tokens: 500, currency: 100, wall_clock_ms: 40 * 60 * 1000, turns: 8 } } : {}),
        }),
      );
      ticking = false;
      return admitted;
    };
    let secondAdmitted = false;
    world.admitSecond = async (): Promise<unknown> => {
      if (secondAdmitted) return "already admitted";
      secondAdmitted = true;
      const outcome = await admitTask(IDS[1]);
      return outcome.admitted ? "admitted" : { refused: outcome.failures };
    };
    const first = await admitTask(ID);
    if (!first.admitted) throw new Error(`not admitted: ${JSON.stringify(first.failures)}`);
    if (plan.secondLater !== true) await world.admitSecond();
    world.check("admission");
    for (const [index, op] of plan.ops.entries()) {
      if (restartAt === index) await restart(plan.touch);
      world.decisions.push({ op: index, kind: op.kind, ...("t" in op ? { task: IDS[op.t] } : {}), outcome: await apply(world, op, surfaces, operator) });
      // Only the task the op acted on is touched (D-374: a task no op reached since a restart stays unheld).
      if ("t" in op) world.runner.task(IDS[op.t]);
      world.check(`after op ${String(index)} (${op.kind})`);
    }
    if (restartAt === plan.ops.length) await restart(plan.touch);
    if (plan.breakOwn === true) {
      appendFileSync(entriesFile(h.journal.root, layer.journalRecord), '{"forged":true}\n');
      seen.brokenOwn += 1;
      for (const [index, id] of IDS.entries()) {
        world.decisions.push({ after_own_record_broke: id, outcome: await apply(world, { kind: "go", t: index as TaskIndex }, surfaces, operator) });
        world.check(`after the journal's own record broke (${id})`);
      }
    }
    // Every task is touched at the end, so the two runs compare every task's state.
    const state = IDS.map((id) => {
      world.runner.task(id);
      return world.runner.derivedState(id, h.now.value.getTime()) ?? null;
    });
    for (const [index, task] of state.entries()) {
      if (task === null) continue;
      if (index === 0) seen.states.add(task.task.state);
      else seen.secondTaskStates.add(task.task.state);
      if (task.stopped !== null) seen.stopped += 1;
    }
    // A task stopped for good though its own record holds no stop: reached by a journal-wide entry alone (D-373).
    for (const [index, id] of IDS.entries()) {
      const own = readTrajectory(h.journal.root, id).some((entry) => sessionEnd(entry, JSON.parse(new TextDecoder().decode((readPayload(h.journal.root, entry.payload_ref) as { bytes: Uint8Array }).bytes)) as unknown)?.stop === true);
      if (typeof state[index]?.stopped === "string" && !own) seen.stoppedJournalWideOnly += 1;
    }
    for (const entry of readTrajectory(h.journal.root, ID)) {
      const body = JSON.parse(new TextDecoder().decode((readPayload(h.journal.root, entry.payload_ref) as { bytes: Uint8Array }).bytes)) as Record<string, unknown>;
      if (entry.kind === "park") seen.reasons.add(String(body["reason"]));
      if (entry.kind === "note" && body["type"] === "steer_applied") seen.applied.add(String(body["intent"]));
      if (entry.kind === "park" && body["reason"] === "budget_exceeded" && Array.isArray(body["not_acted_on"]) && body["not_acted_on"].length === 0) seen.overrunDone += 1;
      if (entry.kind === "abandon" && Array.isArray(body["done"]) && body["done"].length > 0) seen.abandonedAfterCall += 1;
      if (entry.kind === "note" && body["type"] === "state" && body["reason"] === "ttl_expired") seen.ttlExpired += 1;
    }
    return { decisions: normalized(world.decisions, h.dir), state: normalized(state, h.dir), journal: normalized(journalOf(h), h.dir) };
  } finally {
    // The runner and the layer it ran on are closed before the folder is removed.
    current?.close();
    await layer.close().catch(() => undefined);
    h.cleanup();
  }
}

function note(state: DerivedState): void {
  if (state.waiver !== null && state.waiver !== undefined) seen.waivers.add(state.waiver.reason);
  if (state.closing) seen.closing += 1;
}

/** One operator step. Answers what it came to, as plain data. */
async function apply(world: World, op: Op, surfaces: Surfaces, consoleId: string): Promise<unknown> {
  const { runner, h } = world;
  const id = "t" in op ? IDS[op.t] : ID;
  /** Runs or resumes the op's task, as the operator would. */
  const go = async (): Promise<unknown> => {
    const state = runner.task(id)?.state;
    if (state === "admitted") return await runner.run(id);
    if (state === "parked") return await runner.resume(id);
    return `nothing to do: the task is ${String(state)}`;
  };
  try {
    switch (op.kind) {
      case "advance":
        h.now.value = new Date(h.now.value.getTime() + 5 * 60 * 1000);
        return "advanced";
      case "ttl_edge": {
        // The clock reaches exactly the end of the task's time limit as its journal records it (§6.4, D-370), and the
        // task is resumed or run: it fails ttl_expired, whatever runner holds it.
        const first = readTrajectory(h.journal.root, id)[0];
        if (first === undefined) return "no task";
        const admission = JSON.parse(new TextDecoder().decode((readPayload(h.journal.root, first.payload_ref) as { bytes: Uint8Array }).bytes)) as { admitted_at: string; task: { ttl: number } };
        h.now.value = new Date(Date.parse(admission.admitted_at) + admission.task.ttl);
        return await go();
      }
      case "outage": {
        // The anchor destination is lost for one step (§3.4.1), after an anchoring interval has passed: a task that runs
        // now cannot have its head copied off the host, and fails anchor_unavailable, a stop for good (D-198, D-203).
        h.now.value = new Date(h.now.value.getTime() + 2 * 60 * 60 * 1000);
        h.anchors.unreachable = "the destination is down";
        try {
          return await go();
        } finally {
          h.anchors.unreachable = null;
        }
      }
      case "journal_stop": {
        // D-213, D-373, D-374: an anchor written but not read back from the pinned repository, as the op's task runs
        // after an anchoring interval: the layer stops every session the journal holds, journal-wide first. D-412: when
        // the task cannot run (so anchors nothing), the layer's own anchoring meets the same failure at this very point,
        // so a stop of every session arrives here whatever the tasks' state, held or not.
        h.now.value = new Date(h.now.value.getTime() + 2 * 60 * 60 * 1000);
        const sink = h.anchors;
        const append = sink.append.bind(sink);
        sink.append = (): Promise<void> => Promise.reject(new AnchorReadBackError("the anchor could not be read back from the pinned repository"));
        const layer = world.layer();
        const stops = (): number => readTrajectory(h.journal.root, layer.journalRecord).filter((entry) => (JSON.parse(new TextDecoder().decode((readPayload(h.journal.root, entry.payload_ref) as { bytes: Uint8Array }).bytes)) as Record<string, unknown>)["type"] === "journal_stopped").length;
        try {
          const before = stops();
          const outcome = await go();
          if (stops() === before) {
            layer.append("journal-probe", "note", { sensitivity: "internal", integrity: "derived" }, { type: "probe" }, { actor: "juno.test" });
            await layer.anchorPending();
          }
          seen.journalStops += 1;
          return outcome;
        } finally {
          sink.append = append;
        }
      }
      case "admit":
        return world.admitSecond();
      case "journal_stop_cut": {
        // D-373, D-374: a crash right after the layer journalled the stop of every session journal-wide, before it
        // reached any session's own record; the service then starts again, touching none of the tasks.
        await world.restart("none", (own) => {
          JournalWriter.open(join(h.dir, "journal"), { clock: () => h.now.value }).append(own, { kind: "note", actor: LAYER_ACTOR, provider: null, data_class: { sensitivity: "internal", integrity: "derived" }, cost: { tokens_in: 0, tokens_out: 0, tokens_cached: 0, currency: 0, duration_ms: 0 } }, new TextEncoder().encode(canonicalJson({ type: "journal_stopped", reason: "anchor_unavailable" })));
        });
        seen.journalStopsCut += 1;
        return "stopped journal-wide, cut short";
      }
      case "steer": {
        // D-408, D-409 (§7.4 rule 4, D-357): every steer sent leaves exactly one record: its own entry or the note of its
        // refusal, in its task's journal; or, for a task the journal does not hold, the note of its refusal in the
        // runner's own record, naming it. None is lost, whatever the task's state.
        const body = (entry: TrajectoryEntry): Record<string, unknown> => JSON.parse(new TextDecoder().decode((readPayload(h.journal.root, entry.payload_ref) as { bytes: Uint8Array }).bytes)) as Record<string, unknown>;
        const own = (): TrajectoryEntry[] => (layoutHas(h, id) ? [...readTrajectory(h.journal.root, id)] : []);
        const records = (): number =>
          own().filter((entry) => entry.kind === "steer" || (entry.kind === "note" && body(entry)["type"] === "steer_refused")).length +
          readTrajectory(h.journal.root, RUNNER_RECORD).filter((entry) => entry.kind === "note" && body(entry)["type"] === "steer_refused" && body(entry)["task"] === id).length;
        const before = records();
        const outcome = await world.steer(op.steer, id);
        expect(records(), `a steer for ${id} leaves one record`).toBe(before + 1);
        return outcome;
      }
      case "go":
        return await go();
      case "override": {
        if (runner.task(id)?.state !== "parked") return "not parked";
        const park = readTrajectory(h.journal.root, id).filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
        const shown = runner.presentPark(id, park);
        return await runner.override(surfaces, consoleId, { record: id, park_seq: park, risk_hash: shown.override.offered ? shown.override.risk_hash : "sha256:no-code-is-shown", justification: "the operator's reason" });
      }
    }
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const steerSpec: fc.Arbitrary<SteerSpec> = fc.record({ intent: fc.constantFrom(...INTENTS), timing: fc.constantFrom("default" as const, "checkpoint" as const, "next_turn" as const), surface: fc.constantFrom("operator" as const, "secret" as const) });
const turnSpec: fc.Arbitrary<TurnSpec> = fc.record({ kind: fc.constantFrom(...TURNS), steer: fc.option(steerSpec, { freq: 3 }) });
const task: fc.Arbitrary<TaskIndex> = fc.constantFrom(0 as const, 0 as const, 1 as const);
const op: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: task.map((t) => ({ kind: "go" as const, t })) },
  { weight: 2, arbitrary: task.map((t) => ({ kind: "override" as const, t })) },
  { weight: 1, arbitrary: fc.constant({ kind: "advance" as const }) },
  { weight: 1, arbitrary: task.map((t) => ({ kind: "outage" as const, t })) },
  { weight: 1, arbitrary: task.map((t) => ({ kind: "ttl_edge" as const, t })) },
  { weight: 2, arbitrary: fc.tuple(task, steerSpec).map(([t, steer]) => ({ kind: "steer" as const, t, steer })) },
  // D-374: a journal-wide entry, at any point.
  { weight: 1, arbitrary: task.map((t) => ({ kind: "journal_stop" as const, t })) },
  { weight: 1, arbitrary: fc.constant({ kind: "journal_stop_cut" as const }) },
  // D-412: the second task admitted at any point (in a plan whose second task is admitted later).
  { weight: 1, arbitrary: fc.constant({ kind: "admit" as const }) },
);
const plan: fc.Arbitrary<Plan> = fc
  .record({ verified: fc.boolean(), held: fc.boolean(), tight: fc.boolean(), confidential: fc.integer({ min: 0, max: 3 }).map((n) => n === 0), turns: fc.array(turnSpec, { minLength: 1, maxLength: 7 }), ops: fc.array(op, { minLength: 2, maxLength: 7 }), restartAt: fc.nat(), touch: fc.constantFrom<Touch>("none", "first", "second", "all"), breakOwn: fc.integer({ min: 0, max: 4 }).map((n) => n === 0), secondLater: fc.boolean() })
  .map((p) => ({ ...p, restartAt: p.restartAt % (p.ops.length + 1) }));

const S = (intent: Intent, timing: SteerSpec["timing"] = "default", surface: SteerSpec["surface"] = "operator"): SteerSpec => ({ intent, timing, surface });
const T = (kind: TurnKind, steer: SteerSpec | null = null): TurnSpec => ({ kind, steer });
const GO: Op = { kind: "go", t: 0 };
const OVERRIDE: Op = { kind: "override", t: 0 };
/** D-374: the same, on the second task. */
const GO2: Op = { kind: "go", t: 1 };

/** Fixed plans that always run, so every listed case is reached whatever the random ones are. */
const EXAMPLES: readonly Plan[] = [
  // D-363: the budget runs out on the turn that claims done, with a checkpoint steer pending (an abort, an objective
  // change), restarted after.
  { verified: false, held: false, tight: true, confidential: false, turns: [T("costly_done", S("abort", "checkpoint"))], ops: [GO, GO, GO], restartAt: 1, touch: "all" },
  { verified: false, held: false, tight: true, confidential: false, turns: [T("read", S("abort", "checkpoint")), T("costly_done")], ops: [GO, GO, GO], restartAt: 1, touch: "all" },
  { verified: false, held: false, tight: true, confidential: false, turns: [T("costly_done", S("amend_objective", "checkpoint"))], ops: [GO, GO], restartAt: 1, touch: "all" },
  // A scope violation overridden, its waiver carried by the resume (D-326, D-364), restarted before the Override.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("outside"), T("done")], ops: [GO, OVERRIDE, GO], restartAt: 1, touch: "all" },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("read"), T("done")], ops: [GO, OVERRIDE, GO], restartAt: 2, touch: "all" },
  // §7.7: a secret steer into a task whose provider may not hold it.
  { verified: false, held: true, tight: false, confidential: false, turns: [T("done")], ops: [{ kind: "steer", t: 0, steer: S("add_constraint", "default", "secret") }, GO, GO], restartAt: 1, touch: "all" },
  // D-358: an objective change under an admitted criterion; the verifier then decides closure.
  { verified: true, held: false, tight: false, confidential: false, turns: [T("read"), T("done")], ops: [{ kind: "steer", t: 0, steer: S("amend_objective") }, GO, GO], restartAt: 2, touch: "all" },
  { verified: true, held: false, tight: false, confidential: false, turns: [T("read", S("add_constraint")), T("done")], ops: [GO], restartAt: 1, touch: "all" },
  // §7.4 rule 2: narrowing takes the task's only grant mid-turn; the next call parks awaiting_grant.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("read", S("narrow_authority")), T("read"), T("done")], ops: [GO, GO, GO], restartAt: 1, touch: "all" },
  // §2.7.1: rejections and an unreadable turn reach the rejection limit.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("reject"), T("garbage"), T("reject"), T("done")], ops: [GO, GO], restartAt: 1, touch: "all" },
  // §6.2: the provider fails a turn; a redirect lands at the next checkpoint; the wall clock runs out over slow turns.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("error"), T("read", S("redirect")), T("done")], ops: [GO, GO], restartAt: 1, touch: "all" },
  { verified: false, held: false, tight: true, confidential: false, turns: [T("slow"), T("slow"), T("done")], ops: [GO, { kind: "advance" }, GO], restartAt: 2, touch: "all" },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("read"), T("done")], ops: [{ kind: "steer", t: 0, steer: S("abort", "next_turn") }, GO], restartAt: 0, touch: "all" },
  // Round 6 of PR #79 (D-369): parked, then resumed while the anchor destination is down: the task fails
  // anchor_unavailable, a stop for good; restarted after, the rebuilt session holds the stop exactly as the replay does.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("read"), T("done")], ops: [GO, { kind: "outage", t: 0 }, GO], restartAt: 2, touch: "all" },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("read"), T("done")], ops: [{ kind: "outage", t: 0 }, GO], restartAt: 1, touch: "all" },
  // Invariant 4: an instruction filled with a literal parks integrity_floor. Confidential material above the
  // capability's ceiling parks sensitivity_ceiling, overridden, its waiver (with its aggregate) carried by the resume.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("literal_program"), T("done")], ops: [GO, OVERRIDE], restartAt: 1, touch: "all" },
  { verified: false, held: false, tight: false, confidential: true, turns: [T("secret_read"), T("secret_read"), T("done")], ops: [GO, OVERRIDE, GO], restartAt: 1, touch: "all" },
  { verified: false, held: false, tight: false, confidential: true, turns: [T("secret_read"), T("secret_read"), T("done")], ops: [GO, OVERRIDE, GO], restartAt: 2, touch: "all" },
  // Round 7 of PR #79 (D-370): parked, then resumed exactly at the end of its time limit, restarted before or not.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("read"), T("done")], ops: [GO, { kind: "ttl_edge", t: 0 }], restartAt: 1, touch: "all" },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("read"), T("done")], ops: [GO, { kind: "ttl_edge", t: 0 }], restartAt: 2, touch: "all" },
  // §7.2: a next_turn steer arrives while the step's first call is made: that call is made, the second abandoned.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("read_twice", S("narrow_authority", "next_turn")), T("read"), T("done")], ops: [GO, GO], restartAt: 1, touch: "all" },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("read_twice", S("add_constraint", "next_turn")), T("done")], ops: [GO], restartAt: 1, touch: "all" },
  // The verifier decides closure (its calls are compared while it does), with and without a restart before it.
  { verified: true, held: false, tight: false, confidential: false, turns: [T("read"), T("done")], ops: [GO, GO], restartAt: 0, touch: "all" },
  // D-374: several tasks; restarts touching none, some or all of them; journal-wide entries at any point.
  // Task 1 parks; task 2 runs; a restart touching neither, then each is reached by an op.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("done"), T("done")], ops: [GO, GO2, GO], restartAt: 1, touch: "none" },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("outside"), T("done"), T("done")], ops: [GO, GO2, GO, GO2], restartAt: 2, touch: "first" },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("outside"), T("done"), T("done")], ops: [GO, GO2, GO2, GO], restartAt: 2, touch: "second" },
  // The layer's stop of every session, as task 2 runs while task 1 is parked: both are stopped, and never run again.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("done"), T("done")], ops: [GO, { kind: "journal_stop", t: 1 }, GO], restartAt: 2, touch: "none" },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("done"), T("done")], ops: [GO, { kind: "journal_stop", t: 1 }, GO, GO2], restartAt: 1, touch: "second" },
  // The same stop, cut short by a crash before it reached either task's own record, before or after the parks.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("done"), T("done")], ops: [GO, { kind: "journal_stop_cut" }, GO, GO2], restartAt: 3, touch: "all" },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("read"), T("done"), T("done")], ops: [{ kind: "journal_stop_cut" }, GO, GO2], restartAt: 0, touch: "first" },
  // D-409: the journal's own record breaks once task 1 is parked (held, or not after a restart touching none).
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("done"), T("done")], ops: [GO, GO2], restartAt: 2, touch: "none", breakOwn: true },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("done"), T("done")], ops: [GO, GO2], restartAt: 2, touch: "all", breakOwn: true },
  // D-410 (found by make verify on 9e10074): a journal-wide stop cut short, a restart rebuilding both tasks, then the
  // journal's own record breaks: the tasks held and their replays still agree on every task's stop.
  { verified: false, held: false, tight: false, confidential: true, turns: [T("done")], ops: [{ kind: "outage", t: 0 }, { kind: "journal_stop_cut" }], restartAt: 2, touch: "all", breakOwn: true },
  // D-412 (round 11 of PR #79): a journal-wide stop cut short; a restart rebuilding task 1 (held); task 2 admitted after
  // it; then a stop of every session while the rebuilt task is held, and the journal's own record breaking.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("done"), T("done")], ops: [GO, { kind: "journal_stop_cut" }, GO, { kind: "admit" }, { kind: "journal_stop", t: 1 }, GO2], restartAt: 2, touch: "first", secondLater: true, breakOwn: true },
  { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("done"), T("done")], ops: [GO, { kind: "journal_stop_cut" }, { kind: "admit" }, { kind: "journal_stop", t: 0 }, GO2], restartAt: 3, touch: "none", secondLater: true },
  // A steer to the second task while the first runs.
  { verified: false, held: false, tight: false, confidential: false, turns: [T("read"), T("done"), T("read"), T("done")], ops: [{ kind: "steer", t: 1, steer: S("add_constraint") }, GO, GO2], restartAt: 1, touch: "none" },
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
    // and runs restarted.
    for (const reason of ["budget_exceeded", "scope_violation", "integrity_floor", "sensitivity_ceiling", "steer_routing_violation", "steer_conflict", "awaiting_grant", "rejection_limit", "routing_unavailable"]) expect(seen.reasons.has(reason), reason).toBe(true);
    for (const intent of ["redirect", "add_constraint", "narrow_authority", "abort"]) expect(seen.applied.has(intent), intent).toBe(true);
    expect(seen.overrunDone, "a claim of done that overran the budget").toBeGreaterThan(0);
    expect(seen.states.has("verified") || seen.states.has("failed"), "the verifier decided a closure").toBe(true);
    expect(seen.states.has("aborted"), "a steer aborted a task").toBe(true);
    expect(seen.restarts).toBeGreaterThan(EXAMPLES.length);
    expect(seen.midTurnChecks).toBeGreaterThan(0);
    expect(seen.callChecks).toBeGreaterThan(0);
    // Each kind of waiver was held, and compared, live against the replay; the closure was compared while the verifier
    // decided it; and a stop for good was rebuilt and compared.
    expect([...seen.waivers].sort(), "waivers held and compared").toEqual(["scope_violation", "sensitivity_ceiling"]);
    expect(seen.closing, "closing compared while the verifier decides").toBeGreaterThan(0);
    expect(seen.stopped, "a stop for good, compared").toBeGreaterThan(0);
    expect(seen.abandonedAfterCall, "a step abandoned after one of its calls was made").toBeGreaterThan(0);
    expect(seen.states.has("failed") && seen.ttlExpired > 0, "a task failed ttl_expired at its time limit").toBe(true);
    // D-374: several tasks, each reached; restarts touching none, some and all of them, so tasks went unheld across one;
    // journal-wide entries, the layer's own and one cut short, at varied points; and a task stopped by a journal-wide
    // entry alone, its own record holding no stop.
    expect(seen.secondTaskStates.size, "the second task reached several states").toBeGreaterThan(1);
    expect([...seen.touches].sort(), "restarts touching none, some and all").toEqual(["all", "first", "none", "second"]);
    expect(seen.unheldAtCheck, "a task unheld at a comparison, after a restart that did not touch it").toBeGreaterThan(0);
    expect(seen.journalStops, "the layer's stop of every session, journal-wide").toBeGreaterThan(0);
    expect(seen.journalStopsCut, "a journal-wide stop cut short by a crash").toBeGreaterThan(0);
    expect(seen.stoppedJournalWideOnly, "a task stopped by a journal-wide entry alone").toBeGreaterThan(0);
    expect(seen.brokenOwn, "the journal's own record broke, with tasks held and not").toBeGreaterThan(0);
  }, 600_000);
});

describe("D-374: a spend snapshot is taken from one clock reading", () => {
  // proves D-374 (operator ruling on D-371; the minor finding of round 8 of PR #79): every spend the runner records is
  // taken at the very time it records with it (`spent_at`), on a clock that moves at every reading: a task that runs
  // from its start to its park records, at the park, exactly the wall clock between the two times its journal records,
  // and the time between is never counted twice
  it("records each spend at the time it records with it, on a clock that moves at every reading", async () => {
    const h = await harness();
    let ticking = false;
    const clock = (): Date => {
      if (ticking) h.now.value = new Date(h.now.value.getTime() + 250);
      return h.now.value;
    };
    const provider = new PlanProvider(PROFILE, [T("outside")], { h, runner: undefined as unknown as Runner, cursor: 0, armed: null, decisions: [], check: () => undefined, steer: () => Promise.resolve(undefined), restart: () => Promise.resolve(), admitSecond: () => Promise.resolve(undefined), layer: () => h.layer });
    const registry = new CapabilityRegistry();
    registry.register(loadRegistryEntry(SHELL_RUN_FILE), [standInAdapter]);
    const grants = new GrantStore(TEST_ANCHOR);
    grants.add(grant());
    writeWork({ "/work/elsewhere/x.txt": "x\n" });
    const runner = new Runner({ layer: h.layer, registry, grants, providers: [provider], sources: [PROJECT_SOURCE], clock, resolver: hostResolver(join(h.dir, "work")) });
    try {
      const admitted = await runner.admit(request({ grants: ["grant-1"], constants: { cat: NOTES.cat, project: NOTES.project, notes: NOTES.notes, outside: NOTES.outside } }));
      if (!admitted.admitted) throw new Error("not admitted");
      ticking = true;
      expect((await runner.run(ID)).reason).toBe("scope_violation");
      ticking = false;
      const bodies = readTrajectory(h.journal.root, ID).map((entry) => ({ entry, body: JSON.parse(new TextDecoder().decode((readPayload(h.journal.root, entry.payload_ref) as { bytes: Uint8Array }).bytes)) as Record<string, unknown> }));
      const started = bodies.find(({ entry, body }) => entry.kind === "note" && body["type"] === "state" && body["to"] === "running")?.body;
      const park = bodies.find(({ entry }) => entry.kind === "park")?.body;
      if (started === undefined || park === undefined) throw new Error("no start or no park");
      const wall = (body: Record<string, unknown>): number => (body["spent"] as { wall_clock_ms: number }).wall_clock_ms;
      // The clock ran from the start's recorded time; at the park, the spend is the time between, to the millisecond.
      expect(wall(park) - wall(started)).toBe(Date.parse(String(park["spent_at"])) - Date.parse(String(started["spent_at"])));
      expect(runner.derivedState(ID, h.now.value.getTime())).toEqual(runner.replayState(ID, h.now.value.getTime()));
    } finally {
      runner.close();
      h.cleanup();
    }
  });
});

describe("D-412: every order of admission, journal-wide stop, crash and restart", () => {
  // proves D-365, D-374, D-412 (operator ruling on D-411): for every order of four events (the second task's admission, a
  // stop of every session, a journal-wide stop cut short by a crash, and a restart), with each kind of restart (touching
  // none, some or all of the tasks), task 1 parked first and both tasks run or resumed last: every task held equals a
  // fresh replay of its journal after every step, and the run restarted ends exactly as the same run without a restart,
  // every task's outcome, state and journal
  it("ends every order exactly as without its restart", async () => {
    const events = ["admit", "stop", "cut", "restart"] as const;
    const orders = (rest: readonly (typeof events)[number][]): (typeof events)[number][][] => (rest.length === 0 ? [[]] : rest.flatMap((head, index) => orders([...rest.slice(0, index), ...rest.slice(index + 1)]).map((tail) => [head, ...tail])));
    const all = orders(events);
    expect(all).toHaveLength(24);
    for (const order of all) {
      for (const touch of ["none", "first", "second", "all"] as const) {
        const ops: Op[] = [GO];
        let restartAt = 0;
        for (const event of order) {
          if (event === "restart") restartAt = ops.length;
          else if (event === "admit") ops.push({ kind: "admit" });
          else if (event === "stop") ops.push({ kind: "journal_stop", t: 0 });
          else ops.push({ kind: "journal_stop_cut" });
        }
        ops.push(GO, GO2);
        const p: Plan = { verified: false, held: false, tight: false, confidential: false, turns: [T("outside"), T("done"), T("done"), T("done")], ops, restartAt, touch, secondLater: true };
        const plain = await play(p, null);
        const restarted = await play(p, p.restartAt);
        const label = `${order.join(" → ")}, restart touching ${touch}`;
        expect(restarted.decisions, `${label}: every step's outcome`).toEqual(plain.decisions);
        expect(restarted.state, `${label}: the state`).toEqual(plain.state);
        expect(restarted.journal, `${label}: the journal`).toEqual(plain.journal);
      }
    }
  }, 900_000);
});

