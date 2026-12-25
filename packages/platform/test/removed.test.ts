import { chmodSync, existsSync, mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { folderRemoved, sealedFolderRemoved } from "../src/index.js";

describe("P9: an ended program's folder is removed", () => {
  it("whatever is in it, and a folder that is not there is gone too", async () => {
    const dir = mkdtempSync(join(tmpdir(), "juno-removed-"));
    mkdirSync(join(dir, "a", "b"), { recursive: true });
    writeFileSync(join(dir, "a", "b", "file"), "x");
    expect(await folderRemoved(dir)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(await folderRemoved(dir)).toBe(true);
  });

  // proves 3A.8 item 1: an uninstall takes away the packages too, which lie in folders nobody may write
  it("with sealed folders and files in it, and nothing a link in it leads to", async () => {
    const dir = mkdtempSync(join(tmpdir(), "juno-removed-"));
    const [sealed, elsewhere] = [join(dir, "store", "kept", "files"), join(dir, "elsewhere")];
    for (const folder of [sealed, elsewhere]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(sealed, "SKILL.md"), "x", { mode: 0o444 });
    symlinkSync(elsewhere, join(sealed, "link"), "junction");
    chmodSync(elsewhere, 0o500);
    const mode = statSync(elsewhere).mode;
    for (const folder of [sealed, join(sealed, "..")]) chmodSync(folder, 0o555);
    expect(await sealedFolderRemoved(join(dir, "store"))).toBe(true);
    expect(existsSync(join(dir, "store"))).toBe(false);
    expect(statSync(elsewhere).mode).toBe(mode);
    chmodSync(elsewhere, 0o700);
    expect(await sealedFolderRemoved(dir)).toBe(true);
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
