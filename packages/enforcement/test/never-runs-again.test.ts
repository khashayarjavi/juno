import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JournalRead, SESSION_NEVER_RUNS_AGAIN_REMEDY, type SessionLayer, type SessionLimits, Surfaces, stoppedForGoodWhy } from "../src/index.js";
import { openTestLayer } from "./layer.js";

/**
 * D-382, D-387 (round 7 of PR #80): on the console's screen, a Claude Code (hook) session that can never run again is
 * said so first, with what is true of a session no one resumes: every later call of it is denied.
 */

const T0 = new Date("2026-12-05T09:00:00.000Z");
const LIMITS: SessionLimits = { rejection_limit: 3, ttl: 3_600_000, budget: { tokens: 1, currency: 1, wall_clock_ms: 3_600_000, turns: 10 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" };

let dir: string;
let layer: SessionLayer;
const now = { value: T0 };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-never-"));
  now.value = T0;
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], clock: () => now.value });
});
afterEach(() => {
  layer.releaseLock();
  rmSync(dir, { recursive: true, force: true });
});

/** A hook session with one park of its own, presented on a console opened now. */
const presented = (id: string): ReturnType<JournalRead["present"]> => {
  const surfaces = new Surfaces(layer);
  const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
  const park = layer.session(id)?.park("scope_violation", true, { sensitivity: "internal", integrity: "derived" }, "juno.hook", { mode: "hook" }).seq ?? -1;
  return new JournalRead(layer, surfaces).present(consoleId, id, park, { applies: false, why: "this service holds no task an Override could resume (D-326)", remedy: "nothing on this screen: it is decided where the task runs" }, () => "read");
};
const admit = (id: string): void => {
  layer.admit(id, LIMITS, { dataClass: { sensitivity: "internal", integrity: "operator" }, actor: "juno.hook", payload: { mode: "hook", admitted_at: now.value.toISOString(), task: { ttl: LIMITS.ttl, grants: [] }, request: {} } });
};

describe("D-387: a hook session that can never run again is said so first on the console, truly", () => {
  // proves D-203, D-382, D-387: a hook session stopped for good shows the stop first, with the remedy true of a session
  // (every later call denied), never "resume" and never the park's own remedy (a grant)
  it("says a stop for good first, with every later call denied", () => {
    admit("session-a");
    layer.session("session-a")?.stop("anchor_unavailable");
    const section = presented("session-a").presentation.override;
    if (section.offered) throw new Error("an Override was offered for a hook session");
    expect(section.why).toBe(stoppedForGoodWhy("anchor_unavailable"));
    expect(section.remedy).toBe(SESSION_NEVER_RUNS_AGAIN_REMEDY);
    expect(section.choices).toEqual(["leave it as it is", `remedy (nothing on this screen): ${SESSION_NEVER_RUNS_AGAIN_REMEDY}`]);
  });

  // proves §6.4, D-382, D-387: a hook session past its time limit is said so first, with the same true remedy
  it("says an expired TTL first, with every later call denied", () => {
    admit("session-b");
    now.value = new Date(T0.getTime() + 2 * LIMITS.ttl);
    const section = presented("session-b").presentation.override;
    if (section.offered) throw new Error("an Override was offered for a hook session");
    expect(section.why).toMatch(/TTL has expired, so it never runs again/);
    expect(section.remedy).toBe(SESSION_NEVER_RUNS_AGAIN_REMEDY);
  });

  // proves D-306: a hook session that can still run shows its own refusal, unchanged (nothing is pending to override)
  it("leaves a running session's own refusal unchanged", () => {
    admit("session-c");
    const section = presented("session-c").presentation.override;
    if (section.offered) throw new Error("an Override was offered for a hook session");
    expect(section.why).toMatch(/D-306/);
  });
});
