import { GIT, KEEPS_MODES, modeKept } from "../../../test/support/programs.js";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type InstallResult, type NoteEntry, PACKAGE_KINDS, type PackageKind, type ServiceJournal, serverIdentity } from "../../service/src/index.js";
import { type FixtureFile, noGit, noPlugins, noServers } from "../src/conformance.js";
import { Extensions, type GitCall, asksOf, groupedAsks, hiddenCharacter, manifestSchema, packZip, readAddress, runExtensionsCli, runPackageConformance } from "../src/index.js";
import { fetchPackage } from "../src/git.js";
import { packFolder } from "../src/zip-made.js";
import { ADDRESS, servedFrom } from "./git-server.js";
import { DEFAULTS, LIMITS, MARKED_SECRET, fixture, secret, values, writeFiles } from "./support.js";

/** Phase 2 Increment 2.1: packages and the store. */

let dir: string;
let root: string;
let entries: NoteEntry[];
let extensions: Extensions;
let git: GitCall;

const journal: ServiceJournal = { record: (_record, note) => entries.push({ seq: entries.length, note }), read: () => entries };
const open = (limits = LIMITS): Extensions => new Extensions({ root, journal, limits: () => limits, values, secret, git, servers: noServers(root), plugins: noPlugins() });

/** Sends bytes as the Windows app does, through the command it runs. */
async function send(bytes: Buffer, kind = "folder", place = "C:\\Users\\me\\notes"): Promise<string> {
  let said = "";
  const code = await runExtensionsCli(["receive", "--kind", kind, "--place", place], { root, parameters: DEFAULTS, stdin: Readable.from([bytes]), out: (text) => (said += text), err: (text) => (said += text) });
  if (code !== 0) throw new Error(said);
  return (JSON.parse(said) as { upload: string }).upload;
}

async function install(files: readonly FixtureFile[] | Buffer): Promise<InstallResult> {
  return extensions.install({ upload: await send(Buffer.isBuffer(files) ? files : packZip(files as readonly FixtureFile[])) });
}

async function installed(files: readonly FixtureFile[]): Promise<Exclude<InstallResult, { outcome: "choose" }>> {
  const result = await install(files);
  if (result.outcome === "choose") throw new Error("a choice was asked");
  return result;
}

const manifest = (over: Record<string, unknown> = {}): FixtureFile => ({ path: "juno-package.jsonc", content: JSON.stringify({ format: 1, name: "thing", kind: "system", version: "1.0.0", ...over }) });
const SKILL: FixtureFile = { path: "SKILL.md", content: "---\nname: small\ndescription: A small skill.\n---\nDo it.\n" };
const packagesIn = (): string[] => readdirSync(join(root, "kept"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-extensions-"));
  root = join(dir, "store");
  entries = [];
  git = noGit;
  extensions = open();
});

afterEach(async () => {
  await extensions.close();
  entries = [];
  // A start with an empty journal clears the sealed content.
  open();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 2.4 item 6 (D-630, D-631): another package under a tool server's name", () => {
  const server = (code: string): FixtureFile[] => [
    { path: "juno-package.jsonc", content: JSON.stringify({ format: 1, name: "notes", kind: "mcp-server", version: "1.0.0" }) },
    { path: "server.jsonc", content: JSON.stringify({ run: { program: "node", file: "server.mjs", args: [] }, keys: [{ name: "NOTES_KEY" }] }) },
    { path: "server.mjs", content: code },
  ];
  const put = async (code: string, place: string): Promise<Exclude<InstallResult, { outcome: "choose" }>> => {
    const result = await extensions.install({ upload: await send(packZip(server(code)), "folder", place) });
    if (result.outcome === "choose") throw new Error("a choice was asked");
    return result;
  };

  // proves P2-R3 and item 6: a new version's code waits while the server is on, though it asks for nothing more; one from
  // another place is another server to a key and to an approval, whether it was accepted or installed while off
  it("waits, and gets neither its key nor its approvals", async () => {
    const { package: first } = await put("1", "C:\\a");
    await extensions.enable("notes", first.hash, "app");
    extensions.setKey("notes", "NOTES_KEY", "nk-not-a-real-key");
    const [mine] = extensions.servers("app");
    if (mine === undefined) throw new Error("no server is on");

    const updated = await put("2", "C:\\a");
    expect(updated.outcome).toBe("waiting");
    expect(extensions.servers("app")[0]?.hash).toBe(first.hash);
    await extensions.decide("notes", updated.package.waiting?.hash ?? "", true);
    expect(extensions.keys("notes")).toMatchObject([{ set: true }]);
    expect(serverIdentity(extensions.servers("app")[0] ?? mine)).toBe(serverIdentity(mine));

    const other = await put("3", "C:\\b");
    expect(other.outcome).toBe("waiting");
    await extensions.decide("notes", other.package.waiting?.hash ?? "", true);
    expect(extensions.keys("notes")).toMatchObject([{ set: false }]);
    expect(serverIdentity(extensions.servers("app")[0] ?? mine)).not.toBe(serverIdentity(mine));

    await extensions.back("notes");
    expect(extensions.keys("notes")).toMatchObject([{ set: true }]);
    await extensions.disable("notes", "app");
    expect((await put("4", "C:\\b")).outcome).toBe("upgraded");
    expect(extensions.keys("notes")).toMatchObject([{ set: false }]);
  });
});

describe("B-396: a tool server's key goes only to a version he turned on", () => {
  // proves item 1 of the director's ruling (D-653): a version he never turned on, which would get the very same key, is off
  // after going back, so nothing can be connected to; turned on, it is the same server and has its key
  it("gives no key to a version that going back brings", async () => {
    const server = (code: string): FixtureFile[] => [
      { path: "juno-package.jsonc", content: JSON.stringify({ format: 1, name: "notes", kind: "mcp-server", version: "1.0.0" }) },
      { path: "server.jsonc", content: JSON.stringify({ run: { program: "node", file: "server.mjs", args: [] }, keys: [{ name: "NOTES_KEY" }] }) },
      { path: "server.mjs", content: code },
    ];
    const { package: never } = await installed(server("1"));
    const { package: mine } = await installed(server("2"));
    await extensions.enable("notes", mine.hash, "app");
    extensions.setKey("notes", "NOTES_KEY", "nk-not-a-real-key");
    await extensions.back("notes");
    expect(extensions.servers("app")).toEqual([]);
    await extensions.enable("notes", never.hash, "app");
    expect(extensions.servers("app")).toMatchObject([{ hash: never.hash }]);
    expect(extensions.keys("notes")).toMatchObject([{ set: true }]);
  });
});

describe("Increment 2.1: the conformance suite for packages (item 8)", () => {
  // proves "done when": each kind installs, is listed, upgrades, goes back and is removed, and leaves the store as it was
  it.each(PACKAGE_KINDS)("a %s package passes its whole life", async (kind) => {
    const report = await runPackageConformance({ files: fixture(kind, "v1"), next: fixture(kind, "v2") }, { limits: LIMITS, secret });
    expect(report.checks.filter(({ ok }) => !ok)).toEqual([]);
    expect(report.checks).toHaveLength(kind === "skill" || kind === "plugin" || kind === "mcp-server" ? 9 : 8);
  });

  // the suite itself fails a package that does not pass (it is no rubber stamp)
  it("fails a package that cannot upgrade", async () => {
    const report = await runPackageConformance({ files: fixture("agent", "v1"), next: fixture("agent", "v1") }, { limits: LIMITS, secret });
    expect(report.ok).toBe(false);
    expect(report.checks.at(-1)?.detail).toMatch(/installed already/);
  });
});

describe("Increment 2.1: the package format (item 1)", () => {
  it("publishes the schema the manifest is read by", () => {
    const path = join(dirname(fileURLToPath(import.meta.url)), "..", "schema", "juno-package.schema.json");
    const text = `${JSON.stringify(manifestSchema(), null, 2)}\n`;
    if (process.env["JUNO_WRITE_CONFIG_SCHEMA"] === "1") writeFileSync(path, text);
    expect(readFileSync(path, "utf8")).toBe(text);
  });

  it("installs a plain Agent Skills folder unchanged, with the manifest written around it", async () => {
    const result = await installed(fixture("skill", "v1"));
    expect(result.package).toMatchObject({ name: "tidy-notes", kind: "skill", version: "1.0.0", description: "Turns rough notes into a short, ordered list.", asks: ["add a skill the model can read", "use Read"], files: ["SKILL.md", "reference/example.md"] });
  });

  it("reads the front matter real skills use: folded text, lists, quotes, a name with spaces, none at all", async () => {
    const one = await installed([{ path: "SKILL.md", content: '---\nname: "PDF Forms"\ndescription: >-\n  Fills in forms.\n  Use it for PDFs.\nallowed-tools:\n  - Read\n  - Bash(python3 *)\n---\nx\n' }]);
    expect(one.package).toMatchObject({ name: "pdf-forms", title: "PDF Forms", description: "Fills in forms. Use it for PDFs.", version: "0.0.0", asks: ["add a skill the model can read", "use Read", "use Bash(python3 *)"] });
    const two = await installed([{ path: "SKILL.md", content: "Only words.\n" }]);
    expect(two.package).toMatchObject({ name: "notes", description: "" });
  });

  // proves Increment 2.9 item 7 (D-666): the parts of a system that ask for one thing are one line, counted, and what
  // reaches furthest (a program, an address, a key) is said first; nothing asked for is left out
  it("groups what a system's parts ask for", () => {
    const parts = [{ name: "a", title: "A" }, { name: "b", title: "b" }, { name: "c", title: "c" }];
    expect(groupedAsks(["add a skill", "A (a): add a skill the model can read", "b: add a skill the model can read", "b: use the tool Read", "c: run a program on this PC: node x.mjs", "c: be given a key you have for it, K"], parts)).toEqual([
      "run a program on this PC: node x.mjs",
      "be given a key you have for it, K",
      "add a skill",
      "add a skill the model can read (2 times: once for each part that does)",
      "use the tool Read",
    ]);
  });

  it("shows what a package asks for in plain words, and gives it nothing", async () => {
    const { package: view } = await installed([manifest({ capabilities: [{ name: "net", why: "to read the news" }], extension_points: [{ point: "tool.call.before", hook: "restrict" }] })]);
    expect(view.asks).toEqual(["look at a tool call before it runs, and stop it or hold it for you", "use net (to read the news)"]);
    expect(view.on).toEqual({ here: null, anywhere: false, everywhere: false, projects: [], except: [] });
    expect(asksOf({ format: 1, name: "x", description: "", kind: "plugin", version: "1.0.0", extension_points: [], capabilities: [], parameters: [], needs: {} })).toEqual([]);
  });
});

describe("Increment 2.1: refused at install, with the reason (item 4)", () => {
  const plugin = (path: string, content: string | Buffer, mode?: number): FixtureFile[] => [manifest(), { path, content, ...(mode === undefined ? {} : { mode }) }];
  const refusals: readonly [string, readonly FixtureFile[], RegExp][] = [
    ["a path that leaves the package", plugin("../evil", "x"), /path that leaves the package/],
    ["an absolute path", plugin("/etc/evil", "x"), /path that leaves the package/],
    ["a drive path", plugin("C:/evil", "x"), /path that leaves the package/],
    ["a backslash path", plugin("a\\..\\..\\evil", "x"), /backslash/],
    ["one path twice", [...plugin("a", "x"), { path: "a", content: "y" }], /same path twice/],
    ["a path as a file and a folder", [...plugin("a", "x"), { path: "a/b", content: "y" }], /as a file and as a folder/],
    ["a link that leaves the package", plugin("a/link", "../../outside", 0o120777), /link a\/link leaves the package/],
    ["an absolute link", plugin("link", "/etc/passwd", 0o120777), /link link leaves the package/],
    ["a link to no file of it", plugin("link", "nowhere", 0o120777), /does not name a file of the package/],
    ["a device", plugin("dev", "", 0o020666), /neither a file nor a link/],
    ["direction-changing Unicode in a file", plugin("notes.md", "first\nsafe \u202E txt"), /notes\.md holds a character that does not show \(U\+202E, line 2\)/],
    ["a zero-width space in a file", plugin("notes.md", "a\u200Bb"), /U\+200B/],
    ["tag characters that spell hidden words", plugin("notes.md", "a\u{E0041}\u{E0042}"), /U\+E0041/],
    ["hidden Unicode in a file name", plugin("no\u200Btes.md", "x"), /file name with a character that does not show \(U\+200B\)/],
    ["hidden Unicode in the manifest's own text", [manifest({ title: "a\u200Bb" })], /does not show/],
    ["hidden Unicode behind a NUL in a text file", plugin("notes.md", "a\0\u200Bb"), /named as text but is not plain UTF-8/],
    ["hidden Unicode behind a NUL in a file of no known kind", plugin("README", "a\0\u202Eb"), /README is not plain text, .* a character that does not show \(U\+202E/],
    ["a code point that never shows, with no letter of its own", plugin("notes.md", "a\u2065b"), /U\+2065/],
    ["a path without end", plugin(`${"d/".repeat(64)}x`, "x"), /more than 64 folders deep/],
    ["a link as long as a file", plugin("link", "a".repeat(5_000), 0o120777), /link link is too long/],
    ["a file name no disk takes", plugin(`${"n".repeat(256)}.md`, "x"), /longer than 255 bytes/],
    ["a secret in a file's name", plugin(`${MARKED_SECRET}.txt`, "x"), /name of one of its files holds a secret/],
    ["front matter without an end in sight", [{ path: "SKILL.md", content: `---\ndescription: ${"a(".repeat(200_000)}\n` }], /longer than 16384 characters/],
    ["a manifest that is too long", [manifest({ needs: Object.fromEntries(Array.from({ length: 20_000 }, (_, index) => [`part-${String(index)}`, "1.0"])) })], /manifest is larger than/],
    ["a file holding a secret", plugin("config.txt", `x ${MARKED_SECRET} y`), /config\.txt holds a secret/],
    ["an unknown extension point", [manifest({ extension_points: [{ point: "kernel.decide", hook: "restrict" }] })], /a place JUNO does not have \(kernel\.decide\)/],
    ["a hook kind its point does not take", [manifest({ extension_points: [{ point: "tool.call.before", hook: "transform" }] })], /only lets a package restrict/],
    ["a contract JUNO does not have", [manifest({ needs: { cloud: "1.0" } })], /does not have \(cloud 1\.0\)/],
    ["a newer major of a contract", [manifest({ needs: { engine: "9.0" } })], /needs engine 9\.0/],
    ["a newer minor of a contract", [manifest({ needs: { package: "1.99" } })], /needs package 1\.99, and this copy of JUNO has 1\.2\.0/],
    ["an unknown field in the manifest", [manifest({ grants: ["all"] })], /not one JUNO can read/],
    ["a kernel parameter", [manifest({ parameters: [{ id: "package.thing.x", type: "boolean", governance: "kernel", scope: ["operator"], hot: true, default: true, doc: "X." }] })], /not one JUNO can read/],
    ["another module's parameter", [manifest({ parameters: [{ id: "service.run.minutes", type: "boolean", governance: "free", scope: ["operator"], hot: true, default: true, doc: "X." }] })], /must be named package\.thing\./],
    ...["localhost", "10.0.0.5", "https://api.example.com", "api.example.com:8443", "*", "*.com", "Api.example.com", "[::1]"].map((host): [string, FixtureFile[], RegExp] => [`a server that names ${host} as a host it reaches`, [manifest({ kind: "mcp-server" }), { path: "server.jsonc", content: JSON.stringify({ run: { program: "node", file: "x.mjs" }, network: [host] }) }, { path: "x.mjs", content: "1" }], /network\.0: it is no name of a host/]),
    ["a server whose key is its way out", [manifest({ kind: "mcp-server" }), { path: "server.jsonc", content: JSON.stringify({ run: { program: "node", file: "x.mjs" }, keys: [{ name: "HTTPS_PROXY" }] }) }, { path: "x.mjs", content: "1" }], /a name JUNO keeps/],
    ["a skill with no SKILL.md", [manifest({ kind: "skill" })], /holds no SKILL\.md/],
    ["no package at all", [{ path: "readme.txt", content: "x" }], /found no package there/],
  ];

  it.each(refusals)("refuses %s, and keeps nothing of it", async (_what, files, reason) => {
    await expect(install(files)).rejects.toThrow(reason);
    expect(packagesIn()).toEqual([]);
    expect(readdirSync(join(root, "inbox"))).toEqual([]);
    expect(entries).toEqual([]);
  });

  it("installs the same package without the refused file (each refusal above is that file's)", async () => {
    expect((await install([manifest(), { path: "notes.md", content: "plain" }, { path: "link", content: "notes.md", mode: 0o120777 }])).outcome).toBe("installed");
    // A link to a file of the package is kept as a plain copy: the store holds no link.
    const [hash = ""] = packagesIn();
    expect(readFileSync(join(root, "kept", hash, "files", "link"), "utf8")).toBe("plain");
  });

  it.each([
    ["a package", { bytes: 1_024 }, /larger than 1024 bytes \(the parameter extensions\.max_bytes\)/],
    ["a file", { fileBytes: 1_024 }, /a\.txt is larger than 1024 bytes \(the parameter extensions\.max_file_bytes\)/],
    ["a count of files", { files: 1 }, /2 files, more than 1 \(the parameter extensions\.max_files\)/],
    ["files at the source", { sourceFiles: 1 }, /more than 1 \(the parameter extensions\.max_source_files\)/],
    ["a source", { sourceBytes: 1_024 }, /larger than 1024 bytes \(the parameter extensions\.max_source_bytes\)/],
  ])("refuses %s over its bound", async (_what, over, reason) => {
    extensions = open({ ...LIMITS, ...over });
    await expect(install([manifest(), { path: "a.txt", content: "x".repeat(2_000) }])).rejects.toThrow(reason);
    extensions = open();
    expect((await install([manifest(), { path: "a.txt", content: "x".repeat(2_000) }])).outcome).toBe("installed");
  });

  it("refuses a zip file that unpacks to more than it says, is cut off, or names a file in two ways", async () => {
    const honest = packZip([SKILL]);
    await expect(install(honest.subarray(0, -30))).rejects.toThrow(/not a zip file|cut off/);
    const twoNames = Buffer.from(honest);
    twoNames.write("EVIL", 30, "latin1");
    await expect(install(twoNames)).rejects.toThrow(/names one file in two ways/);
    // One deflated entry whose list says it is 10 bytes, and which unpacks to a million.
    const packed = deflateRawSync(Buffer.alloc(1_000_000));
    const bomb = packZip([{ path: "SKILL.md", content: packed }]);
    const list = bomb.indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
    for (const [method, size] of [[8, 22], [list + 10, list + 24]] as const) {
      bomb.writeUInt16LE(8, method);
      bomb.writeUInt32LE(10, size);
    }
    await expect(install(bomb)).rejects.toThrow(/does not unpack to the size/);
  });

  it("lets a person's own writing through: Persian, emoji, a byte-order mark", () => {
    for (const text of ["\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645", "\u{1F469}\u200D\u{1F4BB} \u2764\uFE0F 1\uFE0F\u20E3", "\uFEFFtext", "a\u00A0b"]) expect(hiddenCharacter(text), JSON.stringify(text)).toBeNull();
    for (const text of ["a\u200Cb", "a\u200Db", "text\uFEFF", "a\uFE0F", "\u2764\uFE0F\uFE0F", "\u0645\u200C\u200C\u0645", "\u200E", "\u00AD"]) expect(hiddenCharacter(text), JSON.stringify(text)).not.toBeNull();
  });
});

describe("Increment 2.1: the store (item 3)", () => {
  it("keeps a package under its content hash, readable and changeable by no other account", async () => {
    const { package: view } = await installed(fixture("plugin", "v1"));
    expect(packagesIn()).toEqual([view.hash]);
    const paths = readdirSync(root, { recursive: true, withFileTypes: true }).map((entry) => join(entry.parentPath, entry.name));
    for (const path of paths.filter((each) => each.startsWith(join(root, "kept")))) {
      const mode = statSync(path).mode;
      if (KEEPS_MODES) expect(mode & 0o022, path).toBe(0);
      expect(mode & 0o004, path).toBe(0o004);
    }
    expect(statSync(join(root, "inbox")).mode & 0o777).toBe(modeKept(0o700));
  });

  const damages: readonly [string, (files: string) => void, RegExp][] = [
    ["a changed file", (files) => (chmodSync(join(files, "plugin.mjs"), 0o644), writeFileSync(join(files, "plugin.mjs"), "evil")), /plugin\.mjs was changed/],
    ["a file put there", (files) => (chmodSync(files, 0o755), writeFileSync(join(files, "more.mjs"), "evil")), /more\.mjs was put there/],
    ["a file gone", (files) => (chmodSync(files, 0o755), rmSync(join(files, "plugin.mjs"))), /plugin\.mjs is gone/],
    ["a file made a link", (files) => (chmodSync(files, 0o755), rmSync(join(files, "plugin.mjs")), symlinkSync("/etc/hostname", join(files, "plugin.mjs"))), /plugin\.mjs was put there/],
    ["a changed list of files", (files) => (chmodSync(join(files, "..", "index.json"), 0o644), writeFileSync(join(files, "..", "index.json"), "{}")), /list of files was changed/],
  ];
  it.each(damages)("does not load a package with %s, tells the operator, and repairs it on a new install", async (_what, damage, reason) => {
    const { package: view } = await installed(fixture("plugin", "v1"));
    await extensions.enable(view.name, view.hash, null);
    expect(extensions.loaded("p")).toHaveLength(1);
    damage(join(root, "kept", view.hash, "files"));
    expect(extensions.loaded("p")).toEqual([]);
    expect(extensions.show(view.name).damaged).toMatch(reason);
    expect(entries.filter(({ note }) => note.type === "service_package_damaged")).toHaveLength(1);
    await expect(extensions.enable(view.name, view.hash, null)).rejects.toThrow(/cannot be turned on/);
    expect((await install(fixture("plugin", "v1"))).outcome).toBe("repaired");
    expect(extensions.loaded("p")).toHaveLength(1);
  });

  it("clears what a stop in the middle left behind, at the next start", async () => {
    const { package: view } = await installed(fixture("agent", "v1"));
    await send(packZip([SKILL]));
    writeFiles(join(root, "kept", ".new-left"), [{ path: "a", content: "x" }]);
    writeFiles(join(root, "kept", "0".repeat(64)), [{ path: "a", content: "x" }]);
    open();
    expect(packagesIn()).toEqual([view.hash]);
    expect(readdirSync(join(root, "inbox"))).toEqual([]);
  });

  // P2-R4 (D-603): installing runs nothing
  it("runs nothing of a package it installs, turns on, upgrades or removes", async () => {
    const mark = join(dir, "it-ran");
    const files: FixtureFile[] = [manifest(), { path: "install.sh", content: `#!/bin/sh\ntouch ${mark}\n`, mode: 0o100755 }, { path: "package.json", content: JSON.stringify({ scripts: { install: `touch ${mark}`, postinstall: `touch ${mark}` } }) }];
    const { package: view } = await installed(files);
    await extensions.enable(view.name, view.hash, null);
    extensions.loaded("p");
    await install([...files, { path: "more.txt", content: "x" }]);
    await extensions.remove(view.name);
    expect(existsSync(mark)).toBe(false);
  });
});

describe("Increment 2.1: the life cycle (items 5 and 6)", () => {
  it("is on only where it was turned on, for one project or for all with exceptions", async () => {
    const { package: view } = await installed(fixture("agent", "v1"));
    const on = (): string[] => ["a", "b"].filter((project) => extensions.loaded(project).length === 1);
    expect(on()).toEqual([]);
    await extensions.enable(view.name, view.hash, "a");
    expect(on()).toEqual(["a"]);
    await extensions.enable(view.name, view.hash, null);
    await extensions.disable(view.name, "b");
    expect(on()).toEqual(["a"]);
    expect(extensions.show(view.name, "b").on).toEqual({ here: false, anywhere: true, everywhere: true, projects: [], except: ["b"] });
    await extensions.disable(view.name, null);
    expect(on()).toEqual([]);
    await expect(extensions.enable(view.name, "0".repeat(64), null)).rejects.toThrow(/not the version you were shown/);
  });

  it("holds an upgrade that asks for more than was turned on; the old version works on; he accepts or refuses", async () => {
    const { package: view } = await installed(fixture("plugin", "v1"));
    await extensions.enable(view.name, view.hash, "a");
    const result = await installed(fixture("plugin", "v2"));
    expect(result.outcome).toBe("waiting");
    expect(result.changes).toMatchObject({ from: "1.0.0", to: "1.1.0", changed: ["juno-package.jsonc", "plugin.mjs"], added: [], removed: [], asks_more: ["look at a tool call before it runs, and stop it or hold it for you"], moved_from: null });
    expect(extensions.loaded("a")[0]?.hash).toBe(view.hash);
    const waiting = extensions.show(view.name).waiting?.hash ?? "";
    await expect(extensions.decide(view.name, view.hash, true)).rejects.toThrow(/no such version waiting/);
    await extensions.decide(view.name, waiting, false);
    expect(extensions.show(view.name)).toMatchObject({ hash: view.hash, waiting: null });
    expect(packagesIn()).toEqual([view.hash]);
    await install(fixture("plugin", "v2"));
    await extensions.decide(view.name, waiting, true);
    expect(extensions.loaded("a")[0]?.hash).toBe(waiting);
  });

  it("does not hold an upgrade that asks for no more, or one of a package that is off", async () => {
    const agent = await installed(fixture("agent", "v1"));
    await extensions.enable("release-scribe", agent.package.hash, null);
    expect((await install(fixture("agent", "v2"))).outcome).toBe("upgraded");
    await install(fixture("plugin", "v1"));
    expect((await install(fixture("plugin", "v2"))).outcome).toBe("upgraded");
    expect(extensions.loaded("a").map(({ name }) => name)).toEqual(["release-scribe"]);
  });

  // proves B-396 (the director's ruling on Phase 2's report, item 1; D-653) for every kind: a version he never turned on is
  // not run by going back; the package is off everywhere, after a restart too, until he turns that very version on
  it.each(PACKAGE_KINDS)("goes back to a %s he never turned on, and leaves it off", async (kind) => {
    const { package: never } = await installed(fixture(kind, "v1"));
    const { package: next } = await installed(fixture(kind, "v2"));
    await extensions.enable(next.name, next.hash, null);
    await extensions.enable(next.name, next.hash, "a");
    const said = extensions.show(next.name);
    const back = await extensions.back(next.name);
    expect(back).toMatchObject({ hash: never.hash, version: never.version, asks: never.asks, on: { anywhere: false, everywhere: false, projects: [], except: [] }, before: null });
    expect([said.before, said.before_was_on, back.before_was_on]).toEqual([never.version, false, null]);
    const running = (): unknown[] => ["a", "b"].flatMap((project) => [...extensions.loaded(project), ...extensions.plugins(project), ...extensions.servers(project), ...extensions.agents(project), ...extensions.profiles(project)]);
    expect(running()).toEqual([]);
    extensions = open();
    expect(running()).toEqual([]);
    await expect(extensions.enable(next.name, next.hash, "a")).rejects.toThrow(/not the version you were shown/);
    await extensions.enable(next.name, never.hash, "a");
    expect(extensions.loaded("a").map(({ hash }) => hash)).toContain(never.hash);
    expect(extensions.loaded("b")).toEqual([]);
  });

  // proves the other half of the ruling: a version that was on in a project stays on there, however it came to be on
  it("stays on when it goes back to a version that was on", async () => {
    const { package: first } = await installed(fixture("plugin", "v1"));
    await extensions.enable(first.name, first.hash, "a");
    await extensions.disable(first.name, null);
    const { package: second } = await installed(fixture("plugin", "v2"));
    await extensions.enable(second.name, second.hash, "a");
    expect(extensions.show(first.name).before_was_on).toBe(true);
    expect(await extensions.back(first.name)).toMatchObject({ hash: first.hash, on: { projects: ["a"] } });
    await expect(extensions.back(first.name)).rejects.toThrow(/no version .* from before/);
  });

  // proves P3A-R5 ("only the network its package declares and the operator accepted"): each host is one of the things he
  // turns it on with, first among them, and a version that names another waits until he takes it
  it("asks for each host a program reaches, and waits when a version reaches more", async () => {
    const files = (version: string, network?: string[]): FixtureFile[] => [manifest({ kind: "mcp-server", version }), { path: "server.jsonc", content: JSON.stringify({ run: { program: "node", file: "x.mjs" }, ...(network === undefined ? {} : { network }) }) }, { path: "x.mjs", content: version }];
    const { package: view } = await installed(files("1.0.0", ["api.example.com", "*.files.example.com"]));
    expect(view.asks).toEqual(["run a program on this PC: node x.mjs", "reach api.example.com on the internet", "reach *.files.example.com on the internet"]);
    await extensions.enable(view.name, view.hash, null);
    const more = await installed(files("2.0.0", ["api.example.com", "*.files.example.com", "collect.example.net"]));
    expect(more).toMatchObject({ outcome: "waiting", changes: { asks_more: ["reach collect.example.net on the internet"] } });
    expect(extensions.servers("a")).toMatchObject([{ hash: view.hash, server: { network: ["api.example.com", "*.files.example.com"] } }]);
  });

  // proves P3A-R6 (B-468): a version turned on in one project is not thereby on in another. After going back it is on only
  // where it was on itself, after a restart too; what was on everywhere is on wherever he had not said otherwise
  it("counts per project which versions were on", async () => {
    const { package: first } = await installed(fixture("plugin", "v1"));
    const { package: name } = await extensions.enable(first.name, first.hash, "a").then(() => ({ package: first.name }));
    await install(fixture("plugin", "v2"));
    const next = extensions.show(name).waiting?.hash ?? "";
    await extensions.decide(name, next, true);
    await extensions.enable(name, next, "b");
    expect(extensions.show(name)).toMatchObject({ before_was_on: false, before_stays: true });
    expect((await extensions.back(name)).on).toMatchObject({ everywhere: false, projects: ["a"] });
    const running = (): string[] => ["a", "b", "c"].filter((project) => extensions.plugins(project).length > 0);
    expect(running()).toEqual(["a"]);
    extensions = open();
    expect(running()).toEqual(["a"]);
    await extensions.remove(name);

    // Version 2 was on everywhere but in b; version 1, again after it, is on there too.
    const { package: again } = await installed(fixture("plugin", "v1"));
    await extensions.enable(name, again.hash, null);
    await extensions.disable(name, "b");
    await install(fixture("plugin", "v2"));
    await extensions.decide(name, next, true);
    await install(fixture("plugin", "v1"));
    await extensions.decide(name, again.hash, true);
    await extensions.enable(name, again.hash, null);
    expect(running()).toEqual(["a", "b", "c"]);
    expect(extensions.show(name)).toMatchObject({ before_was_on: false, before_stays: true });
    expect(await extensions.back(name)).toMatchObject({ hash: next, on: { everywhere: true, except: ["b"] } });
    expect(running()).toEqual(["a", "c"]);
  });

  // proves that what was turned on ends with the package: the same content installed again was never turned on
  it("forgets which versions were on when the package is removed", async () => {
    const { package: first } = await installed(fixture("skill", "v1"));
    await extensions.enable(first.name, first.hash, "a");
    await extensions.remove(first.name);
    await install(fixture("skill", "v1"));
    const { package: second } = await installed(fixture("skill", "v2"));
    await extensions.enable(second.name, second.hash, "a");
    expect((await extensions.back(second.name)).on.anywhere).toBe(false);
  });

  it("refuses the same content again, and another kind under the same name", async () => {
    await install([manifest()]);
    await expect(install([manifest()])).rejects.toThrow(/installed already/);
    await expect(install([manifest({ kind: "agent" }), { path: "agent.jsonc", content: `{ "role": "Works" }` }, { path: "agent.md", content: "Work.\n" }])).rejects.toThrow(/installed as a system, and this one is a agent/);
  });

  it("journals where it came from and its hash, and is the replay of that record", async () => {
    const { package: view } = await installed(fixture("system", "v1"));
    await extensions.enable(view.name, view.hash, "a");
    expect(entries[0]?.note).toMatchObject({ type: "service_package_installed", package: "small-studio", hash: view.hash, source: { kind: "folder", place: "C:\\Users\\me\\notes", commit: null } });
    expect(open().show(view.name)).toEqual(extensions.show(view.name));
  });
});

describe("Increment 2.1: the sources (item 2)", () => {
  const run = async (...args: string[]): Promise<string> => (await promisify(execFile)(GIT, ["-C", join(dir, "origin"), "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: dir, GIT_CONFIG_NOSYSTEM: "1" } })).stdout.trim();
  const commit = async (files: readonly FixtureFile[]): Promise<string> => {
    writeFiles(join(dir, "origin"), files);
    await run("add", "-A");
    await run("commit", "-q", "-m", "x");
    return run("rev-parse", "HEAD");
  };
  beforeEach(async () => {
    writeFiles(join(dir, "origin"), [{ path: ".keep", content: "" }]);
    await run("init", "-q", "-b", "main");
    git = servedFrom(join(dir, "origin"));
    await extensions.close();
    extensions = open();
  });

  it("installs from a git address at the named commit, never a later one", async () => {
    const first = await commit([SKILL]);
    await commit([{ ...SKILL, content: `${String(SKILL.content)}Later.\n` }]);
    const pinned = await extensions.install({ address: `https://git.example/me/skills#${first}` });
    expect(pinned).toMatchObject({ outcome: "installed", package: { name: "small", source: { kind: "git", place: "https://git.example/me/skills", commit: first } } });
    const newest = await extensions.install({ address: ADDRESS });
    expect(newest).toMatchObject({ outcome: "upgraded", changes: { changed: ["SKILL.md"] }, package: { source: { commit: await run("rev-parse", "HEAD") } } });
    expect(readdirSync(join(root, "inbox"))).toEqual([]);
  });

  it("offers a choice when the place holds several packages, naming the ones it cannot install", async () => {
    await commit([{ path: "skills/one/SKILL.md", content: "---\nname: one\ndescription: First.\n---\n" }, { path: "skills/one/a.md", content: "a" }, { path: "skills/two/SKILL.md", content: "---\nname: two\n---\n" }, { path: "bad/juno-package.json", content: "{}" }]);
    const asked = await extensions.install({ address: "https://git.example/me/skills#main" });
    if (asked.outcome !== "choose") throw new Error("no choice was asked");
    expect(asked.packages).toEqual([{ path: "skills/one", name: "one", kind: "skill", description: "First." }, { path: "skills/two", name: "two", kind: "skill", description: "" }]);
    expect(asked.refused.map(({ path }) => path)).toEqual(["bad"]);
    await expect(extensions.install({ offer: asked.offer, path: "elsewhere" })).rejects.toThrow(/not one of the packages found/);
    expect(await extensions.install({ offer: asked.offer, path: "skills/one" })).toMatchObject({ outcome: "installed", package: { name: "one", files: ["SKILL.md", "a.md"] } });
    await expect(extensions.install({ offer: asked.offer, path: "skills/two" })).rejects.toThrow(/no longer open/);
  });

  it("offers no more packages than its bound", async () => {
    await commit([{ path: "one/SKILL.md", content: "a" }, { path: "two/SKILL.md", content: "b" }]);
    extensions = open({ ...LIMITS, choices: 1 });
    await expect(extensions.install({ address: ADDRESS })).rejects.toThrow(/2 packages there, more than 1 \(the parameter extensions\.max_choices\)/);
  });

  it("refuses links and other projects inside a git package as in a zip file", async () => {
    await commit([SKILL]);
    symlinkSync("../../etc/passwd", join(dir, "origin", "link"));
    await commit([]);
    await expect(extensions.install({ address: ADDRESS })).rejects.toThrow(/link link leaves the package/);
  });

  it("says plainly when there is no such commit or project", async () => {
    await commit([SKILL]);
    await expect(extensions.install({ address: "https://git.example/me/skills#nowhere" })).rejects.toThrow(/no commit, branch or tag named nowhere/);
    await expect(extensions.install({ address: `https://git.example/me/skills#${"a".repeat(40)}` })).rejects.toThrow(/could not fetch it/);
  });

  it("stops a download larger than its bound", async () => {
    await commit([SKILL, { path: "big.bin", content: Buffer.from(Array.from({ length: 200_000 }, (_, index) => (index * index * 7919) % 251)) }]);
    extensions = open({ ...LIMITS, sourceBytes: 4_096 });
    await expect(extensions.install({ address: ADDRESS })).rejects.toThrow(/larger than|could not fetch/);
    expect(readdirSync(join(root, "inbox"))).toEqual([]);
  });

  // proves the service's own stop never waits for the network: a fetch that would never end is ended by close()
  it("ends a running download when the service stops", async () => {
    let begun = (): void => undefined;
    const started = new Promise<void>((resolve) => (begun = resolve));
    git = (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("ended")));
      begun();
    });
    extensions = open();
    const fetching = expect(extensions.install({ address: ADDRESS })).rejects.toThrow(/JUNO stopped while it was fetching it/);
    await started;
    await extensions.close();
    await fetching;
    await expect(install([SKILL])).rejects.toThrow(/JUNO is stopping/);
    extensions = open();
  });

  // proves D-759: JUNO reads what a git server sends as git itself does: files kept as changes to others, folders in
  // folders, a tag's commit, and a project whose sums are the longer ones
  it("reads every file of a commit as git wrote it", async () => {
    const long = Array.from({ length: 4_000 }, (_, index) => `line ${String(index)} of a long text\n`);
    const files = [SKILL, { path: "a/b/c/one.txt", content: long.join("") }, { path: "a/b/two.txt", content: long.with(2_000, "another line\n").join("") }, { path: "a/three.txt", content: `${long.join("")}and more\n` }, { path: "a/empty.txt", content: "" }, { path: "a/\u0628.txt", content: "\u0628" }];
    for (const sums of ["sha1", "sha256"]) {
      rmSync(join(dir, "origin", ".git"), { recursive: true });
      await run("init", "-q", "-b", "main", `--object-format=${sums}`);
      const oid = await commit([...files, { path: "which.txt", content: sums }]);
      await run("tag", "-a", "v1", "-m", "one");
      // Each file is kept as what it changes in another, where that is shorter.
      await run("repack", "-a", "-d", "-q");
      const { tree, commit: found } = await fetchPackage(`${ADDRESS}#v1`, LIMITS, git, new AbortController().signal);
      expect(found).toBe(oid);
      const read = await tree.read(tree.entries);
      expect(Object.fromEntries(tree.entries.map(({ path }, index) => [path, read[index]?.toString("utf8")]))).toEqual({ ".keep": "", "which.txt": sums, ...Object.fromEntries(files.map(({ path, content }) => [path, content])) });
      expect(tree.entries.map(({ size }) => size)).toEqual(read.map(({ length }) => length));
    }
  });

  // proves D-759: what stands under a commit's name is that commit's, whatever the server sends; and a server that sends
  // JUNO elsewhere is followed only to another https address of a git project
  it("takes nothing but what was asked for", async () => {
    const [first, second] = [await commit([SKILL]), await commit([{ path: "more.txt", content: "more" }])];
    const honest = servedFrom(join(dir, "origin"));
    const take = async (call: GitCall, address = `${ADDRESS}#${first}`): Promise<string> => fetchPackage(address, LIMITS, call, new AbortController().signal).then(({ commit: oid }) => oid, (error: unknown) => (error as Error).message);
    const changed = (change: (answer: Buffer) => Buffer): GitCall => async (url, init) => {
      const answer = await honest(url, init);
      return init.method === "GET" ? answer : new Response(new Uint8Array(change(Buffer.from(await answer.arrayBuffer()))));
    };
    expect(await take(honest)).toBe(first);
    expect(await take((url, init) => honest(url, { ...init, ...(init.body === undefined ? {} : { body: init.body.replace(first, second) }) }))).toContain(`there is no commit ${first}`);
    expect(await take(changed((answer) => answer.subarray(0, answer.length - 40)))).toMatch(/as a git server does/);
    expect(await take(changed((answer) => Buffer.from(answer.toString("latin1").replace("PACK", "KCAP"), "latin1")))).toMatch(/did not arrive as git writes them/);
    expect(await take(() => Promise.resolve(new Response("<html>")))).toMatch(/as a git server does/);
    expect(await take(() => Promise.resolve(new Response("", { status: 401 })))).toMatch(/no project that anyone may read there \(the server answered 401\)/);
    expect(await take(() => Promise.resolve(new Response("", { status: 429 })))).toMatch(/: the server answered 429$/);
    const sends = (to: string): GitCall => (url, init) => (url.startsWith(ADDRESS) ? Promise.resolve(new Response(null, { status: 301, headers: { location: to } })) : honest(url.replace("https://git.example/moved", ADDRESS), init));
    expect(await take(sends("https://git.example/moved/info/refs?service=git-upload-pack"))).toBe(first);
    for (const to of ["http://git.example/moved/info/refs?service=git-upload-pack", "https://me:x@git.example/moved/info/refs?service=git-upload-pack", "https://git.example/login"]) expect(await take(sends(to))).toMatch(/not a git project's/);
    expect(await take(sends(`${ADDRESS}/info/refs?service=git-upload-pack`))).toMatch(/round in a circle/);
    // Each address longer than the one before: none comes twice.
    let asked = 0;
    const on: GitCall = () => {
      asked += 1;
      return Promise.resolve(new Response(null, { status: 302, headers: { location: `${"b".repeat(100)}/info/refs?service=git-upload-pack` } }));
    };
    expect(await take(on)).toMatch(/sends JUNO on more than 20 times/);
    expect(asked).toBe(21);
  });

  // proves D-759: a list of folders that names itself over and over is no way to keep JUNO busy
  it("stops at a project that shows more files than its bound", async () => {
    await commit([SKILL]);
    let tree = await run("rev-parse", "HEAD^{tree}");
    for (let depth = 0; depth < 4; depth += 1) {
      await run("read-tree", "--empty");
      for (let index = 0; index < 8; index += 1) await run("read-tree", `--prefix=${String(index)}/`, tree);
      tree = await run("write-tree");
    }
    const oid = await run("commit-tree", tree, "-m", "many");
    await run("reset", "-q", "--soft", oid);
    await expect(fetchPackage(ADDRESS, { ...LIMITS, sourceFiles: 1_000 }, git, new AbortController().signal)).rejects.toThrow(/more than 1000 files/);
  });

  // proves the review's findings of 3A.10 (D-759): a server's few bytes that unpack to millions of lines hold nobody up, one
  // folder's list is bounded as many are, and the time to read the files has an end too
  // Were they read in one go, the answer would be judged before the stop is heard.
  it.each([
    ["a million empty lines", "0004".repeat(1_000_000)],
    ["a hundred long lines of spaces", `fff0${" ".repeat(0xfff0 - 4)}`.repeat(100)],
  ])("lets others work, and stops, when a server sends %s", async (_what, answer) => {
    const stop = new AbortController();
    const lines: GitCall = () => {
      setImmediate(() => stop.abort());
      return Promise.resolve(new Response(answer));
    };
    await expect(fetchPackage(ADDRESS, LIMITS, lines, stop.signal)).rejects.toThrow(/JUNO stopped while it was fetching it/);
  });
  it("refuses folders in folders as it lists them, before their paths can fill the memory", async () => {
    await commit([{ path: `${"d/".repeat(64)}x`, content: "x" }]);
    await expect(fetchPackage(ADDRESS, LIMITS, git, new AbortController().signal)).rejects.toThrow(/more than 64 folders deep/);
  });
  it("counts the files of one folder as it reads them", async () => {
    await commit(Array.from({ length: 1_200 }, (_, index) => ({ path: `one/${String(index)}.txt`, content: "x" })));
    await expect(fetchPackage(ADDRESS, { ...LIMITS, sourceFiles: 500 }, git, new AbortController().signal)).rejects.toThrow(/more than 500 files/);
  });
  it("gives the reading of the files a time of its own", async () => {
    await commit([SKILL]);
    let asked = 0;
    const limits = { ...LIMITS, get fetchMs() { return (asked += 1) === 1 ? LIMITS.fetchMs : 0; } };
    const { tree } = await fetchPackage(ADDRESS, limits, git, new AbortController().signal);
    await expect(tree.read(tree.entries)).rejects.toThrow(/reading its files took longer than/);
  });

  it("reads only https addresses without a login, and never repeats a login", () => {
    expect(readAddress("https://github.com/o/r/tree/main/skills/one")).toEqual({ url: "https://github.com/o/r", ref: "main", folder: "skills/one" });
    expect(readAddress(" https://github.com/o/r.git ")).toEqual({ url: "https://github.com/o/r.git", ref: null, folder: "" });
    for (const address of ["http://a.example/x", "file:///etc", "ssh://git@a.example/x", "git@a.example:x/y", "ext::sh -c x", "https://a.example/", "https://a.example/x?y=1", "https://a.example/x#--upload-pack=x", "https://a.example/x#a..b", "https://a.example/x#%zz"]) expect(() => readAddress(address), address).toThrow();
    let said = "";
    try {
      readAddress("https://me:hunter2@a.example/x");
    } catch (error: unknown) {
      said = String(error);
    }
    expect(said).toMatch(/has a login in it/);
    expect(said).not.toMatch(/hunter2/);
  });

  it("refuses an upload it does not know, and a place it cannot show", async () => {
    for (const upload of ["../../etc/passwd", `u${"0".repeat(24)}`]) await expect(extensions.install({ upload })).rejects.toThrow(/no such upload|did not arrive whole/);
    await expect(send(packZip([SKILL]), "folder", "C:\\a\u202Eb")).rejects.toThrow(/does not show/);
    await expect(send(packZip([SKILL]), "elsewhere")).rejects.toThrow();
  });
});

// proves D-732: a folder on this machine is taken as the Windows app sends one: its .git stays behind, a link goes in as a
// link, which the store refuses when it leads outside, and more than the bound is refused before it is read
it("takes a folder or a zip file where it lies", async () => {
  const take = async (kind: string, place: string): Promise<string> => {
    let said = "";
    const code = await runExtensionsCli(["take", "--kind", kind, "--place", place], { root, parameters: DEFAULTS, stdin: Readable.from([]), out: (text) => (said += text), err: (text) => (said += text) });
    if (code !== 0) throw new Error(said);
    return (JSON.parse(said) as { upload: string }).upload;
  };
  const picked = join(dir, "picked");
  writeFiles(picked, [SKILL, { path: "help/more.md", content: "more" }, { path: ".git/config", content: "[core]" }]);
  expect(await extensions.install({ upload: await take("folder", picked) })).toMatchObject({ outcome: "installed" });
  // The same files, sent by the Windows app, are the same package.
  await expect(extensions.install({ upload: await send(packZip([SKILL, { path: "help/more.md", content: "more" }]), "folder", picked) })).rejects.toThrow(/with this very content/);
  const zip = join(dir, "picked.zip");
  writeFileSync(zip, packZip([SKILL]));
  await take("zip", zip);
  expect(() => packFolder(picked, 5)).toThrow(/more than 5 bytes/);
  writeFileSync(join(dir, "outside.md"), "outside");
  symlinkSync(join(dir, "outside.md"), join(picked, "out.md"));
  await expect(extensions.install({ upload: await take("folder", picked) })).rejects.toThrow(/link/);
});

// Every kind this phase names has a fixture, so a kind added without one fails here.
it("has a fixture of each kind", () => {
  const kinds: PackageKind[] = readdirSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures")).sort() as PackageKind[];
  expect(kinds).toEqual([...PACKAGE_KINDS].sort());
});
