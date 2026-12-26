import { type ChildProcess, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ownCopy } from "../../../test/support/own-copy.js";
import { platform } from "../../platform/src/index.js";
import { SealedChanges, SealedWorkspace } from "../src/index.js";
import { type CopySystem, putFiles, setLimits, useSystem } from "../src/workspace-copy.mjs";
import { ownSystem } from "../src/workspace-own.js";

/**
 * The operator's first real use, fault 3 (D-767): "hello.txt could not be put back (EPERM)", in a project on his drive A:.
 * An undo of a file that another program has open, or that is read-only: it waits a moment, then changes nothing at all.
 */
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const own = ownSystem();
const refusal = (code: string): Error => Object.assign(new Error(code), { code });

/** Undoes `files` (each to "back", or away when null) with `steps` in the place of the system's own; what it said, or its refusal. */
function undo(project: string, files: Readonly<Record<string, "back" | null>>, steps: Partial<CopySystem>): unknown {
  useSystem({ ...own, ...steps });
  setLimits({ entries: 100, bytes: 10_000 });
  const root = own.root(project);
  try {
    return putFiles(root, Object.entries(files).map(([path, to]) => ({ path, sha256: to === null ? null : sha(to) })), () => Buffer.from("back")).change();
  } catch (error: unknown) {
    return error;
  } finally {
    own.close(root);
  }
}

describe("an undo of a file another program holds (D-767)", () => {
  let dir: string;
  const all = (): Record<string, string> => Object.fromEntries(readdirSync(dir).sort().map((name) => [name, readFileSync(join(dir, name), "utf8")]));
  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-held-")));
    for (const name of ["a.txt", "b.txt", "c.txt"]) writeFileSync(join(dir, name), `ai ${name}\n`);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A program that holds `name` until `tries` steps were refused: nobody may rename or remove it, or put another in its place. */
  const holding = (name: string, tries: number): Partial<CopySystem> => {
    let left = tries;
    const refused = (path: string | Buffer): boolean => String(path).endsWith(name) && left-- > 0;
    return {
      rename: (from, to) => {
        if (refused(from) || refused(to)) throw refusal("EPERM");
        own.rename(from, to);
      },
      unlink: (path) => {
        if (refused(path)) throw refusal("EBUSY");
        own.unlink(path);
      },
      // The system's own waiting, without its clock: ten tries.
      patiently: (step) => {
        for (let again = 9; ; again -= 1) {
          try {
            return step();
          } catch (error: unknown) {
            if (again === 0) throw error;
          }
        }
      },
    };
  };

  it("waits for a program that holds it a moment, as for JUNO's own files (D-745)", () => {
    expect(undo(dir, { "a.txt": "back", "b.txt": null }, holding("a.txt", 5))).toMatchObject({ put: expect.arrayContaining([expect.objectContaining({ path: "a.txt" }), expect.objectContaining({ path: "b.txt" })]) });
    expect(undo(dir, { "c.txt": null }, holding("c.txt", 5))).toMatchObject({ put: [{ path: "c.txt" }] });
    expect(all()).toEqual({ "a.txt": "back" });
  });

  it.each([["is put back", "back"], ["is removed", null]] as const)("changes no file at all when one that %s stays held", (_what, to) => {
    const before = all();
    const said = undo(dir, { "a.txt": "back", "b.txt": null, "new.txt": "back", "c.txt": to }, holding("c.txt", Number.POSITIVE_INFINITY));
    expect(said).toMatchObject({ unchanged: true, held: ["c.txt"] });
    expect(all()).toEqual(before);
  });

  /** The program that holds `name` writes in it while JUNO waits, and then lets go: `save` runs at the second try of the step on it. */
  const saving = (name: string, save: () => void, which: (from: string, to: string) => boolean = (from) => from.endsWith(name)): Partial<CopySystem> => {
    const held = holding(name, 0);
    let tries = 0;
    return {
      ...held,
      rename: (from, to) => {
        // The one step is refused as long as the program has the file; so is the first try to move it aside.
        if (String(to).endsWith(name) && !which(String(from), String(to))) throw refusal("EPERM");
        if (which(String(from), String(to)) && (tries += 1) === 1) throw refusal("EPERM");
        if (which(String(from), String(to)) && tries === 2) save();
        own.rename(from, to);
      },
    };
  };
  const inPlace = (): void => { writeFileSync(join(dir, "a.txt"), "HIS"); };
  // The old one goes first: Windows puts no file over one that is open, and JUNO holds the folder by one of its files.
  const asNew = (): void => { rmSync(join(dir, "a.txt")); inPlace(); };

  it.each([
    ["in place", "is put back", inPlace, "back"], ["in place", "is removed", inPlace, null],
    ["as a new file", "is put back", asNew, "back"], ["as a new file", "is removed", asNew, null],
  ] as const)("never loses what he saves %s while JUNO waits for a file that %s", (_how, _what, save, to) => {
    const before = all();
    const steps = saving("a.txt", save);
    const { rename } = steps;
    // Once it is aside, its own name is free to be given back.
    let aside = false;
    const said = undo(dir, { "b.txt": "back", "a.txt": to }, { ...steps, rename: (from, to_) => { if (aside) own.rename(from, to_); else { rename?.(from, to_); aside ||= String(from).endsWith("a.txt"); } } });
    expect(said).toMatchObject({ unchanged: true, message: expect.stringContaining("was changed while it was put back") });
    expect(all()).toEqual({ ...before, "a.txt": "HIS" });
  });

  it.each([["the undo", false], ["the way back", true]] as const)("never writes over a new file he saves in the place of one that is aside, in %s", (_step, wayBack) => {
    let [aside, refused] = [false, 0];
    const said = undo(dir, { "a.txt": "back" }, {
      ...holding("a.txt", 0),
      rename: (from, to) => {
        if (String(to).endsWith("a.txt")) {
          if (!aside) throw refusal("EPERM");
          // Held for the whole of the first wait when the way back is tried; he saves at the last moment of it.
          refused += 1;
          if (refused === (wayBack ? 10 : 1)) inPlace();
          if (refused <= (wayBack ? 10 : 1)) throw refusal("EPERM");
        }
        own.rename(from, to);
        aside ||= String(from).endsWith("a.txt");
      },
    });
    expect(said).not.toHaveProperty("unchanged");
    expect(all()["a.txt"]).toBe("HIS");
    const beside = readdirSync(dir).filter((name) => !name.endsWith(".txt"));
    expect(beside.map((name) => all()[name])).toEqual(["ai a.txt\n"]);
    expect((said as Error).message).toContain(beside[0]);
  });

  it("says that it stopped part way, and what it did put back, when a file cannot be given back what it held", () => {
    let last = false;
    const held = holding("c.txt", Number.POSITIVE_INFINITY);
    const said = undo(dir, { "a.txt": "back", "b.txt": "back", "c.txt": "back" }, {
      ...held,
      rename: (from, to) => {
        // From the moment c.txt was refused, a.txt is held too.
        if (last && (String(from).endsWith("a.txt") || String(to).endsWith("a.txt"))) throw refusal("EPERM");
        last ||= String(to).endsWith("c.txt");
        held.rename?.(from, to);
      },
    });
    expect(said).not.toHaveProperty("unchanged");
    expect(said).toMatchObject({ held: ["c.txt"], partial: { put: [{ path: "a.txt" }] } });
    expect(all()).toEqual({ "a.txt": "back", "b.txt": "ai b.txt\n", "c.txt": "ai c.txt\n" });
  });
});

const run = promisify(execFile);
const POWERSHELL = win32.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
/** What a program that opens a file lets others do with it meanwhile, by Windows' own numbers. */
const SHARE = { nothing: 0, read: 1, "read and write": 3, "read, write and remove": 7 } as const;
/** Opens the file as another program does, says so, and holds it until its input ends. */
const HOLD = "& { param($file, [IO.FileShare]$share) $held = [IO.File]::Open($file, 'Open', 'Read', $share); [Console]::Out.WriteLine('held'); [Console]::In.ReadLine() | Out-Null; $held.Close() }";
async function holds(path: string, share: keyof typeof SHARE): Promise<ChildProcess> {
  const program = execFile(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", HOLD, path, String(SHARE[share])], { windowsHide: true });
  await new Promise<void>((resolve, reject) => {
    program.stdout?.once("data", () => { resolve(); });
    program.once("exit", () => { reject(new Error("the holding program ended")); });
  });
  return program;
}
const letsGo = (program: ChildProcess): Promise<void> => new Promise((resolve) => {
  program.once("exit", () => { resolve(); });
  program.stdin?.end("\n");
});

// Every drive this machine has: his project was on another one than Windows.
const drives = platform().system === "Windows" ? ["C:\\", "D:\\"].filter((drive) => existsSync(drive)) : [];
// Each undo waits at most 5 s for a held file at each of the few steps it asks for one (D-745), and Windows names its holder
// in at most 20 s: under a minute, on a machine that starts a program in a second or in ten.
describe.runIf(drives.length > 0)("on Windows itself (D-767)", { timeout: 120_000 }, () => {
  describe.each(drives)("in a project on %s", (drive) => {
    let dir: string;
    const root = "/work/project";
    const at = (name: string): string => join(dir, "project", name);
    const read = (name: string): string => readFileSync(at(name), "utf8");
    const changes = (): SealedChanges => new SealedChanges(new SealedWorkspace(dir, ownCopy()));
    const back = (...names: string[]) => changes().put(root, names.map((path) => ({ path, sha256: sha("back"), now: sha("ai\n") })), () => Buffer.from("back"));
    beforeEach(() => {
      dir = realpathSync.native(mkdtempSync(join(drive, "juno-held-")));
      mkdirSync(join(dir, "project"));
      for (const name of ["a.txt", "hello.txt"]) writeFileSync(at(name), "ai\n");
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it.each(["nothing", "read", "read and write"] as const)("changes nothing while a program holds the file and lets others %s, names it, and puts it back once it let go", async (share) => {
      const program = await holds(at("hello.txt"), share);
      try {
        expect(await back("a.txt", "hello.txt")).toMatchObject({ ok: false, changed: false, held: ["hello.txt"] });
        expect(read("a.txt")).toBe("ai\n");
        expect(readdirSync(join(dir, "project")).sort()).toEqual(["a.txt", "hello.txt"]);
        expect(await changes().whoHolds(root, ["hello.txt"])).toEqual([expect.stringMatching(/^Windows PowerShell/)]);
      } finally {
        await letsGo(program);
      }
      expect(await back("a.txt", "hello.txt")).toMatchObject({ ok: true });
      expect([read("a.txt"), read("hello.txt")]).toEqual(["back", "back"]);
    });

    it("puts a file back that an editor has open and lets others replace", async () => {
      const program = await holds(at("hello.txt"), "read, write and remove");
      try {
        expect(await back("hello.txt")).toMatchObject({ ok: true });
        expect(read("hello.txt")).toBe("back");
      } finally {
        await letsGo(program);
      }
      expect(readdirSync(join(dir, "project")).sort()).toEqual(["a.txt", "hello.txt"]);
    });

    it("puts a read-only file back, and it stays read-only", async () => {
      chmodSync(at("hello.txt"), 0o444);
      expect(await back("hello.txt")).toMatchObject({ ok: true });
      expect(read("hello.txt")).toBe("back");
      expect(statSync(at("hello.txt")).mode & 0o200).toBe(0);
      expect(readdirSync(join(dir, "project")).sort()).toEqual(["a.txt", "hello.txt"]);
      expect(await changes().put(root, [{ path: "hello.txt", sha256: null, now: sha("back") }], () => Buffer.alloc(0))).toMatchObject({ ok: true });
      expect(existsSync(at("hello.txt"))).toBe(false);
    });

    // What JUNO's own container adds to a project's folder: an entry for a program Windows holds, passed on to all in it.
    it("puts a file back in a folder with a container's rights on it", async () => {
      await run(win32.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "icacls.exe"), [join(dir, "project"), "/grant", "*S-1-15-2-1:(OI)(CI)(M)"], { windowsHide: true });
      expect(await back("hello.txt")).toMatchObject({ ok: true });
      expect(read("hello.txt")).toBe("back");
    });
  });
});
