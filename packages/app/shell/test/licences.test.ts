import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Phase 3B Increment 3B.6: what the window is compiled from, against the licences JUNO takes (CLAUDE.md §2 rule 13). */

const TAKEN = ["MIT", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "ISC"];
/** Used by the compiler alone and in nothing that is shipped: MIT or Apache-2.0, with the tables of the Unicode licence (D-1015). */
const COMPILER_ONLY = ["unicode-ident"];
const SYSTEMS = ["x86_64-unknown-linux-gnu", "x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc", "aarch64-apple-darwin", "x86_64-apple-darwin"];

/** Whether one of the licences offered is taken, for each part that has one of its own. */
const taken = (licence: string): boolean => licence.split(" AND ").every((part) => part.replace(/[()]/g, "").split(/ OR |\//).some((each) => TAKEN.includes(each.trim())));

/** Puts the mark into the window's file: cargo names it only where the building machine runs Windows itself. */
const ON_WINDOWS_ONLY = { "winresource 0.1.34": "MIT" };

const crates = (system: string): Promise<string[]> =>
  new Promise((resolve, reject) => {
    execFile("cargo", ["tree", "--locked", "--target", system, "--edges", "normal,build", "--prefix", "none", "--format", "{p}|{l}"], { shell: false, cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => (error === null ? resolve(stdout.split(/\r?\n/).filter((line) => line !== "")) : reject(error)));
  });

describe("the window's parts (D-1015)", () => {
  // proves CLAUDE.md §2 rule 13: no part of the window, on any system, has a licence JUNO does not take
  it("have licences JUNO takes", async () => {
    expect(taken("(MIT OR Apache-2.0) AND Unicode-3.0")).toBe(false);
    expect(taken("Zlib OR Apache-2.0 OR MIT")).toBe(true);
    const met: Record<string, string> = {};
    for (const system of SYSTEMS) {
      const all = await crates(system);
      expect(all.length, system).toBeGreaterThan(20);
      expect(all.filter((line) => !COMPILER_ONLY.includes(line.split(" ")[0] ?? "")).filter((line) => !taken((line.split("|")[1] ?? "").replace(" (*)", ""))), system).toEqual([]);
      for (const line of all) {
        // JUNO's own two, the window and its stand-in, are named with their folder.
        const read = /^(\S+) v([^ |]+)(?: \(proc-macro\))?\|(.*?)(?: \(\*\))?$/.exec(line.replace(" (*)|", "|"));
        if (read !== null) met[`${read[1] ?? ""} ${read[2] ?? ""}`] = read[3] ?? "";
      }
    }
    // D-759: each is on JUNO's one list of outside things, as it is.
    const listed = JSON.parse(readFileSync(new URL("../../../../docs/outside.json", import.meta.url), "utf8")) as { readonly window_parts: Readonly<Record<string, string>> };
    expect({ ...ON_WINDOWS_ONLY, ...met }).toEqual(listed.window_parts);
  });
});
