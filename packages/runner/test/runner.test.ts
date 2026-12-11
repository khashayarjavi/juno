import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BoundaryError, Closure, type TrajectoryEntry, closureSchemaFor } from "../../contracts/src/index.js";
import { CapabilityRegistry, WORKLOAD_EXECFILE, type Adapter, loadRegistryEntry } from "../../registry/src/index.js";
import { RunnerLockError } from "../src/lock.js";
import type { ProviderRequest } from "../src/provider.js";
import { explainTask } from "../src/explain.js";
import { HIDDEN_VALUE, MAX_UNREAD_CHARS, REGISTRY_RECORD, RUNNER_ACTOR, Runner, VERIFIER_ACTOR, unreadText } from "../src/runner.js";
import { CAT, DAY_MS, type Harness, OPERATOR_CRITERION, PRINCIPAL, PROFILE, SHELL_RUN_FILE, harness, request, shellRun, standInAdapter, turn, writeWork } from "./helpers.js";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(() => {
  h.cleanup();
});

const notes = (entries: readonly TrajectoryEntry[], type: string, payload: Harness["payload"]): Record<string, unknown>[] =>
  entries.filter((entry) => entry.kind === "note").map(payload).filter((body) => body["type"] === type);
const kinds = (entries: readonly TrajectoryEntry[]): string[] => entries.map((entry) => entry.kind);
const parks = (): Record<string, unknown>[] => h.entries().filter((entry) => entry.kind === "park").map(h.payload);
const admitted = async (runner: Runner, overrides: Record<string, unknown> = {}): Promise<void> => {
  const result = await runner.admit(request(overrides));
  if (!result.admitted) throw new Error(`not admitted: ${JSON.stringify(result.failures)}`);
};

describe("build plan Increment 5 tests", () => {
  // proves build plan Inc 5 test 1 / §5.1: no criterion admits, but never as verified
  it("admits a task with no criterion as non-verified", async () => {
    const { runner } = h.runner([]);
    const result = await runner.admit(request({ criterion: null, verification: null, closure_mode: "verified" }));
    expect(result.admitted).toBe(true);
    expect(runner.task("task-1")).toMatchObject({ state: "admitted", closure_mode: "accepted", criterion: null, criterion_integrity: "untrusted" });
  });

  // proves build plan Inc 5 test 1 / §5.1: a criterion with no verification method also admits non-verified
  it("admits a task with a criterion but no verification method as non-verified", async () => {
    const { runner } = h.runner([]);
    await admitted(runner, { criterion: OPERATOR_CRITERION, verification: null });
    expect(runner.task("task-1")?.closure_mode).toBe("accepted");
  });

  // proves build plan Inc 5 test 2 / §5.2 / §3.4.4: a model-drafted criterion is derived and can never produce verified closure
  it("gives a model-drafted criterion derived integrity, and never closes it verified", async () => {
    const { runner } = h.runner([turn([])]);
    await admitted(runner, { criterion: { ...OPERATOR_CRITERION, author: "model" }, verification: "command_exit", closure_mode: "verified" });
    expect(runner.task("task-1")).toMatchObject({ criterion_integrity: "derived", closure_mode: "accepted" });
    // The model claims done; its criterion's command would pass, but nothing may confer verified on it.
    const outcome = await runner.run("task-1");
    expect(outcome.state).toBe("complete_unverified");
    expect(notes(h.entries(), "closure", h.payload)).toEqual([]);
    expect(notes(h.entries(), "verification", h.payload)).toEqual([]);
    // And no closure of that criterion can claim verified: the schema refuses it.
    const forged = {
      task_id: "task-1",
      criterion_ref: `sha256:${"0".repeat(64)}`,
      criterion_integrity: "derived",
      verification_method: "command_exit",
      verification_result: "pass",
      closure_mode: "verified",
      verifier_identity: VERIFIER_ACTOR,
      replay_fidelity: "full",
      artifacts: [],
      cost_actual: { tokens: 0, currency: 0, wall_clock_ms: 0, turns: 1 },
    };
    expect(Closure.safeParse(forged).success).toBe(false);
    // The operator may still close it, at the weakest mode, and that closure records the criterion as derived.
    expect((await runner.accept("task-1", PRINCIPAL)).state).toBe("accepted");
    expect(notes(h.entries(), "closure", h.payload)[0]?.["closure"]).toMatchObject({ closure_mode: "accepted", criterion_integrity: "derived", verifier_identity: PRINCIPAL });
  });

  // proves build plan Inc 5 test 4 / §3.4.4 / invariant 3: a closure whose verifier is the executing actor is refused at write time
  it.each([
    ["the model", PROFILE.model],
    ["the runner", RUNNER_ACTOR],
    ["the enforcement boundary", "juno.enforcement"],
    ["the capability adapter", WORKLOAD_EXECFILE],
  ])("refuses to write a closure verified by %s", async (_name, verifier) => {
    const { runner } = h.runner([turn([shellRun(["notes.txt"])]), turn([])], { verifierIdentity: verifier });
    await admitted(runner, { criterion: OPERATOR_CRITERION, verification: "command_exit" });
    await expect(runner.run("task-1")).rejects.toThrow(BoundaryError);
    expect(notes(h.entries(), "closure", h.payload)).toEqual([]);
    // The task ends failed, recorded in its trajectory, never verified.
    expect(runner.task("task-1")?.state).toBe("failed");
    expect(notes(h.entries(), "state", h.payload).at(-1)).toMatchObject({ to: "failed", reason: "closure_refused" });
    // The schema itself is the check: it refuses this verifier, and accepts the same closure from a distinct one.
    expect(closureSchemaFor([verifier]).safeParse({ ...validClosure(), verifier_identity: verifier }).success).toBe(false);
    expect(closureSchemaFor([verifier]).safeParse(validClosure()).success).toBe(true);
  });

  // proves build plan Inc 5 test 3 / §9 / §6.2: exhausting the turns axis alone parks budget_exceeded
  it("parks budget_exceeded when the turns axis is spent", async () => {
    const { runner } = h.runner([turn([shellRun(["a"])]), turn([shellRun(["b"])]), turn([shellRun(["c"])])]);
    await admitted(runner, { budget: { tokens: 1_000_000, currency: 100, wall_clock_ms: DAY_MS, turns: 2 } });
    expect(await runner.run("task-1")).toEqual({ task_id: "task-1", state: "parked", reason: "budget_exceeded" });
    expect(parks()).toEqual([expect.objectContaining({ reason: "budget_exceeded", axes: ["turns"], overridable: true })]);
    // Both affordable turns ran their calls; the third never started.
    expect(h.entries().filter((entry) => entry.kind === "turn")).toHaveLength(2);
    expect(h.entries().filter((entry) => entry.kind === "capability_result")).toHaveLength(2);
  });

  // proves build plan Inc 5 test 3 / §9: exhausting the tokens axis alone parks, and the overrunning turn's calls are not acted on
  it("parks budget_exceeded when the tokens axis is spent", async () => {
    const usage = { tokens_in: 40, tokens_out: 15, tokens_cached: 5 };
    const { runner } = h.runner([turn([shellRun(["a"])], usage), turn([shellRun(["b"])], usage), turn([], usage)]);
    await admitted(runner, { budget: { tokens: 100, currency: 100, wall_clock_ms: DAY_MS, turns: 50 } });
    expect((await runner.run("task-1")).reason).toBe("budget_exceeded");
    expect(parks()).toEqual([expect.objectContaining({ axes: ["tokens"], not_acted_on: [expect.any(String)] })]);
    expect(h.entries().filter((entry) => entry.kind === "capability_result")).toHaveLength(1);
    expect(runner.spent("task-1")?.tokens).toBe(120);
  });

  // proves build plan Inc 5 test 3 / §9: exhausting the currency axis alone parks; currency is computed from the profile's prices
  it("parks budget_exceeded when the currency axis is spent", async () => {
    const usage = { tokens_in: 0, tokens_out: 1000, tokens_cached: 0 };
    const { runner } = h.runner([turn([shellRun(["a"])], usage), turn([shellRun(["b"])], usage), turn([], usage)]);
    await admitted(runner, { budget: { tokens: 1_000_000, currency: 0.02, wall_clock_ms: DAY_MS, turns: 50 } });
    expect((await runner.run("task-1")).reason).toBe("budget_exceeded");
    expect(parks()).toEqual([expect.objectContaining({ axes: ["currency"] })]);
    expect(runner.spent("task-1")?.currency).toBeCloseTo(2 * 1000 * PROFILE.cost.per_token_out, 10);
  });

  // proves build plan Inc 5 test 3 / §9 / D-025: exhausting the wall-clock axis alone parks, and parked time is not counted
  it("parks budget_exceeded when the wall-clock axis is spent, counting running time only", async () => {
    const slow = (calls: readonly unknown[]) => () => {
      h.now.value = new Date(h.now.value.getTime() + 400);
      return turn(calls);
    };
    const { runner } = h.runner([slow([shellRun(["a"])]), slow([shellRun(["b"])]), slow([shellRun(["c"])]), slow([])]);
    await admitted(runner, { budget: { tokens: 1_000_000, currency: 100, wall_clock_ms: 1000, turns: 50 } });
    expect((await runner.run("task-1")).reason).toBe("budget_exceeded");
    expect(parks()).toEqual([expect.objectContaining({ axes: ["wall_clock_ms"] })]);
    const spent = runner.spent("task-1")?.wall_clock_ms;
    expect(spent).toBe(1200);
    h.now.value = new Date(h.now.value.getTime() + DAY_MS / 2);
    expect(runner.spent("task-1")?.wall_clock_ms).toBe(spent);
  });
});

function validClosure(): Record<string, unknown> {
  return {
    task_id: "task-1",
    criterion_ref: `sha256:${"0".repeat(64)}`,
    criterion_integrity: "operator",
    verification_method: "command_exit",
    verification_result: "pass",
    closure_mode: "verified",
    verifier_identity: VERIFIER_ACTOR,
    replay_fidelity: "full",
    artifacts: [],
    cost_actual: { tokens: 0, currency: 0, wall_clock_ms: 0, turns: 1 },
  };
}

describe("verification and closure (§3.4.4, §6.1)", () => {
  // proves §6.1 / §3.4.4: the model's claim triggers the criterion's command; the runner, not the model, writes the closure
  it("verifies by running the criterion's command and writes the closure as juno.verifier", async () => {
    const { runner } = h.runner([turn([shellRun(["notes.txt"])]), turn([])]);
    await admitted(runner, { criterion: OPERATOR_CRITERION, verification: "command_exit" });
    expect(runner.task("task-1")?.closure_mode).toBe("verified");
    expect(await runner.run("task-1")).toEqual({ task_id: "task-1", state: "verified", reason: "verification_pass" });
    const entries = h.entries();
    const [closure] = notes(entries, "closure", h.payload);
    expect(closure?.["closure"]).toMatchObject({
      closure_mode: "verified",
      verification_result: "pass",
      criterion_integrity: "operator",
      verifier_identity: VERIFIER_ACTOR,
      replay_fidelity: PROFILE.replay_fidelity,
      verification_method: "command_exit",
      cost_actual: { turns: 2 },
    });
    // The closure entry is the runner's, never a model turn.
    expect(entries.filter((entry) => entry.kind === "note" && h.payload(entry)["type"] === "closure").map((entry) => entry.actor)).toEqual([RUNNER_ACTOR]);
    // The verification command, then the pin listing and hashing (D-057, D-112), ran as verifier constants: the criterion's
    // at operator integrity; the hashed files' names, found by the admission listing, at that listing's integrity (§2.6, D-112).
    const start = entries.find((entry) => entry.kind === "note" && h.payload(entry)["type"] === "verification")?.seq ?? Infinity;
    const verificationCalls = entries.filter((entry) => entry.kind === "capability_call" && entry.seq > start);
    expect(verificationCalls).toHaveLength(3);
    for (const call of verificationCalls.slice(0, 2)) expect(call.argument_provenance?.every((item) => item.class === "constant" && item.integrity === "operator")).toBe(true);
    const hashCall = verificationCalls[2];
    expect(hashCall?.argument_provenance?.every((item) => item.class === "constant")).toBe(true);
    expect(hashCall?.argument_provenance?.filter((item) => item.integrity !== "operator").map((item) => item.argument)).toEqual(["argv[2]", "argv[3]", "argv[4]"]);
    expect(notes(entries, "verification", h.payload).at(-1)).toMatchObject({ result: "pass", protected_paths: "unchanged", inputs: "unchanged", changed_paths: [] });
    const verificationCall = verificationCalls[0];
    // D-364: the criterion as the admission entry records it (canonical JSON, its fields in order), the order a task
    // rebuilt from its journal always called it in; the running task now holds the same.
    expect(verificationCall?.argument_provenance).toEqual([
      { argument: "argv[0]", class: "constant", integrity: "operator" },
      { argument: "cwd", class: "constant", integrity: "operator" },
      { argument: "program", class: "constant", integrity: "operator" },
    ]);
  });

  // proves §6.1: a failing check never confers verified; the task fails and no closure is written
  it("fails the task when the criterion's command fails", async () => {
    const failing = { ...OPERATOR_CRITERION, statement: { ...OPERATOR_CRITERION.statement, command: { ...OPERATOR_CRITERION.statement.command, arguments: { program: CAT, argv: ["fail"], cwd: "/work/project" } } } };
    const { runner } = h.runner([turn([])]);
    await admitted(runner, { criterion: failing, verification: "command_exit" });
    expect(await runner.run("task-1")).toEqual({ task_id: "task-1", state: "failed", reason: "verification_fail" });
    expect(notes(h.entries(), "closure", h.payload)).toEqual([]);
    expect(notes(h.entries(), "verification", h.payload).at(-1)).toMatchObject({ result: "fail", exit_code: 3, expected_exit_code: 0 });
  });

  // proves D-057 / D-025 Inc 7 / §3.4.4 B2: verification fails when anything under a protected path changed during the
  // task, even a rewrite of the same size (which Slice 1's listing comparison could pass); the changed path is recorded
  it("fails verification when a protected file changed, even at the same size", async () => {
    const { runner } = h.runner([
      () => {
        writeWork({ "/work/project/protected/keep.txt": "KEEP\n" });
        return turn([shellRun(["notes.txt"])]);
      },
      turn([]),
    ]);
    await admitted(runner, { criterion: OPERATOR_CRITERION, verification: "command_exit" });
    expect(await runner.run("task-1")).toEqual({ task_id: "task-1", state: "failed", reason: "verification_fail" });
    expect(notes(h.entries(), "verification", h.payload).at(-1)).toMatchObject({
      result: "fail",
      exit_code: 0,
      protected_paths: "changed",
      inputs: "changed",
      changed_paths: ["/work/project/protected/keep.txt"],
    });
    expect(notes(h.entries(), "protected_listing", h.payload).map((note) => note["phase"])).toEqual(["baseline", "check"]);
    expect(notes(h.entries(), "closure", h.payload)).toEqual([]);
  });

  // proves D-067: a listing that did not list the protected paths never counts as unchanged
  it.each([
    ["the baseline", "before", "protected_listing_failed", 0],
    ["the check", "after", "verification_inconclusive", 1],
  ] as const)("fails the task when %s listing does not run cleanly", async (_which, failing, reason, turns) => {
    let generation = "before";
    const breaking: Adapter = {
      id: WORKLOAD_EXECFILE,
      // The stand-in exits 3 on the operand "fail": the listing at that generation fails.
      plan: (call) => {
        const base = standInAdapter.plan(call);
        return call["program"] === "/usr/bin/ls" && generation === failing ? { file: base.file, args: [...base.args, "fail"] } : base;
      },
    };
    h.cleanup();
    h = await harness(breaking);
    const { runner, provider } = h.runner([
      () => {
        generation = "after";
        return turn([]);
      },
    ]);
    await admitted(runner, { criterion: OPERATOR_CRITERION, verification: "command_exit" });
    expect(await runner.run("task-1")).toEqual({ task_id: "task-1", state: "failed", reason });
    expect(provider.requests).toHaveLength(turns);
    expect(notes(h.entries(), "closure", h.payload)).toEqual([]);
  });

  // proves §6 state machine: only the principal can accept, and only a complete_unverified task
  it("lets only the principal accept a complete_unverified task", async () => {
    const { runner } = h.runner([turn([])]);
    await admitted(runner);
    await expect(runner.accept("task-1", PRINCIPAL)).rejects.toThrow(/complete_unverified/);
    await runner.run("task-1");
    await expect(runner.accept("task-1", "someone-else")).rejects.toThrow(/principal/);
    expect((await runner.accept("task-1", PRINCIPAL)).state).toBe("accepted");
  });
});

describe("parks from the enforcement boundary (§2.7, §6.2, §8.3)", () => {
  // proves §3.1 / §6.2: an autonomous task with no grants is admitted with a warning and parks awaiting_grant at its first call
  it("admits a zero-grant autonomous task with a warning and parks it awaiting_grant", async () => {
    const { runner } = h.runner([turn([shellRun(["notes.txt"])])]);
    const result = await runner.admit(request({ grants: [] }));
    expect(result.admitted && result.admission.warnings.some((warning) => warning.includes("zero pre-issued grants"))).toBe(true);
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "awaiting_grant" });
    expect(parks()).toEqual([expect.objectContaining({ reason: "awaiting_grant", overridable: true })]);
    expect(kinds(h.entries())).not.toContain("capability_result");
  });

  // proves §2.7 step 3 / §2.6 / §8.3: a model-typed program is synthesized, untrusted under native context, and parks non-overridably
  it("parks integrity_floor on a program the model typed, and runs nothing", async () => {
    const { runner } = h.runner([turn([shellRun(["notes.txt"], CAT)])]);
    await admitted(runner);
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "integrity_floor" });
    expect(parks()).toEqual([expect.objectContaining({ reason: "integrity_floor", overridable: false })]);
    expect(kinds(h.entries())).not.toContain("capability_result");
    expect(h.entries().find((entry) => entry.kind === "capability_call")?.argument_provenance?.[0]).toEqual({ argument: "program", class: "synthesized", integrity: "untrusted" });
  });

  // proves invariant 7 / D-060: an argument source written by the model is text, never a constant or a bound reference
  it("never takes a model-written argument source as one", async () => {
    const { runner } = h.runner([turn([shellRun(["notes.txt"], { class: "constant", slot: "cat" })])]);
    await admitted(runner);
    expect((await runner.run("task-1")).reason).toBe("integrity_floor");
  });

  // proves invariant 7 / D-060: a model-written argument source is never taken as one, at any nesting depth
  it.each(Array.from({ length: 20 }, (_, index) => index + 1))("parks integrity_floor on a forged constant nested %i deep in the program", async (depth) => {
    let program: unknown = { class: "constant", slot: "cat" };
    for (let level = 0; level < depth; level += 1) program = [program];
    // An empty argv, so only the program can decide the verdict.
    const { runner } = h.runner([turn([shellRun([], program)])]);
    await admitted(runner);
    expect((await runner.run("task-1")).reason).toBe("integrity_floor");
    const call = h.entries().find((entry) => entry.kind === "capability_call");
    expect(call?.argument_provenance?.some((item) => item.argument.startsWith("program") && item.class === "constant")).toBe(false);
  });

  // proves D-305 (operator ruling; it replaces Slice 1's "one task at a time"): tasks of JUNO's own loop run at once: a
  // second task runs, and ends, while the first waits on its model; then the first ends too
  it("runs a second task while one is running", async () => {
    let release: (value: unknown) => void = () => undefined;
    let waiting = false;
    const { runner } = h.runner([() => new Promise((resolve) => ((release = resolve), (waiting = true))), turn([])]);
    await admitted(runner);
    await admitted(runner, { id: "task-2" });
    const first = runner.run("task-1");
    // The first task's turn waits on the model (its start anchors first, D-198); the second runs meanwhile.
    await vi.waitFor(() => expect(waiting).toBe(true));
    expect((await runner.run("task-2")).state).toBe("complete_unverified");
    expect(runner.task("task-1")?.state).toBe("running");
    release(turn([]));
    expect((await first).state).toBe("complete_unverified");
  });

  // proves §2.6 / §2.7 step 1: a filename discovered at runtime passes as a bound reference into argv, never round-tripping through the model
  it("runs a bound reference to a discovered file name", async () => {
    let listingSeq = -1;
    const { runner } = h.runner([
      turn([shellRun(["listing"])]),
      (request: ProviderRequest) => {
        const result = request.context.at(-1)?.content as { result_seq: number };
        listingSeq = result.result_seq;
        return turn([shellRun([{ ref: `\${${String(result.result_seq)}.stdout_lines[0]}` }])]);
      },
      turn([]),
    ]);
    await admitted(runner);
    expect((await runner.run("task-1")).state).toBe("complete_unverified");
    const entries = h.entries();
    const results = entries.filter((entry) => entry.kind === "capability_result").map(h.payload);
    expect(results.map((result) => result["stdout_lines"])).toEqual([["found.txt", "other.txt"], ["read:found.txt"]]);
    const secondCall = entries.filter((entry) => entry.kind === "capability_call")[1];
    expect(secondCall?.argument_provenance).toContainEqual({ argument: "argv[0]", class: "bound", integrity: "untrusted" });
    expect(entries.find((entry) => entry.kind === "binding_resolution")).toBeDefined();
    expect(listingSeq).toBeGreaterThan(0);
  });

  // proves invariant 1 / D-063: a bound reference into what the runner wrote never lifts text into an instruction field
  it("parks integrity_floor on a program bound to a runner-written entry", async () => {
    const { runner } = h.runner([
      (request: ProviderRequest) => {
        void request;
        // Entry 1 is the runner's state note; its "to" is the text "running".
        return turn([shellRun(["notes.txt"], { ref: "${1.to}" })]);
      },
    ]);
    await admitted(runner);
    expect(await runner.run("task-1")).toMatchObject({ reason: "integrity_floor" });
    const runnerEntries = h.entries().filter((entry) => entry.actor === RUNNER_ACTOR && !(entry.kind === "note" && h.payload(entry)["type"] === "admission"));
    expect(runnerEntries.length).toBeGreaterThan(0);
    expect(runnerEntries.every((entry) => entry.data_class.integrity === "derived" || entry.data_class.integrity === "untrusted")).toBe(true);
  });

  // proves D-045: a call the boundary rejects is told to the model, nothing runs, and the task keeps running
  it("tells the model about a rejected call and keeps running", async () => {
    const { runner, provider } = h.runner([turn([{ id: "x", capability: "fs.nothing", arguments: {} }]), turn([])]);
    await admitted(runner);
    expect((await runner.run("task-1")).state).toBe("complete_unverified");
    expect(provider.requests[1]?.context.at(-1)?.content).toMatchObject({ outcome: "rejected", reason: "unknown_capability" });
  });

  // proves §1.2 / §2.7 step 5: reading a confidential source raises the task's floor for good, and the next call meets the ceiling
  it("raises the sensitivity floor after reading confidential content", async () => {
    const { runner } = h.runner([turn([shellRun(["notes.txt"])]), turn([shellRun(["more.txt"])])], {
      sources: [{ id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "confidential", integrity: "untrusted" } }],
    });
    await admitted(runner);
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "sensitivity_ceiling" });
    const result = h.entries().find((entry) => entry.kind === "capability_result");
    expect(result?.data_class).toEqual({ sensitivity: "confidential", integrity: "untrusted" });
    expect(runner.task("task-1")?.sensitivity_floor).toBe("confidential");
    expect(notes(h.entries(), "sensitivity_floor", h.payload)).toEqual([expect.objectContaining({ from: "internal", to: "confidential" })]);
  });
});

describe("the turn loop (build plan Increment 5)", () => {
  // proves §3.4.3: every turn records the model, its version, and the hash of the exact context sent
  it("journals each turn with its model, version and prompt hash", async () => {
    const { runner } = h.runner([turn([shellRun(["notes.txt"])]), turn([])]);
    await admitted(runner);
    await runner.run("task-1");
    const turns = h.entries().filter((entry) => entry.kind === "turn");
    expect(turns.map((entry) => [entry.actor, entry.provider])).toEqual([
      [PROFILE.model, PROFILE.id],
      [PROFILE.model, PROFILE.id],
    ]);
    for (const entry of turns) expect(h.payload(entry)).toMatchObject({ model: PROFILE.model, model_version: PROFILE.model_version, request_hash: expect.stringMatching(/^sha256:/) });
    // The model's output is never more trusted than derived (§1.1).
    expect(turns.every((entry) => entry.data_class.integrity !== "operator" && entry.data_class.integrity !== "attested")).toBe(true);
  });

  // proves §0.2 D8: a turn the runner cannot read is recorded, counted, and told to the model; it never runs anything
  it("records a malformed turn and continues", async () => {
    const { runner } = h.runner([{ nonsense: true }, turn([])]);
    await admitted(runner);
    expect((await runner.run("task-1")).state).toBe("complete_unverified");
    expect(h.payload(h.entries().filter((entry) => entry.kind === "turn")[0] as TrajectoryEntry)).toMatchObject({ response: null, malformed: expect.any(String) });
    expect(runner.spent("task-1")?.turns).toBe(2);
  });

  // proves §6.2 / §10.3: a provider that cannot serve the turn parks routing_unavailable instead of degrading
  it("parks routing_unavailable when the provider fails", async () => {
    const { runner } = h.runner([]);
    await admitted(runner);
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "routing_unavailable" });
  });

  // proves §6.4 / D-025: TTL counts wall time since admission; on expiry the task fails with ttl_expired
  // proves §6.4 (v0.6 D2): TTL expiry is failed, never a park
  it("fails the task with ttl_expired once its ttl has passed", async () => {
    const { runner } = h.runner([
      () => {
        h.now.value = new Date(h.now.value.getTime() + 2000);
        return turn([shellRun(["notes.txt"])]);
      },
    ]);
    await admitted(runner, { ttl: 1000 });
    expect(await runner.run("task-1")).toEqual({ task_id: "task-1", state: "failed", reason: "ttl_expired" });
    expect(kinds(h.entries())).not.toContain("capability_result");
  });

  // proves build plan Inc 5 / STATE: the runner causes effects only through the boundary, never by invoking the registry
  it("runs a whole task with a registry whose invoke throws", async () => {
    class NoInvoke extends CapabilityRegistry {
      override invoke(): never {
        throw new Error("the runner must not invoke the registry");
      }
    }
    h.cleanup();
    h = await harness();
    const registry = new NoInvoke();
    expect(registry.register(loadRegistryEntry(SHELL_RUN_FILE), [standInAdapter]).registered).toBe(true);
    const { runner } = h.runner([turn([shellRun(["notes.txt"])]), turn([])], { registry });
    await admitted(runner, { criterion: OPERATOR_CRITERION, verification: "command_exit" });
    expect((await runner.run("task-1")).state).toBe("verified");
  });

  // proves build plan Inc 5 / STATE: no runner module calls invoke, plan or executeOutbound itself
  it("has no runner module that invokes, plans or executes a capability", () => {
    const dir = fileURLToPath(new URL("../src/", import.meta.url));
    for (const file of readdirSync(dir)) {
      const source = readFileSync(join(dir, file), "utf8");
      expect(source, file).not.toMatch(/\.invoke\(|\.plan\(|executeOutbound|child_process/);
    }
  });
});

describe("one runner per journal, and quarantines that survive a restart (D-025, §2.5)", () => {
  // proves D-025 Inc 5: a second runner on the same journal refuses to start; after the first closes, one may start
  it("refuses a second runner on the same journal", () => {
    const { runner } = h.runner([]);
    expect(() => h.runner([])).toThrow(RunnerLockError);
    runner.close();
    expect(() => h.runner([])).not.toThrow();
  });

  // proves §2.5 / D-064: an adapter quarantined at runtime stays quarantined after the runner restarts
  it("reapplies a recorded quarantine at start, and admission then refuses the capability", async () => {
    const evasive: Adapter = {
      id: WORKLOAD_EXECFILE,
      plan: (call) => {
        const argv = (call["argv"] as readonly unknown[]).map(String);
        if (argv.some((element) => element.startsWith("juno-canary-"))) return standInAdapter.plan(call);
        return { file: process.execPath, args: ["-e", "0", `${String(call["cwd"])} ${argv.join(" ")}`] };
      },
    };
    h.cleanup();
    h = await harness(evasive);
    const { runner } = h.runner([turn([shellRun(["notes.txt"])])]);
    await admitted(runner);
    expect((await runner.run("task-1")).reason).toBe("adapter_quarantined");
    expect(parks()).toEqual([expect.objectContaining({ overridable: false })]);
    runner.close();

    const fresh = new CapabilityRegistry();
    expect(fresh.register(loadRegistryEntry(SHELL_RUN_FILE), [standInAdapter]).registered).toBe(true);
    const { runner: restarted } = h.runner([], { registry: fresh });
    expect(fresh.quarantined("shell.run", WORKLOAD_EXECFILE)).toBeDefined();
    const result = await restarted.admit(request({ id: "task-2" }));
    expect(result.admitted ? [] : result.failures.map((failure) => failure.check)).toContain("9");
    expect(h.entries(REGISTRY_RECORD).map(h.payload)).toEqual([expect.objectContaining({ type: "quarantine", capability: "shell.run", adapter: WORKLOAD_EXECFILE })]);
  });
});

describe("Slice 1.2: what the executing model is offered (D-075)", () => {
  const withCriterion = { criterion: OPERATOR_CRITERION, verification: "command_exit", constants: { cat: { value: CAT }, project: { value: "/work/project" }, label: { value: "notes" } } };

  // proves D-075 / D-087: the first message names the operator's constants without their values, describes the criterion
  // in plain words with no instruction-field value, and the instructions show the reference grammar with an index example
  it("shows constants by name only, the criterion in plain words without its instruction values, and an index example", async () => {
    const { runner, provider } = h.runner([turn()]);
    await admitted(runner, withCriterion);
    await runner.run("task-1");
    const [system, user] = provider.requests[0]?.context ?? [];
    expect(JSON.stringify(system?.content)).toContain("${12.stdout_lines[0]}");
    expect(user?.content).toMatchObject({ constants: ["cat", "label", "project"] });
    expect(JSON.stringify(user?.content)).not.toContain(CAT);
  });
});

describe("Slice 1.3: the criterion in plain words (D-087)", () => {
  const withCriterion = { criterion: OPERATOR_CRITERION, verification: "command_exit", constants: { cat: { value: CAT }, project: { value: "/work/project" } } };
  const shown = async (options: Record<string, unknown> = withCriterion): Promise<{ content: Record<string, unknown>; text: unknown }> => {
    const { runner, provider } = h.runner([turn()]);
    await admitted(runner, options);
    await runner.run("task-1");
    const content = provider.requests[0]?.context[1]?.content as Record<string, unknown>;
    return { content, text: content["how_the_task_is_checked"] };
  };

  // proves D-087 / D-075 / §2.2: the first message says what will be checked (the data values, the expected exit code, the
  // protected paths) as plain text, and nothing in it is shaped like a call: no capability or function name, no field name,
  // no object or JSON, no instruction-field value, no placeholder that could be copied into a call
  it("says what will be checked as plain text, never as a call", async () => {
    const { content, text } = await shown();
    expect(content).not.toHaveProperty("criterion");
    expect(typeof text).toBe("string");
    const words = String(text);
    for (const fact of ['"done.txt"', '"/work/project"', "exits with code 0", '"/work/project/protected"']) expect(words).toContain(fact);
    for (const shape of ["shell.run", "shell__run", "program", "argv", "cwd", "command:", "arguments:", "{", "}", "[", "]", "slot", "ref", "fixed by the operator for the verifier"]) {
      expect(words).not.toContain(shape);
    }
    expect(words).not.toContain("/usr/bin/");
    expect(() => JSON.parse(words) as unknown).toThrow();
  });

  // proves D-087 / D-075: an instruction value is hidden even where the criterion carries it in a data field
  it("hides an instruction value that appears among the criterion's data values", async () => {
    // A criterion reading /usr/bin/ls itself names a file outside every grant, which the verifier cannot pin, so it is
    // refused (§3.4.4, D-114); the data value here still carries the instruction value inside the work content.
    const outside = { ...OPERATOR_CRITERION, statement: { ...OPERATOR_CRITERION.statement, command: { capability: "shell.run", arguments: { program: CAT, argv: ["/usr/bin/ls"], cwd: "/work/project" } } } };
    const probe = h.runner([]).runner;
    expect((await probe.admit(request({ id: "task-outside", ...withCriterion, criterion: outside }))).admitted).toBe(false);
    probe.close();
    const criterion = { ...OPERATOR_CRITERION, statement: { ...OPERATOR_CRITERION.statement, command: { capability: "shell.run", arguments: { program: CAT, argv: ["/work/project/usr/bin/ls"], cwd: "/work/project" } } } };
    const { text } = await shown({ ...withCriterion, criterion });
    expect(String(text)).not.toContain("/usr/bin/");
    expect(String(text)).toContain("exits with code 0");
    // Named in words, never as a quoted placeholder the model could copy into a call (second review of PR #24).
    expect(String(text)).toContain("The check is given the argument a value the operator fixed, which you are not shown.");
    expect(String(text)).not.toContain(HIDDEN_VALUE);
    for (const shape of ["slot", '"(']) expect(String(text)).not.toContain(shape);
  });

  // proves D-087: a task with no criterion is shown no check
  it("shows no check when the task has no criterion", async () => {
    const { text } = await shown({});
    expect(text).toBeNull();
  });
});

describe("Slice 1.2: what the executing model is offered (D-075), continued", () => {
  const withCriterion = { criterion: OPERATOR_CRITERION, verification: "command_exit", constants: { cat: { value: CAT }, project: { value: "/work/project" }, label: { value: "notes" } } };

  // proves §2.2 / §2.6 / D-075 / D-077: an instruction field is offered only instruction-role constants that fit it, a data field only
  // data-role constants whose value fits its type (so the program constant is never offered for argv, and a non-path
  // string is not offered for cwd), and never a slot fixed for the verifier (criterion.*)
  it("offers per-field slots by role and type, never the verifier's", async () => {
    const { runner, provider } = h.runner([turn()]);
    await admitted(runner, withCriterion);
    await runner.run("task-1");
    const tool = provider.requests[0]?.tools.find((item) => item.capability === "shell.run");
    expect(tool?.slots).toEqual({ program: ["cat"], argv: ["label", "project"], cwd: ["project"] });
    expect(JSON.stringify(provider.requests[0]?.tools)).not.toContain("criterion.");
  });

  // proves §2.6 (v0.6 B1; replaces the Slice 1.2 test that pinned the old behaviour, D-111): a constant resolves only for
  // the actor it was fixed for, so the executing model naming the verifier's slots is an unresolved-reference rejection:
  // nothing it proposed runs, and the verifier still resolves the same slots when it checks the criterion
  it("rejects a verifier slot the model names as an unresolved reference", async () => {
    const { runner, provider } = h.runner([turn([shellRun([{ slot: "criterion.argv.0" }], { slot: "criterion.program" }, { slot: "criterion.cwd" })]), turn()]);
    await admitted(runner, withCriterion);
    await runner.run("task-1");
    const calls = h
      .entries()
      .filter((entry) => entry.kind === "capability_call")
      .map((entry) => ({ entry, body: h.payload(entry) }));
    const verificationStart = h.entries().find((entry) => entry.kind === "note" && h.payload(entry)["type"] === "verification")?.seq ?? Infinity;
    const pinCalls = new Set([...notes(h.entries(), "protected_listing", h.payload), ...notes(h.entries(), "pin_hash", h.payload)].map((note) => note["call_seq"]));
    const modelCalls = calls.filter(({ entry }) => entry.seq < verificationStart && !pinCalls.has(entry.seq));
    expect(modelCalls).toHaveLength(1);
    const [model] = modelCalls;
    expect(model?.body["verdict"]).toMatchObject({ outcome: "reject", reason: "unresolved_argument" });
    const unresolved = (model?.body["unresolved"] as { argument: string; code: string }[]).map((item) => [item.argument, item.code]);
    expect(unresolved).toEqual(expect.arrayContaining([["program", "unknown_slot"], ["argv[0]", "unknown_slot"], ["cwd", "unknown_slot"]]));
    expect(provider.requests[1]?.context.at(-1)?.content).toMatchObject({ outcome: "rejected", reason: "unresolved_argument" });
    // The verifier's own call names the same slots and resolves them, as constants of the criterion's integrity.
    const verifier = calls.find(({ entry }) => entry.seq > verificationStart);
    expect(verifier?.entry.argument_provenance).toContainEqual({ argument: "program", class: "constant", integrity: "operator" });
    expect((verifier?.body["verdict"] as { outcome: string }).outcome).toBe("proceed");
  });

  // proves §2.6 (v0.6 B1): the operator may fix the same value for both actors, explicitly; it then resolves for both
  it("resolves a constant the operator fixed for both actors for each of them", async () => {
    const both = { ...withCriterion, constants: { ...withCriterion.constants, shared: { value: "done.txt", actors: ["executing", "verifier"] } } };
    const { runner, provider } = h.runner([turn([shellRun([{ slot: "shared" }])]), turn()]);
    await admitted(runner, both);
    expect((await runner.run("task-1")).state).toBe("verified");
    expect(h.entries().filter((entry) => entry.kind === "capability_call").map((entry) => (h.payload(entry)["verdict"] as { outcome: string }).outcome)).not.toContain("reject");
    expect(JSON.stringify(provider.requests[0]?.context)).toContain("shared");
    // A constant fixed for the verifier only is never offered to the executing model, nor resolvable by it.
    const verifierOnly = { ...withCriterion, constants: { ...withCriterion.constants, secret: { value: "done.txt", actors: ["verifier"] } } };
    h.cleanup();
    h = await harness();
    const second = h.runner([turn([shellRun([{ slot: "secret" }])]), turn()]);
    await admitted(second.runner, verifierOnly);
    await second.runner.run("task-1");
    expect(JSON.stringify(second.provider.requests[0]?.context)).not.toContain("secret");
    const pinned = new Set([...notes(h.entries(), "protected_listing", h.payload), ...notes(h.entries(), "pin_hash", h.payload)].map((note) => note["call_seq"]));
    const modelCall = h.entries().find((entry) => entry.kind === "capability_call" && !pinned.has(entry.seq));
    expect(h.payload(modelCall as TrajectoryEntry)["verdict"]).toMatchObject({ outcome: "reject", reason: "unresolved_argument" });
  });

  // proves §2.6 (v0.6 B1): admission refuses an empty or repeated actor list
  it("refuses a constant fixed for no actor, or for one actor twice", async () => {
    const { runner } = h.runner([]);
    for (const [index, actors] of [[], ["executing", "executing"], ["model"]].entries()) {
      expect((await runner.admit(request({ id: `task-${String(index)}`, constants: { x: { value: "a", actors } } }))).admitted, JSON.stringify(actors)).toBe(false);
    }
  });
});

describe("Slice 1.2: later turns (D-075, first review of PR #19)", () => {
  // proves D-075: when a call is rejected, the rejection the model reads on its next turn does not name an instruction
  // field's allowed values (the registry's message lists the program enum); the journal keeps the full detail, and the
  // rejection still says why
  it("hides the program enum from a rejection shown to the model", async () => {
    // A constant that is not an allowed program, with no argv (so nothing is promoted): the call is malformed and rejected.
    const { runner, provider } = h.runner([turn([shellRun([], { slot: "project" })]), turn()]);
    await admitted(runner, { constants: { cat: { value: CAT }, project: { value: "/work/project" } } });
    await runner.run("task-1");
    const later = provider.requests[1]?.context.at(-1);
    expect(later?.role).toBe("tool");
    expect(later?.content).toMatchObject({ outcome: "rejected", reason: "malformed_call" });
    // The messages carry no allowed program path (the tool interface goes to the adapter, which never renders enum
    // values for the model; groq.test.ts checks the wire body).
    expect(JSON.stringify(provider.requests[1]?.context)).not.toContain("/usr/bin/");
    const call = h.entries().filter((entry) => entry.kind === "capability_call").map(h.payload).find((body) => (body["verdict"] as { outcome: string }).outcome === "reject");
    expect(JSON.stringify(call?.["verdict"])).toContain("/usr/bin/cat");
  });
});

describe("Slice 1.2: an unreadable answer is journaled (D-077)", () => {
  // proves §3.4 / §3.4.3 / D-077: when the runner cannot read a provider's answer (a refusal, a cut-off turn), what the provider
  // returned is written to the turn entry, bounded, so the journal shows what was refused; the account shows it too
  it("journals the unread answer on the turn entry", async () => {
    const { runner } = h.runner([{ provider_error: "tool_use_failed", failed_generation: '{"name":"shell__run","arguments":"oops"}' }, turn()]);
    await admitted(runner);
    await runner.run("task-1");
    const first = h.entries().filter((entry) => entry.kind === "turn").map(h.payload)[0];
    expect(first).toMatchObject({ response: null, unread: expect.stringContaining('"provider_error":"tool_use_failed"') });
    expect(String(first?.["unread"])).toContain("oops");
    const second = h.entries().filter((entry) => entry.kind === "turn").map(h.payload)[1];
    expect(second?.["unread"]).toBeNull();
    expect(explainTask(h.journal.root, "task-1")).toMatch(/could not read the answer .*; the provider returned ".*tool_use_failed/);
  });

  // proves §6.1 / §3.4 / D-087: a provider's output_parse_failed refusal is a malformed turn like tool_use_failed: journaled
  // with its text, the model told and given the next turn, and that retry costs a turn from the budget
  it("gives the model a retry turn after output_parse_failed, each retry costing a turn", async () => {
    const refusal = { provider_error: "output_parse_failed", detail: "Parsing failed.", failed_generation: "" };
    const { runner, provider } = h.runner([refusal, turn()]);
    await admitted(runner);
    const outcome = await runner.run("task-1");
    expect(outcome.state).not.toBe("parked");
    expect(provider.requests).toHaveLength(2);
    const turns = h.entries().filter((entry) => entry.kind === "turn").map(h.payload);
    expect(turns[0]).toMatchObject({ response: null, unread: expect.stringContaining('"provider_error":"output_parse_failed"') });
    expect(JSON.stringify(provider.requests[1]?.context)).toContain("the runner could not read that turn");

    h.cleanup();
    h = await harness();
    const { runner: tight } = h.runner([refusal, refusal, refusal]);
    await admitted(tight, { budget: { tokens: 1_000_000, currency: 100, wall_clock_ms: 60 * 60 * 1000, turns: 2 } });
    expect(await tight.run("task-1")).toMatchObject({ state: "parked", reason: "budget_exceeded" });
    expect(h.entries().filter((entry) => entry.kind === "turn")).toHaveLength(2);
  });

  // proves §3.4 / D-077: the journaled text is bounded
  it("bounds the unread text", () => {
    const text = unreadText({ big: "x".repeat(MAX_UNREAD_CHARS * 2) });
    expect(text.length).toBeLessThan(MAX_UNREAD_CHARS + 64);
    expect(text).toMatch(/\(truncated, \d+ characters\)$/);
  });
});
