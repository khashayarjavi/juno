import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { folderRemoved } from "../src/index.js";

describe("P9: an ended program's folder is removed", () => {
  it("whatever is in it, and a folder that is not there is gone too", async () => {
    const dir = mkdtempSync(join(tmpdir(), "juno-removed-"));
    mkdirSync(join(dir, "a", "b"), { recursive: true });
    writeFileSync(join(dir, "a", "b", "file"), "x");
    expect(await folderRemoved(dir)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(await folderRemoved(dir)).toBe(true);
  });

  // The administrator's account, and Windows, remove what this mode keeps.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("and one that stays, deep in it, is told as false, never thrown", async () => {
    const dir = mkdtempSync(join(tmpdir(), "juno-removed-"));
    const held = join(dir, "a", "b", "c");
    mkdirSync(held, { recursive: true });
    writeFileSync(join(held, "file"), "x");
    chmodSync(held, 0o500);
    try {
      expect(await folderRemoved(dir)).toBe(false);
    } finally {
      chmodSync(held, 0o700);
    }
    expect(await folderRemoved(dir)).toBe(true);
  }, 30_000); // One bounded wait of 5.5 s; × 5 (D-471).
});
