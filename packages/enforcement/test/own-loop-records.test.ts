import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type SessionLayer, admittedMode, resumeFactsOf } from "../src/index.js";
import { MemoryAnchorSink, testAnchoring, testJournalKey } from "./anchoring.js";
import { openTestLayer } from "./layer.js";

/**
 * Director ruling D-462: the layer's one answer to "which records are JUNO's own loop's" (`ownLoopRecords`): every
 * admitted record whose admission did not record mode `hook` or `gateway`; a record whose admission records no mode is
 * the own loop's (restrictive; older runner admissions name none, D-317). The same after the service restarts.
 */

let dir: string;
const anchoring = testAnchoring({ sink: new MemoryAnchorSink(), journalKey: testJournalKey() });
const open = (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [join(dir, "work")], anchoring });
const LIMITS = { rejection_limit: 3, ttl: 86_400_000, budget: { tokens: 0, currency: 0, wall_clock_ms: 86_400_000, turns: 10 }, metered: ["turns", "wall_clock_ms"] as const, clock: "from_admission" as const };
const admit = (layer: SessionLayer, id: string, payload: Record<string, unknown>): void => {
  layer.admit(id, { ...LIMITS, metered: [...LIMITS.metered] }, { dataClass: { sensitivity: "internal", integrity: "operator" }, actor: "juno.test", payload });
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-own-loop-records-"));
  mkdirSync(join(dir, "work"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("D-462: the own loop's records", () => {
  // proves D-462 item 2: a recorded `hook` or `gateway` mode is not the own loop's; a recorded `own_loop`, no mode at
  // all, or any other value is (restrictive)
  it("reads an admission's recorded mode by one rule", () => {
    expect(admittedMode({ mode: "hook" })).toBe("hook");
    expect(admittedMode({ mode: "gateway" })).toBe("gateway");
    for (const admission of [{ mode: "own_loop" }, {}, { mode: null }, { mode: "Hook" }, { mode: ["hook"] }, null, undefined, "hook"]) expect(admittedMode(admission), JSON.stringify(admission)).toBe("own_loop");
    // The plan of a record reads the mode by the same rule (D-413).
    const entries = (mode: unknown) => [{ entry: { kind: "note", seq: 0 }, payload: { type: "admission", outcome: "admitted", admitted_at: "2026-12-01T00:00:00Z", ...(mode === undefined ? {} : { mode }) } }];
    for (const mode of ["hook", "gateway", "own_loop", undefined, "console"]) expect(resumeFactsOf(entries(mode), true, 0).mode, String(mode)).toBe(admittedMode(mode === undefined ? {} : { mode }));
  });

  // proves D-462 items 2 and 4: the layer's answer names exactly the admitted records whose admission records no hook or
  // gateway mode, in the run that admitted them and after a restart on the same journal; a refused admission is none
  it("names the own loop's admitted records, the same across a restart", async () => {
    const first = await open();
    admit(first, "cc-1", { mode: "hook" });
    admit(first, "gw-1", { mode: "gateway" });
    admit(first, "task-1", {});
    admit(first, "task-2", { mode: "own_loop" });
    first.refuse("task-x", { reason: "refused" }, "juno.test");
    expect(first.admittedRecords()).toEqual(["cc-1", "gw-1", "task-1", "task-2"]);
    expect(first.ownLoopRecords()).toEqual(["task-1", "task-2"]);
    await first.close();
    const again = await open();
    try {
      expect(again.ownLoopRecords()).toEqual(["task-1", "task-2"]);
      admit(again, "cc-2", { mode: "hook" });
      admit(again, "task-3", {});
      expect(again.ownLoopRecords()).toEqual(["task-1", "task-2", "task-3"]);
      expect(again.admittedRecords()).toEqual(["cc-1", "cc-2", "gw-1", "task-1", "task-2", "task-3"]);
    } finally {
      await again.close();
    }
  });
});
