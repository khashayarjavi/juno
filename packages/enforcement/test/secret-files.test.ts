import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  // proves P3A-R3 (3A.7's third review): a program that puts a pipe in a file's place at the very moment JUNO opens it
  // makes JUNO wait for nobody (this test would never end), and what is there then is refused
  it.runIf(platform().system !== "Windows")("waits for no pipe that takes a file's place, and refuses it", async () => {
    const notes = join(folder, "open", "password.md");
    writeFileSync(notes, "how to choose one");
    const scanner = new ContentScanner(loadSecretPatterns());
    expect((await lookedThrough(folder, scanner)).secrets).toEqual([".env", "closed/.env"]);
    const pipe = join(folder, "pipe");
    await promisify(execFile)("mkfifo", [pipe]);
    const { files } = platform();
    const { open } = files;
    const opened = vi.spyOn(files, "open").mockImplementation((path, use, mode) => {
      if (path === notes) renameSync(pipe, notes);
      return open(path, use, mode);
    });
    try {
      expect((await lookedThrough(folder, scanner)).secrets).toEqual([".env", "closed/.env", "open/password.md"]);
      expect(opened).toHaveBeenCalledWith(notes, "read-at-once");
    } finally {
      opened.mockRestore();
    }
  });
});
