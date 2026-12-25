import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Phase 3B Increment 3B.6, Phase 3A Increment 3A.12: what JUNO's own programs are compiled from, against the licences JUNO takes (CLAUDE.md §2 rule 13). */

const TAKEN = ["MIT", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "ISC"];
/** Used by the compiler alone and in nothing that is shipped: MIT or Apache-2.0, with the tables of the Unicode licence (D-1015). */
const COMPILER_ONLY = ["unicode-ident"];
const WINDOWS = ["x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc"];
const PROGRAMS = [
  { name: "the window", folder: new URL("..", import.meta.url), systems: ["x86_64-unknown-linux-gnu", ...WINDOWS, "aarch64-apple-darwin", "x86_64-apple-darwin"], list: "window_parts" },
  { name: "the program that holds others on Windows", folder: new URL("../../../platform/windows-box/", import.meta.url), systems: WINDOWS, list: "container_parts" },
] as const;

/** Whether one of the licences offered is taken, for each part that has one of its own. */
const taken = (licence: string): boolean => licence.split(" AND ").every((part) => part.replace(/[()]/g, "").split(/ OR |\//).some((each) => TAKEN.includes(each.trim())));

/** Puts the mark into the window's file: cargo names it only where the building machine runs Windows itself. */
const ON_WINDOWS_ONLY = { "winresource 0.1.34": "MIT" };

const crates = (folder: URL, system: string): Promise<string[]> =>
  new Promise((resolve, reject) => {
    execFile("cargo", ["tree", "--locked", "--target", system, "--edges", "normal,build", "--prefix", "none", "--format", "{p}|{l}"], { shell: false, cwd: fileURLToPath(folder), encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => (error === null ? resolve(stdout.split(/\r?\n/).filter((line) => line !== "")) : reject(error)));
  });

describe("the parts of JUNO's own programs (D-1015, D-760)", () => {
  // proves CLAUDE.md §2 rule 13: no part of them, on any system, has a licence JUNO does not take
  it.each(PROGRAMS)("$name: each has a licence JUNO takes", async ({ folder, systems, list }) => {
    expect(taken("(MIT OR Apache-2.0) AND Unicode-3.0")).toBe(false);
    expect(taken("Zlib OR Apache-2.0 OR MIT")).toBe(true);
    const met: Record<string, string> = {};
    for (const system of systems) {
      const all = await crates(folder, system);
      expect(all.length, system).toBeGreaterThan(10);
      expect(all.filter((line) => !COMPILER_ONLY.includes(line.split(" ")[0] ?? "")).filter((line) => !taken((line.split("|")[1] ?? "").replace(" (*)", ""))), system).toEqual([]);
      for (const line of all) {
        // JUNO's own, the programs and the window's stand-in, are named with their folder.
        const read = /^(\S+) v([^ |]+)(?: \(proc-macro\))?\|(.*?)(?: \(\*\))?$/.exec(line.replace(" (*)|", "|"));
        if (read !== null) met[`${read[1] ?? ""} ${read[2] ?? ""}`] = read[3] ?? "";
      }
    }
    // D-759: each is on JUNO's one list of outside things, as it is.
    const listed = JSON.parse(readFileSync(new URL("../../../../docs/outside.json", import.meta.url), "utf8")) as Readonly<Record<typeof list, Readonly<Record<string, string>>>>;
    expect(list === "window_parts" ? { ...ON_WINDOWS_ONLY, ...met } : met).toEqual(listed[list]);
  });
});
