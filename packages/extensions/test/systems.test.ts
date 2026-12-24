import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InstallResult, NoteEntry, ServiceJournal } from "../../service/src/index.js";
import { type FixtureFile, noPlugins, noServers } from "../src/conformance.js";
import { Extensions, SYSTEM_GIT, packZip } from "../src/index.js";
import { inRange } from "../src/range.js";
import { receiveUpload } from "../src/upload.js";
import { LIMITS, secret } from "./support.js";

/** Phase 2 Increment 2.6: a system is several packages, installed, turned on, upgraded and removed as one. */

let dir: string;
let root: string;
let entries: NoteEntry[];
let extensions: Extensions;
let refusedValues: string[];

const journal: ServiceJournal = { record: (_record, note) => entries.push({ seq: entries.length, note }), read: () => entries };
const open = (): Extensions => new Extensions({ root, journal, limits: () => LIMITS, values: () => refusedValues, secret, git: SYSTEM_GIT, servers: noServers(root), plugins: noPlugins() });

type Kept = Exclude<InstallResult, { outcome: "choose" }>;
async function install(files: readonly FixtureFile[]): Promise<Kept> {
  const result = await extensions.install({ upload: await receiveUpload(Readable.from([packZip(files)]), join(root, "inbox"), { kind: "folder", place: "C:\\studio" }, LIMITS.sourceBytes) });
  if (result.outcome === "choose") throw new Error("a choice was asked");
  return result;
}

const json = (path: string, value: unknown): FixtureFile => ({ path, content: JSON.stringify(value) });
const manifest = (folder: string, name: string, kind: string, over: Record<string, unknown> = {}): FixtureFile => json(`${folder}juno-package.jsonc`, { format: 1, name, title: name.toUpperCase(), kind, version: "1.0.0", ...over });
const skill = (name: string, folder = `${name}/`, version = "1.0.0"): FixtureFile => ({ path: `${folder}SKILL.md`, content: `---\nname: ${name}\ndescription: About ${name}.\nmetadata:\n  version: "${version}"\n---\nDo ${name}.\n` });
const agent = (name: string, over: Record<string, unknown> = {}): FixtureFile[] => [manifest(`${name}/`, name, "agent"), json(`${name}/agent.jsonc`, { role: "Writes", skills: ["draft"], ...over }), { path: `${name}/agent.md`, content: "You write." }];
const server = (name: string, code = "1"): FixtureFile[] => [manifest(`${name}/`, name, "mcp-server"), json(`${name}/server.jsonc`, { run: { program: "node", file: "server.mjs", args: [] }, keys: [{ name: "DESK_KEY" }] }), { path: `${name}/server.mjs`, content: code }];
const plugin = (name: string): FixtureFile[] => [manifest(`${name}/`, name, "plugin", { extension_points: [{ point: "tool.call.before", hook: "restrict" }] }), json(`${name}/plugin.jsonc`, { run: { program: "node", file: "p.mjs", args: [] } }), { path: `${name}/p.mjs`, content: "1" }];
const book = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ name: "book", title: "Book", description: "The rules.", version: "2.1.0", file: "book.md", ...over });
const TEXT = "# Rules\r\n\n  Every word — kept.  \n";
/** A system with a writing agent and a skill, one document, and what a test adds. */
const system = (over: Record<string, unknown> = {}, more: readonly FixtureFile[] = [], top: Record<string, unknown> = {}): FixtureFile[] => [manifest("", "studio", "system", top), json("system.jsonc", { parts: [{ folder: "writer" }, { folder: "draft" }], documents: [book()], ...over }), ...agent("writer"), skill("draft"), { path: "book.md", content: TEXT }, ...more];
const names = (): string[] => extensions.loaded("app").map(({ name }) => name);
const refusal = (files: readonly FixtureFile[]): Promise<string> => install(files).then(() => "it was installed", (error: unknown) => (error instanceof Error ? error.message : String(error)));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-systems-"));
  root = join(dir, "store");
  entries = [];
  refusedValues = [];
  extensions = open();
});

afterEach(async () => {
  await extensions.close();
  entries = [];
  // A start with an empty journal clears the sealed content.
  open();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 2.6 item 1: a system is one package", () => {
  // proves item 1: one install, one turn on, and every part works; one turn off, and none does
  it("installs, turns on and off, and removes its parts together", async () => {
    const { package: view } = await install(system());
    expect(view).toMatchObject({ kind: "system", parts: [{ name: "writer", kind: "agent", version: "1.0.0" }, { name: "draft", kind: "skill" }], documents: [{ name: "book", version: "2.1.0", bytes: Buffer.byteLength(TEXT) }] });
    expect(view.asks).toEqual(["bring the reference document Book, which a session is given whole when it uses it", "WRITER (writer): add an agent", "WRITER (writer): use every tool your project's grant allows", "WRITER (writer): use the skill draft", "draft: add a skill the model can read"]);
    expect(extensions.list()).toHaveLength(1);
    expect(names()).toEqual([]);

    await extensions.enable("studio", view.hash, "app");
    expect(names()).toEqual(["studio", "writer", "draft"]);
    expect(extensions.loaded("app").every(({ hash }) => hash === view.hash)).toBe(true);
    expect(extensions.agents("app")).toMatchObject([{ name: "writer", system: "studio", agent: { role: "Writes", prompt: "You write." } }]);
    const [, , draft] = extensions.loaded("app");
    expect(readFileSync(join(draft?.folder ?? "", "SKILL.md"), "utf8")).toContain("Do draft.");
    expect(extensions.skillAt("app", join(draft?.folder ?? "", "SKILL.md"))).toMatchObject({ ok: true, skill: "draft", hash: view.hash, file: "draft/SKILL.md" });
    expect(extensions.skillAt("app", join(draft?.folder ?? "", "gone.md"))).toMatchObject({ ok: false, reason: "the skill draft has no file gone.md" });
    expect(extensions.skillAt("other", join(draft?.folder ?? "", "SKILL.md"))).toMatchObject({ ok: false });
    // A file of the system that is neither a skill's nor a document is no reading.
    expect(extensions.skillAt("app", join(draft?.folder ?? "", "..", "system.jsonc"))).toMatchObject({ ok: false });

    await extensions.disable("studio", "app");
    expect(names()).toEqual([]);
    await extensions.remove("studio");
    expect([extensions.list(), existsSync(join(root, "kept", view.hash))]).toEqual([[], false]);
  });

  // proves item 1 with §5.4: a part is judged as the package it is, and what is wrong with one refuses the system
  it.each<[string, () => FixtureFile[], RegExp]>([
    ["a part that is not there", () => system({ parts: [{ folder: "gone" }] }), /its part gone cannot be used: it holds neither SKILL.md/],
    ["a part that is a system", () => system({ parts: [{ folder: "writer" }, { folder: "draft" }, { folder: "in" }] }, [manifest("in/", "in", "system")]), /its part in cannot be used: .*brings no other system/],
    ["a package it does not name", () => system({}, [skill("extra")]), /holds a package at extra that its system.jsonc does not name/],
    ["a part inside another", () => system({ parts: [{ folder: "writer" }, { folder: "writer/deep" }, { folder: "draft" }] }), /one inside another/],
    ["a path out of it", () => system({ parts: [{ folder: "../writer" }, { folder: "draft" }] }), /no path inside the package/],
    ["two parts of one name", () => system({ parts: [{ folder: "writer" }, { folder: "draft" }, { folder: "again" }] }, [skill("draft", "again/")]), /two things in it are named draft/],
    ["a document that is not there", () => system({ documents: [book({ file: "gone.md" })] }), /document Book is not there/],
    ["an empty document", () => system({ documents: [book({ file: "empty.md" })] }, [{ path: "empty.md", content: " \n" }]), /document Book is empty/],
    ["a document that is not text", () => system({ documents: [book({ file: "odd.bin" })] }, [{ path: "odd.bin", content: Buffer.from([0x61, 0xff, 0xfe]) }]), /not plain UTF-8 text/],
    ["a need JUNO does not know", () => system({ later: [{ title: "x", needs: "magic" }] }), /later/],
  ])("refuses %s", async (_name, files, why) => {
    expect(await refusal(files())).toMatch(why);
    expect(extensions.list()).toEqual([]);
  });

  // proves P2-R2: a part sets no parameter value a package may not set
  it("refuses a system whose agent sets a value it may not", async () => {
    refusedValues = ["kernel.x may not be set"];
    expect(await refusal(system())).toMatch(/sets parameters it may not set: kernel.x/);
  });

  // proves D-413: a name is one package's, whether it is installed alone or brought by a system
  it("refuses a name another package holds, both ways round", async () => {
    await install([skill("draft", "")]);
    expect(await refusal(system())).toMatch(/brings a part named draft, and a package of that name is installed; remove draft first/);
    await extensions.remove("draft");
    await install(system());
    expect(await refusal([skill("draft", "")])).toMatch(/it is named draft, and the installed studio brings one of that name/);
  });

  // proves architecture §5.4 for a system: a version without the plugin that checks calls waits for him, and the check stays
  it("does not lose a plugin that checks calls to an upgrade he did not accept", async () => {
    const { package: view } = await install(system({ parts: [{ folder: "writer" }, { folder: "draft" }, { folder: "guard" }] }, plugin("guard")));
    await extensions.enable("studio", view.hash, "app");
    const next = await install(system({}, [], { version: "1.0.1" }));
    expect(next).toMatchObject({ outcome: "waiting", changes: { asks_more: [], parts: [{ name: "guard", kind: "plugin", from: "1.0.0", to: null }] } });
    expect(extensions.plugins("app")).toMatchObject([{ name: "guard" }]);
    await extensions.decide("studio", next.package.waiting?.hash ?? "", true);
    expect(extensions.plugins("app")).toEqual([]);
  });

  // proves D-718 for a version that waits: before he accepts it he reads what holds the program it adds, though the version in use has none
  it("says what would hold a program that a waiting version adds", async () => {
    const { package: view } = await install(system());
    await extensions.enable("studio", view.hash, "app");
    const { package: now } = await install(system({ parts: [{ folder: "writer" }, { folder: "draft" }, { folder: "guard" }] }, plugin("guard"), { version: "1.0.1" }));
    expect(now.holds).toEqual([]);
    const next = now.waiting?.holds ?? [];
    expect(next.length).toBeGreaterThan(0);
    expect((await extensions.decide("studio", now.waiting?.hash ?? "", true)).holds).toEqual(next);
  });

  // proves D-637 for a system: what JUNO turned off failed in one version; the next one, and the one he goes back to, run whole
  it("turns a failing part off in the version that failed only", async () => {
    const parts = { parts: [{ folder: "writer" }, { folder: "draft" }, { folder: "guard" }] };
    const { package: view } = await install(system(parts, plugin("guard")));
    await extensions.enable("studio", view.hash, "app");
    const fail = async (): Promise<void> => {
      expect(await extensions.disableFailing("guard", extensions.show("studio").hash, "app", "it failed 3 times")).toBe(true);
      expect(extensions.plugins("app")).toEqual([]);
    };
    await fail();
    const next = await install(system(parts, plugin("guard"), { version: "1.0.1" }));
    await extensions.decide("studio", next.package.waiting?.hash ?? "", true);
    expect(extensions.plugins("app")).toMatchObject([{ name: "guard" }]);
    await fail();
    await extensions.back("studio");
    expect(extensions.show("studio").version).toBe("1.0.0");
    expect(extensions.plugins("app")).toMatchObject([{ name: "guard" }]);
  });

  // proves B-396 (D-653) for each part of a system: none of a version he never turned on runs after going back, its server
  // and its plugin among them, though each part had been on in the version he leaves; turned on, all of them do
  it("leaves every part off when it goes back to a version he never turned on", async () => {
    const parts = { parts: [{ folder: "writer" }, { folder: "draft" }, { folder: "desk" }, { folder: "guard" }] };
    const files = (code: string): FixtureFile[] => system(parts, [...server("desk", code), ...plugin("guard")]);
    const { package: never } = await install(files("1"));
    const { package: next } = await install(files("2"));
    await extensions.enable("studio", next.hash, "app");
    extensions.setKey("desk", "DESK_KEY", "nk-not-a-real-key");
    expect(await extensions.back("studio")).toMatchObject({ hash: never.hash, on: { anywhere: false } });
    expect([names(), extensions.agents("app"), extensions.servers("app"), extensions.plugins("app"), extensions.documents("app")]).toEqual([[], [], [], [], []]);
    await extensions.enable("studio", never.hash, "app");
    expect(names()).toEqual(["studio", "writer", "draft", "desk", "guard"]);
    expect(extensions.plugins("app")).toMatchObject([{ name: "guard" }]);
  });

  // proves Increment 2.1 item 5 for parts: a new part waits even under the title of one he turned on
  it("asks for a new part that has the title of an old one", async () => {
    const { package: view } = await install(system());
    await extensions.enable("studio", view.hash, "app");
    const second = agent("ghost").map((file) => (file.path === "ghost/juno-package.jsonc" ? manifest("ghost/", "ghost", "agent", { title: "WRITER" }) : file));
    expect((await install(system({ parts: [{ folder: "writer" }, { folder: "draft" }, { folder: "ghost" }] }, second, { version: "1.0.1" }))).outcome).toBe("waiting");
  });

  // proves P2-R3 and Increment 2.5 item 4 for parts: other code waits; a damaged system's plugin still counts as one that
  // checks calls; and repeated failures turn off that part alone, until he turns the system on again
  it("keeps the rules of its parts that run as programs", async () => {
    const parts = { parts: [{ folder: "writer" }, { folder: "draft" }, { folder: "desk" }, { folder: "guard" }] };
    const files = (code: string): FixtureFile[] => system(parts, [...server("desk", code), ...plugin("guard")]);
    const { package: view } = await install(files("1"));
    await extensions.enable("studio", view.hash, "app");
    expect(extensions.servers("app")).toMatchObject([{ name: "desk", source: { place: "C:\\studio" } }]);
    extensions.setKey("desk", "DESK_KEY", "nk-not-a-real-key");
    expect(extensions.keys("desk")).toMatchObject([{ set: true }]);
    extensions = open();
    expect(extensions.keys("desk")).toMatchObject([{ set: true }]);
    expect(extensions.plugins("app")).toMatchObject([{ name: "guard", broken: null, points: ["tool.call.before"] }]);

    const next = await install(files("2"));
    expect(next.outcome).toBe("waiting");
    await extensions.decide("studio", next.package.waiting?.hash ?? "", true);
    expect(extensions.keys("desk")).toMatchObject([{ set: true }]);

    await expect(extensions.disable("guard", "app")).rejects.toThrow("guard is a part of studio; turn studio off");
    expect(await extensions.disableFailing("guard", "0".repeat(64), "app", "an old version failed")).toBe(false);
    expect(await extensions.disableFailing("guard", extensions.show("studio").hash, "app", "it failed 3 times")).toBe(true);
    expect([extensions.plugins("app"), names()]).toEqual([[], ["studio", "writer", "draft", "desk"]]);
    expect(extensions.show("studio").parts.find(({ name }) => name === "guard")?.off_in).toEqual(["app"]);
    const { hash } = extensions.show("studio");
    await extensions.enable("studio", hash, "app");
    expect(extensions.plugins("app")).toHaveLength(1);

    const file = join(root, "kept", hash, "files", "guard", "p.mjs");
    chmodSync(file, 0o644);
    writeFileSync(file, "changed");
    expect(names()).toEqual([]);
    expect(extensions.plugins("app")).toMatchObject([{ name: "guard", points: ["tool.call.before"], broken: expect.stringMatching(/not what you installed/) as unknown }]);

    expect(extensions.names("studio")).toEqual(["studio", "writer", "draft", "desk", "guard"]);
    await extensions.remove("studio");
    await install([...server("desk").map((one) => ({ ...one, path: one.path.slice("desk/".length) }))]);
    expect(extensions.keys("desk")).toMatchObject([{ set: false }]);
  });
});

describe("Increment 2.6 item 2: its reference documents", () => {
  // proves "never shortened, summarised or rewritten": the text is the file's, to the byte, and only the version he has on
  it("gives a document whole, only where the system is on and as it was installed", async () => {
    const { package: view } = await install(system());
    expect(extensions.documents("app")).toEqual([]);
    await extensions.enable("studio", view.hash, "app");
    const [document] = extensions.documents("app");
    if (document === undefined) throw new Error("no document is on");
    expect(document).toMatchObject({ system: "studio", name: "book", version: "2.1.0", bytes: Buffer.byteLength(TEXT) });
    expect(extensions.documentText("app", document)).toBe(TEXT);
    expect(extensions.skillAt("app", document.file)).toMatchObject({ ok: true, skill: "studio", document: "book", version: "2.1.0" });
    expect(extensions.documentText("other", document)).toBeNull();
    expect(extensions.documentText("app", { ...document, hash: "0".repeat(64) })).toBeNull();
    chmodSync(document.file, 0o644);
    writeFileSync(document.file, "less");
    expect(extensions.documentText("app", document)).toBeNull();
  });
});

describe("Increment 2.6 item 3: declared compatibility", () => {
  // proves item 3 (range.ts): the rule, at its edges
  it.each<[string, string, boolean]>([
    ["1.2.0", ">=1.2.0 <2.0.0", true],
    ["1.10.0", ">=1.2.0 <2.0.0", true],
    ["2.0.0", ">=1.2.0 <2.0.0", false],
    ["2.0.0-beta.1", ">=1.2.0 <2.0.0", false],
    ["1.2.0-beta.2", ">=1.2.0", false],
    ["1.2.0-beta.10", ">1.2.0-beta.2", true],
    ["1.2.0", "1.2.0", true],
    ["1.2.1", "=1.2.0", false],
    ["1.0.0", "<=1.0.0", true],
  ])("%s in %s: %s", (version, range, inside) => {
    expect(inRange(version, range)).toBe(inside);
  });

  // proves item 3: inside a system, for a part and for a document, with the reason
  it("refuses a system whose parts do not fit each other", async () => {
    expect(await refusal(system({ parts: [{ folder: "writer", works_with: { draft: ">=2.0.0" } }, { folder: "draft" }] }))).toBe("its parts do not fit together: WRITER 1.0.0 works with draft >=2.0.0, and the one here is 1.0.0");
    expect(await refusal(system({ documents: [book({ works_with: { studio: ">=3.0.0" } })] }))).toMatch(/Book 2.1.0 works with STUDIO >=3.0.0, and the one here is 1.0.0/);
    expect(await refusal(system({ parts: [{ folder: "writer", works_with: { book: "<2.0.0" } }, { folder: "draft" }] }))).toMatch(/WRITER 1.0.0 works with Book <2.0.0, and the one here is 2.1.0/);
    expect(await refusal(system({ parts: [{ folder: "writer", works_with: { draft: "about 2" } }] }))).toMatch(/a range is written like/);
  });

  // proves item 3 between packages, whichever comes second, and when he goes back to a version
  it("refuses a package beside one outside its range, both ways round", async () => {
    const lint = (version: string): FixtureFile[] => [skill("lint", "", version)];
    await install(lint("1.0.0"));
    const claim = system({}, [], { works_with: { lint: ">=1.0.0 <2.0.0" } });
    await install(claim);
    expect(await refusal(lint("2.0.0"))).toBe("it cannot be used beside studio: STUDIO 1.0.0 works with lint >=1.0.0 <2.0.0, and the one here is 2.0.0");
    expect(extensions.show("lint").version).toBe("1.0.0");
    await extensions.remove("studio");
    await install(lint("2.0.0"));
    expect(await refusal(claim)).toMatch(/cannot be used beside lint/);
    await install(system({}, [], { works_with: { lint: ">=2.0.0" } }));
    await expect(extensions.back("lint")).rejects.toThrow(/cannot be used beside studio/);
  });
});

describe("Increment 2.6 items 4 and 5: an upgrade, and what is not active yet", () => {
  // proves item 4: where it is on stays, and what changed is said part by part
  it("keeps where it is on and shows which parts changed", async () => {
    const { package: view } = await install(system());
    await extensions.enable("studio", view.hash, "app");
    const next = await install([manifest("", "studio", "system", { version: "2.0.0" }), json("system.jsonc", { parts: [{ folder: "writer" }, { folder: "polish" }], documents: [book({ version: "3.0.0" })] }), ...agent("writer"), skill("polish"), { path: "book.md", content: "New." }]);
    expect(next.changes?.parts).toEqual([
      { name: "draft", title: "draft", kind: "skill", from: "1.0.0", to: null },
      { name: "book", title: "Book", kind: "document", from: "2.1.0", to: "3.0.0" },
      { name: "polish", title: "polish", kind: "skill", from: null, to: "1.0.0" },
    ]);
    expect(next.outcome).toBe("waiting");
    expect(names()).toEqual(["studio", "writer", "draft"]);
    await extensions.decide("studio", next.package.waiting?.hash ?? "", true);
    expect(names()).toEqual(["studio", "writer", "polish"]);
    await extensions.back("studio");
    expect(names()).toEqual(["studio", "writer", "draft"]);
  });

  // proves item 5: listed with the phase that brings it, and nothing of it is loaded
  it("lists what needs something JUNO does not have yet, with the phase that brings it", async () => {
    const { package: view } = await install(system({ later: [{ title: "Studio memory", description: "What it learned.", needs: "memory" }, { title: "Studio team", needs: "teams" }] }));
    expect(view.later).toEqual([
      { title: "Studio memory", description: "What it learned.", why: "it needs a memory of its own, which JUNO gets in Phase 4" },
      { title: "Studio team", description: "", why: "it needs agents that work as a team, which JUNO gets in Phase 4" },
    ]);
  });
});
