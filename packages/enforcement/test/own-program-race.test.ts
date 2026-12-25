import { platform } from "../../platform/src/index.js";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEEPS_MODES } from "../../../test/support/programs.js";
import { type CopySystem, putFiles, setLimits, useSystem } from "../src/workspace-copy.mjs";
import { ownSystem } from "../src/workspace-own.js";

/**
 * Review round 1 of PR #140 (D-684): a program an AI left running watches the project and acts between two steps of an
 * undo. The program's own code runs here in this process, with the platform's driver, so the test can act at the very
 * step: no luck, no waiting.
 */
let dir: string;
let project: string;
let outside: string;
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const own = ownSystem();

/** One undo of a.txt to "back", with `act` run at one step of it; what it said, or its refusal. */
function undo(steps: Partial<CopySystem>): unknown {
  useSystem({ ...own, ...steps });
  const root = own.root(project);
  try {
    return putFiles(root, [{ path: "a.txt", sha256: sha("back") }], () => Buffer.from("back")).change();
  } catch (error: unknown) {
    return error;
  } finally {
    own.close(root);
  }
}
const beside = (): string => join(project, readdirSync(project).find((name) => name.startsWith(".juno-undo-")) ?? "none");
/** Puts a link to the folder outside where JUNO's new file is. */
const swap = (): void => {
  const at = beside();
  rmSync(at);
  symlinkSync(outside, at);
};

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-race-")));
  project = join(dir, "project");
  outside = join(dir, "outside");
  mkdirSync(project);
  mkdirSync(outside, { mode: 0o700 });
  writeFileSync(join(project, "a.txt"), "ai\n", { mode: 0o755 });
  setLimits({ entries: 100, bytes: 10_000 });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("an undo while a program an AI started still runs (D-684)", () => {
  // proves D-684 (review round 1 of PR #140): a link put in the place of JUNO's new file, as soon as it is there,
  // changes nothing outside the project, and the undo says what happened instead of claiming the file is back
  it("never touches what a planted link leads to", () => {
    const before = statSync(outside).mode;
    // As soon as the name is there; JUNO writes to the file it holds, never to what the name leads to now.
    const said = undo({ make: (folder, name, mode) => {
      const fd = own.make(folder, name, mode);
      swap();
      return fd;
    } });
    expect(String(said)).toContain("another program changed");
    expect(statSync(outside).mode).toBe(before);
    expect(readdirSync(outside)).toEqual([]);
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("ai\n");
  });

  // the same between the last look and the replacement: the link is only ever a name in the project, and is told
  it("never says a file is back when another one took its place", () => {
    const before = statSync(outside).mode;
    const said = undo({ holdBy: swap });
    expect(String(said)).toMatch(/another program changed/);
    // Windows replaces no file by a link to a folder, and JUNO puts no link there itself (D-767): the old file stays.
    if (platform().system === "Windows") expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("ai\n");
    expect(statSync(outside).mode).toBe(before);
  });

  // proves D-684: the new file has the old one's mode from the moment it is there, so no name is ever given a mode
  it.runIf(KEEPS_MODES)("gives the new file its mode as it makes it", () => {
    let seen = 0;
    const said = undo({ holdBy: () => void (seen = lstatSync(beside()).mode & 0o777) });
    expect(said).toMatchObject({ put: [{ path: "a.txt" }] });
    expect(seen).toBe(0o755);
    expect(statSync(join(project, "a.txt")).mode & 0o777).toBe(0o755);
  });
});
