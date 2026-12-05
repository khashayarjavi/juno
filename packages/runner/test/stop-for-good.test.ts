import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type SessionLayer, Surfaces, refusalOf, stoppedForGoodWhy } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/layer.js";
import { MemoryAnchorSink } from "../../enforcement/test/anchoring.js";
import { type Anchor, AnchorReadBackError } from "../../journal/src/index.js";
import { type Adapter, type CapabilityCall } from "../../registry/src/index.js";
import { ScriptedProvider } from "../src/provider.js";
import { Runner } from "../src/runner.js";
import { type Harness, OPERATOR_CRITERION, PROFILE, PROJECT_SOURCE, harness, hostResolver, request, shellRun, standInAdapter, turn, writeWork } from "./helpers.js";

/**
 * Increment "2-stop-fix" (operator ruling D-372, from D-371): D-203's stop for good, enforced through one check. A task
 * whose session is stopped for good (its journal head could not be copied off the machine, §3.4.1) is never resumed,
 * never offered or accepted an Override, and never takes a model turn or a call, the verifier's included; its screen
 * says it cannot be overridden, and why.
 */

/** A destination whose read-back can be made to fail (D-213): then every session the layer holds stops for good. */
class ReadBackSink extends MemoryAnchorSink {
  failing = false;
  override append(anchor: Anchor): Promise<void> {
    if (this.failing) return Promise.reject(new AnchorReadBackError("the anchor could not be read back from the pinned repository"));
    return super.append(anchor);
  }
}

/** When set, the adapter stops the task for good as the boundary plans its call: after the call is judged, before it runs. */
let stopWhilePlanning: (() => void) | null = null;
/** When set, the stop is made while the call's effect runs: scheduled as it is planned, it lands during the effect. */
let stopDuringEffect: (() => void) | null = null;
const stoppingAdapter: Adapter = {
  ...standInAdapter,
  plan: (call: CapabilityCall) => {
    const stop = stopWhilePlanning;
    stopWhilePlanning = null;
    stop?.();
    const later = stopDuringEffect;
    stopDuringEffect = null;
    if (later !== null) setImmediate(later);
    return standInAdapter.plan(call);
  },
};

let h: Harness;
let sink: ReadBackSink;
let surfaces: Surfaces;
let consoleId: string;

beforeEach(async () => {
  sink = new ReadBackSink();
  stopWhilePlanning = null;
  stopDuringEffect = null;
  h = await harness(stoppingAdapter, { anchoring: { sink } });
  writeWork({ "/work/elsewhere/x.txt": "x\n" });
  surfaces = new Surfaces(h.layer);
  consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
});
afterEach(() => {
  h.cleanup();
});

const CONSTANTS = { cat: { value: "/usr/bin/cat" }, project: { value: "/work/project" }, notes: { value: "/work/project/notes.txt" }, outside: { value: "/work/elsewhere/x.txt" } };
const admit = (runner: Runner, id = "task-1", overrides: Record<string, unknown> = {}): void => {
  const result = runner.admit(request({ id, constants: CONSTANTS, ...overrides }));
  if (!result.admitted) throw new Error(`not admitted: ${JSON.stringify(result.failures)}`);
};
const parkSeq = (id = "task-1"): number => h.entries(id).filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
/** Stops the task's session for good the way the layer does (D-203): the layer's own stop, journalled as it happens. */
const stopForGood = (id = "task-1"): void => {
  const session = h.layer.session(id);
  if (session === undefined) throw new Error(`the layer holds no session ${id}`);
  session.stop("anchor_unavailable");
};
const callsAfter = (seq: number, id = "task-1"): number => h.entries(id).filter((entry) => entry.seq > seq && entry.kind === "capability_call").length;
const stoppedSeq = (id = "task-1"): number => h.entries(id).find((entry) => entry.kind === "note" && h.payload(entry)["type"] === "stopped")?.seq ?? -1;

describe("D-372: a task stopped for good is never resumed and never overridden", () => {
  // proves D-203, D-372 (§3.4.1, §8.3): a parked task stopped for good is shown as not overridable, with why; an Override
  // sent anyway is refused and journalled, and nothing is overridden; a resume fails it with the stop's reason, writing
  // no resume entry and asking the model for nothing
  it("shows no Override, refuses one, and fails the task on resume, with no model turn", async () => {
    const { runner, provider } = h.runner([turn([shellRun([{ slot: "outside" }])]), turn([])]);
    admit(runner);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    // Before the stop, an Override is offered: the stop alone is what changes the screen.
    expect(runner.presentPark("task-1", parkSeq()).override.offered).toBe(true);
    stopForGood();
    const shown = runner.presentPark("task-1", parkSeq());
    expect(shown.override).toMatchObject({ offered: false, why: stoppedForGoodWhy("anchor_unavailable") });
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: "sha256:none", justification: "go on" })).rejects.toThrow(/stopped for good/);
    expect(h.entries().filter((entry) => entry.kind === "override")).toEqual([]);
    // The refusal is the screen's own reason and remedy (D-341).
    if (shown.override.offered) throw new Error("an Override was offered for a task stopped for good");
    expect(h.entries().map(h.payload)).toContainEqual(expect.objectContaining({ type: "override_refused", why: refusalOf(shown.override) }));
    const asked = provider.requests.length;
    expect(await runner.resume("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(provider.requests.length).toBe(asked);
    expect(h.entries().filter((entry) => entry.kind === "resume")).toEqual([]);
    expect(callsAfter(stoppedSeq())).toBe(0);
  });

  // proves D-203, D-372: a stop for good the layer makes because another task's anchor could not be read back (D-213)
  // reaches a parked task it holds; that task is then never resumed or overridden
  it("stops a parked task when another task's anchor cannot be read back, and never resumes it", async () => {
    const { runner, provider } = h.runner([turn([shellRun([{ slot: "outside" }])]), turn([]), turn([])]);
    admit(runner, "task-a");
    expect((await runner.run("task-a")).reason).toBe("scope_violation");
    admit(runner, "task-b");
    sink.failing = true;
    expect(await runner.run("task-b")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    sink.failing = false;
    expect(stoppedSeq("task-a")).toBeGreaterThan(-1);
    expect(runner.presentPark("task-a", parkSeq("task-a")).override).toMatchObject({ offered: false, why: stoppedForGoodWhy("anchor_unavailable") });
    const asked = provider.requests.length;
    expect(await runner.resume("task-a")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(provider.requests.length).toBe(asked);
  });

  // proves D-203, D-372 (§3.4.5): after a real restart (the runner and the session layer dropped, the layer opened again
  // from the journal on disk), the stop is found in the journal, and the task is still never resumed or overridden
  it("keeps the stop for good after a restart from the journal", async () => {
    const first = h.runner([turn([shellRun([{ slot: "outside" }])])]);
    admit(first.runner);
    await first.runner.run("task-1");
    stopForGood();
    first.runner.close();
    await h.layer.close();
    const layer: SessionLayer = await openTestLayer("runner", { journal: join(h.dir, "journal"), workspaces: [join(h.dir, "work")], state: [{ what: "the checkpoint store", path: join(h.dir, "checkpoints"), kind: "dir" }], anchoring: h.anchoring, clock: () => h.now.value });
    const provider = new ScriptedProvider(PROFILE, [turn([])]);
    const runner = new Runner({ layer, registry: h.registry, grants: h.grants, providers: [provider], sources: [PROJECT_SOURCE], clock: () => h.now.value, resolver: hostResolver(join(h.dir, "work")) });
    try {
      expect(await runner.resume("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
      expect(provider.requests).toEqual([]);
    } finally {
      runner.close();
      await layer.close();
    }
  });

  // proves D-203, D-372 (restrictive): a task stopped for good is closed by nothing, the operator's acceptance included
  it("refuses to accept a task stopped for good", async () => {
    const { runner } = h.runner([turn([])]);
    admit(runner);
    expect((await runner.run("task-1")).state).toBe("complete_unverified");
    stopForGood();
    await expect(runner.accept("task-1", "alireza")).rejects.toThrow(/stopped for good/);
    expect(h.entries().map(h.payload).filter((payload) => payload["type"] === "closure")).toEqual([]);
    expect(runner.task("task-1")?.state).toBe("complete_unverified");
  });
});

describe("D-372: a task stopped for good takes no model turn and makes no call", () => {
  // proves D-203, D-372: a task stopped before it starts never starts: no model turn
  it("never starts a task stopped for good", async () => {
    const { runner, provider } = h.runner([turn([])]);
    admit(runner);
    stopForGood();
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(provider.requests).toEqual([]);
  });

  // proves D-203, D-372: a stop that arrives while the model's turn is taken stops the task before the call it
  // proposes: the call is never judged or made, and no further turn is taken
  it("makes no call a turn proposed once the stop arrives, and takes no further turn", async () => {
    const holder: { stop?: () => void } = {};
    const { runner, provider } = h.runner([
      () => {
        holder.stop?.();
        return turn([shellRun([{ slot: "notes" }])]);
      },
      turn([]),
    ]);
    admit(runner);
    holder.stop = () => stopForGood();
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(provider.requests).toHaveLength(1);
    expect(callsAfter(stoppedSeq())).toBe(0);
    expect(h.entries().filter((entry) => entry.kind === "capability_result")).toEqual([]);
  });

  // proves D-203, D-372 (§3.1): a stop that arrives while a call's effect runs lets that call finish (a call in flight is
  // never interrupted) and stops the task before its next model turn; and no turn that was never taken is counted
  it("takes no model turn after a stop that arrives during a call's effect, and counts none it did not take", async () => {
    const { runner, provider } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([])]);
    admit(runner);
    stopDuringEffect = () => stopForGood();
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(provider.requests).toHaveLength(1);
    expect(h.entries().filter((entry) => entry.kind === "capability_result")).toHaveLength(1);
    const end = h.entries().map(h.payload).filter((payload) => payload["type"] === "state").at(-1);
    expect(end).toMatchObject({ to: "failed", reason: "anchor_unavailable" });
    expect((end?.["spent"] as { turns: number }).turns).toBe(h.entries().filter((entry) => entry.kind === "turn").length);
  });

  // proves D-203, D-372: a stop is checked before any park a turn could make: a task stopped for good fails, rather than
  // parking on a budget its stop makes moot
  it("fails a task stopped for good rather than parking it on its budget", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([])]);
    admit(runner, "task-1", { budget: { tokens: 1_000_000, currency: 100, wall_clock_ms: 3_600_000, turns: 1 } });
    stopDuringEffect = () => stopForGood();
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(h.entries().filter((entry) => entry.kind === "park")).toEqual([]);
  });

  // proves D-203, D-372: a stop that arrives as the model claims done stops the verifier too: none of its calls is
  // judged or made, and the task is never verified
  it("makes none of the verifier's calls once the stop arrives", async () => {
    const holder: { stop?: () => void } = {};
    const { runner } = h.runner([
      () => {
        holder.stop?.();
        return turn([]);
      },
    ]);
    admit(runner, "task-1", { criterion: OPERATOR_CRITERION, verification: "command_exit" });
    holder.stop = () => stopForGood();
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(callsAfter(stoppedSeq())).toBe(0);
    expect(h.entries().map(h.payload).filter((payload) => payload["type"] === "closure")).toEqual([]);
  });

  // proves D-203, D-372: a stop that arrives after a call was judged and before it runs stops the call: it is never made
  it("never makes a call judged before the stop arrived", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([])]);
    admit(runner);
    // The stop arrives while the boundary judges the call (it plans the adapter's invocation then): the call is judged
    // to proceed, and is still never made.
    stopWhilePlanning = () => stopForGood();
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(h.entries().filter((entry) => entry.kind === "capability_call").map(h.payload)).toEqual([expect.objectContaining({ verdict: expect.objectContaining({ outcome: "proceed" }) })]);
    expect(h.entries().filter((entry) => entry.kind === "capability_result")).toEqual([]);
  });
});
