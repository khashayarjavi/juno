import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProgramResult } from "../../mediated/src/index.js";
import { type EarlierJuno, type PlatformPlaces, placesUnder, platform } from "../../platform/src/index.js";
import type { ServiceClient } from "../../service/src/index.js";
import { type MoveIo, runMove } from "../src/own-move.js";

/**
 * Phase 3A Increment 3A.7 item 5 (D-736): what an earlier JUNO holds comes over, against a stand-in of that JUNO, of the
 * running service and of JUNO's own window. The two programs that read and remove the real one run on a real installation
 * in scripts/rootless/upgrade-check.sh.
 */
let dir: string;
let at: PlatformPlaces;
let said: string[];
let ran: string[][];
let asked: { readonly op: string; readonly args: Record<string, unknown> }[];
/** What the stand-ins answer: changed by a test before it runs. */
let held: Record<string, unknown>;
let sent: { status: string; text: string };
let approves: boolean;
let left: string[];

const base64 = (text: string): string => Buffer.from(text).toString("base64");
const shop = (): string => join(dir, "shop");
const project = (overrides: Record<string, unknown> = {}) => ({ id: "shop", trust: "build", git: true, head: "c1", loose: [], ...overrides });
const PACKAGE = { name: "review", title: "Review", everywhere: false, projects: ["shop", "gone"], files: [{ path: "SKILL.md", base64: base64("# Review\n") }, { path: "more/list.md", base64: base64("one\n") }] };

const earlier = (): EarlierJuno => ({
  where: "WSL", projects: join(dir, "projects.json"), start: ["wsl", "up"], read: { argv: ["wsl", "read"], input: join(dir, "read.mjs") }, remove: { argv: ["wsl", "remove"], input: join(dir, "remove.mjs") },
  sendBack: (id) => ["send", id], journal: (file) => ["journal", file], forget: ["forget"],
});

function io(lines: readonly string[], overrides: Partial<MoveIo> = {}): MoveIo {
  const answers = [...lines];
  const answer = (program: string, argv: readonly string[]): Promise<ProgramResult> => {
    ran.push([program, ...argv]);
    if (program === "journal") writeFileSync(argv[0] ?? "", "the journal");
    const stdout = argv.includes("read") ? JSON.stringify(held) : argv.includes("remove") ? JSON.stringify({ left }) : program === "send" ? JSON.stringify(sent) : "";
    return Promise.resolve({ code: 0, stdout, stderr: "" });
  };
  const client = {
    request: (op: string, args: Record<string, unknown> = {}) => {
      asked.push({ op, args });
      return Promise.resolve({ ok: true, result: op === "extensions.install" ? { package: { hash: "h1" } } : {} });
    },
    close: () => undefined,
  };
  return {
    places: at, earlier: earlier(), talk: { say: (line) => void said.push(line), answer: () => Promise.resolve(answers.shift() ?? null) },
    run: answer, give: (program, argv, input) => {
      expect(input).toMatch(/^the program that/);
      return answer(program, argv);
    },
    connect: () => Promise.resolve(client as unknown as ServiceClient),
    desk: (request) => {
      asked.push({ op: "desk", args: { ...request } });
      return Promise.resolve({ status: approves ? "done" : "cancelled", text: approves ? "It is here." : "You left it.", project: null, upload: null });
    },
    take: (_kind, place) => {
      asked.push({ op: "take", args: { files: readdirSync(place, { recursive: true }).map(String).sort() } });
      return Promise.resolve("upload-1");
    },
    settingsRefused: () => Promise.resolve(null), restart: () => Promise.resolve(null), tried: () => Promise.resolve(true), home: join(dir, "home"),
    ...overrides,
  };
}
const words = (): string => said.join("\n");
const called = (program: string): string[][] => ran.filter(([first, second]) => first === program || second === program);

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-move-test-")));
  at = placesUnder(join(dir, "juno"), "person", join, basename(platform().places.node));
  for (const folder of [at.etc, at.state, join(at.providers, ".."), shop(), join(dir, "home")]) mkdirSync(folder, { recursive: true });
  for (const name of ["read", "remove"]) writeFileSync(join(dir, `${name}.mjs`), `the program that ${name}s`);
  // As Windows PowerShell writes it, with its mark at the start.
  writeFileSync(join(dir, "projects.json"), `\uFEFF${JSON.stringify({ shop: { kind: "git", windows: shop(), base: "c0", start: "c1" } })}`);
  [said, ran, asked, left, approves] = [[], [], [], [], true];
  sent = { status: "done", text: "JUNO's commits are on a new branch." };
  held = {
    projects: [project()], packages: [PACKAGE], settings: '{ "schema": 1, "parameters": { "a.b": 1 } }', models: '{ "schema": 1, "models": { "open/x/y": {} } }',
    providers: '{ "schema": 1, "providers": { "x": { "models": {} } }, "keys": { "X_KEY": "/var/lib/juno-runner/providers/keys/x.key" } }',
    keys: [{ variable: "X_KEY", path: "/var/lib/juno-runner/providers/keys/x.key", key: "stand-in-word\n" }],
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("D-736: juno move", () => {
  // proves 3A.7 item 5: projects, packages, settings, the journal and provider keys come over, none typed again; a key is
  // never shown; the earlier JUNO goes only after the real task and his word
  it("brings everything over, and takes the earlier JUNO away when he says so", async () => {
    expect(await runMove([], io(["yes", "remove"])), words()).toBe(0);
    expect(asked[0]).toEqual({ op: "desk", args: { action: "add", place: shop(), name: "shop", level: "build" } });
    expect(asked.slice(1)).toEqual([
      { op: "take", args: { files: ["SKILL.md", "more", join("more", "list.md")] } },
      { op: "extensions.install", args: { upload: "upload-1" } },
      { op: "extensions.enable", args: { package: "review", hash: "h1", project: "shop" } },
    ]);
    expect(readFileSync(at.operatorConfig, "utf8")).toBe(held["settings"]);
    expect(readFileSync(at.models, "utf8")).toBe(held["models"]);
    const key = join(at.providerKeys, "x.key");
    expect(JSON.parse(readFileSync(at.providers, "utf8"))).toMatchObject({ providers: { x: {} }, keys: { X_KEY: key } });
    expect(readFileSync(key, "utf8")).toBe("stand-in-word\n");
    expect(words()).not.toContain("stand-in-word");
    expect(readFileSync(join(at.state, "from-earlier", "journal.tar.gz"), "utf8")).toBe("the journal");
    // Nothing was done there since it came in, so nothing goes back.
    expect(called("send")).toEqual([]);
    expect(ran.slice(-2)).toEqual([["wsl", "remove"], ["forget"]]);
  });

  it.each([
    ["nothing before his yes", ["no"], 1, 0],
    ["the earlier JUNO in place when he does not say remove", ["yes", "yes"], 0, 3],
  ])("leaves %s", async (_what, lines, code, programs) => {
    expect(await runMove([], io(lines))).toBe(code);
    expect(ran).toHaveLength(programs);
    expect(called("remove")).toEqual([]);
  });

  // proves 3A.7 item 5: "the old installation is removed only after the new one has passed its real task"
  it("does not offer to take the earlier JUNO away before an AI did its real task here", async () => {
    expect(await runMove([], io(["yes", "remove"], { tried: () => Promise.resolve(false) }))).toBe(0);
    expect(words()).toContain("stays until an AI has done its real task here");
    expect(called("remove")).toEqual([]);
  });

  // proves 3A.7 item 5: JUNO's unsent commits go back first; what no commit holds overwrites nothing of his
  it("sends JUNO's commits back before it adds the project, and lays uncommitted files beside", async () => {
    writeFileSync(join(shop(), "same.txt"), "same\n");
    writeFileSync(join(shop(), "his.txt"), "his\n");
    held["projects"] = [project({ head: "c2", loose: [{ path: "same.txt", base64: base64("same\n") }, { path: "his.txt", base64: base64("JUNO's\n") }, { path: "new/a.txt", base64: base64("new\n") }] })];
    expect(await runMove([], io(["yes"])), words()).toBe(0);
    expect(called("send")).toEqual([["send", "shop"]]);
    expect(readFileSync(join(shop(), "his.txt"), "utf8")).toBe("his\n");
    const beside = join(dir, "home", "JUNO from WSL", "shop");
    expect(readdirSync(beside, { recursive: true }).map(String).sort()).toEqual(["his.txt", "new", join("new", "a.txt")]);
    expect(readFileSync(join(beside, "his.txt"), "utf8")).toBe("JUNO's\n");
  });

  it.each([
    ["its commits cannot go back", () => { held["projects"] = [project({ head: "c2" })]; sent = { status: "problem", text: "No space." }; }, "No space."],
    ["its folder on Windows is gone", () => { rmSync(shop(), { recursive: true }); }, "no longer there"],
    ["it holds too much that no commit has", () => { held["projects"] = [project({ loose: null })]; }, "more than 200 MB"],
    ["he does not approve it", () => { approves = false; }, "you did not approve it"],
    ["it came from nowhere on this computer", () => { writeFileSync(join(dir, "projects.json"), "{}"); }, "did not come from a folder"],
    ["a name in it leads out of its folder", () => { held["projects"] = [project({ loose: [{ path: "../../out.txt", base64: base64("x") }] })]; }, "no place for files with these names"],
  ])("keeps the earlier JUNO, and says why, when a project stays because %s", async (_why, change, says) => {
    change();
    expect(await runMove([], io(["yes", "remove"]))).toBe(1);
    expect(words()).toContain(says);
    expect(words()).toContain("because this is still only there: project shop");
    expect(called("remove")).toEqual([]);
    expect(existsSync(join(dir, "home", "out.txt"))).toBe(false);
  });

  // proves D-736: it goes on where it stopped; what is here is not done twice
  it("goes on where it stopped", async () => {
    approves = false;
    expect(await runMove([], io(["yes"]))).toBe(1);
    [approves, asked, ran] = [true, [], []];
    writeFileSync(at.operatorConfig, "his own since");
    expect(await runMove([], io(["yes", "remove"])), words()).toBe(0);
    expect(asked.map(({ op }) => op)).toEqual(["desk"]);
    expect(called("journal")).toEqual([]);
    expect(readFileSync(at.operatorConfig, "utf8")).toBe("his own since");
  });

  it("leaves what he set here, and settings that this JUNO refuses", async () => {
    writeFileSync(at.models, '{ "schema": 1, "models": { "open/mine/z": {} } }');
    writeFileSync(at.operatorConfig, '{ "schema": 1, "parameters": {} }');
    expect(await runMove([], io(["yes"], { settingsRefused: () => Promise.resolve("a.b is unknown") }))).toBe(0);
    expect(readFileSync(at.models, "utf8")).toContain("open/mine/z");
    expect(readFileSync(at.operatorConfig, "utf8")).toBe('{ "schema": 1, "parameters": {} }');
    expect(words()).toContain("a.b is unknown");
  });

  it("says what of the earlier JUNO could not be taken away, and leaves its traces on Windows for the next try", async () => {
    left = ["/opt/juno"];
    expect(await runMove([], io(["yes", "remove"]))).toBe(1);
    expect(words()).toContain("/opt/juno");
    expect(called("forget")).toEqual([]);
  });

  it("says so where there never was one", async () => {
    expect(await runMove([], io(["yes"], { earlier: null }))).toBe(1);
    expect(words()).toContain("There is no earlier JUNO on this computer");
  });
});
