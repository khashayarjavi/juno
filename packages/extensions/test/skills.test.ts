import { appendFileSync, chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FolderReading, type LoadedPackage, type NoteEntry, type PackageView, type ProjectFolder, type ServiceJournal, skillList } from "../../service/src/index.js";
import { type FixtureFile, noPlugins, noServers } from "../src/conformance.js";
import { Extensions, SYSTEM_GIT, packZip, runExtensionsCli } from "../src/index.js";
import { DEFAULTS, LIMITS, MARKED_SECRET, fixture, secret, values } from "./support.js";

/** Phase 2 Increment 2.2: which skills a session has, and the ones in a project's own folder. */

let dir: string;
let root: string;
let entries: NoteEntry[];
let extensions: Extensions;
/** The project's folders, by their paths in it. */
let folders: Map<string, FolderReading>;
let places: string[];

const journal: ServiceJournal = { record: (_record, note) => entries.push({ seq: entries.length, note }), read: () => entries };
const project: ProjectFolder = { id: "app", read: (folder) => Promise.resolve(folders.get(folder) ?? null) };
const open = (): Extensions => new Extensions({ root, journal, limits: () => LIMITS, projectSkills: () => places, values, secret, git: SYSTEM_GIT, servers: noServers(root), plugins: noPlugins() });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-skills-"));
  root = join(dir, "store");
  entries = [];
  folders = new Map();
  places = [".claude/skills", ".agents/skills"];
  extensions = open();
});

afterEach(async () => {
  await extensions.close();
  entries = [];
  // A start with an empty journal clears the sealed content.
  open();
  rmSync(dir, { recursive: true, force: true });
});

async function installed(files: readonly FixtureFile[]): Promise<PackageView> {
  let said = "";
  await runExtensionsCli(["receive", "--kind", "folder", "--place", "C:\\mine"], { root, parameters: DEFAULTS, stdin: Readable.from([packZip(files)]), out: (text) => (said += text), err: (text) => (said += text) });
  const result = await extensions.install({ upload: (JSON.parse(said) as { upload: string }).upload });
  if (result.outcome === "choose") throw new Error("a choice was asked");
  return result.package;
}
const inStore = (hash: string, file: string): string => join(root, "kept", hash, "files", file);
/** A project's folder holding a skill, as JUNO read it. */
const holds = (files: Readonly<Record<string, string>>, unread: Extract<FolderReading, { ok: true }>["unread"] = []): FolderReading => ({ ok: true, unread, files: Object.entries(files).map(([path, text]) => ({ path, bytes: Buffer.from(text) })) });
const skill = (name: string, more = ""): string => `---\nname: ${name}\ndescription: Does ${name}.\n---\nDo it.\n${more}`;

describe("Increment 2.2 item 4: which files a session may open", () => {
  // proves items 4 and 5 with P2-R1: only a file of a skill that is on, in that project, at the version he turned on
  it("answers for a file of a skill that is on in the project, and for no other", async () => {
    const view = await installed(fixture("skill", "v1"));
    const path = inStore(view.hash, "reference/example.md");
    expect(extensions.skillAt("app", path)).toMatchObject({ ok: false });
    await extensions.enable(view.name, view.hash, "app");
    expect(extensions.skillAt("app", path)).toEqual({ ok: true, skill: view.name, version: view.version, hash: view.hash, file: "reference/example.md" });
    expect(extensions.skillAt("other", path)).toMatchObject({ ok: false });
    // Not a path of the packages' store at all: judged like any other path.
    expect(extensions.skillAt("app", "/work/app/notes.txt")).toBeNull();
  });

  // proves item 4 fails closed: no other file of the store is a skill's, however its path is written
  it.each(["../index.json", "none.md", "", "reference", "../../../inbox/x", "reference/../SKILL.md", "./SKILL.md", "/SKILL.md", "SKILL.md/"])("refuses %j of the packages' store", async (file) => {
    const view = await installed(fixture("skill", "v1"));
    await extensions.enable(view.name, view.hash, null);
    expect(extensions.skillAt("app", `${root}/kept/${view.hash}/files/${file}`)).toMatchObject({ ok: false });
  });

  // proves P2-R1 ("each at the hash he approved"): the version that waits is not given, the one he turned on still is
  it("gives the version he turned on while another waits, then the one he accepts", async () => {
    const view = await installed(fixture("skill", "v1"));
    await extensions.enable(view.name, view.hash, null);
    const next = (await installed(fixture("skill", "v2"))).waiting?.hash ?? "";
    expect(extensions.skillAt("app", inStore(next, "SKILL.md"))).toMatchObject({ ok: false });
    expect(extensions.skillAt("app", inStore(view.hash, "SKILL.md"))).toMatchObject({ ok: true });
    await extensions.decide(view.name, next, true);
    expect(extensions.skillAt("app", inStore(next, "SKILL.md"))).toMatchObject({ ok: true });
    expect(extensions.skillAt("app", inStore(view.hash, "SKILL.md"))).toMatchObject({ ok: false });
  });

  // proves 2.1 item 3 for a skill in use: changed content is refused at the very next read
  it("refuses a skill whose stored content changed", async () => {
    const view = await installed(fixture("skill", "v1"));
    await extensions.enable(view.name, view.hash, null);
    const file = inStore(view.hash, "SKILL.md");
    chmodSync(file, 0o644);
    appendFileSync(file, "added later\n");
    expect(extensions.skillAt("app", file)).toMatchObject({ ok: false, reason: expect.stringContaining("cannot be used") });
    expect(extensions.loaded("app")).toEqual([]);
  });

  // proves item 2 with D-413: a model's list and the operator's have one order, whatever was installed first
  it("lists the skills by name", async () => {
    for (const name of ["zebra", "apple"]) {
      const view = await installed([{ path: "SKILL.md", content: skill(name) }]);
      await extensions.enable(view.name, view.hash, null);
    }
    expect(extensions.loaded("app").map(({ name }) => name)).toEqual(["apple", "zebra"]);
  });

  // proves item 2: only skills: another kind of package gives a session no file
  it("gives no file of a package that is not a skill", async () => {
    const view = await installed(fixture("plugin", "v1"));
    await extensions.enable(view.name, view.hash, null);
    expect(extensions.skillAt("app", inStore(view.hash, view.files[0] ?? ""))).toMatchObject({ ok: false });
  });
});

describe("Increment 2.2 item 2: the list a model starts with", () => {
  const packed = (name: string, description: string, kind: LoadedPackage["kind"] = "skill"): LoadedPackage => ({ name, title: name, description, kind, version: "1.0.0", hash: name.repeat(2), folder: join("/s", name) });
  const line = ({ name, description, file }: { name: string; description: string; file: string }): string => `${name}: ${description} ${file}`;

  // proves item 2: each skill's name, description and file, one line each, within the bound; the ones left off are named
  it("holds what fits, whole, and says what it left off", () => {
    const packages = [packed("a", "One\nline."), packed("b", "x".repeat(200)), packed("c", "Fits."), packed("d", "No skill.", "plugin")];
    const first = `a: One line. ${join("/s", "a", "SKILL.md")}`;
    const third = `c: Fits. ${join("/s", "c", "SKILL.md")}`;
    const { lines, listed, left_off } = skillList(packages, first.length + third.length + 2, line);
    expect(lines).toEqual([first, third]);
    expect(listed.map(({ name }) => name)).toEqual(["a", "c"]);
    expect(left_off.map(({ name }) => name)).toEqual(["b"]);
    expect(skillList(packages, 0, line)).toMatchObject({ lines: [], left_off: [{ name: "a" }, { name: "b" }, { name: "c" }] });
  });

  // proves the bound is in bytes: what a model is given is measured as it is sent
  it("measures bytes, not letters", () => {
    const one = [packed("a", "سلام")];
    const size = Buffer.byteLength(line({ name: "a", description: "سلام", file: join("/s", "a", "SKILL.md") })) + 1;
    expect(skillList(one, size, line).lines).toHaveLength(1);
    expect(skillList(one, size - 1, line).lines).toHaveLength(0);
  });
});

describe("Increment 2.2 item 5: skills in a project's own folder", () => {
  // proves item 5: they are found and offered, under the project's name; nothing is stored, turned on or journalled
  it("finds them, and loads none", async () => {
    folders.set(".claude/skills", holds({ "tidy/SKILL.md": skill("tidy"), "tidy/scripts/x.sh": "#!/bin/sh\n", "README.md": "not a skill" }));
    folders.set(".agents/skills", holds({ "tidy/SKILL.md": skill("tidy", "Another."), "count/SKILL.md": skill("count") }));
    expect(await extensions.found(project)).toEqual({
      skills: [
        { package: "tidy-in-app", title: "tidy", description: "Does tidy.", path: ".claude/skills/tidy", hash: expect.stringMatching(/^[0-9a-f]{64}$/), changed: false },
        { package: "count-in-app", title: "count", description: "Does count.", path: ".agents/skills/count", hash: expect.stringMatching(/^[0-9a-f]{64}$/), changed: false },
      ],
      refused: [{ path: ".agents/skills/tidy", reason: expect.stringContaining("same name") }],
    });
    expect(entries).toEqual([]);
    expect(extensions.loaded("app")).toEqual([]);
  });

  // proves item 5 ("a changed skill waits for him again"): also when it asks for nothing more; the one he turned on works on
  it("makes a changed one wait, whatever it asks for", async () => {
    folders.set(".claude/skills", holds({ "tidy/SKILL.md": skill("tidy") }));
    const [first] = (await extensions.found(project)).skills;
    const from = { project, path: ".claude/skills/tidy" };
    await extensions.install({ ...from, hash: first?.hash ?? "" });
    await extensions.enable("tidy-in-app", first?.hash ?? "", "app");
    expect(await extensions.found(project)).toEqual({ skills: [], refused: [] });
    folders.set(".claude/skills", holds({ "tidy/SKILL.md": skill("tidy", "And more.\n") }));
    const [changed] = (await extensions.found(project)).skills;
    expect(changed).toMatchObject({ package: "tidy-in-app", changed: true });
    expect(extensions.loaded("app")).toMatchObject([{ hash: first?.hash }]);
    expect(await extensions.install({ ...from, hash: changed?.hash ?? "" })).toMatchObject({ outcome: "waiting", package: { hash: first?.hash, waiting: { hash: changed?.hash } } });
    expect(extensions.loaded("app")).toMatchObject([{ hash: first?.hash }]);
    expect(await extensions.found(project)).toEqual({ skills: [], refused: [] });
  });

  // proves item 5 with 2.1 item 5: what is installed is what he was shown: changed since, gone, or elsewhere is refused
  it("installs only what he was shown", async () => {
    folders.set(".claude/skills", holds({ "tidy/SKILL.md": skill("tidy") }));
    const hash = (await extensions.found(project)).skills[0]?.hash ?? "";
    folders.set(".claude/skills", holds({ "tidy/SKILL.md": skill("tidy", "Changed.") }));
    await expect(extensions.install({ project, path: ".claude/skills/tidy", hash })).rejects.toThrow(/changed since/);
    for (const path of [".claude/skills/none", "elsewhere", ".claude/skills/../../etc"]) await expect(extensions.install({ project, path, hash })).rejects.toThrow(/no skill at/);
    expect(extensions.list()).toEqual([]);
  });

  // proves 2.1 item 3 and item 5 for a project's skill: judged as an install judges it, and nothing of it left out unsaid
  it.each([
    ["a secret", { "tidy/SKILL.md": skill("tidy", MARKED_SECRET) }, [], /secret/],
    ["a character that does not show", { "tidy/SKILL.md": skill("tidy", String.fromCodePoint(0x202e)) }, [], /does not show/],
    ["a file JUNO could not read", { "tidy/SKILL.md": skill("tidy") }, [{ path: "tidy/link", why: "it is a link" }], /tidy\/link/],
    ["another kind of package", { "tidy/juno-package.jsonc": JSON.stringify({ format: 1, name: "tidy", kind: "system", version: "1.0.0" }) }, [], /only skills/],
  ] as const)("refuses one with %s", async (_what, files, unread, why) => {
    folders.set(".claude/skills", holds(files, [...unread]));
    expect(await extensions.found(project)).toEqual({ skills: [], refused: [{ path: ".claude/skills/tidy", reason: expect.stringMatching(why) }] });
  });

  // proves item 5: a folder JUNO cannot read, or that its parameter names outside the project, is said and never guessed at
  it("says which folder it could not look in", async () => {
    places = [".claude/skills", "../other"];
    folders.set(".claude/skills", { ok: false, reason: "it is too large" });
    folders.set("../other", holds({ "x/SKILL.md": skill("x") }));
    expect(await extensions.found(project)).toEqual({ skills: [], refused: [{ path: ".claude/skills", reason: "it is too large" }, { path: "../other", reason: expect.stringContaining("not a folder inside the project") }] });
  });

  // proves item 5 (review round 1, note 1): two projects' skills of long names stay two packages
  it("keeps the skills of two projects apart, however long their names", async () => {
    folders.set(".claude/skills", holds({ "deploy/SKILL.md": skill("deploy-the-website-now") }));
    const names = [];
    for (const id of ["client-website-redesign-alpha", "client-website-redesign-beta"]) names.push((await extensions.found({ ...project, id })).skills[0]?.package);
    expect(new Set(names).size).toBe(2);
    for (const name of names) expect(name).toMatch(/^[a-z][a-z0-9-]{0,49}$/);
  });

  // proves item 5: the pair decides the name, not the two written one after the other
  it.each([
    [["tidy-in-web", "app"], ["tidy", "web-in-app"]],
    [["tidy-in", "app"], ["tidy", "in-app"]],
  ])("keeps %j apart from %j", async (...pairs) => {
    const names = [];
    for (const [name, id] of pairs) {
      folders.set(".claude/skills", holds({ "one/SKILL.md": skill(name ?? "") }));
      names.push((await extensions.found({ ...project, id: id ?? "" })).skills[0]?.package);
    }
    expect(names).not.toContain(undefined);
    expect(new Set(names).size).toBe(2);
  });

  // proves item 5: a project's skill never takes the place of a package he installed from elsewhere under that name
  it("does not replace a package installed from another place", async () => {
    await installed([{ path: "SKILL.md", content: skill("tidy-in-app") }]);
    folders.set(".claude/skills", holds({ "tidy/SKILL.md": skill("tidy") }));
    const [offered] = (await extensions.found(project)).skills;
    await expect(extensions.install({ project, path: ".claude/skills/tidy", hash: offered?.hash ?? "" })).rejects.toThrow(/from another place/);
  });
});
