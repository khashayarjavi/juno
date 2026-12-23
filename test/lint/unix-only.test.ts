import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import config from "../../vitest.config.js";
import { UNIX_ONLY, notRunOn } from "../support/unix-only.js";

describe("the tests Windows and macOS do not run (D-686)", () => {
  // proves D-686: the list names files that are there, gives each its reason, and grows only with this number
  it("are these, each with why", () => {
    for (const { file, why } of UNIX_ONLY) {
      // An optional package may be taken out of JUNO (§5.6; verify-removal): its tests go with it.
      const owner = new URL(`../../${file.split("/").slice(0, 2).join("/")}/src`, import.meta.url);
      expect(existsSync(new URL(`../../${file}`, import.meta.url)), file).toBe(existsSync(owner));
      expect(why.length, file).toBeGreaterThan(20);
    }
    expect(new Set(UNIX_ONLY.map(({ file }) => file)).size).toBe(UNIX_ONLY.length);
    expect(UNIX_ONLY.length).toBeLessThanOrEqual(8);
    expect(notRunOn("darwin").length).toBeLessThanOrEqual(5);
    expect(notRunOn("linux")).toEqual([]);
  });

  // proves D-686: every other system runs every test
  it("run everywhere else", () => {
    const excluded = JSON.stringify(config);
    for (const { file } of UNIX_ONLY) expect(excluded.includes(file), file).toBe(notRunOn(process.platform).includes(file));
  });
});
