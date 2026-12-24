import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { platform } from "../../platform/src/index.js";
import { loadSecretPatterns, lookedThrough, ContentScanner } from "../src/index.js";

/** P3A-R3: what of a project a sandbox refuses, looked through file by file. */

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "juno-secret-files-"));
  for (const each of ["closed", "open"]) mkdirSync(join(folder, each));
  for (const file of [".env", "closed/.env", "open/notes.txt"]) writeFileSync(join(folder, file), "decoy");
});
afterEach(() => {
  chmodSync(join(folder, "closed"), 0o700);
  rmSync(folder, { recursive: true, force: true });
});

/** Whether this account is refused a folder by its mode: Windows has none, and the administrator passes over it. */
const modes = platform().system !== "Windows" && process.getuid?.() !== 0;

describe("what a sandbox refuses of a project (P3A-R3)", () => {
  // proves: a folder JUNO may not look into (a database's, a container's) stops no work, and is refused whole
  it.runIf(modes)("refuses a folder whole that JUNO may not look into, and goes on", async () => {
    chmodSync(join(folder, "closed"), 0);
    expect((await lookedThrough(folder, new ContentScanner(loadSecretPatterns()))).secrets).toEqual([".env", "closed"]);
  });

  // proves: with every folder open, the secret file alone is refused
  it("refuses a secret file by its path, and no file beside it", async () => {
    expect((await lookedThrough(folder, new ContentScanner(loadSecretPatterns()))).secrets).toEqual([".env", "closed/.env"]);
  });
});
