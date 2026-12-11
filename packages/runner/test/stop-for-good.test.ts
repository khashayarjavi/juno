import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JournalRead, LAYER_ACTOR, NEVER_RUNS_AGAIN_REMEDY, type OverrideSection, planOfRecord, type SessionLayer, Surfaces, overrideLines, refusalOf, stoppedForGoodWhy } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/layer.js";
import { MemoryAnchorSink } from "../../enforcement/test/anchoring.js";
import { type Anchor, AnchorReadBackError, JournalWriter, canonicalJson, readTrajectory, taskDigest } from "../../journal/src/index.js";
import { type Adapter, type CapabilityCall, CapabilityRegistry, WORKLOAD_EXECFILE, loadRegistryEntry } from "../../registry/src/index.js";
import { entriesFile } from "../../journal/src/layout.js";
import { ScriptedProvider } from "../src/provider.js";
import { REGISTRY_RECORD, RUNNER_ACTOR, RUNNER_RECORD, Runner } from "../src/runner.js";
import { type Harness, OPERATOR_CRITERION, PROFILE, PROJECT_SOURCE, SHELL_RUN_FILE, grant, harness, hostResolver, request, shellRun, standInAdapter, turn, writeWork } from "./helpers.js";
import { type PathResolver } from "../../enforcement/src/index.js";

/**
 * Increment "2-stop-fix" (operator ruling D-372, from D-371): D-203's stop for good, enforced through one check. A task
 * whose session is stopped for good (its journal head could not be copied off the machine, §3.4.1) is never resumed,
 * never offered or accepted an Override, and never takes a model turn or a call, the verifier's included; its screen
 * says it cannot be overridden, and why.
 */

/** A destination whose read-back can be made to fail (D-213): then every session the layer holds stops for good. */
class ReadBackSink extends MemoryAnchorSink {
  failing = false;
  /** When set, the destination cannot be reached for this one record only (D-424): no read-back failure, no journal-wide stop. */
  failFor: string | null = null;
  override append(anchor: Anchor): Promise<void> {
    if (this.failing) return Promise.reject(new AnchorReadBackError("the anchor could not be read back from the pinned repository"));
    if (this.failFor !== null && anchor.task === taskDigest(this.failFor)) return Promise.reject(new Error("the destination cannot be reached for this record"));
    return super.append(anchor);
  }
}

/** When set, the adapter stops the task for good as the boundary plans its call: after the call is judged, before it runs. */
let stopWhilePlanning: (() => void) | null = null;
/** When set, the stop is made while the call's effect runs: scheduled as it is planned, it lands during the effect. */
let stopDuringEffect: (() => void) | null = null;
/** When set, the stop is made during the effect of the first call it picks (the verifier's last call, say). */
let stopDuringEffectOf: { readonly pick: (call: CapabilityCall) => boolean; readonly stop: () => void } | null = null;
const stoppingAdapter: Adapter = {
  ...standInAdapter,
  plan: (call: CapabilityCall) => {
    const stop = stopWhilePlanning;
    stopWhilePlanning = null;
    stop?.();
    const later = stopDuringEffect;
    stopDuringEffect = null;
    if (later !== null) setImmediate(later);
    const picked = stopDuringEffectOf;
    if (picked !== null && picked.pick(call)) {
      stopDuringEffectOf = null;
      setImmediate(picked.stop);
    }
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
  stopDuringEffectOf = null;
  h = await harness(stoppingAdapter, { anchoring: { sink } });
  writeWork({ "/work/elsewhere/x.txt": "x\n" });
  surfaces = new Surfaces(h.layer);
  consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
});
afterEach(() => {
  h.cleanup();
});

const CONSTANTS = { cat: { value: "/usr/bin/cat" }, project: { value: "/work/project" }, notes: { value: "/work/project/notes.txt" }, outside: { value: "/work/elsewhere/x.txt" } };
const admit = async (runner: Runner, id = "task-1", overrides: Record<string, unknown> = {}): Promise<void> => {
  const result = await runner.admit(request({ id, constants: CONSTANTS, ...overrides }));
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
    await admit(runner);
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
    await admit(runner, "task-a");
    expect((await runner.run("task-a")).reason).toBe("scope_violation");
    await admit(runner, "task-b");
    sink.failing = true;
    expect(await runner.run("task-b")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    sink.failing = false;
    expect(stoppedSeq("task-a")).toBeGreaterThan(-1);
    expect(runner.presentPark("task-a", parkSeq("task-a")).override).toMatchObject({ offered: false, why: stoppedForGoodWhy("anchor_unavailable") });
    const asked = provider.requests.length;
    expect(await runner.resume("task-a")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(provider.requests.length).toBe(asked);
  });

  // proves D-373 (operator ruling on D-371, PR #79): a task's state is the replay of its own entries plus every
  // journal-wide entry that applies to it. A stop for good of every session, journalled journal-wide, whose write into
  // the task's own record a crash cut short, reaches the task after a restart: its screen says the stop first, an
  // Override is refused, resume fails it with the stop's reason and asks the model nothing, and a fresh replay holds the
  // stop; a task named after that stop is not reached by it, and runs
  it("applies a journal-wide stop for good to a task whose own record never got it, and not to a task named after it", async () => {
    const first = h.runner([turn([shellRun([{ slot: "outside" }])])]);
    await admit(first.runner);
    await first.runner.run("task-1");
    const own = h.layer.journalRecord;
    first.runner.close();
    await h.layer.close();
    // The crash: the layer's journal-wide stop was written (D-373), and nothing after it.
    JournalWriter.open(join(h.dir, "journal"), { clock: () => h.now.value }).append(own, { kind: "note", actor: LAYER_ACTOR, provider: null, data_class: { sensitivity: "internal", integrity: "derived" }, cost: { tokens_in: 0, tokens_out: 0, tokens_cached: 0, currency: 0, duration_ms: 0 } }, new TextEncoder().encode(canonicalJson({ type: "journal_stopped", reason: "anchor_unavailable" })));
    const layer: SessionLayer = await openTestLayer("runner", { journal: join(h.dir, "journal"), workspaces: [join(h.dir, "work")], state: [{ what: "the checkpoint store", path: join(h.dir, "checkpoints"), kind: "dir" }], anchoring: h.anchoring, clock: () => h.now.value });
    const provider = new ScriptedProvider(PROFILE, [turn([])]);
    const runner = new Runner({ layer, registry: h.registry, grants: h.grants, providers: [provider], sources: [PROJECT_SOURCE], clock: () => h.now.value, resolver: hostResolver(join(h.dir, "work")) });
    try {
      // The task's own record holds no stop: only the journal-wide entry reaches it.
      expect(h.entries("task-1").filter((entry) => entry.kind === "note" && h.payload(entry)["type"] === "stopped")).toEqual([]);
      const park = parkSeq();
      const shown = runner.presentPark("task-1", park);
      expect(shown.override).toMatchObject({ offered: false, why: stoppedForGoodWhy("anchor_unavailable"), remedy: NEVER_RUNS_AGAIN_REMEDY });
      const layerSurfaces = new Surfaces(layer);
      const console = layerSurfaces.open("console", "operator", { journal_read: true }).id;
      await expect(runner.override(layerSurfaces, console, { record: "task-1", park_seq: park, risk_hash: "sha256:none", justification: "go on" })).rejects.toThrow(/stopped for good/);
      expect(runner.replayState("task-1")?.stopped).toBe("anchor_unavailable");
      expect(await runner.resume("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
      expect(provider.requests).toEqual([]);
      // A task named after the journal-wide stop is not reached by it.
      await admit(runner, "task-2");
      expect(runner.replayState("task-2")?.stopped).toBeNull();
      expect((await runner.run("task-2")).state).not.toBe("failed");
    } finally {
      runner.close();
      await layer.close();
    }
  });

  // proves D-373, D-408 (§3.4.5; review round 9 of PR #79, note b): when the journal's own record stops verifying while
  // the service runs, a task the runner does not hold is replayed as stopped for good, with that reason; resuming it
  // fails it in its own record (which still verifies), so the task is recorded failed, never left parked
  it("fails, in its own record, a task resumed after the journal's own record stops verifying", async () => {
    const first = h.runner([turn([shellRun([{ slot: "outside" }])])]);
    await admit(first.runner);
    expect((await first.runner.run("task-1")).reason).toBe("scope_violation");
    first.runner.close();
    // A runner that does not hold the task, on the same running service.
    const provider = new ScriptedProvider(PROFILE, [turn([])]);
    const runner = new Runner({ layer: h.layer, registry: h.registry, grants: h.grants, providers: [provider], sources: [PROJECT_SOURCE], clock: () => h.now.value, resolver: hostResolver(join(h.dir, "work")) });
    try {
      appendFileSync(entriesFile(h.journal.root, h.layer.journalRecord), '{"forged":true}\n');
      expect(await runner.resume("task-1")).toMatchObject({ state: "failed", reason: "journal_record_unverifiable" });
      expect(provider.requests).toEqual([]);
      expect(h.entries("task-1").map(h.payload).filter((payload) => payload["type"] === "state").at(-1)).toMatchObject({ to: "failed", reason: "journal_record_unverifiable" });
    } finally {
      runner.close();
    }
  });

  // proves D-409 (round 10 of PR #79, F1; §3.4.5): when the journal's own record stops verifying while the service runs,
  // a task the runner holds is judged exactly as a restarted runner judges it: its live state still equals a replay of
  // its journal, its screen says it never runs again, and resuming it fails it, in its own record, asking the model
  // nothing
  it("fails a held task, as a restarted runner would, once the journal's own record stops verifying", async () => {
    const { runner, provider } = h.runner([turn([shellRun([{ slot: "outside" }])]), turn([])]);
    await admit(runner);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    appendFileSync(entriesFile(h.journal.root, h.layer.journalRecord), '{"forged":true}\n');
    const at = h.now.value.getTime();
    expect(runner.derivedState("task-1", at)).toEqual(runner.replayState("task-1", at));
    expect(runner.presentPark("task-1", parkSeq()).override).toMatchObject({ offered: false, why: stoppedForGoodWhy("journal_record_unverifiable"), remedy: NEVER_RUNS_AGAIN_REMEDY });
    const asked = provider.requests.length;
    expect(await runner.resume("task-1")).toMatchObject({ state: "failed", reason: "journal_record_unverifiable" });
    expect(provider.requests.length).toBe(asked);
    expect(h.entries("task-1").map(h.payload).filter((payload) => payload["type"] === "state").at(-1)).toMatchObject({ to: "failed", reason: "journal_record_unverifiable" });
  });

  // proves D-341, D-409 (round 10 of PR #79, F2): an Override sent for a task whose own record no longer verifies is
  // refused, and the refusal is recorded in the runner's own record, naming the task (its record cannot take it)
  it("records in the runner's own record an Override refused for a task whose record is broken", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "outside" }])])]);
    await admit(runner);
    await runner.run("task-1");
    const park = parkSeq();
    appendFileSync(entriesFile(h.journal.root, "task-1"), '{"forged":true}\n');
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: park, risk_hash: "sha256:none", justification: "go on" })).rejects.toThrow(/refused/);
    expect(h.entries(RUNNER_RECORD).map(h.payload)).toContainEqual(expect.objectContaining({ type: "override_refused", task: "task-1", surface: consoleId }));
  });

  // proves D-203, D-416 (found by D-412's differential test): a runner whose own record holds the anchoring layer's note
  // of a failed anchoring of it starts again after a restart: its start reads past the layer's note, and still refuses
  // any other entry it cannot read
  it("starts again after its own record's anchoring failed", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "outside" }])]), turn([])]);
    // A steer for a task the journal does not hold is refused in the runner's own record (D-409), not yet anchored.
    await expect(runner.steer(surfaces, consoleId, { target_task: "task-none", payload: { intent: "add_constraint", constraint: "x" } })).rejects.toThrow(/refused/);
    sink.failing = true;
    await h.layer.anchorPending();
    sink.failing = false;
    expect(h.entries(RUNNER_RECORD).map(h.payload)).toContainEqual(expect.objectContaining({ type: "anchor_failed" }));
    runner.close();
    await h.layer.close();
    const layer: SessionLayer = await openTestLayer("runner", { journal: join(h.dir, "journal"), workspaces: [join(h.dir, "work")], state: [{ what: "the checkpoint store", path: join(h.dir, "checkpoints"), kind: "dir" }], anchoring: h.anchoring, clock: () => h.now.value });
    let again: Runner | undefined;
    try {
      again = new Runner({ layer, registry: h.registry, grants: h.grants, providers: [new ScriptedProvider(PROFILE, [turn([])])], sources: [PROJECT_SOURCE], clock: () => h.now.value, resolver: hostResolver(join(h.dir, "work")) });
      expect(again.task("task-none")).toBeUndefined();
    } finally {
      again?.close();
      await layer.close();
    }
  });

  // proves D-203, D-419 (round 12 of PR #79, F2; as D-416 for the runner's record): a runner whose registry record holds
  // the anchoring layer's note of a failed anchoring of it starts again after a restart, and still applies every
  // quarantine the record holds (§2.5, D-064); any other entry it cannot read is still refused
  it("starts again after its registry record's anchoring failed, with its quarantines", async () => {
    const { runner } = h.runner([turn([])]);
    // A quarantine, as the runner records one (D-064).
    h.layer.append(REGISTRY_RECORD, "note", { sensitivity: "internal", integrity: "derived" }, { type: "quarantine", capability: "shell.run", adapter: WORKLOAD_EXECFILE, observation: "test" }, { actor: RUNNER_ACTOR });
    sink.failing = true;
    await h.layer.anchorPending();
    sink.failing = false;
    expect(h.entries(REGISTRY_RECORD).map(h.payload)).toContainEqual(expect.objectContaining({ type: "anchor_failed" }));
    runner.close();
    await h.layer.close();
    const reopen = (): Promise<SessionLayer> => openTestLayer("runner", { journal: join(h.dir, "journal"), workspaces: [join(h.dir, "work")], state: [{ what: "the checkpoint store", path: join(h.dir, "checkpoints"), kind: "dir" }], anchoring: h.anchoring, clock: () => h.now.value });
    const start = (layer: SessionLayer, registry: CapabilityRegistry): Runner => new Runner({ layer, registry, grants: h.grants, providers: [new ScriptedProvider(PROFILE, [turn([])])], sources: [PROJECT_SOURCE], clock: () => h.now.value, resolver: hostResolver(join(h.dir, "work")) });
    const layer = await reopen();
    const registry = new CapabilityRegistry();
    expect(registry.register(loadRegistryEntry(SHELL_RUN_FILE), [standInAdapter]).registered).toBe(true);
    let again: Runner | undefined;
    try {
      again = start(layer, registry);
      expect(registry.quarantined("shell.run", WORKLOAD_EXECFILE)).toBeDefined();
    } finally {
      again?.close();
    }
    // Any other entry the start cannot read is refused, as before.
    layer.append(REGISTRY_RECORD, "note", { sensitivity: "internal", integrity: "derived" }, { type: "not_a_quarantine" }, { actor: RUNNER_ACTOR });
    await layer.close();
    const third = await reopen();
    try {
      expect(() => start(third, new CapabilityRegistry())).toThrow(/is not readable/);
    } finally {
      await third.close();
    }
  });

  // proves D-203, D-413, D-424 (round 14 of PR #79): when anchoring fails for one of JUNO's own records alone (the
  // runner's or the registry's), read back at a start, no stop for good is written into it (it is no session: which
  // records a stop reaches is decided by one function), and the runner starts again on that journal
  for (const target of [RUNNER_RECORD, REGISTRY_RECORD]) {
    it(`starts again after anchoring failed for ${target} alone, with no stop written into it`, async () => {
      const reopen = (): Promise<SessionLayer> => openTestLayer("runner", { journal: join(h.dir, "journal"), workspaces: [join(h.dir, "work")], state: [{ what: "the checkpoint store", path: join(h.dir, "checkpoints"), kind: "dir" }], anchoring: h.anchoring, clock: () => h.now.value });
      const start = (layer: SessionLayer): Runner => new Runner({ layer, registry: h.registry, grants: h.grants, providers: [new ScriptedProvider(PROFILE, [turn([])])], sources: [PROJECT_SOURCE], clock: () => h.now.value, resolver: hostResolver(join(h.dir, "work")) });
      const quarantine = (layer: SessionLayer): void => {
        layer.append(REGISTRY_RECORD, "note", { sensitivity: "internal", integrity: "derived" }, { type: "quarantine", capability: "shell.run", adapter: WORKLOAD_EXECFILE, observation: "test" }, { actor: RUNNER_ACTOR });
      };
      const { runner } = h.runner([turn([])]);
      // Both records hold an entry, so a start reads both back (D-201).
      await expect(runner.steer(surfaces, consoleId, { target_task: "task-none", payload: { intent: "add_constraint", constraint: "x" } })).rejects.toThrow(/refused/);
      quarantine(h.layer);
      runner.close();
      await h.layer.close();
      const second = await reopen();
      const again = start(second);
      // One more entry in the target record, then its anchoring alone fails.
      const reopened = new Surfaces(second);
      const consoleAgain = reopened.open("console", "operator", { journal_read: true }).id;
      if (target === RUNNER_RECORD) await expect(again.steer(reopened, consoleAgain, { target_task: "task-none", payload: { intent: "add_constraint", constraint: "y" } })).rejects.toThrow(/refused/);
      else quarantine(second);
      sink.failFor = target;
      expect(await second.anchorPending()).toEqual([target]);
      sink.failFor = null;
      const notes = readTrajectory(second.root, target).map((entry) => h.payload(entry));
      expect(notes).toContainEqual(expect.objectContaining({ type: "anchor_failed" }));
      expect(notes.filter((note) => note["type"] === "stopped")).toEqual([]);
      again.close();
      await second.close();
      const third = await reopen();
      let restarted: Runner | undefined;
      try {
        restarted = start(third);
        expect(restarted.task("task-none")).toBeUndefined();
      } finally {
        restarted?.close();
        await third.close();
      }
    });
  }

  // proves D-428 (operator ruling on D-427), §3.4.1, §3.4.5 in JUNO's own loop: the task's record, or the journal's own
  // record, is damaged while the service runs and found so by the anchoring pass; its exact bytes are then put back.
  // The task stays stopped for good, by THE rule, for the rest of the run and after a restart (the runner's own record
  // of the journal keeps the observation): its screen offers no Override, and resuming it fails it, asking the model
  // nothing, journalled in its record
  for (const which of ["task", "journal"] as const) {
    for (const restart of [false, true]) {
      it(`keeps the task stopped after its ${which === "task" ? "own" : "journal's own"} record is damaged and restored, ${restart ? "across a restart" : "in the same run"}`, async () => {
        const first = h.runner([turn([shellRun([{ slot: "outside" }])]), turn([])]);
        await admit(first.runner);
        expect((await first.runner.run("task-1")).reason).toBe("scope_violation");
        const park = parkSeq();
        const target = entriesFile(h.journal.root, which === "task" ? "task-1" : h.layer.journalRecord);
        const original = readFileSync(target, "utf8");
        appendFileSync(target, '{"forged":true}\n');
        await h.layer.anchorPending();
        writeFileSync(target, original);
        let layer = h.layer;
        let runner = first.runner;
        let provider = first.provider;
        if (restart) {
          runner.close();
          expect(await h.layer.close()).toEqual([]);
          layer = await openTestLayer("runner", { journal: join(h.dir, "journal"), workspaces: [join(h.dir, "work")], state: [{ what: "the checkpoint store", path: join(h.dir, "checkpoints"), kind: "dir" }], anchoring: h.anchoring, clock: () => h.now.value });
          provider = new ScriptedProvider(PROFILE, [turn([])]);
          runner = new Runner({ layer, registry: h.registry, grants: h.grants, providers: [provider], sources: [PROJECT_SOURCE], clock: () => h.now.value, resolver: hostResolver(join(h.dir, "work")) });
        }
        try {
          const reason = which === "journal" && !restart ? "journal_record_unverifiable" : "record_unverifiable";
          expect(layer.stopFor("task-1", null)).toBe(reason);
          expect(runner.presentPark("task-1", park).override).toMatchObject({ offered: false, why: stoppedForGoodWhy(reason), remedy: NEVER_RUNS_AGAIN_REMEDY });
          const asked = provider.requests.length;
          expect(await runner.resume("task-1")).toMatchObject({ state: "failed", reason });
          expect(provider.requests.length).toBe(asked);
          expect(h.entries("task-1").map(h.payload).filter((payload) => payload["type"] === "state").at(-1)).toMatchObject({ to: "failed", reason });
        } finally {
          if (restart) {
            runner.close();
            await layer.close();
          }
        }
      });
    }
  }

  // proves D-413, D-432 (round 18 of PR #79, F2): a task whose record the runner itself finds broken (resume fails it,
  // `journal_unverifiable`), and whose bytes are then put back, is judged by the runner and the console alike: THE rule
  // keeps it stopped for good (`record_unverifiable`), its screen offers no Override, and resume fails it asking the
  // model nothing, in the same run and after a restart
  for (const restart of [false, true]) {
    it(`agrees with the console on a task the runner found broken and was then restored, ${restart ? "across a restart" : "in the same run"}`, async () => {
      const first = h.runner([turn([shellRun([{ slot: "outside" }])]), turn([])]);
      await admit(first.runner);
      expect((await first.runner.run("task-1")).reason).toBe("scope_violation");
      const park = parkSeq();
      const target = entriesFile(h.journal.root, "task-1");
      const original = readFileSync(target, "utf8");
      appendFileSync(target, '{"forged":true}\n');
      expect(await first.runner.resume("task-1")).toMatchObject({ state: "failed", reason: "journal_unverifiable" });
      expect(planOfRecord(h.layer, "task-1", h.now.value.getTime())).toMatchObject({ kind: "fail", reason: "journal_unverifiable" });
      writeFileSync(target, original);
      let layer = h.layer;
      let runner = first.runner;
      let provider = first.provider;
      if (restart) {
        runner.close();
        expect(await h.layer.close()).toEqual([]);
        layer = await openTestLayer("runner", { journal: join(h.dir, "journal"), workspaces: [join(h.dir, "work")], state: [{ what: "the checkpoint store", path: join(h.dir, "checkpoints"), kind: "dir" }], anchoring: h.anchoring, clock: () => h.now.value });
        provider = new ScriptedProvider(PROFILE, [turn([])]);
        runner = new Runner({ layer, registry: h.registry, grants: h.grants, providers: [provider], sources: [PROJECT_SOURCE], clock: () => h.now.value, resolver: hostResolver(join(h.dir, "work")) });
      }
      try {
        const reason = "record_unverifiable";
        expect(layer.stopFor("task-1", null)).toBe(reason);
        expect(planOfRecord(layer, "task-1", h.now.value.getTime())).toMatchObject({ kind: "fail", reason, why: stoppedForGoodWhy(reason) });
        expect(runner.presentPark("task-1", park).override).toMatchObject({ offered: false, why: stoppedForGoodWhy(reason), remedy: NEVER_RUNS_AGAIN_REMEDY });
        const asked = provider.requests.length;
        expect(await runner.resume("task-1")).toMatchObject({ state: "failed", reason });
        expect(provider.requests.length).toBe(asked);
      } finally {
        if (restart) {
          runner.close();
          await layer.close();
        }
      }
    });
  }

  // proves D-203, D-372 (§3.4.5): after a real restart (the runner and the session layer dropped, the layer opened again
  // from the journal on disk), the stop is found in the journal, and the task is still never resumed or overridden
  it("keeps the stop for good after a restart from the journal", async () => {
    const first = h.runner([turn([shellRun([{ slot: "outside" }])])]);
    await admit(first.runner);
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
    await admit(runner);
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
    await admit(runner);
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
    await admit(runner);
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
    await admit(runner);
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
    await admit(runner, "task-1", { budget: { tokens: 1_000_000, currency: 100, wall_clock_ms: 3_600_000, turns: 1 } });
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
    await admit(runner, "task-1", { criterion: OPERATOR_CRITERION, verification: "command_exit" });
    holder.stop = () => stopForGood();
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(callsAfter(stoppedSeq())).toBe(0);
    expect(h.entries().map(h.payload).filter((payload) => payload["type"] === "closure")).toEqual([]);
  });

  // proves D-203, D-372: a stop that arrives after a call was judged and before it runs stops the call: it is never made
  it("never makes a call judged before the stop arrived", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([])]);
    await admit(runner);
    // The stop arrives while the boundary judges the call (it plans the adapter's invocation then): the call is judged
    // to proceed, and is still never made.
    stopWhilePlanning = () => stopForGood();
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(h.entries().filter((entry) => entry.kind === "capability_call").map(h.payload)).toEqual([expect.objectContaining({ verdict: expect.objectContaining({ outcome: "proceed" }) })]);
    expect(h.entries().filter((entry) => entry.kind === "capability_result")).toEqual([]);
  });
});

describe("D-377: a task stopped for good reaches no outcome but failed, whenever the stop arrives", () => {
  /** The task's last state note. */
  const lastState = (): Record<string, unknown> | undefined => h.entries().map(h.payload).filter((payload) => payload["type"] === "state").at(-1);

  // proves D-203, D-377 (§3.4.4): a stop that arrives during the verifier's last call (its check-phase hashing, after
  // which no other call is made) never lets the task be closed verified: no closure is written, and the task fails
  it("writes no closure when the stop arrives during the verifier's last call", async () => {
    const { runner } = h.runner([turn([])]);
    await admit(runner, "task-1", { criterion: OPERATOR_CRITERION, verification: "command_exit" });
    let hashing = 0;
    stopDuringEffectOf = { pick: (call) => String(call["program"]).endsWith("sha256sum") && (hashing += 1) === 2, stop: () => stopForGood() };
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(hashing).toBe(2);
    expect(h.entries().map(h.payload).filter((payload) => payload["type"] === "closure")).toEqual([]);
    expect(lastState()).toMatchObject({ to: "failed", reason: "anchor_unavailable" });
    expect(runner.task("task-1")?.state).toBe("failed");
  });

  // proves D-203, D-377: a stop that arrives during the model's last turn (it claims done) never leaves the task
  // complete_unverified, a state no one could then close: it fails
  it("ends failed, not complete_unverified, when the stop arrives during the last turn", async () => {
    const { runner } = h.runner([
      () => {
        stopForGood();
        return turn([]);
      },
    ]);
    await admit(runner);
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(lastState()).toMatchObject({ to: "failed", reason: "anchor_unavailable", instead_of: "complete_unverified" });
  });

  // proves D-203, D-377 (§6.2): a stop that arrives while the provider fails the turn never parks the task
  // routing_unavailable: nothing could resume it, so it fails
  it("fails, rather than parking routing_unavailable, when the stop arrives as the provider fails", async () => {
    const { runner } = h.runner([
      () => {
        stopForGood();
        throw new Error("the provider failed this turn");
      },
    ]);
    await admit(runner);
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(h.entries().filter((entry) => entry.kind === "park")).toEqual([]);
  });

  // proves D-203, D-379 (§2.7.1): a stop that arrives during a turn that reaches the rejection limit (a turn the runner
  // cannot read) never parks the task rejection_limit and never breaks the run: it fails, with the stop's reason
  it("fails, rather than parking rejection_limit, when the stop arrives during a turn that reaches the limit", async () => {
    const { runner } = h.runner([
      () => {
        stopForGood();
        return { not: "a turn" };
      },
    ]);
    await admit(runner, "task-1", { rejection_limit: 1 });
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(h.entries().filter((entry) => entry.kind === "park")).toEqual([]);
  });

  // proves D-203, D-377 (§3.1): a stop that arrives during a turn that runs over the budget never parks the task
  // budget_exceeded: it fails
  it("fails, rather than parking budget_exceeded, when the stop arrives during a turn that overruns", async () => {
    const { runner } = h.runner([
      () => {
        stopForGood();
        return turn([shellRun([{ slot: "notes" }])], { tokens_in: 2_000, tokens_out: 0, tokens_cached: 0 });
      },
    ]);
    await admit(runner, "task-1", { budget: { tokens: 1_000, currency: 100, wall_clock_ms: 3_600_000, turns: 50 } });
    expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(h.entries().filter((entry) => entry.kind === "park")).toEqual([]);
  });
});

describe("D-380: nothing is written that takes a stopped task one step further, whenever the stop arrives", () => {
  // proves D-203, D-372, D-380: a stop that arrives while a resume waits (resolving whether an added grant covers the
  // parked paths, §8.2) never lets the task be resumed: no resume entry and nothing after the stop but its failure
  it("writes no resume entry when the stop arrives while the resume checks an added grant", async () => {
    const ELSEWHERE = { id: "elsewhere", selector: { kind: "path", prefix: "/work/elsewhere" }, data_class: { sensitivity: "internal", integrity: "untrusted" } } as const;
    h.grants.add(grant({ id: "grant-elsewhere", resource_scope: [{ kind: "path", prefix: "/work/elsewhere" }] }));
    const base = hostResolver(join(h.dir, "work"));
    const armed: { stop: (() => void) | null } = { stop: null };
    const resolver: PathResolver = {
      hostRoot: base.hostRoot ?? null,
      resolve: async (paths) => {
        const answer = await base.resolve(paths);
        const stop = armed.stop;
        armed.stop = null;
        stop?.();
        return answer;
      },
    };
    // A value the model read (untrusted) names a path outside the grant: the park's remedy is a grant (§8.2 A2).
    const { runner, provider } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([shellRun(["/work/elsewhere/x.txt"])]), turn([])], { resolver, sources: [PROJECT_SOURCE, ELSEWHERE] });
    await admit(runner, "task-1", { sources: ["project", "elsewhere"] });
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "scope_violation" });
    const park = h.entries().filter((entry) => entry.kind === "park").map(h.payload).at(-1);
    expect(park).toMatchObject({ remedy: "grant" });
    const asked = provider.requests.length;
    armed.stop = () => stopForGood();
    expect(await runner.resume("task-1", { grants: ["grant-elsewhere"] })).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
    expect(h.entries().filter((entry) => entry.kind === "resume")).toEqual([]);
    const after = h.entries().filter((entry) => entry.seq > stoppedSeq());
    expect(after.map((entry) => [entry.kind, h.payload(entry)["type"], h.payload(entry)["to"]])).toEqual([["note", "state", "failed"]]);
    expect(provider.requests.length).toBe(asked);
  });
});

describe("D-382: a task that can never run again is said so first, on every screen, with the only true remedy", () => {
  const TTL_WHY = "the task's TTL has expired, so it never runs again: it is never resumed and never overridden (§6.4)";
  /** Parks an Override never clears on its own: an untrusted scope violation (§8.2 A2), an integrity floor (§8.3). */
  const parks = {
    untrusted_scope: async (runner: Runner): Promise<string> => {
      expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "scope_violation" });
      return "scope_violation";
    },
    integrity_floor: async (runner: Runner): Promise<string> => {
      expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "integrity_floor" });
      return "integrity_floor";
    },
  } as const;
  const scripts = {
    // A value the model read (untrusted) names a path outside the grant: the park's own remedy is a grant (§8.2 A2).
    untrusted_scope: [turn([shellRun([{ slot: "notes" }])]), turn([shellRun(["/work/elsewhere/x.txt"])])],
    // A literal in the instruction field (invariant 4): never overridden (§8.3).
    integrity_floor: [turn([shellRun([{ slot: "notes" }], "/usr/bin/cat")])],
  } as const;
  const why = { stopped: stoppedForGoodWhy("anchor_unavailable"), ttl: TTL_WHY } as const;
  /** The screen shows the predicate's reason and the one true remedy, and nothing of the park's own remedy. */
  const sayNeverFirst = (section: OverrideSection, expected: string, ownRemedy: RegExp): void => {
    if (section.offered) throw new Error("an Override was offered for a task that can never run again");
    expect(section.why).toBe(expected);
    expect(section.remedy).toBe(NEVER_RUNS_AGAIN_REMEDY);
    expect(section.choices).toEqual(["leave it as it is", `remedy (nothing on this screen): ${NEVER_RUNS_AGAIN_REMEDY}`]);
    expect(overrideLines(section).join("\n")).not.toMatch(ownRemedy);
  };

  for (const kind of ["untrusted_scope", "integrity_floor"] as const) {
    for (const cause of ["stopped", "ttl"] as const) {
      // proves D-382 (§8.2, §8.3, §6.4, D-203): on a park that is not overridable on its own, a task that can never run
      // again (stopped for good, or past its time limit) is said so first, on the runner's screen and the console's,
      // with the only true remedy and no other; and resume fails it, as that remedy says
      it(`says a ${cause === "stopped" ? "stop for good" : "expired TTL"} first on a ${kind} park, on the runner's screen and the console's`, async () => {
        const { runner, provider } = h.runner([...scripts[kind]]);
        await admit(runner);
        const reason = await parks[kind](runner);
        // Before: the park's own refusal and remedy.
        const before = runner.presentPark("task-1", parkSeq()).override;
        if (before.offered) throw new Error(`${reason} offered an Override`);
        expect(before.remedy).not.toBe(NEVER_RUNS_AGAIN_REMEDY);
        const ownRemedy = new RegExp(before.remedy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        if (cause === "stopped") stopForGood();
        else h.now.value = new Date(h.now.value.getTime() + 2 * 24 * 60 * 60 * 1000);
        sayNeverFirst(runner.presentPark("task-1", parkSeq()).override, why[cause], ownRemedy);
        // The operator opens the console now, at this time (a surface lives at most a day, D-278).
        const now = surfaces.open("console", "operator", { journal_read: true }).id;
        const console = new JournalRead(h.layer, surfaces).present(now, "task-1", parkSeq(), { applies: false, why: "this service holds no task an Override could resume (D-326)", remedy: "nothing on this screen: it is decided where the task runs" }, () => "read");
        sayNeverFirst(console.presentation.override, why[cause], ownRemedy);
        const asked = provider.requests.length;
        expect(await runner.resume("task-1")).toMatchObject({ state: "failed", reason: cause === "stopped" ? "anchor_unavailable" : "ttl_expired" });
        expect(provider.requests.length).toBe(asked);
      });
    }
  }

  for (const ending of ["complete_unverified", "accepted", "verified", "failed"] as const) {
    // proves D-387 (round 7 of PR #80), D-382: a task that has ended is said so first on the screen of a park it left,
    // on the runner's screen and the console's, with the only true remedy and nothing of the park's own (here an
    // untrusted scope violation, whose own remedy is a grant)
    it(`says a task ended ${ending} first, on an old park's screen, with no grant remedy`, async () => {
      const ELSEWHERE = { id: "elsewhere", selector: { kind: "path", prefix: "/work/elsewhere" }, data_class: { sensitivity: "internal", integrity: "untrusted" } } as const;
      h.grants.add(grant({ id: "grant-elsewhere", resource_scope: [{ kind: "path", prefix: "/work/elsewhere" }] }));
      const criterion = ending === "verified" ? OPERATOR_CRITERION : ending === "failed" ? { ...OPERATOR_CRITERION, statement: { ...OPERATOR_CRITERION.statement, command: { ...OPERATOR_CRITERION.statement.command, arguments: { program: "/usr/bin/cat", argv: ["fail"], cwd: "/work/project" } } } } : null;
      const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([shellRun(["/work/elsewhere/x.txt"])]), turn([])], { sources: [PROJECT_SOURCE, ELSEWHERE] });
      await admit(runner, "task-1", { sources: ["project", "elsewhere"], ...(criterion === null ? {} : { criterion, verification: "command_exit" }) });
      expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "scope_violation" });
      const old = parkSeq();
      const before = runner.presentPark("task-1", old).override;
      if (before.offered) throw new Error("an untrusted scope violation offered an Override");
      expect(before.remedy).toMatch(/grant/);
      const done = await runner.resume("task-1", { grants: ["grant-elsewhere"] });
      if (ending === "accepted") {
        expect(done.state).toBe("complete_unverified");
        await runner.accept("task-1", "alireza");
      }
      expect(runner.task("task-1")?.state).toBe(ending);
      const shown = [runner.presentPark("task-1", old).override, new JournalRead(h.layer, surfaces).present(consoleId, "task-1", old, { applies: false, why: "this service holds no task an Override could resume (D-326)", remedy: "nothing on this screen: it is decided where the task runs" }, () => "read").presentation.override];
      for (const section of shown) {
        if (section.offered) throw new Error("an Override was offered for a task that has ended");
        expect(section.why).toBe(`the task has ended (${ending}), so it never runs again: this park is never resumed and never overridden`);
        expect(section.choices).toEqual(["leave it as it is", `remedy (nothing on this screen): ${section.remedy}`]);
        expect(section.remedy).not.toMatch(/grant/);
        expect(overrideLines(section).join("\n")).not.toMatch(/issue or widen a grant/);
      }
    });
  }

  // proves D-389, D-391 (round 8 of PR #80): a run cut short after a park (its journal shows it running, and the runner
  // restarted) is said so first on the restarted runner's screen, with no grant remedy, and resume then fails it
  // runner_interrupted, as the screen says; the console, which cannot know whether a runner runs it, says it is running
  // and not parked on that park, and offers no remedy either
  it("says a run cut short first, and resume fails it as the screen says", async () => {
    const first = h.runner([...scripts.untrusted_scope]);
    await admit(first.runner);
    await parks.untrusted_scope(first.runner);
    const old = parkSeq();
    // The task was resumed and was running when the runner stopped: its journal shows it running.
    h.layer.append("task-1", "note", { sensitivity: "internal", integrity: "derived" }, { type: "state", from: "parked", to: "running", reason: "resumed" }, { actor: RUNNER_ACTOR });
    first.runner.close();
    const { runner, provider } = h.runner([turn([])]);
    const shown = runner.presentPark("task-1", old).override;
    if (shown.offered) throw new Error("an Override was offered for an interrupted run");
    expect(shown.why).toMatch(/its run was cut short, so it never runs again/);
    expect(shown.remedy).toBe(NEVER_RUNS_AGAIN_REMEDY);
    expect(overrideLines(shown).join("\n")).not.toMatch(/grant/);
    const console = new JournalRead(h.layer, surfaces).present(consoleId, "task-1", old, { applies: false, why: "this service holds no task an Override could resume (D-326)", remedy: "nothing on this screen: it is decided where the task runs" }, () => "read").presentation.override;
    if (console.offered) throw new Error("an Override was offered on the console");
    expect(console.why).toMatch(/journal shows it running, so it is not parked on this park/);
    expect(console.remedy).toBe("none on this park");
    expect(await runner.resume("task-1")).toEqual({ task_id: "task-1", state: "failed", reason: "runner_interrupted" });
    expect(provider.requests).toEqual([]);
  });

  // proves D-382 (§3.4.5): a task whose journal no longer verifies is said to never run again, first, with the only true
  // remedy, on the runner's screen
  it("says a journal that does not verify first, with the only true remedy", async () => {
    const { runner } = h.runner([...scripts.integrity_floor]);
    await admit(runner);
    await parks.integrity_floor(runner);
    const seq = parkSeq();
    appendFileSync(entriesFile(h.journal.root, "task-1"), '{"forged":true}\n');
    const shown = runner.presentPark("task-1", seq).override;
    if (shown.offered) throw new Error("an Override was offered for a journal that does not verify");
    expect(shown.why).toMatch(/does not verify, so it never runs again/);
    expect(shown.remedy).toBe(NEVER_RUNS_AGAIN_REMEDY);
    // D-382: what the screen says is what resume does: the task fails, recorded in the runner's own record (D-056).
    expect(await runner.resume("task-1")).toEqual({ task_id: "task-1", state: "failed", reason: "journal_unverifiable" });
    expect(h.entries(RUNNER_RECORD).map(h.payload)).toContainEqual(expect.objectContaining({ type: "task_failed", task: "task-1", reason: "journal_unverifiable" }));
  });

  // proves D-056, D-382: resume finds a broken journal itself, with no screen shown before it: the task fails, recorded
  it("fails, on resume alone, a task whose journal no longer verifies", async () => {
    const { runner, provider } = h.runner([...scripts.integrity_floor, turn([])]);
    await admit(runner);
    await parks.integrity_floor(runner);
    appendFileSync(entriesFile(h.journal.root, "task-1"), '{"forged":true}\n');
    const asked = provider.requests.length;
    expect(await runner.resume("task-1")).toEqual({ task_id: "task-1", state: "failed", reason: "journal_unverifiable" });
    expect(provider.requests.length).toBe(asked);
    expect(h.entries(RUNNER_RECORD).map(h.payload)).toContainEqual(expect.objectContaining({ type: "task_failed", task: "task-1", reason: "journal_unverifiable" }));
  });

  // proves D-056, D-432 (review round 19 of PR #79, the operator's question (a)): the runner's own record notes a task
  // failed for a broken journal once, however often the broken task is met (resumed again, read, shown, run), in one run
  // and across a restart; and each meeting still fails it, asking the model nothing
  it("notes a task failed for a broken journal once, however often it is met, in one run and across a restart", async () => {
    const first = h.runner([...scripts.integrity_floor, turn([])]);
    await admit(first.runner);
    await parks.integrity_floor(first.runner);
    const seq = parkSeq();
    appendFileSync(entriesFile(h.journal.root, "task-1"), '{"forged":true}\n');
    const noted = (): number => h.entries(RUNNER_RECORD).map(h.payload).filter((payload) => payload["type"] === "task_failed" && payload["task"] === "task-1").length;
    const asked = first.provider.requests.length;
    for (let round = 0; round < 3; round += 1) expect(await first.runner.resume("task-1")).toEqual({ task_id: "task-1", state: "failed", reason: "journal_unverifiable" });
    first.runner.task("task-1");
    first.runner.presentPark("task-1", seq);
    expect(await first.runner.run("task-1")).toMatchObject({ state: "failed" });
    expect(first.provider.requests.length).toBe(asked);
    expect(noted()).toBe(1);
    // Across a restart, with the record still broken (the start refuses it, so the record is put back, restarted on,
    // and broken again): still one note, and the task still fails.
    first.runner.close();
    const target = entriesFile(h.journal.root, "task-1");
    const broken = readFileSync(target, "utf8");
    writeFileSync(target, broken.slice(0, broken.lastIndexOf('{"forged":true}\n')));
    expect(await h.layer.close()).toEqual([]);
    const layer = await openTestLayer("runner", { journal: join(h.dir, "journal"), workspaces: [join(h.dir, "work")], state: [{ what: "the checkpoint store", path: join(h.dir, "checkpoints"), kind: "dir" }], anchoring: h.anchoring, clock: () => h.now.value });
    const provider = new ScriptedProvider(PROFILE, [turn([])]);
    const runner = new Runner({ layer, registry: h.registry, grants: h.grants, providers: [provider], sources: [PROJECT_SOURCE], clock: () => h.now.value, resolver: hostResolver(join(h.dir, "work")) });
    try {
      appendFileSync(target, '{"forged":true}\n');
      for (let round = 0; round < 3; round += 1) expect(await runner.resume("task-1")).toMatchObject({ state: "failed" });
      expect(provider.requests).toEqual([]);
      expect(noted()).toBe(1);
    } finally {
      runner.close();
      await layer.close();
    }
  });

  // proves D-056, D-382: a journal broken while the task runs ends it there, recorded failed journal_unverifiable, with
  // no raw error and no further turn
  it("fails a task whose journal breaks while it runs", async () => {
    const { runner, provider } = h.runner([
      () => {
        appendFileSync(entriesFile(h.journal.root, "task-1"), '{"forged":true}\n');
        return turn([shellRun([{ slot: "notes" }])]);
      },
      turn([]),
    ]);
    await admit(runner);
    expect(await runner.run("task-1")).toEqual({ task_id: "task-1", state: "failed", reason: "journal_unverifiable" });
    expect(provider.requests).toHaveLength(1);
    expect(h.entries(RUNNER_RECORD).map(h.payload)).toContainEqual(expect.objectContaining({ type: "task_failed", task: "task-1" }));
  });

  // proves D-377, D-382: a task that completed unverified and can never run again (stopped for good, or past its TTL) is
  // never accepted, and resume fails it, as its screen's only remedy says
  it("fails, on resume, a completed task that can never be accepted", async () => {
    for (const [id, cause] of [["task-stopped", "stopped"], ["task-ttl", "ttl"]] as const) {
      const { runner } = h.runner([turn([])]);
      await admit(runner, id);
      expect((await runner.run(id)).state).toBe("complete_unverified");
      if (cause === "stopped") stopForGood(id);
      else h.now.value = new Date(h.now.value.getTime() + 2 * 24 * 60 * 60 * 1000);
      await expect(runner.accept(id, "alireza")).rejects.toThrow(/never runs again/);
      expect(await runner.resume(id)).toEqual({ task_id: id, state: "failed", reason: cause === "stopped" ? "anchor_unavailable" : "ttl_expired" });
      runner.close();
    }
  });
});
