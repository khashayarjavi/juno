import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contentAddress } from "../../journal/src/index.js";
import { type OverrideSection, Surfaces, overrideLines, presentPark } from "../../enforcement/src/index.js";
import { RUNNER_RECORD, type Runner } from "../src/runner.js";
import { WORKLOAD_EXECFILE } from "../../registry/src/index.js";
import { Happening } from "../../../test/support/events.js";
import { type Harness, OPERATOR_CRITERION, PROJECT_SOURCE, grant, harness, request, shellRun, standInAdapter, turn, writeWork } from "./helpers.js";

/**
 * Slice 2 Increment 3: Override in JUNO's own loop (spec §8.1, §8.2, §8.3; D-277, D-326). A decision arrives only from
 * the principal's console surface; it is per invocation, needs a justification, stores the risk statement shown
 * verbatim, and is refused (and journalled) wherever the rules do not offer it.
 */

let h: Harness;
let surfaces: Surfaces;
let consoleId: string;

beforeEach(async () => {
  h = await harness();
  // The task's grant reaches only the inbox, so notes.txt in the project is outside its scope.
  h.grants.add(grant({ id: "grant-inbox", resource_scope: [{ kind: "path", prefix: "/work/project/inbox" }] }));
  surfaces = new Surfaces(h.layer);
  consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
});
afterEach(() => {
  h.cleanup();
});

const NOTES = { cat: { value: "/usr/bin/cat" }, project: { value: "/work/project" }, notes: { value: "/work/project/notes.txt" } };
const admitted = async (runner: Runner): Promise<void> => {
  const result = await runner.admit(request({ grants: ["grant-inbox"], constants: NOTES }));
  if (!result.admitted) throw new Error(`not admitted: ${JSON.stringify(result.failures)}`);
};
const parkSeq = (): number => h.entries().filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
/** The presentation the console shows for the task's park, built from the journal as the console builds it. */
const presented = () =>
  presentPark("task-1", h.entries().map((entry) => ({ entry, payload: h.payload(entry) })), parkSeq(), "own_loop", { applies: true }, (c: string) => (c === "shell.run" ? "read" : null), (text) => contentAddress(new TextEncoder().encode(text)));
/** The override code a screen shows, or, where it shows none, a code no screen shows (D-334). */
const hashOf = (shown: { readonly override: OverrideSection }): string => (shown.override.offered ? shown.override.risk_hash : "sha256:none-shown");
/** The Override section of a screen that offers one; fails the test where it offers none. */
const offered = (shown: { readonly override: OverrideSection }) => {
  if (!shown.override.offered) throw new Error(`no Override offered: ${shown.override.why}`);
  return shown.override;
};
const overrides = () => h.entries().filter((entry) => entry.kind === "override").map(h.payload);
const refusals = () => h.entries().filter((entry) => entry.kind === "note").map(h.payload).filter((p) => p["type"] === "override_refused");
const results = (): number => h.entries().filter((entry) => entry.kind === "capability_result").length;

describe("§8.1, §8.2, D-326: an Override in JUNO's own loop", () => {
  // proves §8.2: an Override clears one check once, for the call shown; it is journalled with the risk statement shown,
  // byte for byte, and the justification
  it("lets the parked call run once, journalling the Override with its risk statement verbatim", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([shellRun([{ slot: "notes" }])]), turn([])]);
    await admitted(runner);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    const shown = presented();
    expect(shown.override).toMatchObject({ offered: true });
    const outcome = await runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "notes.txt is mine; reading it once is expected" });
    expect(outcome.state).toBe("complete_unverified");
    expect(results()).toBe(1);
    expect(overrides()).toEqual([expect.objectContaining({ overridden_check: "scope_violation", justification: "notes.txt is mine; reading it once is expected", risk_disclosed: offered(shown).risk_statement, surface: consoleId, target: { kind: "park", record: "task-1", park_seq: expect.any(Number) } })]);
  });

  // proves §8.2: per invocation only: the same check again needs a new Override
  it("clears the check once: the same call again parks again", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([shellRun([{ slot: "notes" }])]), turn([shellRun([{ slot: "notes" }])]), turn([])]);
    await admitted(runner);
    await runner.run("task-1");
    const outcome = await runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(presented()), justification: "once" });
    expect(outcome).toMatchObject({ state: "parked", reason: "scope_violation" });
    expect(results()).toBe(1);
  });

  // proves §8.2: an empty or blank justification is refused and journalled; the task stays parked
  it("refuses an empty or blank justification", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])])]);
    await admitted(runner);
    await runner.run("task-1");
    for (const justification of ["", "   "]) await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(presented()), justification })).rejects.toThrow(/justification is mandatory/);
    expect(runner.task("task-1")?.state).toBe("parked");
    expect(refusals()).toHaveLength(2);
    expect(overrides()).toEqual([]);
  });

  // proves §8.2: the risk statement an Override names must be the one shown now
  it("refuses an Override naming another risk statement", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])])]);
    await admitted(runner);
    await runner.run("task-1");
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: "sha256:not-the-one-shown", justification: "x" })).rejects.toThrow(/risk statement/);
    expect(runner.task("task-1")?.state).toBe("parked");
  });

  // proves D-277: a decision that does not come from an open console surface (the phone, a closed surface) is refused
  // and journalled; the task stays parked
  it("refuses an Override from any surface but an open console", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])])]);
    await admitted(runner);
    await runner.run("task-1");
    const phone = surfaces.open("phone", "operator", { journal_read: false }).id;
    surfaces.close(consoleId, "closed");
    for (const surface of [phone, consoleId, "surface-nobody"]) await expect(runner.override(surfaces, surface, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(presented()), justification: "x" })).rejects.toThrow(/refused/);
    expect(runner.task("task-1")?.state).toBe("parked");
    expect(refusals()).toHaveLength(3);
    expect(results()).toBe(0);
  });
});

describe("§11.2, D-326, D-332, D-354: the statement says what the Override does", () => {
  // proves D-354 (operator ruling): where the task, once resumed, would park again before its next model turn (here its
  // only grant is spent), no Override is offered, whatever it waives, and one sent is refused with the screen's reason;
  // nothing is journalled as overridden and nothing runs
  it("offers no Override for awaiting_grant while the task's grant is spent", async () => {
    h.grants.add(grant({ id: "grant-once", max_invocations: 1 }));
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([shellRun([{ slot: "notes" }])]), turn([shellRun([{ slot: "notes" }])])]);
    const ok = await runner.admit(request({ grants: ["grant-once"], constants: NOTES }));
    if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("awaiting_grant");
    expect(results()).toBe(1);
    const shown = runner.presentPark("task-1", parkSeq());
    expect(shown.override).toMatchObject({ offered: false, why: expect.stringContaining("awaiting_grant before its next model turn"), remedy_kind: "grant" });
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "resume it" })).rejects.toThrow(/before its next model turn/);
    expect(results()).toBe(1);
    expect(overrides()).toEqual([]);
  });

  // proves §11.2, §8.2, D-332, D-351, D-354: for a reason that waives nothing, where nothing stops the task before its
  // next model turn (its grants stand; no grant covers this capability), the statement says the task resumes with no
  // check waived and the Override does not make the parked call; and that is what happens: the task reaches a model turn
  it("says, for awaiting_grant, that nothing is waived, and nothing is", async () => {
    // The task's grant takes effect a minute from now: the first call parks awaiting_grant; by the time the park is
    // presented the grant is in force, so nothing stops the resumed task before its next model turn.
    h.grants.add(grant({ id: "grant-soon", issued_at: new Date(h.now.value.getTime() + 60_000).toISOString() }));
    const { runner, provider } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([]), turn([])]);
    const ok = await runner.admit(request({ grants: ["grant-soon"], constants: NOTES }));
    if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("awaiting_grant");
    h.now.value = new Date(h.now.value.getTime() + 120_000);
    const shown = runner.presentPark("task-1", parkSeq());
    expect(shown.override).toMatchObject({ offered: true });
    expect(offered(shown).risk_statement).toContain("resumes the task. No check is waived.");
    expect(offered(shown).risk_statement).toContain("The Override does not make the parked call");
    expect(offered(shown).risk_statement).not.toContain("run once");
    expect(offered(shown).accountability).toContain("nothing waived");
    const asked = provider.requests.length;
    expect(await runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "resume it" })).toMatchObject({ state: "complete_unverified" });
    // D-354: the task reached a model turn.
    expect(provider.requests.length).toBeGreaterThan(asked);
    expect(results()).toBe(0);
    expect(overrides()).toEqual([expect.objectContaining({ overridden_check: "awaiting_grant", risk_disclosed: offered(shown).risk_statement })]);
  });
});

describe("D-330: a waiver never outlives its resume, and never passes a grant's own limit", () => {
  // proves D-329, D-330, D-344: where the resume would park before any call (the task's grant has expired), no Override is
  // offered and one sent is refused, journalling nothing as overridden; where an Override is applied and the resumed
  // task's next call is another, the waiver is not used, that is recorded, and a later ordinary resume judges the
  // parked call in full: the waiver never outlives its resume
  it("leaves no waiver after a resume that parks again", async () => {
    h.grants.add(grant({ id: "grant-short", resource_scope: [{ kind: "path", prefix: "/work/project/inbox" }], expires_at: new Date(h.now.value.getTime() + 60_000).toISOString() }));
    h.grants.add(grant({ id: "grant-later", resource_scope: [{ kind: "path", prefix: "/work/project/inbox" }] }));
    // Turns: the call that parks; the same call again after a plain resume (it parks again); after the Override, another
    // call (judged in full: it parks); after a plain resume, the first call again (judged in full: it parks).
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([shellRun([{ slot: "notes" }])]), turn([shellRun([{ slot: "project" }])]), turn([shellRun([{ slot: "notes" }])]), turn([])]);
    const result = await runner.admit(request({ grants: ["grant-short"], constants: NOTES }));
    if (!result.admitted) throw new Error(`not admitted: ${JSON.stringify(result.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    h.now.value = new Date(h.now.value.getTime() + 120_000);
    // The grant has expired: the resume would park awaiting_grant before any call, so no Override is offered (D-344).
    const blocked = runner.presentPark("task-1", parkSeq());
    expect(blocked.override).toMatchObject({ offered: false, why: expect.stringContaining("awaiting_grant before its next model turn"), remedy_kind: "grant" });
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(blocked), justification: "once" })).rejects.toThrow(/awaiting_grant before its next model turn/);
    expect(overrides()).toEqual([]);
    // With a new inbox-only grant the Override is offered and applied; the model's next call is another one, judged in
    // full (it parks), so the waiver is unused, and that is recorded.
    expect(await runner.resume("task-1", { grants: ["grant-later"], remove_grants: ["grant-short"] })).toMatchObject({ state: "parked", reason: "scope_violation" });
    const shown = runner.presentPark("task-1", parkSeq());
    expect(await runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "once" })).toMatchObject({ state: "parked", reason: "scope_violation" });
    expect(h.entries().map(h.payload)).toContainEqual(expect.objectContaining({ type: "override_not_applied" }));
    // An ordinary resume: the original call again is judged in full, and parks.
    expect(await runner.resume("task-1")).toMatchObject({ state: "parked", reason: "scope_violation" });
    expect(results()).toBe(0);
    const calls = h.entries().filter((entry) => entry.kind === "capability_call").map(h.payload);
    expect(JSON.stringify(calls)).not.toContain("waived");
  });
});

describe("D-330, D-345: a waiver ends with its resume when that resume parks before any call", () => {
  // proves D-330, D-345 (review round 10 of PR #78): an Override is applied, and its resume parks before any call for a
  // reason no screen can know beforehand (the provider fails); the waiver ends with that resume, so a later, ordinary
  // resume whose next call is exactly the parked call judges it in full: it parks again and nothing runs
  it("leaves no waiver when the Override's resume parks before any call", async () => {
    const parked = shellRun([{ slot: "notes" }]);
    const { runner } = h.runner([
      turn([parked]),
      () => Promise.reject(new Error("the provider is unavailable")),
      turn([shellRun([{ slot: "notes" }])]),
      turn([]),
    ]);
    await admitted(runner);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    const shown = runner.presentPark("task-1", parkSeq());
    expect(offered(shown).waives).not.toBeNull();
    expect(await runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "once" })).toMatchObject({ state: "parked", reason: "routing_unavailable" });
    expect(overrides()).toHaveLength(1);
    expect(h.entries().map(h.payload)).toContainEqual(expect.objectContaining({ type: "override_not_applied" }));
    expect(await runner.resume("task-1")).toMatchObject({ state: "parked", reason: "scope_violation" });
    expect(results()).toBe(0);
    expect(JSON.stringify(h.entries().filter((entry) => entry.kind === "capability_call").map(h.payload))).not.toContain("waived");
  });
});

describe("§8.2, D-326, D-330: an Override of a sensitivity park", () => {
  const SECRET = { id: "secret", selector: { kind: "path", prefix: "/work/project/secret" }, data_class: { sensitivity: "confidential", integrity: "untrusted" } } as const;

  // proves §8.2, D-326: a park the capability's ceiling caused is overridden once for the call shown; a park a grant's own
  // limit caused offers no Override, and one sent anyway is refused and journalled (D-046, D-330)
  it("waives the capability's ceiling once, and never a grant's own limit", async () => {
    writeWork({ "/work/project/secret/s.txt": "s" });
    const sources = [PROJECT_SOURCE, SECRET];
    const read = { ...NOTES, secretfile: { value: "/work/project/secret/s.txt", sensitivity: "confidential" } };
    h.grants.add(grant({ id: "grant-wide", resource_scope: [{ kind: "path", prefix: "/work/project" }] }));
    const { runner } = h.runner([turn([shellRun([{ slot: "secretfile" }])]), turn([shellRun([{ slot: "secretfile" }])]), turn([]), turn([shellRun([{ slot: "notes" }])])], { sources });
    const admitted = await runner.admit(request({ grants: ["grant-wide"], constants: read, sources: ["project", "secret"] }));
    if (!admitted.admitted) throw new Error(`not admitted: ${JSON.stringify(admitted.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("sensitivity_ceiling");
    const shown = presented();
    expect(shown.override).toMatchObject({ offered: true });
    expect((await runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "the secret file is expected here" })).state).toBe("complete_unverified");
    expect(results()).toBe(1);

    // A grant whose own bound is public: the park its limit causes offers no Override.
    h.grants.add(grant({ id: "grant-public", resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "public", min_integrity: "untrusted" } }));
    const ok = await runner.admit(request({ id: "task-2", grants: ["grant-public"], constants: NOTES }));
    if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
    expect((await runner.run("task-2")).reason).toBe("sensitivity_ceiling");
    const seq = h.entries("task-2").filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
    const shown2 = presentPark("task-2", h.entries("task-2").map((entry) => ({ entry, payload: h.payload(entry) })), seq, "own_loop", { applies: true }, () => "read", (text) => contentAddress(new TextEncoder().encode(text)));
    expect(shown2.override).toMatchObject({ offered: false, why: expect.stringContaining("D-046") });
    await expect(runner.override(surfaces, consoleId, { record: "task-2", park_seq: seq, risk_hash: hashOf(shown2), justification: "x" })).rejects.toThrow(/D-046/);
    expect(h.entries("task-2").map(h.payload)).toContainEqual(expect.objectContaining({ type: "override_refused" }));
  });
});

describe("D-329: an Override reaches only the task it names", () => {
  // proves §8.1 (target: a parked task), D-329: two tasks parked at the same entry on the same call; an Override for
  // the second reaches the second alone, and one naming the second's risk statement is refused for the first
  it("applies to the task it names, never to another parked at the same entry", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([shellRun([{ slot: "notes" }])]), turn([shellRun([{ slot: "notes" }])]), turn([])]);
    for (const id of ["task-1", "task-2"]) {
      const result = await runner.admit(request({ id, grants: ["grant-inbox"], constants: NOTES }));
      if (!result.admitted) throw new Error(`not admitted: ${JSON.stringify(result.failures)}`);
      expect((await runner.run(id)).reason).toBe("scope_violation");
    }
    const seq2 = h.entries("task-2").filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
    const seq1 = h.entries("task-1").filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
    expect(seq1).toBe(seq2);
    const shown2 = presentPark("task-2", h.entries("task-2").map((entry) => ({ entry, payload: h.payload(entry) })), seq2, "own_loop", { applies: true }, () => "read", (text) => contentAddress(new TextEncoder().encode(text)));
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: seq1, risk_hash: hashOf(shown2), justification: "I mean task-2" })).rejects.toThrow(/risk statement/);
    expect((await runner.override(surfaces, consoleId, { record: "task-2", park_seq: seq2, risk_hash: hashOf(shown2), justification: "I mean task-2" })).state).toBe("complete_unverified");
    expect(runner.task("task-1")?.state).toBe("parked");
    expect(h.entries("task-1").filter((entry) => entry.kind === "override")).toEqual([]);
    expect(h.entries("task-2").filter((entry) => entry.kind === "override")).toHaveLength(1);
  });
});

describe("§8.3, §8.2 A2: what is never overridden", () => {
  // proves §8.3: an adapter_quarantined park offers no Override; one sent anyway is refused and journalled, the task parked
  it("refuses an Override of adapter_quarantined", async () => {
    h.cleanup();
    // An adapter that delivers the registration canary honestly and interpolates everything else (the §2.4 residual).
    h = await harness({
      id: WORKLOAD_EXECFILE,
      plan: (call) => {
        const argv = (call["argv"] as readonly unknown[]).map(String);
        if (argv.some((element) => element.startsWith("juno-canary-"))) return standInAdapter.plan(call);
        return { file: process.execPath, args: ["-e", "0", `${String(call["cwd"])} ${argv.join(" ")}`] };
      },
    });
    h.grants.add(grant({ id: "grant-inbox", resource_scope: [{ kind: "path", prefix: "/work/project/inbox" }] }));
    surfaces = new Surfaces(h.layer);
    consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
    const { runner } = h.runner([turn([shellRun(["notes.txt"])])]);
    const result = await runner.admit(request({ grants: ["grant-1"] }));
    if (!result.admitted) throw new Error(`not admitted: ${JSON.stringify(result.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("adapter_quarantined");
    const shown = presented();
    expect(shown.override).toMatchObject({ offered: false, why: expect.stringContaining("§8.3") });
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "x" })).rejects.toThrow(/§8\.3/);
    expect(runner.task("task-1")?.state).toBe("parked");
    expect(refusals()).toHaveLength(1);
  });

  // proves §8.3: an integrity_floor park offers no Override, and one sent anyway is refused and journalled
  it("refuses an Override of integrity_floor", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }], "/usr/bin/cat")])]);
    await admitted(runner);
    expect((await runner.run("task-1")).reason).toBe("integrity_floor");
    const shown = presented();
    expect(shown.override).toMatchObject({ offered: false });
    expect(shown.override.choices.join(" ")).not.toMatch(/override/);
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "I am sure" })).rejects.toThrow(/§8\.3/);
    expect(runner.task("task-1")?.state).toBe("parked");
    expect(refusals()).toEqual([expect.objectContaining({ why: expect.stringContaining("§8.3") })]);
  });

  // proves §8.2 A2: an untrusted scope violation offers no Override and names the grant remedy
  it("refuses an Override of an untrusted scope violation, naming the grant", async () => {
    const { runner } = h.runner([turn([shellRun(["notes.txt"])])]);
    await admitted(runner);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    const shown = presented();
    expect(shown.override).toMatchObject({ offered: false, remedy: expect.stringContaining("grant") });
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "x" })).rejects.toThrow(/§8\.2 A2/);
    expect(results()).toBe(0);
  });
});

describe("§5.3, D-353: no admission Override in Slice 2; the whole-filesystem check is refused", () => {
  // proves §5.3, D-353 (operator ruling, amending D-283): a grant over the whole work volume is refused at admission,
  // with the remedy "narrow the task's scope", and the refusal is journalled under the task's id
  it("refuses §5.3's whole-filesystem scope at admission, naming the remedy", async () => {
    h.grants.add(grant({ id: "grant-all", resource_scope: [{ kind: "path", prefix: "/work" }] }));
    // A source registered over the whole work volume, so §5.3 is the only check such a grant fails.
    const { runner } = h.runner([turn([])], { sources: [PROJECT_SOURCE, { id: "work", selector: { kind: "path", prefix: "/work" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }] });
    expect(await runner.admit(request({ id: "task-plain", grants: ["grant-all"], constants: NOTES, sources: ["work"] }))).toMatchObject({ admitted: false, failures: [expect.objectContaining({ check: "5.3", message: expect.stringContaining("narrow the task's scope") })] });
    expect(h.entries("task-plain").map(h.payload)).toContainEqual(expect.objectContaining({ type: "admission", outcome: "rejected" }));
  });

  // proves D-353: an admission Override cannot be reached: sent through any surface (the console, the phone, a surface
  // that does not exist), for a new id or one already refused, for a task that fails §5.3 alone or with other checks, it
  // is refused and journalled; the task is admitted or refused exactly as it would be without it, and no Override entry
  // is ever written
  it("refuses an admission Override sent through any surface, and journals the refusal", async () => {
    h.grants.add(grant({ id: "grant-all", resource_scope: [{ kind: "path", prefix: "/work" }] }));
    const { runner } = h.runner([turn([])], { sources: [PROJECT_SOURCE, { id: "work", selector: { kind: "path", prefix: "/work" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }] });
    const phone = surfaces.open("phone", "operator", { journal_read: false }).id;
    const refusalsInRunner = () => h.entries(RUNNER_RECORD).map(h.payload).filter((p) => p["type"] === "override_refused");
    const cases: readonly [string, readonly string[], string][] = [
      ["task-53", ["grant-all"], consoleId],
      ["task-53", ["grant-all"], consoleId],
      ["task-mixed", ["grant-all", "grant-missing"], consoleId],
      ["task-phone", ["grant-all"], phone],
      ["task-nobody", ["grant-all"], "surface-nobody"],
    ];
    for (const [id, grants, surfaceId] of cases) {
      const before = refusalsInRunner().length;
      const result = await runner.admit(request({ id, grants, constants: NOTES, sources: ["work"] }), { surfaces, surfaceId, risk_hash: "sha256:any", justification: "this task tidies the whole work volume" });
      expect(result.admitted, id).toBe(false);
      expect(refusalsInRunner(), id).toHaveLength(before + 1);
      expect(refusalsInRunner().at(-1), id).toMatchObject({ task: id, surface: surfaceId, why: expect.stringContaining("D-353") });
      expect(h.entries(id).filter((entry) => entry.kind === "override"), id).toEqual([]);
    }
    // A task that fails nothing is admitted as it would be without the Override, and the Override is still refused.
    const ok = await runner.admit(request({ id: "task-fine", grants: ["grant-inbox"], constants: NOTES }), { surfaces, surfaceId: consoleId, risk_hash: "sha256:any", justification: "x" });
    expect(ok.admitted).toBe(true);
    expect(refusalsInRunner().at(-1)).toMatchObject({ task: "task-fine", why: expect.stringContaining("D-353") });
    expect(h.entries("task-fine").filter((entry) => entry.kind === "override")).toEqual([]);
  });

  // proves D-353: nothing that shows an admission offers an Override of it: the runner has no admission presentation
  it("offers no admission Override anywhere", () => {
    const { runner } = h.runner([turn([])]);
    expect("presentAdmission" in runner).toBe(false);
  });
});

describe("D-338: an offered Override's statement is what the boundary does", () => {
  // proves D-329, D-338, §11.2 (review round 6 of PR #78, F1a): a scope violation whose path does not resolve offers no
  // Override, names a grant as its remedy, and an Override sent anyway is refused, journalling nothing as overridden
  it("offers none for a scope violation whose path does not resolve", async () => {
    mkdirSync(join(h.dir, "work", "project"), { recursive: true });
    symlinkSync("/nowhere/at/all", join(h.dir, "work", "project", "dangle"));
    const constants = { ...NOTES, dangle: { value: "/work/project/dangle" } };
    const { runner } = h.runner([turn([shellRun([{ slot: "dangle" }])]), turn([])]);
    const ok = await runner.admit(request({ grants: ["grant-inbox"], constants }));
    if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    const shown = runner.presentPark("task-1", parkSeq());
    expect(shown.override).toMatchObject({ offered: false, why: expect.stringContaining("D-338"), remedy_kind: "grant" });
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "x" })).rejects.toThrow(/D-338/);
    expect(overrides()).toEqual([]);
  });

  // proves D-330, D-338, §11.2 (review round 6 of PR #78, F1b): a read above both the capability's ceiling and the task's
  // grant's own bound parks naming the grant, so no Override is offered; the screen never promises a call that the
  // grant's bound would stop
  it("parks a read above both the ceiling and the grant's bound on the grant, offering no Override", async () => {
    writeWork({ "/work/project/secret/s.txt": "s" });
    const SECRET = { id: "secret", selector: { kind: "path", prefix: "/work/project/secret" }, data_class: { sensitivity: "confidential", integrity: "untrusted" } } as const;
    h.grants.add(grant({ id: "grant-internal", resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "internal", min_integrity: "untrusted" } }));
    const { runner } = h.runner([turn([shellRun([{ slot: "secretfile" }])]), turn([])], { sources: [PROJECT_SOURCE, SECRET] });
    const ok = await runner.admit(request({ grants: ["grant-internal"], constants: { ...NOTES, secretfile: { value: "/work/project/secret/s.txt", sensitivity: "confidential" } }, sources: ["project", "secret"] }));
    if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("sensitivity_ceiling");
    const shown = runner.presentPark("task-1", parkSeq());
    expect(shown.override).toMatchObject({ offered: false, why: expect.stringContaining("D-046"), remedy_kind: "grant" });
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "x" })).rejects.toThrow(/D-046/);
    expect(results()).toBe(0);
  });

  // proves §8.2, D-338: every offered scope or sensitivity Override's statement says the next call runs only if it is
  // exactly the parked call, and the call shown does run once when it is
  it("says the next call runs once only if it is exactly the parked call, and it does", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), turn([shellRun([{ slot: "notes" }])]), turn([])]);
    await admitted(runner);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    const shown = runner.presentPark("task-1", parkSeq());
    expect(offered(shown).risk_statement).toContain("It waives this one check, once, for the task's next call if that call is exactly the parked call");
    expect(offered(shown).risk_statement).toContain("every other check still applies to the next call, so it may park on one of them.");
    expect(hashOf(shown)).toBe(hashOf(presented()));
    expect((await runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "once" })).state).toBe("complete_unverified");
    expect(results()).toBe(1);
  });

  // proves §8.2, D-338 (review round 6 of PR #78, F3): an Override that no resume could apply now (another task runs) is
  // refused before anything is journalled as overridden, and the task stays parked
  // D-305 (it replaces Slice 1's "one task at a time"): an Override of one task applies while another task runs
  it("applies an Override while another task runs", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // task-1 takes the first turn and parks; task-2's turn waits until released, so task-2 is running meanwhile.
    const asked = new Happening();
    const { runner } = h.runner([turn([shellRun([{ slot: "notes" }])]), () => (asked.mark(), held.then(() => turn([]))), turn([])]);
    for (const id of ["task-1", "task-2"]) {
      const ok = await runner.admit(request({ id, grants: ["grant-inbox"], constants: NOTES }));
      if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
    }
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    const shown = runner.presentPark("task-1", parkSeq());
    // task-2 runs while the Override arrives: its first turn waits until released.
    const running = runner.run("task-2");
    // Waited for until task-2 has asked for its held turn, never for a fixed time (D-446's class, D-465).
    await asked.reached(1);
    expect(shown.override.offered).toBe(true);
    await runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "once" });
    release();
    await running;
    expect(overrides()).toHaveLength(1);
    expect(refusals()).toEqual([]);
    expect(runner.task("task-2")?.state).toBe("complete_unverified");
  });
});

describe("D-339: an Override waives exactly what its screen shows", () => {
  // proves §11.1, §8.2, D-339 (review round 7 of PR #78): a value that looks inside the grant but resolves outside it (a
  // link) is shown with the path it reaches and the grant's scope; the stored statement names them; the waiver clears
  // exactly that path, and the call runs once
  it("shows, stores and waives the path a link reaches, with the grant's scope", async () => {
    mkdirSync(join(h.dir, "work", "project", "inbox"), { recursive: true });
    mkdirSync(join(h.dir, "work", "project", "keys"), { recursive: true });
    writeFileSync(join(h.dir, "work", "project", "keys", "id.txt"), "k");
    symlinkSync("../keys/id.txt", join(h.dir, "work", "project", "inbox", "report.txt"));
    writeWork({ "/work/project/inbox/report.txt": "k" });
    const constants = { ...NOTES, report: { value: "/work/project/inbox/report.txt" } };
    const { runner } = h.runner([turn([shellRun([{ slot: "report" }])]), turn([shellRun([{ slot: "report" }])]), turn([])]);
    const ok = await runner.admit(request({ grants: ["grant-inbox"], constants }));
    if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    const shown = runner.presentPark("task-1", parkSeq());
    const section = offered(shown);
    expect(section.waives).toMatchObject({ kind: "scope_violation", violations: expect.arrayContaining([expect.objectContaining({ argument: "argv[0]", grant: "grant-inbox", path: "/work/project/keys/id.txt" })]) });
    expect(section.risk_statement).toMatch(/keys\/id\.txt/);
    expect(section.risk_statement).toContain("grant-inbox");
    expect(section.risk_statement).toContain("/work/project/inbox");
    expect(section.risk_statement).toContain("reaches");
    expect((await runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: section.risk_hash, justification: "the report link is mine" })).state).toBe("complete_unverified");
    expect(results()).toBe(1);
    expect(overrides()).toEqual([expect.objectContaining({ risk_disclosed: section.risk_statement })]);
  });

  // proves §11.1, §8.2, D-339: a capability-ceiling park shows the sensitivity read and the ceiling, and the statement
  // stored names both
  it("shows and stores the sensitivity read and the ceiling it exceeds", async () => {
    writeWork({ "/work/project/secret/s.txt": "s" });
    const SECRET = { id: "secret", selector: { kind: "path", prefix: "/work/project/secret" }, data_class: { sensitivity: "confidential", integrity: "untrusted" } } as const;
    h.grants.add(grant({ id: "grant-wide", resource_scope: [{ kind: "path", prefix: "/work/project" }] }));
    const { runner } = h.runner([turn([shellRun([{ slot: "secretfile" }])]), turn([])], { sources: [PROJECT_SOURCE, SECRET] });
    const ok = await runner.admit(request({ grants: ["grant-wide"], constants: { ...NOTES, secretfile: { value: "/work/project/secret/s.txt", sensitivity: "confidential" } }, sources: ["project", "secret"] }));
    if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("sensitivity_ceiling");
    const section = offered(runner.presentPark("task-1", parkSeq()));
    expect(section.waives).toMatchObject({ kind: "sensitivity_ceiling", aggregate: "confidential" });
    expect(section.risk_statement).toContain('"confidential"');
    expect(section.risk_statement).toMatch(/ceiling, "(public|internal)"/);
  });

  // proves D-339 (review round 7 of PR #78, minor), D-367: an Override for a record that is no task of JUNO's own loop is
  // refused, and where the journal holds the record the refusal is journalled there
  it("journals a refusal for a record the journal holds but this runner does not", async () => {
    const { runner } = h.runner([turn([])]);
    h.layer.append("task-elsewhere", "note", { sensitivity: "internal", integrity: "derived" }, { type: "context" }, { actor: "juno.test" });
    const seq = h.layer.append("task-elsewhere", "park", { sensitivity: "internal", integrity: "derived" }, { reason: "awaiting_grant", overridable: true }, { actor: "juno.test" });
    expect(runner.presentPark("task-elsewhere", seq).override).toMatchObject({ offered: false, why: expect.stringContaining("this runner holds no task") });
    await expect(runner.override(surfaces, consoleId, { record: "task-elsewhere", park_seq: seq, risk_hash: "sha256:x", justification: "x" })).rejects.toThrow(/this runner holds no task/);
    expect(h.entries("task-elsewhere").map(h.payload)).toContainEqual(expect.objectContaining({ type: "override_refused" }));
  });
});

describe("D-347: no Override waives a check for a park the verifier's own call made", () => {
  // proves D-347 (operator ruling, review round 11 of PR #78): the verifier's protected-path listing parks scope_violation
  // on operator-integrity values (the criterion's directory leads, through a link, outside the task's grant); the park
  // names its call point, its screen says it cannot be overridden, why and the remedy (a grant covering the verifier's
  // call, or a corrected criterion), and an Override sent anyway is refused with that reason, journalling none
  it("offers none for the verifier's own park, and refuses one sent", async () => {
    mkdirSync(join(h.dir, "work", "other"), { recursive: true });
    mkdirSync(join(h.dir, "work", "project"), { recursive: true });
    symlinkSync("../other", join(h.dir, "work", "project", "sub"));
    h.grants.add(grant({ id: "grant-project", resource_scope: [{ kind: "path", prefix: "/work/project" }] }));
    const { runner, provider } = h.runner([turn([]), turn([])]);
    const criterion = { ...OPERATOR_CRITERION, statement: { ...OPERATOR_CRITERION.statement, command: { ...OPERATOR_CRITERION.statement.command, arguments: { ...OPERATOR_CRITERION.statement.command.arguments, cwd: "/work/project/sub" } } } };
    const ok = await runner.admit(request({ grants: ["grant-project"], constants: NOTES, criterion, verification: "command_exit" }));
    if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    const park = h.entries().filter((entry) => entry.kind === "park").map(h.payload).at(-1);
    expect(park).toMatchObject({ reason: "scope_violation", overridable: true, call_point: expect.stringMatching(/^(protected|pin)_baseline$|^verification$/) });
    expect(provider.requests).toEqual([]);
    const shown = runner.presentPark("task-1", parkSeq());
    expect(shown.override).toMatchObject({ offered: false, why: expect.stringContaining("D-347"), remedy: expect.stringContaining("grant that covers the verifier's call, or correct the criterion"), remedy_kind: "grant" });
    expect(overrideLines(shown.override).join("\n")).toContain("This park cannot be overridden.");
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(shown), justification: "I trust the criterion" })).rejects.toThrow(/D-347/);
    expect(overrides()).toEqual([]);
  });
});

describe("D-350: one Override clears one check, once, for a call that fails two", () => {
  // proves §8.2, D-350 (review round 12 of PR #78): a call outside the grant's scope and above the capability's ceiling
  // parks on scope; that Override is applied and the call, judged with the scope check waived, parks on the ceiling; that
  // park names the waived check and the Override, so no second Override is offered or applied; nothing runs
  it("offers no second Override for a call already judged with a waiver", async () => {
    writeWork({ "/work/project/secret/s.txt": "s" });
    const SECRET = { id: "secret", selector: { kind: "path", prefix: "/work/project/secret" }, data_class: { sensitivity: "confidential", integrity: "untrusted" } } as const;
    const call = () => shellRun([{ slot: "secretfile" }]);
    const { runner } = h.runner([turn([call()]), turn([call()]), turn([call()]), turn([])], { sources: [PROJECT_SOURCE, SECRET] });
    const ok = await runner.admit(request({ grants: ["grant-inbox"], constants: { ...NOTES, secretfile: { value: "/work/project/secret/s.txt", sensitivity: "confidential" } }, sources: ["project", "secret"] }));
    if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
    expect((await runner.run("task-1")).reason).toBe("scope_violation");
    const first = runner.presentPark("task-1", parkSeq());
    expect(await runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(first), justification: "the secret file is expected" })).toMatchObject({ state: "parked", reason: "sensitivity_ceiling" });
    const park = h.entries().filter((entry) => entry.kind === "park").map(h.payload).at(-1);
    expect(park?.["detail"]).toMatchObject({ waived: ["scope_violation"], override: overrides()[0]?.["id"] });
    const second = runner.presentPark("task-1", parkSeq());
    expect(second.override).toMatchObject({ offered: false, why: expect.stringContaining("D-350"), remedy_kind: "grant" });
    await expect(runner.override(surfaces, consoleId, { record: "task-1", park_seq: parkSeq(), risk_hash: hashOf(second), justification: "and the ceiling too" })).rejects.toThrow(/D-350/);
    expect(overrides()).toHaveLength(1);
    expect(results()).toBe(0);
    // The first Override's waiver did reach the call: no note says otherwise.
    expect(h.entries().map(h.payload)).not.toContainEqual(expect.objectContaining({ type: "override_not_applied" }));
  });
});

