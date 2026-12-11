import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync } from "node:fs";
import { DecisionQueue, type Presentation, Surfaces } from "../../enforcement/src/index.js";
import { entriesFile } from "../../journal/src/layout.js";
import type { ProviderRequest } from "../src/provider.js";
import type { Runner, RunOutcome } from "../src/runner.js";
import { RUNNER_RECORD } from "../src/runner.js";
import { DAY_MS, type Harness, PROFILE, T0, grant, harness, request, shellRun, turn } from "./helpers.js";

/**
 * Slice 2 Increment 7: estate budgets (§9, §9.1, §5.4 check 6, §6.2 `estate_budget_exceeded`; D-290, D-305, D-448). The
 * estate's daily budget has two axes, currency and tokens; exhaustion parks every running autonomous task, never a gated
 * one; recovery is serial and metered, and the tasks it leaves are `estate_deferred`: in a status view, never the queue.
 */

let h: Harness;
beforeEach(async () => {
  // The journal stamps its entries on the harness's clock, as a service's journal does on the one system clock: the
  // estate's ledger reads its day from those stamps.
  h = await harness(undefined, { journalOnClock: true });
  // A grant that outlives the days these tests pass, so a resume the next day keeps it (§6.3 re-evaluates grants).
  h.grants.add(grant({ id: "grant-week", expires_at: new Date(Date.parse(T0) + 7 * DAY_MS).toISOString() }));
});
afterEach(() => {
  h.cleanup();
});

/** A provider that charges nothing: token runaway is possible at no cost (§9). */
const ZERO_COST = { ...PROFILE, cost: { per_token_in: 0, per_token_out: 0, per_token_cached: 0 } };
const ESTATE = { currency: 100, tokens: 1000, utcOffsetMinutes: 0 };
const tokens = (n: number) => ({ tokens_in: n, tokens_out: 0, tokens_cached: 0 });
const budget = (tokensBudget: number) => ({ tokens: tokensBudget, currency: 10, wall_clock_ms: 60 * 60 * 1000, turns: 50 });
const call = () => shellRun([{ slot: "project" }]);

async function admit(runner: Runner, id: string, tokensBudget: number, overrides: Record<string, unknown> = {}): Promise<void> {
  const result = await runner.admit(request({ id, budget: budget(tokensBudget), ttl: 3 * DAY_MS, grants: ["grant-week"], ...overrides }));
  if (!result.admitted) throw new Error(`${id} was not admitted: ${JSON.stringify(result.failures)}`);
}

const parks = (id: string) => h.entries(id).filter((entry) => entry.kind === "park").map(h.payload);

/** A provider turn held until the test answers it. */
function holder(): { readonly step: () => Promise<unknown>; readonly answer: (value: unknown) => void; readonly asked: () => boolean } {
  let resolve: ((value: unknown) => void) | null = null;
  let asked = false;
  return {
    step: () =>
      new Promise((done) => {
        asked = true;
        resolve = done;
      }),
    answer: (value) => resolve?.(value),
    asked: () => asked,
  };
}

describe("§9: the estate's two axes, currency and tokens", () => {
  // proves §9 ("a currency-only ceiling is escaped by token runaway on a cheap provider"): on a provider that charges
  // nothing, tokens alone exhaust the estate while its currency stays untouched, and the next autonomous task parks
  // estate_budget_exceeded before its call, naming the token axis
  it("is exhausted by token runaway on a zero-cost provider, currency untouched", async () => {
    const { runner } = h.runner([turn([call()], tokens(600)), turn([]), turn([call()], tokens(600))], { profile: ZERO_COST, estate: ESTATE });
    await admit(runner, "task-a", 900);
    await admit(runner, "task-b", 900);
    expect((await runner.run("task-a")).state).toBe("complete_unverified");
    expect(await runner.run("task-b")).toMatchObject({ state: "parked", reason: "estate_budget_exceeded" });
    expect(parks("task-b")).toEqual([expect.objectContaining({ reason: "estate_budget_exceeded", overridable: true, axes: ["tokens"], estate_spent: { currency: 0, tokens: 1200 }, not_acted_on: [expect.any(String)] })]);
    expect(runner.estateStatus()).toMatchObject({ spent: { currency: 0, tokens: 1200 }, exhausted: ["tokens"] });
    expect(h.entries("task-b").filter((entry) => entry.kind === "capability_result")).toEqual([]);
    // Review round 1 F1 (D-448): while the estate stays exhausted, resuming would park it again before its next turn, so
    // its screen offers no Override, saying why, and an Override is refused.
    const seq = h.entries("task-b").filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
    const shown = runner.presentPark("task-b", seq);
    expect(shown.override).toMatchObject({ offered: false, why: expect.stringContaining("the estate's daily budget is exhausted (tokens)") });
    const surfaces = new Surfaces(h.layer);
    const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
    await expect(runner.override(surfaces, consoleId, { record: "task-b", park_seq: seq, risk_hash: "sha256:none-shown", justification: "go on" })).rejects.toThrow(/refused/);
    expect(runner.task("task-b")?.state).toBe("parked");
  });

  // proves D-448 (review round 1 F3, fail-closed): a record the ledger cannot read spent what cannot be known, so the
  // estate reads as exhausted on both axes: admission refuses, and an autonomous task parks, naming the record
  it("reads the estate as exhausted when a record cannot be read", async () => {
    const { runner } = h.runner([turn([call()], tokens(10)), turn([])], { profile: ZERO_COST, estate: ESTATE });
    await admit(runner, "task-a", 900);
    await admit(runner, "task-b", 900);
    expect((await runner.run("task-a")).state).toBe("complete_unverified");
    appendFileSync(entriesFile(h.journal.root, "task-a"), '{"forged":true}\n');
    expect(runner.estateStatus()).toMatchObject({ exhausted: ["currency", "tokens"] });
    expect(await runner.admit(request({ id: "task-c", budget: budget(1), ttl: 3 * DAY_MS, grants: ["grant-week"] }))).toMatchObject({ admitted: false, failures: expect.arrayContaining([expect.objectContaining({ check: "6" })]) });
    expect(await runner.run("task-b")).toMatchObject({ state: "parked", reason: "estate_budget_exceeded" });
    expect(parks("task-b")).toEqual([expect.objectContaining({ axes: ["currency", "tokens"], unreadable: ["task-a"] })]);
  });

  // proves §5.4 check 6 ("within remaining estate budget", D-290): a task whose budget exceeds what the estate has left
  // today is refused at admission; one that fits is admitted
  it("refuses at admission a task whose budget exceeds the estate's remainder", async () => {
    const { runner } = h.runner([turn([call()], tokens(600)), turn([])], { profile: ZERO_COST, estate: ESTATE });
    await admit(runner, "task-a", 900);
    await runner.run("task-a");
    expect(await runner.admit(request({ id: "task-b", budget: budget(500), ttl: 3 * DAY_MS }))).toMatchObject({ admitted: false, failures: [expect.objectContaining({ check: "6", message: expect.stringContaining("token budget 500 exceeds what the estate has left today, 400") })] });
    expect((await runner.admit(request({ id: "task-c", budget: budget(400), ttl: 3 * DAY_MS }))).admitted).toBe(true);
  });
});

describe("§9, D-305: exhaustion parks every running autonomous task; a gated task is not parked", () => {
  // proves §9 ("Park all running autonomous tasks"; "Gated tasks are not parked by estate exhaustion but must surface the
  // condition at their next approval"): three tasks run at once; a fourth spends the estate; each running autonomous
  // task parks estate_budget_exceeded at its next step, while the gated task goes on, and the approval it is next shown
  // (its own park) names the estate's condition
  it("parks every running autonomous task, and names the condition at a gated task's next approval", async () => {
    const [c, d, g] = [holder(), holder(), holder()];
    const outside = shellRun(["/etc/hostname"], { slot: "cat" }, "/etc");
    const { runner } = h.runner([c.step, d.step, g.step, turn([call()], tokens(1000))], { profile: ZERO_COST, estate: ESTATE });
    await admit(runner, "task-c", 900);
    await admit(runner, "task-d", 900);
    await admit(runner, "task-g", 900, { attendance: "gated", requires_live_steer: false });
    await admit(runner, "task-e", 1000);
    const runs: Record<string, Promise<RunOutcome>> = {};
    for (const [id, held] of [["task-c", c], ["task-d", d], ["task-g", g]] as const) {
      runs[id] = runner.run(id);
      await vi.waitFor(() => expect(held.asked()).toBe(true));
    }
    expect(await runner.run("task-e")).toMatchObject({ state: "parked", reason: "estate_budget_exceeded" });
    c.answer(turn([call()]));
    d.answer(turn([call()]));
    g.answer(turn([outside]));
    expect(await runs["task-c"]).toMatchObject({ state: "parked", reason: "estate_budget_exceeded" });
    expect(await runs["task-d"]).toMatchObject({ state: "parked", reason: "estate_budget_exceeded" });
    // The gated task was not parked by the estate: it made its call, which parked on its own check.
    const gated = await runs["task-g"];
    expect(gated?.reason).not.toBe("estate_budget_exceeded");
    expect(parks("task-g").map((park) => park["reason"])).not.toContain("estate_budget_exceeded");
    const parkSeq = h.entries("task-g").filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
    expect(runner.presentPark("task-g", parkSeq).estate).toEqual({ exhausted: ["tokens"], spent: { currency: 0, tokens: 1000 }, budget: { currency: 100, tokens: 1000 } });
    // An autonomous task's presentation carries no such line: it was parked for it.
    const autonomousSeq = h.entries("task-c").filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
    expect(runner.presentPark("task-c", autonomousSeq).estate).toBeUndefined();
  });
});

describe("§9.1: recovery is serial and metered", () => {
  // proves §9.1 steps 1 to 5: the next day, the tasks the estate parked resume one at a time in §12's order (here, age):
  // each waits until the one before has taken its first model turn (none start together, review round 1 F2), the
  // estate re-read before each; resumption halts once half the day's budget is committed (spent today, plus what every
  // task not ended may still spend); the rest stay parked as estate_deferred: in the status view, never in the queue,
  // sending nothing, journalled in the runner's own record
  it("resumes one at a time in order, halts at half the budget committed, and defers the rest out of the queue", async () => {
    const sent: Presentation[] = [];
    const queue = new DecisionQueue(h.layer, { notifier: { send: (presentation) => void sent.push(presentation) }, sideEffect: () => "read", utcOffsetMinutes: 0 });
    const [y, one, two, oneNext, twoNext] = [holder(), holder(), holder(), holder(), holder()];
    // Each task's turns, in order; the provider answers each request by the task it is for.
    const script: Record<string, (() => unknown)[]> = {
      "task-x": [() => turn([call()], tokens(600)), () => turn([])],
      "task-y": [() => turn([call()], tokens(600)), y.step, () => turn([])],
      "task-1": [one.step, oneNext.step],
      "task-2": [two.step, twoNext.step],
      "task-3": [() => turn([])],
    };
    const asked: Record<string, number> = {};
    const dispatch = (sent_: ProviderRequest): unknown => {
      const id = Object.keys(script).find((task) => JSON.stringify(sent_.context).includes(`the work of ${task}`)) ?? "";
      const n = (asked[id] = (asked[id] ?? 0) + 1);
      const step = script[id]?.[n - 1];
      if (step === undefined) throw new Error(`no turn ${String(n)} for ${id}`);
      return step();
    };
    const { runner } = h.runner(Array.from({ length: 20 }, () => dispatch), { profile: ZERO_COST, estate: ESTATE, maxTasks: 8 });
    const of = (id: string) => ({ objective: `the work of ${id}` });
    await admit(runner, "task-x", 700, of("task-x"));
    await admit(runner, "task-y", 700, of("task-y"));
    for (const id of ["task-1", "task-2", "task-3"]) await admit(runner, id, 300, of(id));
    expect((await runner.run("task-x")).state).toBe("complete_unverified");
    expect(await runner.run("task-y")).toMatchObject({ reason: "estate_budget_exceeded" });
    for (const id of ["task-1", "task-2", "task-3"]) {
      h.now.value = new Date(h.now.value.getTime() + 1000);
      expect(await runner.run(id), id).toMatchObject({ reason: "estate_budget_exceeded" });
    }
    expect(runner.estateStatus()?.tasks).toEqual(["task-y", "task-1", "task-2", "task-3"].map((id) => ({ id, status: "estate_parked" })));
    // While the estate is exhausted, recovery resumes nothing.
    expect(await runner.recoverEstate()).toMatchObject({ resumed: [], deferred: ["task-y", "task-1", "task-2", "task-3"] });
    const resumes = (id: string): number => h.entries(id).filter((entry) => entry.kind === "resume").length;
    // The next day.
    h.now.value = new Date(h.now.value.getTime() + DAY_MS);
    const recovering = runner.recoverEstate();
    // Review round 2 F4: a second call while recovery runs gets that recovery, and starts nothing of its own.
    const again = runner.recoverEstate();
    expect(again).toBe(recovering);
    // task-y first; task-1 is not resumed until task-y's first turn is answered.
    await vi.waitFor(() => expect(y.asked()).toBe(true));
    expect(resumes("task-1")).toBe(0);
    y.answer(turn([call()], tokens(100)));
    await vi.waitFor(() => expect(one.asked()).toBe(true));
    expect(resumes("task-2")).toBe(0);
    one.answer(turn([call()], tokens(100)));
    // Committed now: 200 spent today, plus 200 task-1 may still spend: 400, under half of 1000: task-2 resumes.
    await vi.waitFor(() => expect(two.asked()).toBe(true));
    two.answer(turn([call()], tokens(100)));
    // Committed: 300 spent, plus 200 each that task-1 and task-2 may still spend: 700: task-3 is deferred.
    const recovery = await recovering;
    expect(recovery).toMatchObject({ resumed: ["task-y", "task-1", "task-2"], deferred: ["task-3"], refused: [] });
    expect(await again).toBe(recovery);
    expect(resumes("task-3")).toBe(0);
    expect(runner.estateStatus()?.tasks).toEqual([{ id: "task-3", status: "estate_deferred" }]);
    expect(h.entries(RUNNER_RECORD).map(h.payload).filter((note) => note["type"] === "estate_deferred").at(-1)).toMatchObject({ tasks: ["task-3"], fraction: 0.5 });
    // Never in the queue, and nothing sent: each estate park was seen and skipped.
    await queue.step(() => h.now.value.getTime());
    queue.tick(h.now.value.getTime());
    expect(queue.items().filter((item) => item.reason === "estate_budget_exceeded" || item.record === "task-3")).toEqual([]);
    expect(sent.filter((presentation) => JSON.stringify(presentation).includes("task-3") || JSON.stringify(presentation).includes("estate"))).toEqual([]);
    await vi.waitFor(() => expect(oneNext.asked() && twoNext.asked()).toBe(true));
    oneNext.answer(turn([]));
    twoNext.answer(turn([]));
    await Promise.all(recovery.runs);
  });

  // proves D-448 (review round 3 F5): recovery resumes only a task still parked by the estate, on the park it listed.
  // While recovery waits on one task's first turn, the operator resumes another listed task, which parks rejection_limit
  // (a park only the operator decides): recovery writes no resume for it, does not report it, and it stays parked
  it("never resumes a task that parked for another reason while recovery ran", async () => {
    const [a] = [holder()];
    const script: Record<string, (() => unknown)[]> = {
      "task-x": [() => turn([call()], tokens(1000))],
      "task-a": [a.step, () => turn([])],
      "task-b": [() => ({ unreadable: 1 }), () => ({ unreadable: 2 }), () => ({ unreadable: 3 }), () => ({ unreadable: 4 })],
    };
    const asked: Record<string, number> = {};
    const dispatch = (sent_: ProviderRequest): unknown => {
      const id = Object.keys(script).find((task) => JSON.stringify(sent_.context).includes(`the work of ${task}`)) ?? "";
      const n = (asked[id] = (asked[id] ?? 0) + 1);
      const step = script[id]?.[n - 1];
      if (step === undefined) throw new Error(`no turn ${String(n)} for ${id}`);
      return step();
    };
    const { runner } = h.runner(Array.from({ length: 20 }, () => dispatch), { profile: ZERO_COST, estate: { ...ESTATE, tokens: 10_000 } });
    await admit(runner, "task-x", 1000, { objective: "the work of task-x", budget: { ...budget(1000), turns: 1 } });
    await admit(runner, "task-a", 300, { objective: "the work of task-a" });
    await admit(runner, "task-b", 300, { objective: "the work of task-b" });
    // task-x spends a tenth of the estate, then the estate is set as spent by moving its ceiling: a runner with a ceiling
    // of 1000 tokens reads the same journal.
    await runner.run("task-x");
    runner.close();
    const { runner: tight } = h.runner(Array.from({ length: 20 }, () => dispatch), { profile: ZERO_COST, estate: ESTATE });
    expect(await tight.run("task-a")).toMatchObject({ reason: "estate_budget_exceeded" });
    h.now.value = new Date(h.now.value.getTime() + 1000);
    expect(await tight.run("task-b")).toMatchObject({ reason: "estate_budget_exceeded" });
    h.now.value = new Date(h.now.value.getTime() + DAY_MS);
    const recovering = tight.recoverEstate();
    await vi.waitFor(() => expect(a.asked()).toBe(true));
    // The operator resumes task-b by hand; its model's turns cannot be read, and it parks rejection_limit.
    expect(await tight.resume("task-b")).toMatchObject({ state: "parked", reason: "rejection_limit" });
    const resumesOfB = h.entries("task-b").filter((entry) => entry.kind === "resume").length;
    a.answer(turn([]));
    const recovery = await recovering;
    expect(recovery.resumed).toEqual(["task-a"]);
    expect(recovery.resumed).not.toContain("task-b");
    expect(h.entries("task-b").filter((entry) => entry.kind === "resume")).toHaveLength(resumesOfB);
    expect(tight.task("task-b")?.state).toBe("parked");
    expect(parks("task-b").at(-1)).toMatchObject({ reason: "rejection_limit" });
    await Promise.all(recovery.runs);
  });

  // proves D-448 (review round 3 F6): a resume began only when its entry was written: a listed task that fails instead
  // (its time to live ran out while it waited) is reported refused, not resumed
  it("reports a task failed instead of resumed as refused", async () => {
    const { runner } = h.runner([turn([call()], tokens(1000)), turn([])], { profile: ZERO_COST, estate: ESTATE });
    await admit(runner, "task-x", 1000, { budget: { ...budget(1000), turns: 1 } });
    await admit(runner, "task-b", 300, { ttl: DAY_MS / 2 });
    await runner.run("task-x");
    expect(await runner.run("task-b")).toMatchObject({ reason: "estate_budget_exceeded" });
    h.now.value = new Date(h.now.value.getTime() + DAY_MS);
    const recovery = await runner.recoverEstate();
    expect(recovery).toMatchObject({ resumed: [], refused: ["task-b"] });
    expect(h.entries("task-b").filter((entry) => entry.kind === "resume")).toEqual([]);
    expect(runner.task("task-b")).toMatchObject({ state: "failed" });
  });
});
