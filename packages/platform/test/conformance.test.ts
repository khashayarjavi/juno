import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DRIVERS, NoDriver, type Platform, platform, runPlatformConformance } from "../src/index.js";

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
});
