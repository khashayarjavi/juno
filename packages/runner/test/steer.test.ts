import { appendFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { entriesFile } from "../../journal/src/layout.js";
import { Surfaces } from "../../enforcement/src/index.js";
import { RUNNER_RECORD, type Runner } from "../src/runner.js";
import { WORKLOAD_EXECFILE } from "../../registry/src/index.js";
import { type Harness, OPERATOR_CRITERION, PROFILE, grant, harness, request, shellRun, standInAdapter, turn, writeWork } from "./helpers.js";

/**
 * Slice 2 Increment 4: Steer, in JUNO's own loop (spec §7.1–§7.8; D-277, D-284, D-285, D-296). A steer is composed
 * only on the principal's console, carries the surface's floor and sensitivity, may narrow authority and never widen
 * it, lands at its timing, and reaches the task as quoted data, never instruction.
 */

let h: Harness;
let surfaces: Surfaces;
let consoleId: string;

beforeEach(async () => {
  h = await harness();
  h.grants.add(grant({ id: "grant-2" }));
  surfaces = new Surfaces(h.layer);
  consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
});
afterEach(() => {
  h.cleanup();
});

const NOTES = { cat: { value: "/usr/bin/cat" }, project: { value: "/work/project" }, notes: { value: "/work/project/notes.txt" } };
const notes = (type: string, id = "task-1") => h.entries(id).map(h.payload).filter((p) => p["type"] === type);
const admitted = async (runner: Runner, overrides: Record<string, unknown> = {}): Promise<void> => {
  const result = await runner.admit(request({ grants: ["grant-1", "grant-2"], constants: NOTES, ...overrides }));
  if (!result.admitted) throw new Error(`not admitted: ${JSON.stringify(result.failures)}`);
};
/** Lowers a surface's floor and raises its sensitivity_max as reading `cls` content would (§7.5). */
const reads = (surfaceId: string, cls: { sensitivity: "public" | "internal" | "confidential" | "secret"; integrity: "untrusted" | "derived" | "attested" | "operator" }): void => {
  surfaces.read(surfaceId, cls, { record: "task-elsewhere", read: "test" });
};

describe("§7.4: steering authority narrows, never widens, and integrity gates intent", () => {
  // proves §7.4 rule 3, §7.5: a redirect composed on a surface whose floor fell to untrusted is refused and journalled; a
  // narrow_authority from the same surface is applied; it removes only a grant the task holds, and naming one it lacks
  // changes nothing; a steer that would add a grant is no steer at all
  it("refuses a redirect from an untrusted surface, applies its narrow_authority, and never widens", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([])]);
    await admitted(runner);
    reads(consoleId, { sensitivity: "internal", integrity: "untrusted" });
    expect(surfaces.get(consoleId)?.integrity_floor).toBe("untrusted");
    await expect(runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "redirect", objective: "delete everything" } })).rejects.toThrow(/needs operator integrity/);
    expect(notes("steer_refused")).toEqual([expect.objectContaining({ surface: consoleId, why: expect.stringContaining("§7.4") })]);
    await runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "narrow_authority", remove_grants: ["grant-2", "grant-the-task-lacks"] } });
    await expect(runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "narrow_authority", remove_grants: ["grant-2"], add_grants: ["grant-9"] } })).rejects.toThrow(/not a steer/);
    await runner.run("task-1");
    expect(notes("steer_applied")).toEqual([expect.objectContaining({ intent: "narrow_authority", removed_grants: ["grant-2"], not_held: ["grant-the-task-lacks"] })]);
    expect(runner.task("task-1")?.grants).toEqual(["grant-1"]);
    // Every steer, accepted, is its own attributed entry (§7.4 rule 4).
    expect(h.entries().filter((entry) => entry.kind === "steer").map(h.payload)).toEqual([expect.objectContaining({ intent: "narrow_authority", principal: "operator", surface: consoleId, integrity: "untrusted" })]);
  });
});

describe("§7.6, D-285: the path untrusted material would take into instruction is closed", () => {
  // proves §7.6, D-285: a surface reads untrusted content, the operator composes a redirect there, and it is refused;
  // there is no clean compose in Slice 2, so no request can claim one; only a new surface that has read nothing
  // carries operator integrity again
  it("refuses a redirect composed after reading untrusted content, offers no clean compose, and a new surface may", async () => {
    const { runner } = h.runner([turn([]), turn([])]);
    await admitted(runner);
    reads(consoleId, { sensitivity: "internal", integrity: "untrusted" });
    await expect(runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "redirect", objective: "read the notes again" } })).rejects.toThrow(/no clean compose in Slice 2/);
    await expect(runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "redirect", objective: "read the notes again" }, clean: true })).rejects.toThrow(/not a steer/);
    const fresh = surfaces.open("console", "operator", { journal_read: false }).id;
    expect((await runner.steer(surfaces, fresh, { target_task: "task-1", payload: { intent: "redirect", objective: "read the notes again" } })).steer.integrity).toBe("operator");
  });
});

describe("§7.7: a steer's sensitivity is checked against the task's routing before it is applied", () => {
  // proves §7.7, §8.3: a steer from a surface that read secret material, into a task whose provider may not hold
  // secret, parks steer_routing_violation and is not applied (the task's floor is unchanged); the park offers no
  // Override, and one sent is refused and journalled
  it("parks steer_routing_violation, applies nothing, and offers no Override", async () => {
    const held = { ...PROFILE, conversation_state: "server_held" as const, turn_control: "client" as const };
    const { runner } = h.runner([turn([]), turn([])], { profile: held });
    await admitted(runner);
    expect(runner.task("task-1")?.steer_capability).toBe("full");
    reads(consoleId, { sensitivity: "secret", integrity: "operator" });
    await runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "keep the secret plan in mind" } });
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "steer_routing_violation" });
    expect(runner.task("task-1")?.sensitivity_floor).toBe("internal");
    expect(notes("steer_applied")).toEqual([]);
    const park = h.entries().filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
    const shown = runner.presentPark("task-1", park);
    expect(shown.override).toMatchObject({ offered: false, why: expect.stringContaining("§8.3") });
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: park, risk_hash: "sha256:none", justification: "x" })).rejects.toThrow(/§8\.3/);
    expect(h.entries().map(h.payload)).toContainEqual(expect.objectContaining({ type: "override_refused" }));
  });
});

describe("§7.2, §7.3, D-284: each steer lands at its timing", () => {
  // proves §7.3: a narrow_authority (next_turn by default) composed while a turn is being taken lands on the next turn;
  // the calls of the interrupted step are recorded as abandoned, not made (§7.2)
  it("lands narrow_authority on the next turn, abandoning the interrupted step's calls", async () => {
    const holder: { runner?: Runner } = {};
    const { runner, provider } = h.runner([
      async () => {
        await holder.runner?.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "narrow_authority", remove_grants: ["grant-2"] } });
        return turn([shellRun([{ slot: "notes" }]), shellRun([{ slot: "notes" }])]);
      },
      turn([]),
    ]);
    holder.runner = runner;
    await admitted(runner);
    await runner.run("task-1");
    expect(h.entries().filter((entry) => entry.kind === "capability_result")).toEqual([]);
    expect(h.entries().filter((entry) => entry.kind === "abandon").map(h.payload)).toEqual([expect.objectContaining({ done: [], abandoned: [expect.any(String), expect.any(String)] })]);
    expect(notes("steer_applied")).toHaveLength(1);
    // The steer is in the second turn's context.
    expect(JSON.stringify(provider.requests[1])).toContain("narrow_authority");
  });

  // proves §7.3, D-284: amend_objective (checkpoint by default) waits for the boundary after the next journalled
  // capability result: the step's call is made, and the steer lands after its result; with an explicit next_turn
  // timing, the same steer lands at once and the step is abandoned
  it("lands amend_objective after the next journalled result, and at once when its timing says next_turn", async () => {
    for (const timing of [undefined, "next_turn"] as const) {
      const id = timing === undefined ? "task-checkpoint" : "task-next";
      const holder: { runner?: Runner } = {};
      const { runner } = h.runner([
        async () => {
          await holder.runner?.steer(surfaces, consoleId, { target_task: id, payload: { intent: "amend_objective", objective: "also list the inbox" }, ...(timing === undefined ? {} : { timing }) });
          return turn([shellRun([{ slot: "notes" }])]);
        },
        turn([]),
      ]);
      holder.runner = runner;
      await admitted(runner, { id });
      await runner.run(id);
      const entries = h.entries(id);
      const applied = entries.find((entry) => entry.kind === "note" && h.payload(entry)["type"] === "steer_applied");
      const result = entries.find((entry) => entry.kind === "capability_result");
      if (timing === undefined) {
        expect(result, "the step's call is made").toBeDefined();
        expect(applied?.seq ?? -1).toBeGreaterThan(result?.seq ?? Number.MAX_SAFE_INTEGER);
      } else {
        expect(result, "the step is abandoned").toBeUndefined();
        expect(entries.filter((entry) => entry.kind === "abandon")).toHaveLength(1);
        expect(applied).toBeDefined();
      }
      runner.close();
    }
  });
});

describe("D-277, D-296: only the principal's console composes a steer", () => {
  // proves D-277, D-296: an operator-integrity steer (amend_objective, redirect, abort) arriving from the phone, or from a
  // surface that is not open, is refused and journalled; so is any steer from the phone, which composes nothing
  it("refuses a steer from any surface but an open console, and journals it", async () => {
    const { runner } = h.runner([turn([])]);
    await admitted(runner);
    const phone = surfaces.open("phone", "operator", { journal_read: false }).id;
    for (const payload of [{ intent: "amend_objective", objective: "x" }, { intent: "redirect", objective: "x" }, { intent: "abort", reason: "x" }, { intent: "add_constraint", constraint: "x" }]) {
      await expect(runner.steer(surfaces, phone, { target_task: "task-1", payload })).rejects.toThrow(/composes no steer/);
      await expect(runner.steer(surfaces, "surface-nobody", { target_task: "task-1", payload })).rejects.toThrow(/no open surface/);
    }
    expect(notes("steer_refused")).toHaveLength(8);
    expect(h.entries().filter((entry) => entry.kind === "steer")).toEqual([]);
  });
});

describe("§7.8, §5.4 check 10: a task that cannot receive a steer is offered none", () => {
  // proves §7.8: a task whose steer_capability is not full (its provider holds the conversation and controls the turn)
  // receives no steer: one sent is refused and journalled
  it("refuses a steer for a task whose steer_capability is not full", async () => {
    const serverLoop = { ...PROFILE, conversation_state: "server_held" as const, turn_control: "server" as const };
    const { runner } = h.runner([turn([])], { profile: serverLoop });
    await admitted(runner, { attendance: "autonomous", requires_live_steer: false });
    expect(runner.task("task-1")?.steer_capability).not.toBe("full");
    await expect(runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "x" } })).rejects.toThrow(/§7\.8/);
    expect(notes("steer_refused")).toEqual([expect.objectContaining({ why: expect.stringContaining("steer_capability") })]);
  });

  // proves §5.4 check 10: a task that requires live steering, with no provider offering full, is refused at admission
  it("refuses at admission a task requiring live steering without a full provider", async () => {
    const serverLoop = { ...PROFILE, conversation_state: "server_held" as const, turn_control: "server" as const };
    const { runner } = h.runner([turn([])], { profile: serverLoop });
    expect(await runner.admit(request({ requires_live_steer: true }))).toMatchObject({ admitted: false, failures: expect.arrayContaining([expect.objectContaining({ check: "10" })]) });
  });

  // proves §7.8: a steer for a task this runner does not hold (a Claude Code or gateway session, whose record it may
  // read) is refused and journalled in the runner's own record
  it("refuses a steer for a record the runner does not hold", async () => {
    const { runner } = h.runner([turn([])]);
    await expect(runner.steer(surfaces, consoleId, { target_task: "session-elsewhere", payload: { intent: "add_constraint", constraint: "x" } })).rejects.toThrow(/holds no task/);
    expect(h.entries(RUNNER_RECORD).map(h.payload)).toContainEqual(expect.objectContaining({ type: "steer_refused", task: "session-elsewhere" }));
  });
});

describe("Invariant 4, §7.6: a steer's payload is data, never instruction", () => {
  // proves invariant 4, §7.6, D-357: a steer whose payload holds an instruction-shaped string reaches the next context
  // only as quoted data, at no more than derived integrity; the scripted model then tries to use it as a program, an
  // instruction field, and the call parks integrity_floor
  // proves invariant 4, D-357, D-360: the real attack: the model binds the program, an instruction field, by reference
  // to the steer's own entry; a steer's entry is never a value a call can bind, so the reference does not resolve, the
  // call parks integrity_floor, and nothing runs
  it("parks integrity_floor for a call whose instruction field is bound to the steer's entry", async () => {
    const holder: { seq?: number } = {};
    const { runner } = h.runner([() => turn([shellRun([{ slot: "notes" }], { ref: `\${${String(holder.seq)}.payload.constraint}` })]), turn([])]);
    await admitted(runner);
    holder.seq = (await runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "/usr/bin/cat" } })).seq;
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "integrity_floor" });
    const call = h.entries().filter((entry) => entry.kind === "capability_call").map(h.payload).at(-1);
    expect(call?.["unresolved"]).toEqual([expect.objectContaining({ argument: "program", message: expect.stringContaining("D-360") })]);
    expect(h.entries().filter((entry) => entry.kind === "capability_result")).toEqual([]);
  });

  it("quotes the payload into the context, and a call using it as an instruction parks integrity_floor", async () => {
    // The steer lands before the first turn (next_turn); in that turn the model uses its payload as the program.
    const { runner, provider } = h.runner([turn([shellRun([{ slot: "notes" }], "/usr/bin/rm")]), turn([])]);
    await admitted(runner);
    await runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "/usr/bin/rm" } });
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "integrity_floor" });
    const context = h.entries().filter((entry) => entry.kind === "note").map((entry) => ({ entry, payload: h.payload(entry) })).find(({ payload }) => payload["type"] === "context" && JSON.stringify(payload["item"]).includes("/usr/bin/rm"));
    expect(context?.payload["data_class"]).toMatchObject({ integrity: "derived" });
    expect(JSON.stringify(provider.requests[0])).toContain('"constraint":"/usr/bin/rm"');
    expect(h.entries().filter((entry) => entry.kind === "steer").map((entry) => entry.data_class.integrity)).toEqual(["derived"]);
  });
});

describe("D-358: an objective change on a task with an admitted criterion parks steer_conflict", () => {
  // proves §6.2 steer_conflict, D-358: an amend_objective for a task whose criterion was admitted parks steer_conflict
  // rather than change what done means under the criterion; it is not applied
  it("parks steer_conflict for an objective change under a criterion", async () => {
    const { runner } = h.runner([turn([]), turn([])]);
    await admitted(runner, { criterion: OPERATOR_CRITERION, verification: "command_exit", grants: ["grant-1"] });
    await runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "amend_objective", objective: "something else" }, timing: "next_turn" });
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "steer_conflict" });
    expect(notes("steer_applied")).toEqual([]);
  });

  // proves §7.3 abort: an abort (next_turn) from the console ends the task aborted
  it("ends the task aborted on an abort steer", async () => {
    const { runner } = h.runner([turn([]), turn([])]);
    await admitted(runner);
    await runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "abort", reason: "not needed" } });
    expect(await runner.run("task-1")).toMatchObject({ state: "aborted" });
    expect(notes("steer_applied")).toEqual([expect.objectContaining({ intent: "abort" })]);
  });
});

describe("D-359: steers survive a restart, and a pending steer is part of what the screen decides from", () => {
  // proves §7.4 rule 2, §3.4.5, D-359: a grant a steer removed stays removed after the runner restarts (a restart never
  // widens a task's authority); a steer accepted while the task was parked is still pending after a restart, and lands
  // when it resumes
  it("keeps a steer's removal and a pending steer across a restart", async () => {
    // The provider fails on the first turn: the steer has landed, and the task parks routing_unavailable.
    const failing = h.runner([() => Promise.reject(new Error("the provider is unavailable")), turn([]), turn([])]);
    await failing.runner.admit(request({ id: "task-2", grants: ["grant-1", "grant-2"], constants: NOTES }));
    await failing.runner.steer(surfaces, consoleId, { target_task: "task-2", payload: { intent: "narrow_authority", remove_grants: ["grant-2"] } });
    expect(await failing.runner.run("task-2")).toMatchObject({ state: "parked", reason: "routing_unavailable" });
    expect(failing.runner.task("task-2")?.grants).toEqual(["grant-1"]);
    // While it is parked, another steer is accepted.
    await failing.runner.steer(surfaces, consoleId, { target_task: "task-2", payload: { intent: "add_constraint", constraint: "read only the notes" } });
    failing.runner.close();
    const restarted = h.runner([turn([]), turn([])]);
    expect(await restarted.runner.resume("task-2")).toMatchObject({ state: "complete_unverified" });
    expect(restarted.runner.task("task-2")?.grants).toEqual(["grant-1"]);
    expect(notes("steer_applied", "task-2").map((n) => n["intent"])).toEqual(["narrow_authority", "add_constraint"]);
    expect(JSON.stringify(restarted.provider.requests[0])).toContain("read only the notes");
  });

  // proves D-354, D-359: a task whose pending steer would park it before its next model turn (here: secret material its
  // provider may not hold) is offered no Override, and one sent is refused with that reason
  it("offers no Override while a pending steer would park the task before its next model turn", async () => {
    const held = { ...PROFILE, conversation_state: "server_held" as const, turn_control: "client" as const };
    const { runner } = h.runner([() => Promise.reject(new Error("the provider is unavailable")), turn([])], { profile: held });
    await admitted(runner);
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "routing_unavailable" });
    const secretConsole = surfaces.open("console", "operator", { journal_read: true }).id;
    surfaces.read(secretConsole, { sensitivity: "secret", integrity: "operator" }, { record: "task-elsewhere", read: "test" });
    await runner.steer(surfaces, secretConsole, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "x" } });
    const park = h.entries().filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
    const shown = runner.presentPark("task-1", park);
    expect(shown.override).toMatchObject({ offered: false, why: expect.stringContaining("D-359") });
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: park, risk_hash: "sha256:none", justification: "x" })).rejects.toThrow(/D-359/);
  });

  // proves §8.3, §7.8, D-359: a task parked where it is never resumed (integrity_floor) accepts no steer: it would never land
  it("refuses a steer for a task parked where it is never resumed", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }], "/usr/bin/cat")])]);
    await admitted(runner);
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "integrity_floor" });
    await expect(runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "x" } })).rejects.toThrow(/never resumed/);
  });
});

describe("D-360: a steer is usable only once applied, and never lands on a task being closed", () => {
  // proves §7.7, §7.3, D-360 (review round 2 of PR #79): a checkpoint steer carrying secret material, into a task whose
  // provider may not hold it, cannot reach the task through a reference to its entry before it is due: the reference
  // does not resolve, nothing secret is read, and the task's floor does not rise
  it("never lets a call bind a steer's entry, so its content cannot arrive before its routing check", async () => {
    const held = { ...PROFILE, conversation_state: "server_held" as const, turn_control: "client" as const };
    const holder: { seq?: number } = {};
    const { runner } = h.runner([() => turn([shellRun([{ ref: `\${${String(holder.seq)}.payload.constraint}` }])]), turn([])], { profile: held });
    await admitted(runner);
    const secretConsole = surfaces.open("console", "operator", { journal_read: true }).id;
    surfaces.read(secretConsole, { sensitivity: "secret", integrity: "operator" }, { record: "task-elsewhere", read: "test" });
    holder.seq = (await runner.steer(surfaces, secretConsole, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "/work/project/notes.txt" }, timing: "checkpoint" })).seq;
    await runner.run("task-1");
    const call = h.entries().filter((entry) => entry.kind === "capability_call").map(h.payload).at(-1);
    expect(call?.["unresolved"]).toEqual([expect.objectContaining({ message: expect.stringContaining("D-360") })]);
    expect(h.entries().filter((entry) => entry.kind === "capability_result")).toEqual([]);
    expect(notes("sensitivity_floor")).toEqual([]);
    expect(runner.task("task-1")?.sensitivity_floor).toBe("internal");
  });

  // proves D-358, D-360 (review round 2 of PR #79): a steer sent while the verifier is deciding the task's closure is
  // refused and journalled, so the task never closes over a steer it accepted
  it("refuses a steer while the task's closure is being verified", async () => {
    // An adapter that, while the verifier's command (cat done.txt) is being planned, has the console send an abort: the
    // task's closure is being decided at that very moment.
    const holder: { send?: () => void; refused?: string } = {};
    h.cleanup();
    h = await harness({
      id: WORKLOAD_EXECFILE,
      plan: (call) => {
        if ((call["argv"] as readonly unknown[]).map(String).includes("done.txt")) holder.send?.();
        return standInAdapter.plan(call);
      },
    });
    h.grants.add(grant({ id: "grant-2" }));
    surfaces = new Surfaces(h.layer);
    consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
    const { runner } = h.runner([turn([])]);
    holder.send = async () => {
      try {
        await runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "abort", reason: "stop" } });
        holder.refused = "accepted";
      } catch (error: unknown) {
        holder.refused = error instanceof Error ? error.message : String(error);
      }
    };
    await admitted(runner, { criterion: OPERATOR_CRITERION, verification: "command_exit", grants: ["grant-1"] });
    const outcome = await runner.run("task-1");
    expect(holder.refused).toMatch(/verifier is deciding its closure/);
    expect(outcome.state).toBe("verified");
    expect(h.entries().filter((entry) => entry.kind === "steer")).toEqual([]);
    expect(notes("steer_refused")).toEqual([expect.objectContaining({ why: expect.stringContaining("D-360") })]);
  });
});

describe("D-361: nothing of a steer reaches the task but its applied context item", () => {
  // proves §7.5, §7.7, D-361 (review round 3 of PR #79): a refused steer's note quotes nothing of the request (a key
  // naming a secret is not written), and no steer note (refused, applied, dropped) is a value a call can bind
  it("quotes nothing of a refused request, and no steer note can be bound", async () => {
    const holder: { seqs: number[] } = { seqs: [] };
    // At the first turn the steer has landed: the model binds the refusal note's text and the applied note's intent.
    const appliedSeq = (): number => h.entries().find((entry) => entry.kind === "note" && h.payload(entry)["type"] === "steer_applied")?.seq ?? -1;
    const { runner } = h.runner([() => turn([shellRun([{ ref: `\${${String(holder.seqs[0])}.why}` }, { ref: `\${${String(appliedSeq())}.intent}` }])]), turn([])]);
    await admitted(runner);
    const secretConsole = surfaces.open("console", "operator", { journal_read: true }).id;
    surfaces.read(secretConsole, { sensitivity: "secret", integrity: "untrusted" }, { record: "task-elsewhere", read: "test" });
    await expect(runner.steer(surfaces, secretConsole, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "x" }, "THE-SECRET-LAUNCH-CODE-4711": true })).rejects.toThrow(/not a steer/);
    const refused = h.entries().filter((entry) => entry.kind === "note" && h.payload(entry)["type"] === "steer_refused");
    expect(JSON.stringify(refused.map(h.payload))).not.toContain("THE-SECRET");
    holder.seqs.push(refused[0]?.seq ?? -1);
    await runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "y" } });
    await runner.run("task-1").catch(() => undefined);
    const applied = h.entries().find((entry) => entry.kind === "note" && h.payload(entry)["type"] === "steer_applied");
    expect(applied).toBeDefined();
    const call = h.entries().filter((entry) => entry.kind === "capability_call").map(h.payload).at(-1);
    expect(call?.["unresolved"]).toEqual([expect.objectContaining({ message: expect.stringContaining("D-361") }), expect.objectContaining({ message: expect.stringContaining("steer_applied note") })]);
    expect(h.entries().filter((entry) => entry.kind === "capability_result")).toEqual([]);
  });
});

describe("D-362: a restart finds the same checkpoints the running task had", () => {
  // proves §3.4.5, D-066, D-358, D-362 (review round 4 of PR #79): a claim of done is a safe checkpoint, read from the
  // journal itself; a checkpoint steer due at that claim, still pending when the task parked on another steer, is due
  // again after a restart, exactly as without one: the narrowing lands before the model's next call, and the call made
  // then runs under no grant (it parks awaiting_grant), with no result, restart or not
  it("lands the same pending steer at the same point with and without a restart", async () => {
    const outcomes: unknown[] = [];
    for (const restart of [false, true]) {
      h.cleanup();
      h = await harness();
      surfaces = new Surfaces(h.layer);
      consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
      const holder: { runner?: Runner } = {};
      const first = h.runner([
        async () => {
          await holder.runner?.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "amend_objective", objective: "something else" } });
          await holder.runner?.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "narrow_authority", remove_grants: ["grant-1"] }, timing: "checkpoint" });
          return turn([]);
        },
        turn([shellRun([{ slot: "notes" }])]),
        turn([]),
      ]);
      holder.runner = first.runner;
      const ok = await first.runner.admit(request({ grants: ["grant-1"], constants: NOTES, criterion: OPERATOR_CRITERION, verification: "command_exit" }));
      if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
      expect(await first.runner.run("task-1")).toMatchObject({ state: "parked", reason: "steer_conflict" });
      const parkedAt = h.entries().filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
      let runner = first.runner;
      if (restart) {
        first.runner.close();
        runner = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([])]).runner;
      }
      outcomes.push(await runner.resume("task-1"));
      // No call of the model's ran after the park (the verifier's baseline calls ran before the first turn).
      expect(h.entries().filter((entry) => entry.kind === "capability_result" && entry.seq > parkedAt), `restart: ${String(restart)}`).toEqual([]);
      expect(notes("steer_applied").map((n) => n["intent"]), `restart: ${String(restart)}`).toEqual(["narrow_authority"]);
    }
    expect(outcomes[1]).toEqual(outcomes[0]);
    expect(outcomes[0]).toMatchObject({ state: "parked", reason: "awaiting_grant" });
  });
});

describe("D-408: a steer for a task that can never run again is refused, and the refusal journalled", () => {
  // proves §7.4 rule 4, D-357, D-389, D-408 (review round 9 of PR #79): a steer sent from the principal's console to a
  // parked task that can never run again (stopped for good, or past its time limit), on a park that is overridable, is
  // refused with the plan's own words, and the refusal is journalled in the task's record; nothing of the steer enters
  // it, and the task never receives it
  for (const [name, end, why] of [
    ["stopped for good", (): void => h.layer.session("task-1")?.stop("anchor_unavailable"), /the task is stopped for good/],
    ["past its time limit", (): void => void (h.now.value = new Date(h.now.value.getTime() + 2 * 24 * 60 * 60 * 1000)), /TTL has expired, so it never runs again/],
  ] as const) {
    it(`refuses and journals a steer for a parked task ${name}`, async () => {
      writeWork({ "/work/elsewhere/x.txt": "x\n" });
      const { runner } = h.runner([turn([shellRun([{ slot: "outside" }])]), turn([])]);
      await admitted(runner, { constants: { ...NOTES, outside: { value: "/work/elsewhere/x.txt" } } });
      expect((await runner.run("task-1")).reason).toBe("scope_violation");
      end();
      // A console opened now (a surface lives for its own time limit).
      const now = surfaces.open("console", "operator", { journal_read: true }).id;
      await expect(runner.steer(surfaces, now, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "keep it short" } })).rejects.toThrow(why);
      expect(notes("steer_refused")).toEqual([expect.objectContaining({ type: "steer_refused", surface: now, why: expect.stringMatching(why) })]);
      expect(h.entries().filter((entry) => entry.kind === "steer")).toEqual([]);
    });
  }
});

describe("D-409: a steer for a task whose record is broken is refused, and recorded in the runner's own record", () => {
  // proves §7.4 rule 4, D-357, D-409 (round 10 of PR #79, F2): a steer for a task whose own record no longer verifies is
  // refused with the plan's words, and, its record unable to take the note, the refusal is recorded in the runner's own
  // record, naming the task
  it("records the refusal in the runner's own record", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([])]);
    await admitted(runner);
    await runner.run("task-1");
    appendFileSync(entriesFile(h.journal.root, "task-1"), '{"forged":true}\n');
    await expect(runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "add_constraint", constraint: "keep it short" } })).rejects.toThrow(/does not verify/);
    expect(h.entries(RUNNER_RECORD).map(h.payload)).toContainEqual(expect.objectContaining({ type: "steer_refused", task: "task-1", surface: consoleId, why: expect.stringContaining("does not verify") }));
  });
});

