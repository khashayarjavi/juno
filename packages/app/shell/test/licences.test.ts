import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { broughtBy, cratesOf, packagesIn, page, textOf } from "../../../../tools/licences.mjs";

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

  // proves the director's order of D-747: the download carries the text of every one of them, by its name and version
  it.each(PROGRAMS)("$name: the text of each is there to be passed on", async ({ folder, systems, list }) => {
    // The one that is only the building machine's tool goes into nothing that is shipped.
    const met = new Set<string>(Object.keys(ON_WINDOWS_ONLY));
    for (const system of systems) {
      const parts = await cratesOf(fileURLToPath(folder), system);
      // Microsoft's own loader of the web view is linked into the window on Windows, and has terms of its own.
      const loader = parts.filter(({ name }) => name === "Microsoft's WebView2 loader");
      expect(loader, system).toHaveLength(list === "window_parts" && WINDOWS.includes(system) ? 1 : 0);
      for (const { text } of loader) expect(text).toMatch(/^Copyright \(C\) Microsoft Corporation[^]*Redistributions in binary form must reproduce[^]*Antlr3\.Runtime/);
      expect(parts.filter(({ text }) => text.length < 200)).toEqual([]);
      const whole = page(parts);
      for (const { name, version } of parts) {
        expect(whole).toContain(`\n${name} ${version} (`);
        met.add(`${name} ${version}`);
      }
    }
    const listed = JSON.parse(readFileSync(new URL("../../../../docs/outside.json", import.meta.url), "utf8")) as Readonly<Record<typeof list, Readonly<Record<string, string>>>>;
    expect(Object.keys(listed[list]).filter((part) => !met.has(part))).toEqual([]);
  });

  // proves that nothing goes along without its text: such a part stops the making of the downloads
  it("takes no part without a text, and names each once", () => {
    expect(() => textOf({ name: "x", version: "1", licence: "Its-Own", by: "" }, "/nowhere")).toThrow(/x 1 brings no text of its licence \(Its-Own\)/);
    const [one, two] = ["one", "two"].map((name) => ({ name, version: "1", licence: "MIT", text: "The same terms." }));
    expect(page([one, two].filter((each) => each !== undefined)).match(/The same terms\./g)).toHaveLength(1);
    // A package within another's folder counts too; one that only names its licence gets the standard text, with its maker's name.
    const folder = mkdtempSync(join(tmpdir(), "juno-licences-"));
    for (const [at, own] of [[join(folder, "a"), { name: "a", version: "1.0.0", license: "MIT", author: "A Maker" }], [join(folder, "a", "node_modules", "@b", "c"), { name: "@b/c", version: "2.0.0", license: "Its-Own" }]] as const) {
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, "package.json"), JSON.stringify(own));
    }
    expect(() => packagesIn(folder)).toThrow(/@b\/c 2\.0\.0 brings no text/);
    writeFileSync(join(folder, "a", "node_modules", "@b", "c", "LICENCE.md"), "Do as you like.");
    expect(packagesIn(folder).map(({ name, text }) => [name, /Copyright \(c\) A Maker\n\nPermission is hereby granted/.test(text) || text])).toEqual([["a", true], ["@b/c", "Do as you like."]]);
    // So does what a package brings along of another maker, in a folder with a licence of its own.
    mkdirSync(join(folder, "a", "deps", "pty"), { recursive: true });
    writeFileSync(join(folder, "a", "deps", "pty", "LICENSE"), "As its maker says.");
    expect(packagesIn(folder).map(({ name }) => name)).toEqual(["a", "a/deps/pty", "@b/c"]);
    // A crate that brings somebody's compiled part whose terms nobody looked up stops it too.
    writeFileSync(join(folder, "a", "loader.LIB"), "");
    expect(broughtBy("a", "1.0.0", folder)).toEqual([]);
    writeFileSync(join(folder, "a", "loader.LIB"), "code");
    expect(() => broughtBy("a", "1.0.0", folder)).toThrow(/a 1\.0\.0 brings a compiled part/);
    expect(broughtBy("windows_x86_64_msvc", "0.42.2", folder)).toEqual([]);
    rmSync(folder, { recursive: true });
  });
});
