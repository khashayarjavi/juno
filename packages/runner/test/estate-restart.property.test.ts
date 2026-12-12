import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PARK_REASONS } from "../../contracts/src/index.js";
import { automaticallyLiftable } from "../../enforcement/src/index.js";
import type { Runner } from "../src/runner.js";
import { DAY_MS, type Harness, PROFILE, T0, grant, harness, request, turn, withMaxTasks } from "./helpers.js";

/**
 * D-449 item 2, §9.1, §6.2, §2.7.1 (D-448, D-413): an automatic restart (the estate's recovery) may lift the estate's
 * own pause and nothing else. Every pair of pause reasons, exhaustively: a task paused for the first reason, resumed by
 * the operator, then paused for the second. Recovery, in the same run and in a runner started again on the journal,
 * resumes it exactly when its current pause is the estate's; any other pause (rejection_limit among them, a pause only
 * the operator lifts) gets no resume entry, is not reported, and stays as it was.
 */

const ZERO_COST = { ...PROFILE, cost: { per_token_in: 0, per_token_out: 0, per_token_cached: 0 } };
/** An estate far from exhausted, so recovery's only question is which pauses it may lift. */
const ESTATE = { currency: 1e9, tokens: 1e9, utcOffsetMinutes: 0 };
const CLASS = { sensitivity: "internal" as const, integrity: "derived" as const };

let h: Harness;
beforeEach(async () => {
  h = await harness(undefined, { journalOnClock: true });
  h.grants.add(grant({ id: "grant-week", expires_at: new Date(Date.parse(T0) + 7 * DAY_MS).toISOString() }));
});
afterEach(() => {
  h.cleanup();
});

/** The runner's own journal writes for a pause: a park entry with its reason, as the shared layer writes one. */
function pause(id: string, reason: string): number {
  return h.layer.append(id, "park", CLASS, { reason, overridable: reason !== "integrity_floor", from: "running" }, { actor: "juno.runner" });
}

const resumes = (id: string): number => h.entries(id).filter((entry) => entry.kind === "resume").length;

describe("D-449: an automatic restart lifts the estate's pause only, for every pair of pause reasons", () => {
  it("names exactly one liftable reason: the estate's", () => {
    expect(PARK_REASONS.filter((reason) => automaticallyLiftable(reason))).toEqual(["estate_budget_exceeded"]);
    expect(automaticallyLiftable("rejection_limit")).toBe(false);
  });

  for (const mode of ["same run", "after a restart"] as const) {
    for (const current of PARK_REASONS) {
      // proves D-449 item 2: for the current pause `current`, after any earlier pause the operator lifted, recovery lifts
      // it iff it is the estate's (§9.1); otherwise nothing is written and it stays paused for that reason
      it(`${mode}: lifts a current ${current} pause only if it is the estate's, whatever paused the task before`, async () => {
        let runner: Runner = h.runner(Array.from({ length: PARK_REASONS.length * 2 }, () => turn([])), { profile: ZERO_COST, estate: ESTATE, parameters: withMaxTasks(100) }).runner;
        const ids = PARK_REASONS.map((_, index) => `task-${String(index)}`);
        for (const [index, earlier] of PARK_REASONS.entries()) {
          const id = ids[index] as string;
          const admitted = await runner.admit(request({ id, grants: ["grant-week"], ttl: 3 * DAY_MS, budget: { tokens: 1000, currency: 1, wall_clock_ms: 60 * 60 * 1000, turns: 50 } }));
          if (!admitted.admitted) throw new Error(`${id}: ${JSON.stringify(admitted.failures)}`);
          pause(id, earlier);
          // The operator lifted the earlier pause; the task then paused for the current reason.
          h.layer.append(id, "resume", CLASS, { by: "operator" }, { actor: "juno.runner" });
          pause(id, current);
        }
        if (mode === "after a restart") {
          runner.close();
          runner = h.runner(Array.from({ length: PARK_REASONS.length * 2 }, () => turn([])), { profile: ZERO_COST, estate: ESTATE, parameters: withMaxTasks(100) }).runner;
        }
        const before = ids.map(resumes);
        const recovery = await runner.recoverEstate();
        await Promise.all(recovery.runs);
        if (automaticallyLiftable(current)) {
          expect(recovery.resumed.toSorted()).toEqual(ids.toSorted());
          ids.forEach((id, index) => expect(resumes(id), id).toBe((before[index] ?? 0) + 1));
        } else {
          expect(recovery.resumed).toEqual([]);
          ids.forEach((id, index) => {
            expect(resumes(id), id).toBe(before[index]);
            expect(runner.task(id)?.state, id).toBe("parked");
            expect(h.entries(id).filter((entry) => entry.kind === "park").map(h.payload).at(-1)?.["reason"], id).toBe(current);
          });
        }
      });
    }
  }
});
