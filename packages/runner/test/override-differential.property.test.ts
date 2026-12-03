import { appendFileSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PARK_REASONS, type ParkReason } from "../../contracts/src/index.js";
import { type OverrideSection, Surfaces, overrideLines, refusalOf } from "../../enforcement/src/index.js";
import { entriesFile } from "../../journal/src/layout.js";
import { renderAnswer } from "../../mediated/src/console-cli.js";
import type { Runner } from "../src/runner.js";
import { DAY_MS, type Harness, PROJECT_SOURCE, grant, harness, request, shellRun, turn, writeWork } from "./helpers.js";

/**
 * Operator ruling D-342 (from D-340): the class "the screen and the apply path disagree" made mechanical. Random states
 * of a parked task, each built for real through the runner; for each, the screen the operator would be shown is
 * rendered and the Override is attempted through the real apply path (`Runner.override`, `Runner.admit`). An Override's
 * words are on the screen if and only if the apply succeeds; where they are not, the screen's reason is the refusal's.
 */

const NOTES = { cat: { value: "/usr/bin/cat" }, project: { value: "/work/project" }, notes: { value: "/work/project/notes.txt" } };
const SECRET = { id: "secret", selector: { kind: "path", prefix: "/work/project/secret" }, data_class: { sensitivity: "confidential", integrity: "untrusted" } } as const;

/** How the task's real park is made: one per kind of park the runner produces today. */
const KINDS = ["scope_resolved", "scope_unresolved", "scope_untrusted", "sensitivity_ceiling", "sensitivity_grant_limit", "integrity_floor", "awaiting_grant"] as const;
type Kind = (typeof KINDS)[number];

type State = {
  readonly kind: Kind;
  /** A park of this §6.2 reason written over the real one (every reason, including those the runner cannot yet produce). */
  readonly injected: { readonly reason: ParkReason; readonly overridable: boolean } | null;
  readonly ttl_expired: boolean;
  readonly other_running: boolean;
  readonly tampered: boolean;
  /** The task's grants expire between the park and the Override (D-344). */
  readonly grant_expired: boolean;
  /** The task's turn budget is spent by the turn that parked (D-344). */
  readonly budget_spent: boolean;
  /** The runner restarts between the park and the Override (D-344). */
  readonly restarted: boolean;
  /** The first model turn after an applied Override fails, so its resume parks before any call (D-345). */
  readonly first_turn_fails: boolean;
};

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
async function attempt(h: Harness, state: State): Promise<{ screen: string; section: OverrideSection; applied: boolean; refusal: string | null; disclosed: unknown; waiverUsed: boolean; leaked: boolean }> {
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
  const options: Record<string, unknown> = {};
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
    case "integrity_floor":
      program = "/usr/bin/cat";
      break;
    case "awaiting_grant":
      h.grants.add(grant({ id: "grant-once", max_invocations: 1, ...expiry }));
      grants = ["grant-once"];
      break;
  }
  const call = shellRun([slot], program);
  const after = state.first_turn_fails ? [() => Promise.reject(new Error("the provider is unavailable")), turn([call]), turn([])] : [turn([call]), turn([]), turn([]), turn([])];
  const steps: unknown[] = state.other_running ? [turn([call]), () => held.then(() => turn([]))] : [turn([call]), ...after];
  if (state.kind === "awaiting_grant") steps.unshift(turn([call]));
  let { runner } = h.runner(steps, options);
  const turns = state.kind === "awaiting_grant" ? 2 : 1;
  const ok = runner.admit(request({ grants, constants, sources, ...(state.budget_spent ? { budget: { tokens: 1_000_000, currency: 100, wall_clock_ms: 60 * 60 * 1000, turns } } : {}) }));
  if (!ok.admitted) throw new Error(`not admitted: ${JSON.stringify(ok.failures)}`);
  const first = await runner.run("task-1");
  expect(first.state, state.kind).toBe("parked");
  let seq = h.entries().filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
  if (state.injected !== null) {
    const callSeq = h.entries().filter((entry) => entry.kind === "capability_call").at(-1)?.seq;
    seq = h.layer.append("task-1", "park", { sensitivity: "internal", integrity: "derived" }, { reason: state.injected.reason, overridable: state.injected.overridable, ...(callSeq === undefined ? {} : { call_seq: callSeq }) }, { actor: "juno.runner" });
  }
  let running: Promise<unknown> | null = null;
  if (state.other_running) {
    const other = runner.admit(request({ id: "task-2", grants: ["grant-inbox"], constants: NOTES }));
    if (!other.admitted) throw new Error("task-2 not admitted");
    running = runner.run("task-2").catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (state.restarted) {
    runner.close();
    runner = h.runner(after, options).runner;
  }
  if (state.grant_expired) h.now.value = new Date(h.now.value.getTime() + 2 * 60 * 60 * 1000);
  if (state.ttl_expired) h.now.value = new Date(h.now.value.getTime() + 2 * DAY_MS);
  if (state.tampered) appendFileSync(entriesFile(h.journal.root, "task-1"), '{"forged":true}\n');

  // The operator's console is opened now, at the state's time, as it would be to look at the park.
  const surfaces = new Surfaces(h.layer);
  const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
  const shown = runner.presentPark("task-1", seq);
  const screen = screenOf(shown);
  const before = state.tampered ? 0 : h.entries().filter((entry) => entry.kind === "override").length;
  let refusal: string | null = null;
  let applied = false;
  try {
    await runner.override(surfaces, consoleId, { record: "task-1", park_seq: seq, risk_hash: codeOf(shown.override), justification: "the operator's reason" });
    applied = true;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("the Override is refused: ")) refusal = message.slice("the Override is refused: ".length);
    else applied = !state.tampered && h.entries().filter((entry) => entry.kind === "override").length > before;
  }
  const last = applied ? h.entries().filter((entry) => entry.kind === "override").map(h.payload).at(-1) : undefined;
  const disclosed = last?.["risk_disclosed"];
  // D-345: where the Override's resume parked before any call, a plain resume whose next call is the parked call
  // judges it in full: the waiver ended with that resume.
  let leaked = false;
  if (applied && state.first_turn_fails && shown.override.offered && shown.override.waives !== null) {
    const before = h.entries().filter((entry) => entry.kind === "capability_result").length;
    await runner.resume("task-1").catch(() => undefined);
    leaked = h.entries().filter((entry) => entry.kind === "capability_call").some((entry) => (h.payload(entry)["verdict"] as Record<string, unknown> | undefined)?.["waived"] !== undefined) || h.entries().filter((entry) => entry.kind === "capability_result").length > before;
  }
  // The waiver was used: a call was authorized naming this Override (D-344).
  const waiverUsed = last !== undefined && h.entries().filter((entry) => entry.kind === "capability_call").some((entry) => (h.payload(entry)["verdict"] as Record<string, unknown> | undefined)?.["override"] === last["id"]);
  release();
  if (running !== null) await running;
  return { screen, section: shown.override, applied, refusal, disclosed, waiverUsed, leaked };
}

/** A condition that blocks an Override, present in about one state in four, so states where nothing blocks one occur. */
const sometimes = fc.oneof({ arbitrary: fc.constant(false), weight: 3 }, { arbitrary: fc.constant(true), weight: 1 });

const state: fc.Arbitrary<State> = fc
  .record({
    kind: fc.constantFrom(...KINDS),
    injected: fc.option(fc.record({ reason: fc.constantFrom(...PARK_REASONS), overridable: fc.boolean() }), { freq: 2 }),
    ttl_expired: sometimes,
    other_running: sometimes,
    tampered: sometimes,
    grant_expired: sometimes,
    budget_spent: sometimes,
    restarted: sometimes,
    first_turn_fails: sometimes,
  })
  // A restarted runner holds no running task of the old one.
  .map((s) => (s.restarted ? { ...s, other_running: false } : s));

/** A state in which nothing but the park itself stands in the way. */
const CLEAR: State = { kind: "scope_resolved", injected: null, ttl_expired: false, other_running: false, tampered: false, grant_expired: false, budget_spent: false, restarted: false, first_turn_fails: false };

describe("D-342: the screen and the apply path agree, for random states, through the real runner", () => {
  // proves D-334, D-341, D-342: for random states (the park's reason, how it was made, a TTL left or run out, another
  // task running or not, a journal that verifies or not, a path resolved or not, a grant's own limit), the Override's
  // words are on the screen if and only if `Runner.override` applies it; where they are not, the screen's reason is the
  // refusal's reason, word for word; where they are, the statement journalled is the one shown
  it("shows Override words exactly when the Override applies, and the refusal's own reason otherwise", async () => {
    const seen = { applied: 0, refused: 0 };
    await fc.assert(
      fc.asyncProperty(state, async (s) => {
        const h = await harness();
        try {
          const result = await attempt(h, s);
          const label = JSON.stringify(s);
          expect(showsOverride(result.screen), label).toBe(result.applied);
          if (result.applied) {
            seen.applied += 1;
            expect(result.section.offered, label).toBe(true);
            if (result.section.offered) {
              expect(result.disclosed, label).toBe(result.section.risk_statement);
              // D-344: an applied Override that waives a check reaches the parked call with that waiver (the script's
              // next call is the parked call).
              if (result.section.waives !== null) expect(result.waiverUsed, label).toBe(!s.first_turn_fails);
              // D-330, D-345: a waiver never outlives its resume.
              expect(result.leaked, label).toBe(false);
            }
          } else {
            seen.refused += 1;
            expect(result.section.offered, label).toBe(false);
            if (!result.section.offered) {
              expect(result.refusal, label).toBe(refusalOf(result.section));
              expect(result.screen, label).toContain(`why: ${result.section.why}`);
              expect(result.screen, label).toContain("cannot be overridden");
            }
          }
        } finally {
          h.cleanup();
        }
      }),
      {
        numRuns: 60,
        // Every kind of park with nothing blocking, and the waiving kinds with their first turn failing, always run
        // first, so both outcomes always occur, whatever the random states are.
        examples: [
          ...KINDS.map((kind): [State] => [{ ...CLEAR, kind }]),
          [{ ...CLEAR, kind: "scope_resolved", first_turn_fails: true }],
          [{ ...CLEAR, kind: "sensitivity_ceiling", first_turn_fails: true }],
        ],
      },
    );
    // Both outcomes occurred, so neither half of the property held vacuously.
    expect(seen.applied).toBeGreaterThan(0);
    expect(seen.refused).toBeGreaterThan(0);
  }, 240_000);

  // proves D-341, D-344: the states D-340 and review round 9 named, each by name, through the real runner: an expired
  // TTL, another task running, a journal that does not verify, an expired grant, a spent budget and a restarted runner
  // each show "cannot be overridden" with the reason the apply path then refuses with
  it("refuses, as its screen says, after the TTL, while another task runs, when the journal does not verify, after a grant expires, with the budget spent, and after a restart", async () => {
    const named: readonly [Partial<State>, RegExp][] = [
      [{ ttl_expired: true }, /TTL has expired/],
      [{ other_running: true }, /one task at a time/],
      [{ tampered: true }, /does not verify/],
      [{ grant_expired: true }, /awaiting_grant before its next call/],
      [{ budget_spent: true }, /budget_exceeded before its next call/],
      [{ restarted: true }, /has not loaded task/],
    ];
    for (const [change, why] of named) {
      const h = await harness();
      try {
        const result = await attempt(h, { ...CLEAR, ...change });
        expect(result.applied).toBe(false);
        expect(showsOverride(result.screen)).toBe(false);
        expect(result.refusal ?? "").toMatch(why);
        if (!result.section.offered) expect(result.refusal).toBe(refusalOf(result.section));
      } finally {
        h.cleanup();
      }
    }
  }, 60_000);
});

describe("D-342: the admission's screen and `admit` agree, for random admission checks", () => {
  // proves D-334, D-342 (the admission checks): for random sets of failing admission checks, the admission's screen
  // shows Override words if and only if `admit` applies the Override, and a refusal journalled names the screen's reason
  it("shows admission Override words exactly when admit applies the Override", async () => {
    await fc.assert(
      fc.asyncProperty(fc.subarray(["grant-all", "grant-missing", "grant-inbox", "grant-other-principal"], { minLength: 1 }), fc.boolean(), async (grants, wholeVolume) => {
        const h = await harness();
        try {
          h.grants.add(grant({ id: "grant-all", resource_scope: [{ kind: "path", prefix: "/work" }] }));
          h.grants.add(grant({ id: "grant-inbox", resource_scope: [{ kind: "path", prefix: "/work/project/inbox" }] }));
          h.grants.add(grant({ id: "grant-other-principal", principal: "someone-else", resource_scope: [{ kind: "path", prefix: "/work/project" }] }));
          const surfaces = new Surfaces(h.layer);
          const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
          const work = { id: "work", selector: { kind: "path", prefix: "/work" }, data_class: { sensitivity: "internal", integrity: "untrusted" } } as const;
          const { runner } = h.runner([turn([])], { sources: [PROJECT_SOURCE, work] });
          const asked = request({ id: "task-a", grants, constants: NOTES, sources: wholeVolume ? ["work"] : ["project"] });
          const shown = runner.presentAdmission(asked);
          const screen = overrideLines(shown.override).join("\n");
          runner.admit(asked, { surfaces, surfaceId: consoleId, risk_hash: codeOf(shown.override), justification: "the operator's reason" });
          const payloads = h.entries("task-a").map(h.payload);
          const applied = h.entries("task-a").some((entry) => entry.kind === "override");
          const label = JSON.stringify({ grants, wholeVolume });
          expect(showsOverride(screen), label).toBe(applied);
          const refused = payloads.find((p) => p["type"] === "override_refused");
          if (refused !== undefined && !shown.override.offered) expect(refused["why"], label).toBe(refusalOf(shown.override));
          if (applied && shown.override.offered) expect(payloads.find((p) => p["overridden_check"] === "5.3")?.["risk_disclosed"], label).toBe(shown.override.risk_statement);
        } finally {
          h.cleanup();
        }
      }),
      { numRuns: 30 },
    );
  }, 240_000);
});

