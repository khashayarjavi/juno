import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DecisionQueue, type Presentation } from "../../enforcement/src/index.js";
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

function admit(runner: Runner, id: string, tokensBudget: number, overrides: Record<string, unknown> = {}): void {
  const result = runner.admit(request({ id, budget: budget(tokensBudget), ttl: 3 * DAY_MS, grants: ["grant-week"], ...overrides }));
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
    admit(runner, "task-a", 900);
    admit(runner, "task-b", 900);
    expect((await runner.run("task-a")).state).toBe("complete_unverified");
    expect(await runner.run("task-b")).toMatchObject({ state: "parked", reason: "estate_budget_exceeded" });
    expect(parks("task-b")).toEqual([expect.objectContaining({ reason: "estate_budget_exceeded", overridable: true, axes: ["tokens"], estate_spent: { currency: 0, tokens: 1200 }, not_acted_on: [expect.any(String)] })]);
    expect(runner.estateStatus()).toMatchObject({ spent: { currency: 0, tokens: 1200 }, exhausted: ["tokens"] });
    expect(h.entries("task-b").filter((entry) => entry.kind === "capability_result")).toEqual([]);
  });

  // proves §5.4 check 6 ("within remaining estate budget", D-290): a task whose budget exceeds what the estate has left
  // today is refused at admission; one that fits is admitted
  it("refuses at admission a task whose budget exceeds the estate's remainder", async () => {
    const { runner } = h.runner([turn([call()], tokens(600)), turn([])], { profile: ZERO_COST, estate: ESTATE });
    admit(runner, "task-a", 900);
    await runner.run("task-a");
    expect(runner.admit(request({ id: "task-b", budget: budget(500), ttl: 3 * DAY_MS }))).toMatchObject({ admitted: false, failures: [expect.objectContaining({ check: "6", message: expect.stringContaining("token budget 500 exceeds what the estate has left today, 400") })] });
    expect(runner.admit(request({ id: "task-c", budget: budget(400), ttl: 3 * DAY_MS })).admitted).toBe(true);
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
    admit(runner, "task-c", 900);
    admit(runner, "task-d", 900);
    admit(runner, "task-g", 900, { attendance: "gated", requires_live_steer: false });
    admit(runner, "task-e", 1000);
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
  // proves §9.1 steps 1 to 5: the next day, the tasks the estate parked resume one at a time in §12's order (here, age),
  // the estate re-evaluated before each, halting once half the day's budget is committed (spent, plus what each resumed
  // task may still spend); the rest stay parked as estate_deferred: in the status view, never in the queue, sending
  // nothing, and journalled in the runner's own record
  it("resumes one at a time in order, halts at half the budget committed, and defers the rest out of the queue", async () => {
    const sent: Presentation[] = [];
    const queue = new DecisionQueue(h.layer, { notifier: { send: (presentation) => void sent.push(presentation) }, sideEffect: () => "read", utcOffsetMinutes: 0 });
    const { runner } = h.runner([turn([call()], tokens(600)), turn([]), turn([call()], tokens(600)), turn([]), turn([]), turn([]), turn([])], { profile: ZERO_COST, estate: ESTATE, maxTasks: 8 });
    admit(runner, "task-x", 700);
    admit(runner, "task-y", 700);
    for (const id of ["task-1", "task-2", "task-3"]) admit(runner, id, 300);
    expect((await runner.run("task-x")).state).toBe("complete_unverified");
    expect(await runner.run("task-y")).toMatchObject({ reason: "estate_budget_exceeded" });
    for (const id of ["task-1", "task-2", "task-3"]) {
      h.now.value = new Date(h.now.value.getTime() + 1000);
      expect(await runner.run(id), id).toMatchObject({ reason: "estate_budget_exceeded" });
    }
    expect(runner.estateStatus()?.tasks).toEqual(["task-y", "task-1", "task-2", "task-3"].map((id) => ({ id, status: "estate_parked" })));
    // While the estate is exhausted, recovery resumes nothing.
    expect(runner.recoverEstate()).toMatchObject({ resumed: [], deferred: ["task-y", "task-1", "task-2", "task-3"] });
    // The next day: task-y (100 tokens left in its budget), then task-1 (300 more: 400 committed, under half of 1000),
    // then task-2 (700 committed); task-3 finds half the day's budget committed and is deferred.
    h.now.value = new Date(h.now.value.getTime() + DAY_MS);
    const recovery = runner.recoverEstate();
    expect(recovery).toMatchObject({ resumed: ["task-y", "task-1", "task-2"], deferred: ["task-3"] });
    await Promise.all(recovery.runs);
    expect(runner.estateStatus()?.tasks).toEqual([{ id: "task-3", status: "estate_deferred" }]);
    expect(h.entries(RUNNER_RECORD).map(h.payload).filter((note) => note["type"] === "estate_deferred").at(-1)).toMatchObject({ tasks: ["task-3"], fraction: 0.5 });
    // Never in the queue, and nothing sent: each estate park was seen and skipped.
    await queue.step(() => h.now.value.getTime());
    queue.tick(h.now.value.getTime());
    expect(queue.items()).toEqual([]);
    expect(sent).toEqual([]);
  });
});
