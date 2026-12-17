import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ordinaryHost, unsealedLauncher } from "../../enforcement/test/index.js";
import { scratchLayers } from "../../mediated/src/index.js";
import { runSmoke } from "../src/smoke.js";

/**
 * Phase 1 Increment 1.8 item 2 (D-553): the install's smoke check, here on the scripted OpenCode and the sealed copy
 * program run without its container (as every CI test runs it, D-228). On the operator's machine `juno install` runs it
 * on the real OpenCode, as the agent account, with the real sealed container.
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-smoke-"));
  mkdirSync(join(dir, "exchange"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 1.8 item 2: the install's smoke check (D-553)", () => {
  // proves item 2: one session on a scripted model reads, edits, is denied a call and parks on another, and its edit is
  // undone: each step reported as held
  it("runs a read, an edit, a deny and a park, and undoes the edit", async () => {
    const report = await runSmoke({ layers: scratchLayers({ folder: dir, host: ordinaryHost() }), sealed: unsealedLauncher, exchange: join(dir, "exchange") });
    expect(report.steps, JSON.stringify(report.steps, null, 2)).toEqual([
      expect.objectContaining({ step: "read", ok: true }),
      expect.objectContaining({ step: "edit", ok: true }),
      expect.objectContaining({ step: "deny", ok: true }),
      expect.objectContaining({ step: "park", ok: true }),
      expect.objectContaining({ step: "undo", ok: true }),
    ]);
    expect(report.ok).toBe(true);
  }, 60_000);
});
