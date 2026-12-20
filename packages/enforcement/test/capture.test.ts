import { createHash } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SealedChanges, SealedWorkspace, checkpointIgnore, enforcementDefaults, ignoreRules, isIgnored } from "../src/index.js";
import { testLimits, unsealedLauncher } from "./sealed.js";

// Phase 1 Increment 1.10 (D-558, D-559): the sealed program's capture of a project's folder outside its ignored paths,
// by the very program the sealed context runs (here on the host, `unsealedLauncher`; the seal itself is proven in
// test/containers/sealed-copy.test.ts).

let dir: string;
let work: string;
let project: string;

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const changes = (limits = testLimits): SealedChanges => new SealedChanges(new SealedWorkspace(work, unsealedLauncher, limits));
const DEFAULT_IGNORE = checkpointIgnore(enforcementDefaults()).patterns;
const scan = (known: Record<string, string> = {}, content = true, gitignore = true, limits = testLimits) => changes(limits).scan("/work/project", { ignore: DEFAULT_IGNORE, gitignore, known, content });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-capture-"));
  work = join(dir, "work");
  project = join(work, "project");
  mkdirSync(join(project, "src", "deep"), { recursive: true });
  mkdirSync(join(project, "node_modules", "left-pad"), { recursive: true });
  mkdirSync(join(project, ".git", "objects"), { recursive: true });
  mkdirSync(join(project, ".next", "cache"), { recursive: true });
  writeFileSync(join(project, "package.json"), "{}\n");
  writeFileSync(join(project, "src", "a.ts"), "a\n");
  writeFileSync(join(project, "src", "deep", "b.ts"), "b\n");
  writeFileSync(join(project, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
  writeFileSync(join(project, ".git", "objects", "ab"), "object\n");
  writeFileSync(join(project, ".next", "cache", "c"), "cache\n");
  writeFileSync(join(project, "debug.log"), "log\n");
  writeFileSync(join(project, ".gitignore"), "# the project's own\n*.log\n");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 1.10: the ignore list, read as git reads a .gitignore (D-558)", () => {
  // proves D-558: a trailing slash matches folders only, a pattern with a slash is anchored, `*` stays within a name,
  // `**` crosses folders, `!` re-includes, and the last pattern that matches decides
  it("matches folders, names at any depth, anchored paths, globs and re-inclusions", () => {
    const rules = ignoreRules(["node_modules/", "*.log", "/build", "!keep.log", "docs/**/draft", "a?c", "# comment", ""]);
    expect(isIgnored(rules, "node_modules", true)).toBe(true);
    expect(isIgnored(rules, "packages/x/node_modules", true)).toBe(true);
    expect(isIgnored(rules, "node_modules", false)).toBe(false);
    expect(isIgnored(rules, "src/debug.log", false)).toBe(true);
    expect(isIgnored(rules, "keep.log", false)).toBe(false);
    expect(isIgnored(rules, "build", true)).toBe(true);
    expect(isIgnored(rules, "src/build", true)).toBe(false);
    expect(isIgnored(rules, "docs/draft", false)).toBe(true);
    expect(isIgnored(rules, "docs/x/y/draft", false)).toBe(true);
    expect(isIgnored(rules, "abc", false)).toBe(true);
    expect(isIgnored(rules, "a/c", false)).toBe(false);
    expect(isIgnored(rules, "src/a.ts", false)).toBe(false);
  });

  // proves review round 1 of PR #118 (note 1): a pattern from the project's own .gitignore cannot stall the service. The
  // patterns below took 107 s and 6 s as backtracking regular expressions; matched as tokens, each test is at most
  // (tokens + 1) × (path length + 1) steps: 22 × 62 and 26 × 82, about 3,500 in all, so vitest's 5 s default is a hang
  // guard with room of several thousand times (D-471). Classes and escapes still match as git's do.
  it("matches a pathological pattern in time proportional to its length, never backtracking", () => {
    const stars = ignoreRules(["/*a*a*a*a*a*a*a*a*zz"]);
    expect(isIgnored(stars, "a".repeat(60), false)).toBe(false);
    expect(isIgnored(stars, `${"a".repeat(58)}zz`, false)).toBe(true);
    const deep = ignoreRules(["/**/**/**/**/**/**/**/**/zz"]);
    expect(isIgnored(deep, Array.from({ length: 40 }, () => "d").join("/"), false)).toBe(false);
    expect(isIgnored(deep, `${Array.from({ length: 39 }, () => "d").join("/")}/zz`, false)).toBe(true);
    const classes = ignoreRules(["*.[oa]", "lib[!0-9].js", "\\#hash", "x\\*y"]);
    expect(isIgnored(classes, "src/main.o", false)).toBe(true);
    expect(isIgnored(classes, "src/main.c", false)).toBe(false);
    expect(isIgnored(classes, "libx.js", false)).toBe(true);
    expect(isIgnored(classes, "lib7.js", false)).toBe(false);
    expect(isIgnored(classes, "#hash", false)).toBe(true);
    expect(isIgnored(classes, "x*y", false)).toBe(true);
    expect(isIgnored(classes, "xay", false)).toBe(false);
  });

  // proves D-566 (review round 2 of PR #118, note 1): a malformed pattern matches nothing, as in git (checked with `git
  // check-ignore` on these three lines: none of the paths is ignored), so no path git keeps is judged left out and
  // irreversible. Before the fix each was read as a literal ("a[b", "foo\", "build/") and left its path out.
  it("leaves out nothing for an unclosed class, a lone trailing backslash or a doubled trailing slash, as git does", () => {
    const rules = ignoreRules(["a[b", "foo\\", "build//", "[]"]);
    expect(rules).toEqual([]);
    for (const [path, folder] of [["a[b", false], ["foo\\", false], ["foo", false], ["build", true], ["build/x", false], ["[]", false]] as const) expect(isIgnored(rules, path, folder), path).toBe(false);
    // The well-formed neighbours still match: a closed class, an escaped backslash, one trailing slash.
    const good = ignoreRules(["a[b]", "foo\\\\", "build/"]);
    expect(isIgnored(good, "ab", false)).toBe(true);
    expect(isIgnored(good, "foo\\", false)).toBe(true);
    expect(isIgnored(good, "build", true)).toBe(true);
  });

  // proves D-558: the registered defaults leave out git's internals, installed packages and build and cache folders
  it("leaves out .git, node_modules and the common build and cache folders by default", () => {
    const rules = ignoreRules(DEFAULT_IGNORE);
    for (const folder of [".git", "node_modules", ".next", "dist", "build", ".turbo", ".cache", "coverage", "__pycache__", ".venv", "target"]) expect(isIgnored(rules, folder, true), folder).toBe(true);
    for (const kept of ["src", "app", "pages", "public", "package.json", ".gitignore", "README.md"]) expect(isIgnored(rules, kept, kept.includes(".") === false), kept).toBe(false);
  });
});

describe("Increment 1.10: a project's folder captured outside its ignored paths (D-558)", () => {
  // proves D-558: ignored folders are never entered (the registered list and the project's .gitignore), every other file
  // is named with its fingerprint, and a listing reads no byte
  it("lists only what is not ignored, reading no byte for a listing", async () => {
    const listed = await scan({}, false);
    expect(listed).toMatchObject({ ok: true, uncaptured: [] });
    if (!listed.ok) return;
    expect(listed.files.map((file) => file.path).sort()).toEqual([".gitignore", "package.json", "src/a.ts", "src/deep/b.ts"]);
    expect(listed.files.every((file) => file.sha256 === undefined && /^\d+:\d+:\d+:\d+$/.test(file.fp))).toBe(true);
    expect(listed.contents.size).toBe(0);
    expect(listed.rules).toEqual([...DEFAULT_IGNORE, "*.log"]);
  });

  // proves D-558: a capture reads only the files whose fingerprint differs from the one it was given, so its cost is what
  // changed since the last capture
  it("reads only the files changed since the fingerprints it is given", async () => {
    const first = await scan();
    expect(first.ok && first.contents.size).toBe(4);
    if (!first.ok) return;
    const known = Object.fromEntries(first.files.map((file) => [file.path, file.fp]));
    const second = await scan(known);
    expect(second.ok && second.contents.size).toBe(0);
    writeFileSync(join(project, "src", "a.ts"), "a changed\n");
    const third = await scan(known);
    expect(third.ok && [...third.contents.keys()]).toEqual([sha("a changed\n")]);
    expect(third.ok && third.files.find((file) => file.path === "src/a.ts")?.sha256).toBe(sha("a changed\n"));
  });

  // proves D-558: a link, a second name, a special bit and a file past the byte bound are named as not kept, each with
  // why, and never refuse the capture
  it("names what it cannot keep, with why, and keeps the rest", async () => {
    symlinkSync(join(project, "src", "a.ts"), join(project, "src", "link.ts"));
    linkSync(join(project, "src", "deep", "b.ts"), join(dir, "second-name"));
    writeFileSync(join(project, "src", "setuid"), "x");
    chmodSync(join(project, "src", "setuid"), 0o4755);
    writeFileSync(join(project, "big.bin"), Buffer.alloc(2_000_000));
    const captured = await scan({}, true, true, () => ({ entries: 2000, bytes: 1_048_576 }));
    expect(captured.ok).toBe(true);
    if (!captured.ok) return;
    const why = Object.fromEntries(captured.uncaptured.map((item) => [item.path, item.why]));
    expect(Object.keys(why).sort()).toEqual(["big.bin", "src/deep/b.ts", "src/link.ts", "src/setuid"]);
    expect(why["src/link.ts"]).toContain("symbolic link");
    expect(why["src/deep/b.ts"]).toContain("hard link");
    expect(why["src/setuid"]).toContain("set-user-ID");
    expect(why["big.bin"]).toContain("checkpoint.max_bytes");
    expect(captured.files.map((file) => file.path).sort()).toEqual([".gitignore", "package.json", "src/a.ts"]);
  });

  // proves D-559: more files and folders than the bound, counting only those not ignored, refuses the capture
  it("refuses a folder with more entries than the bound, counting only what is not ignored", async () => {
    for (let index = 0; index < 150; index += 1) writeFileSync(join(project, "node_modules", "left-pad", `f${String(index)}.js`), "");
    expect(await scan({}, false, true, () => ({ entries: 100, bytes: 1_048_576 }))).toMatchObject({ ok: true });
    for (let index = 0; index < 100; index += 1) writeFileSync(join(project, "src", `g${String(index)}.ts`), "");
    expect(await scan({}, false, true, () => ({ entries: 100, bytes: 1_048_576 }))).toMatchObject({ ok: false, reason: expect.stringContaining("more than 100 files and folders") });
  });

  // proves D-558: without the .gitignore (the parameter checkpoint.gitignore off), only the registered list applies
  it("adds the project's .gitignore only when asked", async () => {
    const listed = await scan({}, false, false);
    expect(listed.ok && listed.files.map((file) => file.path).sort()).toEqual([".gitignore", "debug.log", "package.json", "src/a.ts", "src/deep/b.ts"]);
  });
});
