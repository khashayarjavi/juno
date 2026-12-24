import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRIVERS, NoDriver, type Platform, platform, runPlatformConformance, temporaryFolder } from "../src/index.js";

let folder: string;
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-platform-")));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("the platform contract (spec/architecture.md §5.6; D-680)", () => {
  // proves §5.6: the driver of the system this runs on holds every property of the contract
  it("this system's driver passes the conformance suite", async () => {
    expect((await runPlatformConformance(platform(), folder)).filter(({ passed }) => !passed)).toEqual([]);
  });

  // proves §5.6: the suite notices a driver that breaks a promise, one break at a time, and names the promise
  it.each<[string, (real: Platform) => Platform, string]>([
    ["enters a folder through a link", (real) => ({ ...real, files: { ...real.files, openFolder: (path) => real.files.openFolder(realpathSync.native(path)) } }), "no folder is entered through a link"],
    ["names a held folder by its path alone", (real) => {
      const paths = new Map<number, string>();
      return { ...real, files: { ...real.files, openFolder: (path) => {
        const fd = real.files.openFolder(path);
        paths.set(fd, path);
        return fd;
      }, held: (fd, name) => join(paths.get(fd) ?? "", name ?? "") } };
    }, "a folder held open stays that folder when its path is given to another"],
    ["makes a file over another", (real) => ({ ...real, files: { ...real.files, open: (path, use, mode) => real.files.open(path, use === "make" ? "replace" : use, mode) } }), "a file is opened for exactly the use asked"],
    ["says a sign is held when nobody holds it", (real) => ({ ...real, liveness: { ...real.liveness, held: () => true } }), "the sign of life ends with its holder"],
    ["accepts any process as an AI's program", (real) => ({ ...real, confinement: { ...real.confinement, refusal: () => null } }), "a program under JUNO's own account never serves an engine"],
  ])("finds a driver that %s", async (label, broken, property) => {
    const failed = (await runPlatformConformance(broken(platform()), folder)).filter(({ passed }) => !passed).map(({ name }) => name);
    // Windows lets nobody move a folder that is held, so there a held folder's path is enough.
    expect(failed).toEqual(platform().system === "Windows" && label === "names a held folder by its path alone" ? [] : [property]);
  });

  // proves D-413: one driver for each system, and a system with none is refused in plain words
  it("refuses a system it has no driver for", () => {
    expect(DRIVERS[process.platform]).toBe(platform());
    expect(() => platform("aix")).toThrow(NoDriver);
    expect(() => platform("aix")).toThrow(/does not run on this system yet \(aix\)/);
  });

  // proves D-680: a key's name, or a method in a journal, reads the same on every system
  it("names every way of approving on every system, in the same words", () => {
    const ways = Object.values(DRIVERS).map(({ approval }) => approval.ways);
    expect(ways).toHaveLength(3);
    for (const each of ways) expect(each).toEqual(platform().approval.ways);
  });

  // proves D-686: where the system names its temporary folder through a link, JUNO's scratch journals use the real path
  it("gives the temporary folder by its real path", () => {
    const real = join(folder, "real");
    mkdirSync(real);
    symlinkSync(real, join(folder, "named"), "junction");
    for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, join(folder, "named"));
    try {
      expect(tmpdir()).toBe(join(folder, "named"));
      expect(temporaryFolder()).toBe(real);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // proves D-745: where another program on Windows, as a virus scanner does, holds a file for a moment and lets nobody
  // replace it, JUNO's own writing waits for it. Hang guard (D-471): PowerShell starts in 3 s there; ten times that.
  it.runIf(platform().system === "Windows")("replaces a file once another program lets go of it", { timeout: 30_000 }, async () => {
    const [next, file, go] = [join(folder, "next"), join(folder, "file"), join(folder, "go")];
    writeFileSync(next, "new");
    writeFileSync(file, "old");
    const words = "$held = [IO.File]::Open($env:JUNO_HELD, 'Open', 'Read', 'Read'); 'held'; while (-not (Test-Path -LiteralPath $env:JUNO_GO)) { }; $held.Close()";
    const other = execFile(join(process.env["SystemRoot"] ?? "", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", words], { env: { ...process.env, JUNO_HELD: file, JUNO_GO: go } });
    const ended = once(other, "close");
    await once(other.stdout as NodeJS.ReadableStream, "data");
    expect(() => { renameSync(next, file); }).toThrow(/EPERM|EACCES|EBUSY/);
    writeFileSync(go, "");
    platform().files.replace(next, file);
    expect(readFileSync(file, "utf8")).toBe("new");
    await ended;
  });
});
