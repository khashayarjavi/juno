import { appendFileSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it, onTestFailed } from "vitest";
import { PARK_REASONS, type ParkReason } from "../../contracts/src/index.js";
import { ADMISSION_OVERRIDE_REFUSED, type Claim, type ClaimId, NEVER_RUNS_AGAIN_REMEDY, type OverrideSection, Surfaces, callDigest, overrideLines, refusalOf } from "../../enforcement/src/index.js";
import { entriesFile } from "../../journal/src/layout.js";
import { renderAnswer } from "../../mediated/src/console-cli.js";
import { CALL_POINTS, type CallPoint, RUNNER_RECORD, type Runner } from "../src/runner.js";
import { admit as admitPure } from "../src/admission.js";
import { INBOX_FILES, type Shape, allShapes, shapeFields, verifies } from "./override-generator.js";
import { DAY_MS, type Harness, NO_PATTERNS, PROFILE, PROJECT_SOURCE, grant, harness, request, shellRun, turn, writeWork } from "./helpers.js";
import { Happening } from "../../../test/support/events.js";

/**
 * Operator ruling D-342 (from D-340): the class "the screen and the apply path disagree" made mechanical. Random states
 * of a parked task, each built for real through the runner; for each, the screen the operator would be shown is
 * rendered and the Override is attempted through the real apply path (`Runner.override`, `Runner.admit`). An Override's
 * words are on the screen if and only if the apply succeeds; where they are not, the screen's reason is the refusal's.
 */

const NOTES = { cat: { value: "/usr/bin/cat" }, project: { value: "/work/project" }, notes: { value: "/work/project/notes.txt" } };
const SECRET = { id: "secret", selector: { kind: "path", prefix: "/work/project/secret" }, data_class: { sensitivity: "confidential", integrity: "untrusted" } } as const;

/** How the task's real park is made: one per kind of park the runner produces today. */
const KINDS = ["scope_resolved", "scope_unresolved", "scope_untrusted", "sensitivity_ceiling", "sensitivity_grant_limit", "scope_and_ceiling", "integrity_floor", "awaiting_grant", "rejection_limit", "budget_exceeded", "routing_unavailable"] as const;
type Kind = (typeof KINDS)[number];

type State = {
  /** The task's shape, one admission accepts (D-348). */
  readonly shape: Shape;
  /** The point the park is made at (D-347, D-348): the model's call (by `kind`), or one of the verifier's. */
  readonly point: CallPoint;
  /** At a verifier point: a waiving park (scope or sensitivity, fully recorded) written over the real one (D-347). */
  readonly verifier_waiving: "scope_violation" | "sensitivity_ceiling" | null;
  readonly kind: Kind;
  /** A park of this §6.2 reason written over the real one (every reason, including those the runner cannot yet produce). */
  readonly injected: { readonly reason: ParkReason; readonly overridable: boolean } | null;
  readonly ttl_expired: boolean;
  readonly other_running: boolean;
  readonly tampered: boolean;
  /** The task's grants expire between the park and the Override (D-344). */
  readonly grant_expired: boolean;
  /** The task's session is stopped for good between the park and the Override (D-203, D-372). */
  readonly stopped_for_good: boolean;
  /**
   * D-387: the task has ended in this state after the park (its state note written into its record, as each ending
   * writes it), presented by a runner that rebuilds what it knows of the task from the journal, or null.
   */
  readonly ended: "failed" | "verified" | "accepted" | "aborted" | "complete_unverified" | null;
  /**
   * D-391: the runner stopped while the task ran (its journal shows it running again after the park, as a resume leaves
   * it), and a runner that did not run it reads that from the journal (it restarts).
   */
  readonly interrupted: boolean;
  /** The task's turn budget is spent by the turn that parked (D-344). */
  readonly budget_spent: boolean;
  /** The runner restarts between the park and the Override (D-344). */
  readonly restarted: boolean;
  /** The first model turn after an applied Override fails, so its resume parks before any call (D-345). */
  readonly first_turn_fails: boolean;
  /** What the model does on its first turn after an applied Override: the parked call again, another call, or claim done (D-351). */
  readonly next_turn: "same" | "other_call" | "done";
  /** Before the park is presented, a plain resume drops every grant the task holds (dropping one is always allowed, D-356). */
  readonly grants_dropped: boolean;
  /** A steer accepted while the task is parked, waiting for it to resume (D-359): what it says, and from what console. */
  readonly pending_steer: null | "secret_constraint" | "objective_change" | "narrow" | "abort";
  /** The task's provider holds the conversation (JUNO still starts its turns), so it may not hold confidential material. */
  readonly held_provider: boolean;
  /** The pending steer's timing (D-360): it lands on the next turn, or after the next journalled result. */
  readonly steer_timing: "next_turn" | "checkpoint";
};

/** Everything a claim is checked against: what the Override's resume did, read from the journal (D-351). */
type ClaimContext = {
  readonly override_id: string;
  /** The entries after the `override` entry, up to the end of the Override's own resume. */
  readonly window: readonly { readonly seq: number; readonly kind: string; readonly payload: Record<string, unknown> }[];
  readonly parked_digest: string | null;
  readonly reason: string | null;
  readonly shown_side_effect: string | null;
  readonly declared_side_effect: string | null;
};

const verdictOf = (payload: Record<string, unknown>): Record<string, unknown> => (payload["verdict"] as Record<string, unknown> | undefined) ?? {};
const digestOf = (payload: Record<string, unknown>): string => callDigest(((payload["arguments"] as { argument: string; value: unknown }[] | undefined) ?? []).map(({ argument, value }) => ({ argument, value })));

/**
 * One checker per claim a statement can make (D-351): typed over every claim, so a claim added without one fails to
 * compile. Each answers whether its claim held of what the Override's resume did.
 */
const CHECKERS: Readonly<Record<ClaimId, (c: ClaimContext) => boolean>> = {
  resumes: (c) => c.window.some((entry) => entry.kind === "resume"),
  waives_next_exact_call: (c) => {
    const calls = c.window.filter((entry) => entry.kind === "capability_call");
    const first = calls[0];
    if (first !== undefined && digestOf(first.payload) === c.parked_digest) return verdictOf(first.payload)["override"] === c.override_id && calls.slice(1).every((call) => verdictOf(call.payload)["override"] !== c.override_id);
    return calls.every((call) => verdictOf(call.payload)["override"] !== c.override_id);
  },
  waived_items: (c) => c.window.filter((entry) => entry.kind === "capability_call" && verdictOf(entry.payload)["override"] === c.override_id).every((call) => Array.isArray(verdictOf(call.payload)["waived"]) && (verdictOf(call.payload)["waived"] as unknown[]).includes(c.reason)),
  model_decides: (c) => {
    const calls = c.window.filter((entry) => entry.kind === "capability_call");
    const turn = c.window.find((entry) => entry.kind === "turn");
    return calls.every((call, index) => (turn !== undefined && turn.seq < call.seq) && (index === 0 && digestOf(call.payload) === c.parked_digest ? true : verdictOf(call.payload)["override"] !== c.override_id));
  },
  nothing_waived: (c) => c.window.every((entry) => entry.kind !== "capability_call" || (verdictOf(entry.payload)["override"] === undefined && verdictOf(entry.payload)["waived"] === undefined)),
  parked_call_not_made: (c) => {
    const first = c.window.find((entry) => entry.kind === "capability_call");
    const turn = c.window.find((entry) => entry.kind === "turn");
    return first === undefined || (turn !== undefined && turn.seq < first.seq);
  },
  effect: (c) => c.shown_side_effect === (c.declared_side_effect ?? "unknown"),
};

/** Every claim of an applied Override's statement that did not hold (D-351). */
function falseClaims(claims: readonly Claim[], context: ClaimContext): ClaimId[] {
  return claims.filter((claim) => !CHECKERS[claim.id](context)).map((claim) => claim.id);
}

/** Whether a screen shows any Override words. */
function showsOverride(text: string): boolean {
  return /risk:|risk hash:|responsibility|none pre-selected|override </.test(text);
}

/** The screen the console would print for one park presentation. */
function screenOf(presentation: ReturnType<Runner["presentPark"]>): string {
  return `${renderAnswer({ surface: null, presentation })}${overrideLines(presentation.override).join("\n")}`;
}

const codeOf = (section: OverrideSection): string => (section.offered ? section.risk_hash : "sha256:no-code-is-shown");

/** Builds the state for real, presents the park, attempts the Override; answers what was shown and what happened. */
type Attempt = { resume?: () => Promise<unknown>; screen: string; section: OverrideSection; applied: boolean; refusal: string | null; disclosed: unknown; waiverUsed: boolean; falseClaims: readonly ClaimId[]; reason: string | null; reached: boolean; leaked: boolean; point: unknown; next?: Omit<Attempt, "point" | "leaked" | "next"> | undefined };

/**
 * How many invocations the verifier's grant allows so that its call at each verifier point is the first one refused
 * (it parks awaiting_grant there); `0` means the grant is revoked after admission. Found once, by running real tasks.
 */
let VERIFIER_BUDGET: Partial<Record<CallPoint, number>> = {};

/** The verifier's grant, covering the criterion's inbox, allowing `limit` invocations (or revoked, for 0). */
function verifierGrant(h: Harness, limit: number, expiry: Record<string, unknown>): void {
  h.grants.add(grant({ id: "grant-verify", resource_scope: [{ kind: "path", prefix: "/work/project/inbox" }], ...(limit > 0 ? { max_invocations: limit } : {}), ...expiry }));
}

/** Builds the state for real, presents the park, attempts the Override; answers what was shown and what happened, or null when the task did not park. */
/** The state being attempted, named if the test fails or runs out of time (D-465: a stall names its cause). */
let attempting: string | null = null;

async function attempt(h: Harness, state: State): Promise<Attempt | null> {
  attempting = JSON.stringify(state);
  writeWork(INBOX_FILES);
  // A real park at a verifier point (its grant refuses the call there); a waiving park at a verifier point is written
  // over a real park of the model's call instead, so the task's grants still stand and only D-347 can refuse it.
  const atVerifier = state.point !== "executing" && state.verifier_waiving === null;
  const verifierWaiving = state.point !== "executing" && state.verifier_waiving !== null;
  // Every grant of the task expires an hour from now when the state says so; the clock then passes it.
  const expiry = state.grant_expired ? { expires_at: new Date(h.now.value.getTime() + 60 * 60 * 1000).toISOString() } : {};
  h.grants.add(grant({ id: "grant-inbox", resource_scope: [{ kind: "path", prefix: "/work/project/inbox" }], ...expiry }));
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let constants: Record<string, unknown> = NOTES;
  let grants = ["grant-inbox"];
  let sources: string[] = ["project"];
  let slot: unknown = { slot: "notes" };
  let program: string | undefined;
  const options: Record<string, unknown> = state.held_provider ? { profile: { ...PROFILE, conversation_state: "server_held", turn_control: "client" } } : {};
  switch (state.kind) {
    case "scope_resolved":
      break;
    case "scope_unresolved":
      mkdirSync(join(h.dir, "work", "project"), { recursive: true });
      symlinkSync("/nowhere/at/all", join(h.dir, "work", "project", "dangle"));
      constants = { ...NOTES, dangle: { value: "/work/project/dangle" } };
      slot = { slot: "dangle" };
      break;
    case "scope_untrusted":
      slot = "notes.txt";
      break;
    case "sensitivity_ceiling":
    case "sensitivity_grant_limit":
      writeWork({ "/work/project/secret/s.txt": "s" });
      h.grants.add(grant({ id: "grant-wide", resource_scope: [{ kind: "path", prefix: "/work/project" }], ...expiry, ...(state.kind === "sensitivity_grant_limit" ? { data_class_bounds: { max_sensitivity: "internal", min_integrity: "untrusted" } } : {}) }));
      constants = { ...NOTES, secretfile: { value: "/work/project/secret/s.txt", sensitivity: "confidential" } };
      grants = ["grant-wide"];
      sources = ["project", "secret"];
      slot = { slot: "secretfile" };
      options["sources"] = [PROJECT_SOURCE, SECRET];
      break;
    case "scope_and_ceiling":
      // D-350: one call that fails two waivable checks: outside the inbox grant's scope, and above the capability's ceiling.
      writeWork({ "/work/project/secret/s.txt": "s" });
      constants = { ...NOTES, secretfile: { value: "/work/project/secret/s.txt", sensitivity: "confidential" } };
      sources = ["project", "secret"];
      slot = { slot: "secretfile" };
      options["sources"] = [PROJECT_SOURCE, SECRET];
      break;
    case "integrity_floor":
      program = "/usr/bin/cat";
      break;
    case "rejection_limit":
      // D-351: a real rejection_limit park: the model's calls to a capability JUNO does not know are rejected, three times.
      break;
    case "budget_exceeded":
      // D-354: a real budget_exceeded park: the one turn the budget allows makes a call that proceeds.
      h.grants.add(grant({ id: "grant-project", resource_scope: [{ kind: "path", prefix: "/work/project" }], ...expiry }));
      grants = ["grant-project"];
      break;
    case "routing_unavailable":
      // D-354: a real routing_unavailable park: the provider fails on the task's first turn.
      break;
    case "awaiting_grant":
      h.grants.add(grant({ id: "grant-once", max_invocations: 1, ...expiry }));
      grants = ["grant-once"];
      break;
  }
  if (atVerifier) {
    // D-347, D-348: the verifier's own call at this point is the first its grant refuses.
    verifierGrant(h, VERIFIER_BUDGET[state.point] ?? 0, expiry);
    grants = ["grant-verify"];
  }
  const call = state.kind === "rejection_limit" && !atVerifier ? { id: `call-unknown-${String(Math.random()).slice(2, 10)}`, capability: "fs.nothing", arguments: {} } : shellRun([slot], program);
  // At a verifier point the model makes no call: it claims done, and the verifier's calls are the task's only ones.
  const first_ = atVerifier ? turn([]) : turn([call]);
  // D-351: what the model does on its first turn after an applied Override.
  const next_ = atVerifier || state.next_turn === "same" ? first_ : state.next_turn === "other_call" ? turn([shellRun([{ slot: "project" }])]) : turn([]);
  const after = state.first_turn_fails ? [() => Promise.reject(new Error("the provider is unavailable")), next_, turn([]), turn([])] : [next_, turn([]), turn([]), turn([])];
  // Task-1's own turns, in order: those up to its park, then those after it (an Override's resume takes them).
  const steps: unknown[] = [first_, ...after];
  if (state.kind === "awaiting_grant" && !atVerifier) steps.unshift(turn([call]));
  if (state.kind === "rejection_limit" && !atVerifier) steps.unshift(turn([call]), turn([call]));
  if (state.kind === "routing_unavailable" && !atVerifier) steps.unshift(() => Promise.reject(new Error("the provider is unavailable")));
  // D-305, D-464: with another task running, its first turn is held until the end, and task-1's turns follow in their
  // own order, as they would without the other task. Which turn is the other task's is decided by the event, never by
  // a position in one shared script: the request the provider receives once task-2 is started (task-1 is parked then, so
  // it is task-2's) is answered with the held turn; every other request takes task-1's next turn. A position cannot
  // know how many turns task-1 took to park (a provider failure parks it on its first request), and a held turn handed to
  // task-1 would hold the Override's resume until the end it waits for (D-464 item 2: the stall at half a CPU).
  let otherAsks = false;
  let own = 0;
  // D-465: every request the provider answers is counted as it is asked, so a test waits for the next one by count.
  const asked = new Happening();
  const counted = [...steps, ...(state.other_running ? [null] : [])].map(() => (request: unknown, turnNumber: number) => {
    asked.mark();
    if (otherAsks) {
      otherAsks = false;
      return held.then(() => turn([]));
    }
    const step = steps[own];
    own += 1;
    return typeof step === "function" ? (step as (request: unknown, turnNumber: number) => unknown)(request, turnNumber) : step;
  });
  let { runner, provider } = h.runner(counted, options);
  const turns = state.kind === "awaiting_grant" ? 2 : 1;
  const spendAll = state.budget_spent || (state.kind === "budget_exceeded" && !atVerifier);
  const ok = await runner.admit(request({ grants, constants, sources, ...shapeFields(state.shape), ...(spendAll ? { budget: { tokens: 1_000_000, currency: 100, wall_clock_ms: 60 * 60 * 1000, turns } } : {}) }));
  if (!ok.admitted) {
    // A provider that holds the conversation may not serve a task reading confidential material: admission refuses
    // that task (§10.3), so it has no park. Any other refusal is the generator's fault.
    if (state.held_provider && ok.failures.every((failure) => failure.check === "5")) {
      release();
      return null;
    }
    throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
  }
  if (atVerifier && (VERIFIER_BUDGET[state.point] ?? 0) === 0) h.grants.revoke("grant-verify", h.now.value);
  const first = await runner.run("task-1");
  // A task this state does not park (it closed, or failed) has nothing to override.
  if (first.state !== "parked") {
    release();
    return null;
  }
  if (state.grants_dropped) {
    // D-356: the operator resumes the task dropping all its grants; whatever it then parks on is what is presented.
    const dropped = await runner.resume("task-1", { remove_grants: grants }).catch(() => null);
    if (dropped !== null && dropped.state !== "parked") {
      release();
      return null;
    }
  }
  let seq = h.entries().filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
  if (verifierWaiving) {
    // D-347: a waiving park, recorded in full, at the verifier's point: no Override may waive JUNO's own check.
    const callSeq = h.entries().filter((entry) => entry.kind === "capability_call").at(-1)?.seq;
    const data = state.verifier_waiving === "scope_violation" ? { untrusted: [], grants: [{ grant: grants[0] ?? "grant-inbox", scope: [{ kind: "path", prefix: "/work/project/inbox" }], outside: [{ argument: "cwd", path: "/work/elsewhere" }] }] } : { aggregate: "confidential", ceiling: "internal", grants: [] };
    seq = h.layer.append("task-1", "park", { sensitivity: "internal", integrity: "derived" }, { reason: state.verifier_waiving, overridable: true, call_point: state.point, ...(callSeq === undefined ? {} : { call_seq: callSeq }), detail: data }, { actor: "juno.runner" });
  } else if (state.injected !== null) {
    const callSeq = h.entries().filter((entry) => entry.kind === "capability_call").at(-1)?.seq;
    seq = h.layer.append("task-1", "park", { sensitivity: "internal", integrity: "derived" }, { reason: state.injected.reason, overridable: state.injected.overridable, ...(callSeq === undefined ? {} : { call_seq: callSeq }) }, { actor: "juno.runner" });
  }
  let running: Promise<unknown> | null = null;
  if (state.other_running) {
    const other = await runner.admit(request({ id: "task-2", grants: ["grant-inbox"], constants: NOTES }));
    if (!other.admitted) throw new Error("task-2 not admitted");
    // D-305: task-2 takes its own held turn (the provider's next step) before anything of task-1's runs again; waited for
    // until it has asked, never for a fixed time, so a slow machine cannot hand that turn to task-1 (D-446's class).
    const before = asked.count;
    otherAsks = true;
    running = runner.run("task-2").catch(() => undefined);
    // D-465: task-2's request for its turn is the event (the provider's next request), never a span of time. A run that
    // ends without asking would leave that event never coming: it fails here by name, as the old bounded wait did.
    const ended = running.then(() => "ended" as const);
    if ((await Promise.race([asked.reached(before + 1).then(() => "asked" as const), ended])) !== "asked" && asked.count <= before) throw new Error("task-2 never asked for its turn");
  }
  if (state.pending_steer !== null && !state.tampered) {
    // D-359: a steer accepted while the task is parked lands when it resumes, and may park it again before any turn.
    const steering = new Surfaces(h.layer);
    const steerConsole = steering.open("console", "operator", { journal_read: true }).id;
    if (state.pending_steer === "secret_constraint") steering.read(steerConsole, { sensitivity: "secret", integrity: "operator" }, { record: "task-elsewhere", read: "test" });
    const payload = state.pending_steer === "objective_change" ? { intent: "amend_objective", objective: "also list the inbox" } : state.pending_steer === "narrow" ? { intent: "narrow_authority", remove_grants: grants } : state.pending_steer === "abort" ? { intent: "abort", reason: "not needed" } : { intent: "add_constraint", constraint: "keep the plan in mind" };
    try {
      await runner.steer(steering, steerConsole, { target_task: "task-1", payload, timing: state.steer_timing });
    } catch {
      // A steer this task cannot take (its park is never resumed, or it cannot receive one) is refused: no steer is pending.
    }
  }
  if (state.restarted) {
    runner.close();
    ({ runner, provider } = h.runner(after, options));
  }
  if (state.grant_expired) h.now.value = new Date(h.now.value.getTime() + 2 * 60 * 60 * 1000);
  // D-372: the layer's own stop for good (D-203), journalled in the task's record as it happens.
  if (state.stopped_for_good) h.layer.session("task-1")?.stop("anchor_unavailable");
  // D-391: the runner stopped while the task ran again after the park (as a resume leaves its journal: running).
  if (state.interrupted) h.layer.append("task-1", "note", { sensitivity: "internal", integrity: "derived" }, { type: "state", from: "parked", to: "running", reason: "resumed, then the runner stopped" }, { actor: "juno.runner" });
  // D-387: the task ended after the park; a runner that did not end it reads that from the journal (it restarts).
  if (state.ended !== null) h.layer.append("task-1", "note", { sensitivity: "internal", integrity: "derived" }, { type: "state", from: "parked", to: state.ended, reason: "ended after the park" }, { actor: "juno.runner" });
  if (state.ended !== null || state.interrupted) {
    runner.close();
    ({ runner, provider } = h.runner(after, options));
  }
  if (state.ttl_expired) h.now.value = new Date(h.now.value.getTime() + 2 * DAY_MS);
  if (state.tampered) appendFileSync(entriesFile(h.journal.root, "task-1"), '{"forged":true}\n');

  // The operator's console is opened now, at the state's time, as it would be to look at the park.
  const surfaces = new Surfaces(h.layer);
  const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
  /** Presents the park at `at` and attempts its Override through the real apply path. */
  const once = async (at: number): Promise<Omit<Attempt, "point" | "leaked" | "next">> => {
    const shown = runner.presentPark("task-1", at);
    const screen = screenOf(shown);
    const before = state.tampered ? 0 : h.entries().filter((entry) => entry.kind === "override").length;
    let refusal: string | null = null;
    let applied = false;
    const asked = provider.requests.length;
    try {
      await runner.override(surfaces, consoleId, { record: "task-1", park_seq: at, risk_hash: codeOf(shown.override), justification: "the operator's reason" });
      applied = true;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("the Override is refused: ")) refusal = message.slice("the Override is refused: ".length);
      else applied = !state.tampered && h.entries().filter((entry) => entry.kind === "override").length > before;
    }
    const overrideEntry = applied ? h.entries().filter((entry) => entry.kind === "override").at(-1) : undefined;
    const last = overrideEntry === undefined ? undefined : h.payload(overrideEntry);
    // The waiver was used: a call was judged naming this Override, whether it then proceeded or parked (D-344, D-350).
    const waiverUsed = last !== undefined && h.entries().filter((entry) => entry.kind === "capability_call").some((entry) => (h.payload(entry)["verdict"] as Record<string, unknown> | undefined)?.["override"] === last["id"]);
    // D-351: every claim of the applied Override's statement, checked against what its resume did.
    let claimsFalse: ClaimId[] = [];
    if (overrideEntry !== undefined && last !== undefined && shown.override.offered) {
      const parkedCall = shown.effect === null ? undefined : h.entries().find((entry) => entry.seq === shown.effect?.call_seq);
      const window = h.entries().filter((entry) => entry.seq > overrideEntry.seq).map((entry) => ({ seq: entry.seq, kind: entry.kind, payload: h.payload(entry) }));
      claimsFalse = falseClaims(shown.override.claims, {
        override_id: String(last["id"]),
        window,
        parked_digest: parkedCall === undefined ? null : digestOf(h.payload(parkedCall)),
        reason: shown.reason,
        shown_side_effect: shown.effect?.side_effect ?? null,
        declared_side_effect: shown.effect === null ? null : (h.registry.capability(shown.effect.capability)?.side_effect ?? null),
      });
    }
    // D-354: the task an applied Override resumed reached a model turn (the provider was asked), or a closure.
    const state_ = runner.task("task-1")?.state;
    const reached = provider.requests.length > asked || state_ === "verified" || state_ === "complete_unverified" || state_ === "aborted";
    return { screen, section: shown.override, applied, refusal, disclosed: last?.["risk_disclosed"], waiverUsed, falseClaims: claimsFalse, reason: shown.reason, reached };
  };
  const first_attempt = await once(seq);
  const { applied } = first_attempt;
  const shownOverride = first_attempt.section;
  // D-345: where the Override's resume parked before any call, a plain resume whose next call is the parked call
  // judges it in full: the waiver ended with that resume.
  let leaked = false;
  if (applied && state.first_turn_fails && shownOverride.offered && shownOverride.waives !== null) {
    const before = h.entries().filter((entry) => entry.kind === "capability_result").length;
    await runner.resume("task-1").catch(() => undefined);
    leaked = h.entries().filter((entry) => entry.kind === "capability_call").some((entry) => (h.payload(entry)["verdict"] as Record<string, unknown> | undefined)?.["waived"] !== undefined) || h.entries().filter((entry) => entry.kind === "capability_result").length > before;
  }
  // D-350: where an applied Override's resume parked again, the park it made is presented and attempted too, as an
  // operator would next.
  let next: Attempt["next"];
  if (applied && !state.first_turn_fails && !state.tampered && runner.task("task-1")?.state === "parked") {
    const again = h.entries().filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
    if (again > seq) next = await once(again);
  }
  release();
  if (running !== null) await running;
  const parkEntry = state.tampered ? undefined : h.entries().find((entry) => entry.seq === seq && entry.kind === "park");
  // D-391: the runner the attempt ended with, to resume the task as the operator then would.
  const current = runner;
  return { ...first_attempt, leaked, next, point: parkEntry === undefined ? undefined : h.payload(parkEntry)["call_point"], resume: () => current.resume("task-1") };
}

/** A condition that blocks an Override, present in about one state in four, so states where nothing blocks one occur. */
const sometimes = fc.oneof({ arbitrary: fc.constant(false), weight: 3 }, { arbitrary: fc.constant(true), weight: 1 });

/** The shapes admission accepts, found once by admission itself (D-348); and those whose task the verifier closes. */
let ACCEPTED: Shape[] = [];
let VERIFIED: Shape[] = [];

const VERIFIER_POINTS = CALL_POINTS.filter((point) => point !== "executing");

/** Finds the accepted shapes and, by running real tasks, how many invocations put the verifier's first refused call at each point. */
async function prepare(): Promise<void> {
  const h = await harness();
  try {
    writeWork(INBOX_FILES);
    const env = { registry: h.registry, grants: h.grants, providers: [PROFILE], sources: [PROJECT_SOURCE], now: h.now.value, scan: NO_PATTERNS };
    const shapes = allShapes();
    const admitted = await Promise.all(shapes.map(async (shape, index) => (await admitPure(request({ id: `task-shape-${String(index)}`, ...shapeFields(shape) }), env)).admitted));
    ACCEPTED = shapes.filter((_, index) => admitted[index] === true);
    VERIFIED = ACCEPTED.filter(verifies);
  } finally {
    h.cleanup();
  }
  const found: Partial<Record<CallPoint, number>> = {};
  for (let limit = 0; limit <= 12 && VERIFIER_POINTS.some((point) => found[point] === undefined); limit += 1) {
    const h = await harness();
    try {
      writeWork(INBOX_FILES);
      verifierGrant(h, limit, {});
      const { runner } = h.runner([turn([]), turn([]), turn([])]);
      const shape = VERIFIED[0];
      if (shape === undefined) throw new Error("admission accepts no shape the verifier closes");
      const ok = await runner.admit(request({ grants: ["grant-verify"], ...shapeFields(shape) }));
      if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
      if (limit === 0) h.grants.revoke("grant-verify", h.now.value);
      await runner.run("task-1");
      const point = h.entries().filter((entry) => entry.kind === "park").map(h.payload).at(-1)?.["call_point"];
      if (typeof point === "string" && found[point as CallPoint] === undefined) found[point as CallPoint] = limit;
    } finally {
      h.cleanup();
    }
  }
  VERIFIER_BUDGET = found;
}

const state = (): fc.Arbitrary<State> =>
  fc
    .record({
      shape: fc.constantFrom(...ACCEPTED),
      point: fc.oneof({ arbitrary: fc.constant<CallPoint>("executing"), weight: 2 }, { arbitrary: fc.constantFrom<CallPoint>(...VERIFIER_POINTS), weight: 1 }),
      verifier_waiving: fc.constantFrom(null, "scope_violation" as const, "sensitivity_ceiling" as const),
      kind: fc.constantFrom(...KINDS),
      injected: fc.option(fc.record({ reason: fc.constantFrom(...PARK_REASONS), overridable: fc.boolean() }), { freq: 2 }),
      ttl_expired: sometimes,
      other_running: sometimes,
      tampered: sometimes,
      grant_expired: sometimes,
      stopped_for_good: sometimes,
      interrupted: sometimes,
      ended: fc.oneof({ arbitrary: fc.constant(null), weight: 5 }, { arbitrary: fc.constantFrom("failed" as const, "verified" as const, "accepted" as const, "aborted" as const, "complete_unverified" as const), weight: 1 }),
      budget_spent: sometimes,
      restarted: sometimes,
      first_turn_fails: sometimes,
      next_turn: fc.constantFrom("same" as const, "same" as const, "other_call" as const, "done" as const),
      grants_dropped: sometimes,
      pending_steer: fc.oneof({ arbitrary: fc.constant(null), weight: 3 }, { arbitrary: fc.constantFrom("secret_constraint" as const, "objective_change" as const, "narrow" as const, "abort" as const), weight: 1 }),
      held_provider: sometimes,
      steer_timing: fc.constantFrom("next_turn" as const, "checkpoint" as const),
    })
    // A restarted runner holds no running task of the old one, and a resume that drops grants would take the turn the
    // other task waits on; a verifier point is reached only by a shape the verifier closes, so such a state takes one.
    .chain((s) => (s.point === "executing" ? fc.constant(s) : fc.constantFrom(...VERIFIED).map((shape) => ({ ...s, shape }))))
    .map((s) => (s.restarted || s.grants_dropped || s.ended !== null || s.interrupted ? { ...s, other_running: false } : s));

/** The plain shape: no criterion, closure accepted. */
const PLAIN: Shape = { criterion: null, verification: null, closure_mode: "accepted", attendance: "autonomous", strategy: "direct" };

/** A state in which nothing but the park itself stands in the way. */
const CLEAR: State = { shape: PLAIN, point: "executing", verifier_waiving: null, kind: "scope_resolved", injected: null, ttl_expired: false, other_running: false, tampered: false, grant_expired: false, stopped_for_good: false, interrupted: false, ended: null, budget_spent: false, restarted: false, first_turn_fails: false, next_turn: "same", grants_dropped: false, pending_steer: null, held_provider: false, steer_timing: "next_turn" };

describe("D-342: the screen and the apply path agree, for random states, through the real runner", () => {
  // proves D-334, D-341, D-342: for random states (the park's reason, how it was made, a TTL left or run out, another
  // task running or not, a journal that verifies or not, a path resolved or not, a grant's own limit), the Override's
  // words are on the screen if and only if `Runner.override` applies it; where they are not, the screen's reason is the
  // refusal's reason, word for word; where they are, the statement journalled is the one shown
  it("shows Override words exactly when the Override applies, and the refusal's own reason otherwise", async () => {
    // D-465: the random states are drawn from a seed this run names, and a failure (a time limit included) names the seed
    // and the state it was attempting, so a stall on a slow machine can be run again exactly.
    const seed = fc.sample(fc.integer({ min: 1, max: 2 ** 31 - 1 }), 1)[0] ?? 1;
    onTestFailed(() => {
      process.stderr.write(`override-differential: seed ${String(seed)}; the state being attempted: ${attempting ?? "none"}\n`);
    });
    await prepare();
    expect(Object.keys(VERIFIER_BUDGET).sort(), "every verifier point is reached").toEqual([...VERIFIER_POINTS].sort());
    const seen = { applied: 0, refused: 0, points: new Set<unknown>(), shapes: new Set<string>(), reasons: new Set<string | null>(), never: new Set<string>() };
    const examples: [State][] = [
      [{ ...CLEAR, shape: { criterion: null, verification: null, closure_mode: "verified", attendance: "gated", strategy: "direct" }, kind: "scope_resolved", pending_steer: "narrow" }],
      // D-382: every reason a task can never run again, on every §6.2 park, overridable or not on its own.
      ...(["tampered", "stopped_for_good", "ttl_expired"] as const).flatMap((terminal) => PARK_REASONS.map((reason): [State] => [{ ...CLEAR, [terminal]: true, injected: { reason, overridable: false } }])),
      // D-387: every state a task ends in, on every §6.2 park.
      ...(["failed", "verified", "accepted", "aborted", "complete_unverified"] as const).flatMap((ended) => PARK_REASONS.map((reason): [State] => [{ ...CLEAR, ended, injected: { reason, overridable: false } }])),
      // D-391: an interrupted run on every §6.2 park; ended tasks past their time limit, and stopped for good.
      ...PARK_REASONS.map((reason): [State] => [{ ...CLEAR, interrupted: true, injected: { reason, overridable: false } }]),
      ...(["failed", "verified", "accepted", "aborted", "complete_unverified"] as const).flatMap((ended): [State][] => [[{ ...CLEAR, ended, ttl_expired: true }], [{ ...CLEAR, ended, stopped_for_good: true }]]),
      [{ ...CLEAR, shape: { criterion: "operator", verification: "command_exit", closure_mode: "verified", attendance: "autonomous", strategy: "direct" }, tampered: true, first_turn_fails: true, grants_dropped: true }],
          ...KINDS.map((kind): [State] => [{ ...CLEAR, kind }]),
          [{ ...CLEAR, kind: "scope_resolved", first_turn_fails: true }],
          [{ ...CLEAR, kind: "sensitivity_ceiling", first_turn_fails: true }],
          [{ ...CLEAR, shape: VERIFIED[0] ?? PLAIN, kind: "scope_and_ceiling" }],
          // D-359: every kind of pending steer, with and without a provider that holds the conversation, on a plain and a
          // verified task, and across a restart.
          ...(["secret_constraint", "objective_change", "narrow", "abort"] as const).flatMap((pending_steer) => [false, true].flatMap((held_provider) => [PLAIN, VERIFIED[0] ?? PLAIN].map((shape): [State] => [{ ...CLEAR, kind: "routing_unavailable", shape, pending_steer, held_provider }]))),
          ...(["secret_constraint", "narrow"] as const).map((pending_steer): [State] => [{ ...CLEAR, kind: "routing_unavailable", pending_steer, held_provider: true, restarted: true }]),
          // D-360: checkpoint steers too, whose content no call can reach before they land.
          ...(["secret_constraint", "objective_change", "narrow", "abort"] as const).flatMap((pending_steer) => (["scope_resolved", "routing_unavailable"] as const).map((kind): [State] => [{ ...CLEAR, kind, pending_steer, held_provider: true, steer_timing: "checkpoint" }])),
          // D-356: at every verifier point, and for every kind, a plain resume that drops the task's grants comes first.
          ...VERIFIER_POINTS.map((point): [State] => [{ ...CLEAR, shape: VERIFIED[0] ?? PLAIN, point, grants_dropped: true }]),
          ...KINDS.map((kind): [State] => [{ ...CLEAR, kind, grants_dropped: true }]),
          // D-351: the model's next turn after an applied Override is another call, or a claim of done.
          ...(["other_call", "done"] as const).flatMap((next_turn) => (["scope_resolved", "awaiting_grant", "rejection_limit", "sensitivity_ceiling"] as const).map((kind): [State] => [{ ...CLEAR, kind, next_turn }])),
          ...ACCEPTED.map((shape): [State] => [{ ...CLEAR, shape }]),
          ...VERIFIER_POINTS.flatMap((point) => [null, "scope_violation", "sensitivity_ceiling"].map((waiving): [State] => [{ ...CLEAR, shape: VERIFIED[0] ?? PLAIN, point, verifier_waiving: waiving as State["verifier_waiving"] }])),
    ];
    await fc.assert(
      fc.asyncProperty(state(), async (s) => {
        const h = await harness();
        try {
          const result = await attempt(h, s);
          if (result === null) return;
          const label = JSON.stringify(s);
          seen.points.add(result.point);
          seen.shapes.add(JSON.stringify(s.shape));
          seen.reasons.add(result.reason);
          /** The property, for one presentation and its attempt. */
          const agree = (r: Omit<Attempt, "point" | "leaked" | "next">, used: boolean | undefined, at: string): void => {
            expect(showsOverride(r.screen), at).toBe(r.applied);
            if (r.applied) {
              seen.applied += 1;
              expect(r.section.offered, at).toBe(true);
              if (r.section.offered) {
                expect(r.disclosed, at).toBe(r.section.risk_statement);
                // D-344, D-350: an applied Override that waives a check reaches the parked call with that waiver (the
                // script's next call is the parked call), whether the call then proceeds or parks on another check.
                if (r.section.waives !== null && used !== undefined) expect(r.waiverUsed, at).toBe(used);
                // D-351: every claim of the statement held of what the Override's resume did.
                expect(r.falseClaims, at).toEqual([]);
                // D-354: every accepted Override's task reached a model turn or a closure, never only another park.
                expect(r.reached, at).toBe(true);
              }
            } else {
              seen.refused += 1;
              expect(r.section.offered, at).toBe(false);
              if (!r.section.offered) {
                expect(r.refusal, at).toBe(refusalOf(r.section));
                expect(r.screen, at).toContain(`why: ${r.section.why}`);
                expect(r.screen, at).toContain("cannot be overridden");
              }
            }
          };
          agree(result, !s.first_turn_fails && (s.next_turn === "same" || s.point !== "executing"), label);
          // D-389, D-391: what resuming the task would do now is said first, by the one plan, in its order: a journal that
          // does not verify; a task that has ended; an interrupted run; a stop for good; the time limit; a task that
          // completed unverified. And what the screen says is what resume then does.
          const ended = s.ended !== null && s.ended !== "complete_unverified";
          const expected = s.tampered ? (["journal_unverifiable", /does not verify, so it never runs again/] as const)
            : ended ? ([`ended:${String(s.ended)}`, new RegExp(`^the task has ended \\(${String(s.ended)}\\), so it never runs again`)] as const)
            // An ending written after the cut-short run is the task's last state, so it is what the plan reads.
            : s.interrupted && s.ended === null ? (["runner_interrupted", /its run was cut short, so it never runs again/] as const)
            : s.stopped_for_good ? (["stopped", /stopped for good/] as const)
            : s.ttl_expired ? (["ttl_expired", /TTL has expired, so it never runs again/] as const)
            : s.ended === "complete_unverified" ? (["ended:complete_unverified", /^the task has ended \(complete_unverified\)/] as const)
            : null;
          if (expected !== null) {
            seen.never.add(expected[0]);
            if (result.section.offered) throw new Error(`${label}: an Override was offered for a task that can never run again`);
            expect(result.section.why, label).toMatch(expected[1]);
            // The only true remedy, and no other choice; an ended task never "fails on its next resume" (D-390).
            expect(result.section.remedy, label).toMatch(/^none/);
            expect(result.section.choices, label).toEqual(["leave it as it is", `remedy (nothing on this screen): ${result.section.remedy}`]);
            const fails = result.section.remedy === NEVER_RUNS_AGAIN_REMEDY;
            expect(fails, label).toBe(!expected[0].startsWith("ended:"));
            // What resume then does is what the screen said: it fails the task, or refuses it as ended, with that reason.
            if (result.resume === undefined) throw new Error("the attempt names no runner to resume with");
            const resumed = await result.resume().then((outcome) => ({ outcome }), (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
            if (fails) expect(resumed, label).toMatchObject({ outcome: { state: "failed" } });
            else expect(resumed, label).toMatchObject({ error: expect.stringContaining(result.section.why) });
          }
          // D-330, D-345: a waiver never outlives its resume.
          expect(result.leaked, label).toBe(false);
          // D-350: the park an applied Override's resume made, presented and attempted in turn.
          // What its next call is was not scripted to match it, so only its claims, not their use, are expected of it.
          if (result.next !== undefined) agree(result.next, undefined, `${label} (the next park)`);
        } finally {
          h.cleanup();
        }
      }),
      {
        // fast-check counts the fixed examples within `numRuns`: every one of them runs, then 60 random states.
        numRuns: examples.length + 60,
        seed,
        // Every kind of park with nothing blocking, and the waiving kinds with their first turn failing, always run
        // first, so both outcomes always occur, whatever the random states are.
        // D-348: every accepted shape, and every verifier point with and without a waiving park, also always run.
        examples,
      },
    );
    // Both outcomes occurred, so neither half of the property held vacuously; every point and every shape was reached.
    expect(seen.applied).toBeGreaterThan(0);
    // D-382: every reason a task can never run again was presented.
    expect([...seen.never].sort()).toEqual(["ended:aborted", "ended:accepted", "ended:complete_unverified", "ended:failed", "ended:verified", "journal_unverifiable", "runner_interrupted", "stopped", "ttl_expired"]);
    expect(seen.refused).toBeGreaterThan(0);
    expect([...seen.points].filter((point) => typeof point === "string").sort(), "every call point parked at least once").toEqual([...CALL_POINTS].sort());
    expect(seen.shapes.size, "every accepted shape was built").toBe(ACCEPTED.length);
    // D-351: the real parks the kinds make, each reached.
    for (const reason of ["scope_violation", "sensitivity_ceiling", "integrity_floor", "awaiting_grant", "rejection_limit", "budget_exceeded", "routing_unavailable"]) expect(seen.reasons.has(reason), `a real ${reason} park was presented`).toBe(true);
  }, 400_000);

  // proves D-341, D-344: the states D-340 and review round 9 named, each by name, through the real runner: an expired
  // TTL, a journal that does not verify, an expired grant, a stop for good (D-372) and a spent budget each show "cannot
  // be overridden" with the reason the apply path then refuses with. D-367 (from D-365): a restarted runner is no longer
  // one of them; it acts as the runner that never stopped (the test below). D-305: nor is another task running (tasks
  // run at once); the generated states still include it, so the screen and the apply path agree with it too
  it("refuses, as its screen says, after the TTL, when the journal does not verify, after a grant expires, when stopped for good, and with the budget spent", async () => {
    const named: readonly [Partial<State>, RegExp][] = [
      [{ ttl_expired: true }, /TTL has expired/],
      [{ tampered: true }, /does not verify/],
      [{ grant_expired: true }, /awaiting_grant before its next model turn/],
      // D-372: a task stopped for good (D-203).
      [{ stopped_for_good: true }, /stopped for good/],
      [{ budget_spent: true }, /budget_exceeded before its next model turn/],
    ];
    for (const [change, why] of named) {
      const h = await harness();
      try {
        const result = await attempt(h, { ...CLEAR, ...change });
        if (result === null) throw new Error(`the task did not park: ${JSON.stringify(change)}`);
        expect(result.applied).toBe(false);
        expect(showsOverride(result.screen)).toBe(false);
        expect(result.refusal ?? "").toMatch(why);
        if (!result.section.offered) expect(result.refusal).toBe(refusalOf(result.section));
      } finally {
        h.cleanup();
      }
    }
  }, 60_000);

  // proves D-365, D-367: a runner restarted between two steps acts on a parked task exactly as the runner that never
  // stopped: its screen offers the same Override, the apply path applies it, and the waiver is used by the parked call
  it("offers and applies after a restart exactly as without one", async () => {
    const outcomes: { offered: boolean; applied: boolean; refusal: string | null; waiverUsed: boolean; reason: string | null }[] = [];
    for (const restarted of [false, true]) {
      const h = await harness();
      try {
        const result = await attempt(h, { ...CLEAR, restarted });
        if (result === null) throw new Error("the task did not park");
        outcomes.push({ offered: showsOverride(result.screen), applied: result.applied, refusal: result.refusal, waiverUsed: result.waiverUsed, reason: result.reason });
      } finally {
        h.cleanup();
      }
    }
    expect(outcomes[0]).toMatchObject({ offered: true, applied: true, refusal: null, waiverUsed: true });
    expect(outcomes[1]).toEqual(outcomes[0]);
  }, 60_000);
});

describe("D-353: an admission Override cannot be reached, for random admissions and surfaces", () => {
  // proves D-353 (operator ruling, amending D-283): for random admission requests (failing §5.3 alone, with other checks,
  // or nothing; a new id or one already refused) sent with an Override from any surface (the console, the phone, none
  // open), the Override is refused and the refusal journalled in the runner's record; no Override entry is ever written;
  // and the task is admitted or refused exactly as admission alone decides
  it("refuses every admission Override, and admits or refuses the task as admission alone does", async () => {
    await fc.assert(
      fc.asyncProperty(fc.subarray(["grant-all", "grant-missing", "grant-inbox", "grant-other-principal"], { minLength: 1 }), fc.boolean(), fc.constantFrom("console", "phone", "none"), fc.boolean(), async (grants, wholeVolume, surfaceKind, refusedBefore) => {
        const h = await harness();
        try {
          h.grants.add(grant({ id: "grant-all", resource_scope: [{ kind: "path", prefix: "/work" }] }));
          h.grants.add(grant({ id: "grant-inbox", resource_scope: [{ kind: "path", prefix: "/work/project/inbox" }] }));
          h.grants.add(grant({ id: "grant-other-principal", principal: "someone-else", resource_scope: [{ kind: "path", prefix: "/work/project" }] }));
          const surfaces = new Surfaces(h.layer);
          const surfaceId = surfaceKind === "none" ? "surface-nobody" : surfaces.open(surfaceKind, "operator", { journal_read: surfaceKind === "console" }).id;
          const work = { id: "work", selector: { kind: "path", prefix: "/work" }, data_class: { sensitivity: "internal", integrity: "untrusted" } } as const;
          const sources = [PROJECT_SOURCE, work];
          const { runner } = h.runner([turn([])], { sources });
          const asked = request({ id: "task-a", grants, constants: NOTES, sources: wholeVolume ? ["work"] : ["project"] });
          if (refusedBefore) await runner.admit(asked);
          const alone = await admitPure(asked, { registry: h.registry, grants: h.grants, providers: [PROFILE], sources, now: h.now.value, scan: NO_PATTERNS });
          const label = JSON.stringify({ grants, wholeVolume, surfaceKind, refusedBefore });
          const before = h.entries(RUNNER_RECORD).map(h.payload).filter((p) => p["type"] === "override_refused").length;
          const result = await runner.admit(asked, { surfaces, surfaceId, risk_hash: "sha256:any", justification: "the operator's reason" });
          const refusals = h.entries(RUNNER_RECORD).map(h.payload).filter((p) => p["type"] === "override_refused");
          expect(refusals, label).toHaveLength(before + 1);
          expect(refusals.at(-1), label).toMatchObject({ task: "task-a", surface: surfaceId, why: ADMISSION_OVERRIDE_REFUSED.why });
          expect(h.entries("task-a").filter((entry) => entry.kind === "override"), label).toEqual([]);
          // Admitted exactly when admission alone admits it, and the id is new.
          expect(result.admitted, label).toBe(alone.admitted && !refusedBefore);
        } finally {
          h.cleanup();
        }
      }),
      { numRuns: 30 },
    );
  }, 240_000);
});

