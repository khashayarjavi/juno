import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProgramResult } from "../../mediated/src/index.js";
import { runMachineProgram } from "../../mediated/src/index.js";
import type { FoundConfinement, PlatformPlaces, PlatformSetup } from "../../platform/src/index.js";
import { placesUnder, platform } from "../../platform/src/index.js";
import { keptKeyLine } from "../src/kept-key.js";
import { type SetupIo, base, claudeFolder, runSetup, runUninstall } from "../src/own-setup.js";
import { type UpdateIo, fetchUpdate, runUpdate, updateDue } from "../src/own-update.js";

// Phase 3A Increment 3A.7 (D-733, D-734): JUNO Setup, its update and its uninstall for one person, on a folder of its own
// with every program it starts written down and answered here. The whole, with the real programs, on clean machines:
// scripts/clean-machine (3A.8 item 1).

let dir: string;
let at: PlatformPlaces;
let said: string[];
let ran: string[][];
/** What each program answers, by one of its words; exit 0 and nothing otherwise. */
let answers: Record<string, () => Partial<ProgramResult>>;

const [OLD, NEW] = ["a".repeat(40), "b".repeat(40)];
const FROM = "https://juno.example/next";
const STRONG: FoundConfinement = { level: "strong", how: "a sandbox", why: null } as FoundConfinement;
const BASIC: FoundConfinement = { level: "basic", how: "nothing", why: "no sandbox here" } as FoundConfinement;
const JUNO = join("app", "dist", "runner", "src", "juno.js");

const system = (overrides: Partial<PlatformSetup> = {}): PlatformSetup => ({
  target: "test-x64", refusal: () => null, before: ["What the sandbox tells its maker."], administrator: () => null,
  files: (places) => [{ path: places.command, text: "the juno command\n", mode: 0o755 }, { path: join(dir, "menu", "juno"), text: "opens JUNO\n", mode: 0o755 }],
  window: (code) => join(code, "dist", "app", "window", "juno-window"), outside: () => [join(dir, "menu", "juno")],
  menu: () => null, approver: () => null, earlier: () => null, unpack: platform().setup.unpack, opens: { window: "open its window", terminal: "open it" }, ...overrides,
});

/** A JUNO as the download brings it, in `folder`. */
function brought(folder: string, version: string): string {
  for (const part of ["node", dirname(JUNO), join("app", "dist", "open"), join("app", "dist", "claude-sdk", "program")]) mkdirSync(join(folder, part), { recursive: true });
  writeFileSync(join(folder, "node", basename(at.node)), "node");
  writeFileSync(join(folder, JUNO), version);
  writeFileSync(join(folder, "app", "release.json"), JSON.stringify({ version, from: FROM }));
  for (const file of ["package.json", "package-lock.json"]) writeFileSync(join(folder, "app", "dist", "claude-sdk", "program", file), `{"from":"${version}"}`);
  return folder;
}

/** npm, as far as setup sees it: Claude's programs lie where `--prefix` says. */
const npm = (argv: readonly string[]): Partial<ProgramResult> => {
  const vendor = join(argv[argv.indexOf("--prefix") + 1] ?? "", "node_modules", "@anthropic-ai");
  for (const [folder, file] of [["claude-agent-sdk", "sdk.mjs"], ["claude-agent-sdk-test-x64", "claude"], ["claude-code-test-x64", "claude"]] as const) {
    mkdirSync(join(vendor, folder), { recursive: true });
    writeFileSync(join(vendor, folder, file), "Anthropic's");
  }
  return {};
};

function io(lines: readonly string[], overrides: Partial<SetupIo> = {}): SetupIo {
  const left = [...lines];
  return {
    places: at, setup: system(), from: join(dir, "download"),
    talk: { say: (line) => void said.push(line), answer: () => Promise.resolve(left.shift() ?? null) },
    run: (program, argv) => {
      ran.push([program, ...argv]);
      const found = argv.includes("--prefix") ? npm(argv) : (Object.entries(answers).find(([word]) => [program, ...argv].includes(word))?.[1]() ?? {});
      return Promise.resolve({ code: 0, stdout: argv.includes("--tasks") ? "[]" : "", stderr: "", ...found } as ProgramResult);
    },
    confinement: () => Promise.resolve(STRONG), stop: () => Promise.resolve(true), busy: () => Promise.resolve(false), approvalSetting: () => Promise.resolve("auto"),
    keptKeyLine: () => keptKeyLine(at), signedIn: () => Promise.resolve(true), signIn: () => Promise.reject(new Error("asked to sign in")), move: null, now: () => new Date("2026-12-24T00:00:00Z"),
    ...overrides,
  };
}
const words = (): string => said.join("\n");
const started = (): number => ran.filter((argv) => argv.includes("up")).length;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-setup-")));
  at = placesUnder(join(dir, "juno"), "person", join, basename(platform().places.node));
  [said, ran, answers] = [[], [], {}];
  brought(join(dir, "download"), OLD);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("D-733: JUNO Setup for one person", () => {
  // proves 3A.7 items 1 and 3, R1: one question; Claude's programs only after his yes, from the versions this JUNO names; the
  // second Claude Code that the SDK brings is gone; everything lies in JUNO's own folder but the files that start it
  it("sets JUNO up after one yes, with Claude's programs", async () => {
    expect(await runSetup([], io(["yes"])), words()).toBe(0);
    expect(words()).toMatch(/What the sandbox tells its maker[\s\S]*Type yes for JUNO with Claude/);
    expect(readFileSync(join(base(at), JUNO), "utf8")).toBe(OLD);
    expect(readdirSync(join(claudeFolder(at), "node_modules", "@anthropic-ai")).sort()).toEqual(["claude-agent-sdk", "claude-code-test-x64"]);
    const engines = JSON.parse(readFileSync(at.engines, "utf8").replace(/^\/\/.*$/m, "")) as { engines: Record<string, unknown> };
    expect(engines.engines).toMatchObject({ open: { providers: at.providers }, "claude-sdk": { home: at.agentHome } });
    expect(readFileSync(at.operatorKey, "utf8")).toBe(`${keptKeyLine(at)}\n`);
    expect(started()).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(["download", "juno", "menu"]);
  });

  // proves D-1021: JUNO opens in its window where the JUNO in place has one and this system can show it, and in a terminal
  // where not; what opened it the other way is gone, a copied file is the one that was brought, and an uninstall finds all
  it("opens JUNO in its window where that can be shown", async () => {
    const [window, menu, terminal] = [join(at.code, "dist", "app", "window", "juno-window"), join(dir, "menu", "app"), join(dir, "menu", "juno")];
    const setup = system({
      files: (_places, opens) => (opens === "window" ? [{ path: join(menu, "deep", "juno-window"), from: window, mode: 0o755 }] : [{ path: terminal, text: "a terminal\n", mode: 0o755 }]),
      outside: () => [menu, terminal],
    });
    const brings = join(dir, "download", "app", "dist", "app", "window");
    mkdirSync(brings, { recursive: true });
    writeFileSync(join(brings, "juno-window"), "the window");
    answers["--check"] = () => ({ code: 1 });
    expect(await runSetup([], io(["yes"], { setup })), words()).toBe(0);
    expect([existsSync(terminal), existsSync(menu), words().includes("From now on, open it.")]).toEqual([true, false, true]);

    [said, answers] = [[], {}];
    expect(await runSetup([], io(["yes"], { setup })), words()).toBe(0);
    expect([existsSync(terminal), readFileSync(join(menu, "deep", "juno-window"), "utf8"), words().includes("From now on, open its window.")]).toEqual([false, "the window", true]);
    expect(ran).toContainEqual([window, "--check"]);

    expect(await runUninstall([], io(["all"], { setup })), words()).toBe(0);
    expect(readdirSync(join(dir, "menu"))).toEqual([]);
  });

  it("fetches nothing of Anthropic's after a no, and says so to nobody else", async () => {
    expect(await runSetup([], io(["no"])), words()).toBe(0);
    expect(existsSync(claudeFolder(at))).toBe(false);
    expect(ran.some((argv) => argv.includes("ci"))).toBe(false);
  });

  // proves P3A-R1: nothing is changed without his yes, and where JUNO does not run
  it("changes nothing without his answer, or on a system it does not run on", async () => {
    expect(await runSetup([], io(["maybe", ""]))).toBe(1);
    expect(await runSetup([], io([]))).toBe(1);
    expect(await runSetup([], io(["yes"], { setup: system({ refusal: () => "JUNO needs a newer system" }) }))).toBe(1);
    expect(words()).toContain("JUNO needs a newer system. Nothing was changed.");
    expect(existsSync(base(at))).toBe(false);
    expect(ran).toEqual([]);
  });

  // proves D-750: a full drive stops setup before anything is changed, and says how much is needed and where; Claude's
  // programs count only when he wants them
  it("changes nothing where the drive has no room, and says how much is needed and where", async () => {
    const room = (): number => 50e6;
    const setup = system({ administrator: () => ({ says: "It installs the sandbox.", steps: [["sudo", "one"]] }) });
    expect(await runSetup([], io(["yes"], { room, setup, confinement: () => Promise.resolve(BASIC) }))).toBe(1);
    expect(words()).toContain(`There is not enough free space: 901 MB must be free on the drive that holds ${base(at)}, and 50 MB is. Nothing was changed. Make room there`);
    expect([ran, existsSync(base(at))]).toEqual([[], false]);
    expect(await runSetup([], io(["no"], { room })), words()).toBe(0);
    // An update too: the JUNO that is there goes on.
    brought(join(dir, "download"), NEW);
    ran = [];
    expect(await runSetup(["--update"], io([], { room: () => 1 }))).toBe(1);
    expect(readFileSync(join(base(at), JUNO), "utf8")).toBe(OLD);
    expect(ran).toEqual([]);
  });

  // proves D-682: what an administrator does is said before the question, done once after it, and asked for only where it helps
  it("asks an administrator only where the machine gives less than Strong, after saying what for", async () => {
    const setup = system({ administrator: () => ({ says: "It installs the sandbox.", steps: [["sudo", "one"], ["sudo", "two"]] }) });
    let held = BASIC;
    answers = { two: () => ((held = STRONG), {}) };
    expect(await runSetup([], io(["no"], { setup, confinement: () => Promise.resolve(held) })), words()).toBe(0);
    expect(words()).toMatch(/It installs the sandbox\.[\s\S]*Type yes[\s\S]*level Strong/);
    expect(ran.slice(0, 2)).toEqual([["sudo", "one"], ["sudo", "two"]]);
    ran = [];
    expect(await runSetup([], io(["yes"], { setup })), words()).toBe(0);
    expect(ran.some((argv) => argv.includes("sudo"))).toBe(false);
  });

  // proves D-682: a refused step leaves JUNO installed, starting no AI, and says so
  it("says that it starts no AI where nothing holds one", async () => {
    const setup = system({ administrator: () => ({ says: "It installs the sandbox.", steps: [["sudo", "one"], ["sudo", "two"]] }) });
    answers = { one: () => ({ code: 1, stderr: "he said no" }) };
    expect(await runSetup([], io(["no"], { setup, confinement: () => Promise.resolve(BASIC) }))).toBe(0);
    expect(words()).toMatch(/he said no[\s\S]*starts no AI on this computer/);
    expect(ran.filter((argv) => argv.includes("two"))).toEqual([]);
    expect(ran.filter((argv) => argv.includes("--tasks"))).toEqual([]);
  });

  // proves D-667: what the real task found is said for each AI that is set up, and nothing of it stops setup
  it("ends with a real task on each AI that is set up", async () => {
    answers = { "--tasks": () => ({ code: 1, stdout: JSON.stringify([{ check: "Claude", passed: true, says: "it did it", fix: null }, { check: "Keys", passed: false, says: "no answer.", fix: "try `/keys`" }, { check: "Other", passed: null, says: "", fix: null }]) }) };
    expect(await runSetup([], io(["yes"]))).toBe(0);
    expect(words()).toMatch(/It works: it did it\.\nNot yet: Keys: no answer\. To fix it: try `\/keys`\.\n/);
  });

  // proves 3A.7 item 2: his settings, his key and his history stay when setup runs again
  it("keeps everything he has when it is run again", async () => {
    expect(await runSetup([], io(["yes"]))).toBe(0);
    for (const path of [at.operatorConfig, at.providers, at.models, join(at.state, "journal-of-his")]) writeFileSync(path, "his own");
    brought(join(dir, "download"), NEW);
    expect(await runSetup([], io([])), words()).toBe(0);
    expect(readFileSync(join(base(at), JUNO), "utf8")).toBe(NEW);
    for (const path of [at.operatorConfig, at.providers, at.models, join(at.state, "journal-of-his")]) expect(readFileSync(path, "utf8")).toBe("his own");
    expect(readFileSync(at.operatorKey, "utf8")).toBe(`${keptKeyLine(at)}\n`);
    expect(readdirSync(base(at)).filter((name) => /previous|coming/.test(name))).toEqual([]);
  });

  // proves D-732: the system's own key where it has one and he allows it; the kept one otherwise, and a key that is there stays
  it("makes the approval key the system holds, or keeps one of its own", async () => {
    const approver = { key: (setting: string) => ["approver", "key", setting], sign: () => [], forget: ["approver", "forget"] };
    answers = { key: () => ({ code: 11 }) };
    expect(await runSetup([], io(["no"], { setup: system({ approver: () => approver }) }))).toBe(0);
    const kept = keptKeyLine(at);
    expect(readFileSync(at.operatorKey, "utf8")).toBe(`${kept}\n`);
    mkdirSync(join(dir, "system"));
    const line = keptKeyLine({ ...at, etc: join(dir, "system") });
    answers = { key: () => ({ stdout: JSON.stringify({ method: "hello", line }) }) };
    expect(await runSetup([], io(["no"], { setup: system({ approver: () => approver }) }))).toBe(0);
    // The new one is the one he approves with; the one before stays valid for what it signed.
    expect(readFileSync(at.operatorKey, "utf8")).toBe(`${kept}\n${line}\n`);
    ran = [];
    expect(await runSetup([], io(["no"], { setup: system({ approver: () => approver }), approvalSetting: () => Promise.resolve("kept") }))).toBe(0);
    expect(ran.some((argv) => argv.includes("approver"))).toBe(false);
  });
});

describe("D-734: a newer JUNO", () => {
  const installed = async (): Promise<void> => {
    expect(await runSetup([], io(["yes"])), words()).toBe(0);
    [said, ran] = [[], []];
  };
  const next = (): string => join(base(at), "next");

  // proves 3A.7 item 2: an update asks nothing, waits while an AI works, and is put in place whole
  it("is put in place without a question, never while an AI is at work", async () => {
    await installed();
    brought(next(), NEW);
    writeFileSync(join(next(), "ready"), "");
    mkdirSync(join(base(at), "opencode"));
    expect(await runSetup(["--update"], io([], { from: next(), busy: () => Promise.resolve(true) }))).toBe(1);
    expect(readFileSync(join(base(at), JUNO), "utf8")).toBe(OLD);
    expect(await runSetup(["--update"], io([], { from: next() })), words()).toBe(0);
    expect(readFileSync(join(base(at), JUNO), "utf8")).toBe(NEW);
    // D-758: what an earlier JUNO brought and this one does not is gone.
    expect(existsSync(join(base(at), "opencode"))).toBe(false);
    // Claude's programs, which he wanted once, go along to the versions the newer JUNO names.
    expect(readFileSync(join(claudeFolder(at), "package-lock.json"), "utf8")).toContain(NEW);
  });

  // proves 3A.7 item 2: one that does not start is taken back, the one before runs again, and it is not fetched a second time
  it("that does not start is taken back", async () => {
    await installed();
    brought(next(), NEW);
    let starts = 0;
    answers = { up: () => ((starts += 1), starts === 1 ? { code: 1, stderr: "it fell over" } : {}) };
    expect(await runSetup(["--update"], io([], { from: next() }))).toBe(1);
    expect(words()).toMatch(/did not start: it fell over\nThe JUNO you had is back, and runs/);
    expect([readFileSync(join(base(at), JUNO), "utf8"), starts]).toEqual([OLD, 2]);
    expect(await fetchUpdate(updating({ version: NEW }), false)).toBe("none");
  });

  /** Where JUNO is published, with `archive` as its download. */
  const updating = ({ version = NEW, archive = Buffer.from("x"), sha256 = createHash("sha256").update(archive).digest("hex"), file = "juno-test.tar.gz", room }: { version?: string; room?: number; archive?: Buffer; sha256?: string; file?: string }): UpdateIo => ({
    places: at, setup: system(), run: runMachineProgram, now: () => Date.parse("2026-12-24T12:00:00Z"), pid: process.pid,
    get: (url) => Promise.resolve(url === `${FROM}/juno.json` ? Response.json({ version, targets: { "test-x64": { file, sha256, room } } }) : url === `${FROM}/${file}` ? new Response(new Uint8Array(archive)) : new Response(null, { status: 404 })),
  });
  const archive = async (): Promise<Buffer> => {
    const folder = brought(join(dir, "newer"), NEW);
    const [tar = ""] = platform().setup.unpack("", "");
    expect((await runMachineProgram(tar, ["-czf", join(dir, "newer.tar.gz"), "-C", folder, "node", "app"])).code).toBe(0);
    return readFileSync(join(dir, "newer.tar.gz"));
  };

  // proves D-734: only a whole download, exactly as its list names it, is ever used; and it is ready only when it is whole
  it("is fetched beside the one that runs, and used only when it is what its list names", async () => {
    await installed();
    const whole = await archive();
    expect(updateDue(at, 24, Date.parse("2026-12-24T12:00:00Z"))).toBe(true);
    await expect(fetchUpdate(updating({ archive: whole, sha256: "0".repeat(64) }), true)).rejects.toThrow(/is not what its list names/);
    await expect(fetchUpdate(updating({ archive: whole.subarray(0, 100) }), true)).rejects.toThrow(/could not be taken apart/);
    await expect(fetchUpdate(updating({ archive: whole, file: "../../elsewhere" }), true)).rejects.toThrow();
    expect(readdirSync(base(at)).filter((name) => name.startsWith("next"))).toEqual([]);
    expect(await fetchUpdate(updating({ version: OLD }), true)).toBe("none");
    expect(await fetchUpdate(updating({ archive: whole }), false)).toBe("ready");
    expect(readFileSync(join(next(), JUNO), "utf8")).toBe(NEW);
    expect(readdirSync(base(at)).filter((name) => name.startsWith("next"))).toEqual(["next"]);
    // D-750: one there is no room for is not fetched.
    rmSync(next(), { recursive: true });
    const full = { ...updating({ archive: whole, room: 700e6 }), room: () => 50e6 };
    await expect(fetchUpdate(full, true)).rejects.toThrow(/700 MB must be free on the drive that holds .*, and 50 MB is\. Nothing was changed/);
    expect(await fetchUpdate({ ...full, room: () => 700e6 }, false)).toBe("ready");
    // What is ready waits: nothing more is fetched, or looked for.
    expect(updateDue(at, 24, Date.parse("2027-12-24T12:00:00Z"))).toBe(false);
    expect(await fetchUpdate({ ...updating({}), get: () => Promise.reject(new Error("asked")) }, true)).toBe("ready");
  });

  // proves update.check_hours, and that a JUNO built by hand never updates itself
  it("is looked for once in update.check_hours, and never for a JUNO built by hand", async () => {
    await installed();
    expect(await runUpdate(["--fetch"], updating({ version: OLD }), (text) => void said.push(text))).toBe(0);
    expect([updateDue(at, 24, Date.parse("2026-12-25T11:00:00Z")), updateDue(at, 24, Date.parse("2026-12-25T12:00:00Z"))]).toEqual([false, true]);
    rmSync(join(at.code, "release.json"));
    expect(updateDue(at, 24, Date.parse("2028-12-25T12:00:00Z"))).toBe(false);
    expect(await runUpdate([], updating({}), (text) => void said.push(text))).toBe(1);
    expect(words()).toContain("was built by hand");
  });
});

describe("D-733: juno uninstall", () => {
  beforeEach(async () => {
    expect(await runSetup([], io(["yes"])), words()).toBe(0);
    [said, ran] = [[], []];
  });

  // proves 3A.7 item 2: what he keeps stays, everything else goes; the program that runs this is left to the `juno` command
  it("keeps his history, settings and packages when he says so", async () => {
    expect(await runUninstall([], io(["keep"])), words()).toBe(0);
    expect(readdirSync(base(at)).sort()).toEqual(["bin", "extensions", "leave", "node", "settings", "state"].filter((name) => existsSync(join(base(at), name))));
    expect(readdirSync(join(dir, "menu"))).toEqual([]);
  });

  it("leaves nothing when he says all, but a project that lies in JUNO's own folder", async () => {
    const forget = ["approver", "forget"];
    const setup = system({ approver: () => ({ key: () => [], sign: () => [], forget }) });
    mkdirSync(join(at.workspace, "shop"), { recursive: true });
    expect(await runUninstall([], io(["all"], { setup })), words()).toBe(0);
    expect(readdirSync(base(at)).sort()).toEqual(["bin", "leave", "node", "projects"]);
    expect(ran).toContainEqual(forget);
  });

  it("changes nothing without an answer, or while JUNO's service still runs", async () => {
    const before = readdirSync(base(at));
    expect(await runUninstall([], io([""]))).toBe(1);
    expect(await runUninstall([], io(["all"], { stop: () => Promise.resolve(false) }))).toBe(1);
    expect(readdirSync(base(at))).toEqual(before);
    expect(ran).toEqual([]);
  });
});
