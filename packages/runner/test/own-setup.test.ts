import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProgramResult } from "../../mediated/src/index.js";
import { runMachineProgram } from "../../mediated/src/index.js";
import type { FoundConfinement, PlatformPlaces, PlatformSetup } from "../../platform/src/index.js";
import { placesUnder, platform } from "../../platform/src/index.js";
import { keptKeyLine } from "../src/kept-key.js";
import { claudeFolder, claudeNamed, claudePackages, claudeReady } from "../src/own-claude.js";
import type { Net, Patience } from "../src/own-download.js";
import { type SetupIo, base, claudePlaced, runSetup, runUninstall } from "../src/own-setup.js";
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
  target: "test-x64", npm: platform().setup.npm, refusal: () => null, before: ["What the sandbox tells its maker."], administrator: () => null,
  files: (places) => [{ path: places.command, text: "the juno command\n", mode: 0o755 }, { path: join(dir, "menu", "juno"), text: "opens JUNO\n", mode: 0o755 }],
  window: (code) => join(code, "dist", "app", "window", "juno-window"), outside: () => [join(dir, "menu", "juno")],
  menu: () => null, approver: () => null, earlier: () => null, unpack: platform().setup.unpack, proxy: platform().setup.proxy, opens: { window: "open its window", terminal: "open it" }, ...overrides,
});

/** A JUNO as the download brings it, in `folder`. */
function brought(folder: string, version: string): string {
  for (const part of ["node", dirname(JUNO), join("app", "dist", "open"), join("app", "dist", "claude-sdk", "program")]) mkdirSync(join(folder, part), { recursive: true });
  writeFileSync(join(folder, "node", basename(at.node)), "node");
  writeFileSync(join(folder, JUNO), version);
  writeFileSync(join(folder, "app", "release.json"), JSON.stringify({ version, from: FROM }));
  for (const file of ["package.json", "package-lock.json"]) writeFileSync(join(folder, "app", "dist", "claude-sdk", "program", file), listed(version));
  return folder;
}

/** Anthropic's packages as the registry gives them, by their address; made once, by the system's own `tar`. */
const packed = new Map<string, Buffer>();
const PACKAGES: readonly (readonly [name: string, file: string, own: boolean, inside?: string])[] = [["claude-agent-sdk", "sdk.mjs", true], ["claude-agent-sdk-here", "claude", true], ["claude-code-here", "claude", true], ["claude-code-elsewhere", "claude", false], ["claude-code-here-musl", "claude", true]];
const address = (name: string): string => `https://registry.example/${name}.tgz`;
/** The list JUNO brings of them, for the JUNO `version`. */
function listed(version: string): string {
  const packages = Object.fromEntries(PACKAGES.map(([name, , own]) => [`node_modules/@anthropic-ai/${name}`, { resolved: address(name), integrity: `sha512-${createHash("sha512").update(packed.get(address(name)) ?? "").digest("base64")}`, ...(name === "claude-agent-sdk" ? {} : { os: [own ? process.platform : "another"], cpu: [process.arch] }) }]));
  return JSON.stringify({ version, packages: { "": {}, ...packages } });
}
let reached: string[];
let offline: boolean;
/** The network: what is packed, and `more` addresses. */
const net = (more: Readonly<Record<string, Buffer | string>> = {}): Net => ({
  open: (url, from) => {
    reached.push(url);
    const found = more[url] ?? packed.get(url);
    if (offline) return Promise.reject(new Error("no network"));
    return Promise.resolve({ status: found === undefined ? 404 : 200, from, total: null, body: Readable.from([Buffer.from(found ?? "").subarray(from)]) });
  },
  pause: () => Promise.resolve(),
});
/** Nobody tells it to end. */
const NEVER = new AbortController().signal;
const patience: Patience = { stallMs: 5_000, longestPauseMs: 1, tries: 2 };

function io(lines: readonly string[], overrides: Partial<SetupIo> = {}): SetupIo {
  const left = [...lines];
  return {
    places: at, setup: system(), from: join(dir, "download"),
    talk: { say: (line) => void said.push(line), answer: () => Promise.resolve(left.shift() ?? null) },
    net: () => Promise.resolve(net()), patience: () => Promise.resolve(patience),
    run: (program, argv) => {
      ran.push([program, ...argv]);
      if (argv.includes("--strip-components=1")) return runMachineProgram(program, argv);
      const found = (Object.entries(answers).find(([word]) => [program, ...argv].includes(word))?.[1]() ?? {});
      return Promise.resolve({ code: 0, stdout: argv.includes("--tasks") ? "[]" : "", stderr: "", ...found } as ProgramResult);
    },
    confinement: () => Promise.resolve(STRONG), stop: () => Promise.resolve(true), busy: () => Promise.resolve(false), approvalSetting: () => Promise.resolve("auto"),
    keptKeyLine: () => keptKeyLine(at), signedIn: () => Promise.resolve(true), signIn: () => Promise.reject(new Error("asked to sign in")), move: null, now: () => new Date("2026-12-24T00:00:00Z"),
    ...overrides,
  };
}
const words = (): string => said.join("\n");
const started = (): number => ran.filter((argv) => argv.includes("up")).length;

beforeAll(async () => {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-packages-")));
  const [tar = ""] = platform().setup.unpack("", "");
  for (const [name, file] of PACKAGES) {
    mkdirSync(join(folder, name, "package"), { recursive: true });
    writeFileSync(join(folder, name, "package", file), "Anthropic's");
    expect((await runMachineProgram(tar, ["-czf", join(folder, `${name}.tgz`), "-C", join(folder, name), "package"])).code).toBe(0);
    packed.set(address(name), readFileSync(join(folder, `${name}.tgz`)));
  }
  rmSync(folder, { recursive: true });
});
beforeEach(() => {
  [reached, offline] = [[], false];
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
    expect(readdirSync(join(claudeFolder(at), "node_modules", "@anthropic-ai")).sort()).toEqual(["claude-agent-sdk", "claude-code-here"]);
    const engines = JSON.parse(readFileSync(at.engines, "utf8").replace(/^\/\/.*$/m, "")) as { engines: Record<string, unknown> };
    expect(engines.engines).toMatchObject({ open: { providers: at.providers }, "claude-sdk": { home: at.agentHome } });
    expect(readFileSync(at.operatorKey, "utf8")).toBe(`${keptKeyLine(at)}\n`);
    // Once without them, so that JUNO is there whatever the network does, and once with them.
    expect(started()).toBe(2);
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

  // proves D-755: Claude's programs are a part of their own. Without a network JUNO is installed and starts, says so, and
  // fetches them later by itself, going on from what came; opened again, they are put in place
  it("is whole without Claude's programs, and goes on fetching them later", async () => {
    const lost = { ...net(), open: (url: string, from: number) => (url === address("claude-code-here") ? Promise.reject(new Error("no network")) : net().open(url, from)) };
    expect(await runSetup([], io(["yes"], { net: () => Promise.resolve(lost), signIn: () => Promise.reject(new Error("asked to sign in")) })), words()).toBe(0);
    expect(words()).toMatch(/JUNO works without Claude's programs, and goes on fetching them by itself[\s\S]*JUNO is set up\./);
    expect([started(), existsSync(claudeFolder(at))]).toEqual([1, false]);
    expect(claudeNamed(at, at.code)).not.toBeNull();
    [reached, said] = [[], []];
    const later = { places: at, setup: system(), run: runMachineProgram, now: () => 0, patience: () => Promise.resolve(patience), net: () => Promise.resolve(net()) };
    expect(await runUpdate(["--claude"], later, (line) => void said.push(line)), words()).toBe(0);
    // The one that had come is not fetched again.
    expect(reached).toEqual([address("claude-code-here")]);
    expect(claudeReady(at)).toBe(true);
    expect(await claudePlaced(io([])), words()).toBe(true);
    expect(JSON.parse(readFileSync(at.engines, "utf8").replace(/^\/\/.*$/m, ""))).toMatchObject({ engines: { "claude-sdk": {} } });
    expect([claudeNamed(at, at.code), claudeReady(at)]).toEqual([null, false]);
    expect(readdirSync(base(at)).filter((name) => name.startsWith("claude-code"))).toEqual(["claude-code"]);
  });

  // proves D-755: his later no holds. What JUNO had fetched for his earlier yes goes, and nobody asks him to sign in
  it("puts nothing of Claude's in place once he says no", async () => {
    offline = true;
    expect(await runSetup([], io(["yes"])), words()).toBe(0);
    offline = false;
    const later = { places: at, setup: system(), run: runMachineProgram, now: () => 0, patience: () => Promise.resolve(patience), net: () => Promise.resolve(net()) };
    expect(await runUpdate(["--claude"], later, (line) => void said.push(line)), words()).toBe(0);
    expect(claudeReady(at)).toBe(true);
    expect(await runSetup([], io(["no"], { signedIn: () => Promise.resolve(false) })), words()).toBe(0);
    expect(readdirSync(base(at)).filter((name) => name.startsWith("claude-code"))).toEqual([]);
    expect(readFileSync(at.engines, "utf8")).not.toContain("claude-sdk");
    expect(claudeNamed(at, at.code)).toBeNull();
  });

  // proves D-755: from the real list, each kind of machine gets its one Claude Code and never the Agent SDK's second one
  it("names one Claude Code for each kind of machine", () => {
    const real = fileURLToPath(new URL("../../claude-sdk/program", import.meta.url));
    for (const [system_, cpu] of [["win32", "x64"], ["win32", "arm64"], ["darwin", "arm64"], ["darwin", "x64"], ["linux", "x64"], ["linux", "arm64"]] as const) {
      const places = claudePackages(real, [system_, cpu]).map(({ place }) => place);
      expect(places.filter((place) => /claude-(?:code|agent-sdk)-/.test(place))).toEqual([`node_modules/@anthropic-ai/claude-code-${system_}-${cpu}`]);
      expect(places).toContain("node_modules/@anthropic-ai/claude-agent-sdk");
    }
  });

  it("fetches nothing of Anthropic's after a no, and says so to nobody else", async () => {
    expect(await runSetup([], io(["no"])), words()).toBe(0);
    expect(existsSync(claudeFolder(at))).toBe(false);
    expect(reached).toEqual([]);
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
    expect(words()).toContain(`There is not enough free space: 501 MB must be free on the drive that holds ${base(at)}, and 50 MB is. Nothing was changed. Make room there`);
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
    expect(words()).toMatch(/It installs the sandbox\.[\s\S]*Type yes[\s\S]*Protection: Strong/);
    expect(ran.slice(0, 2)).toEqual([["sudo", "one"], ["sudo", "two"]]);
    ran = [];
    expect(await runSetup([], io(["yes"], { setup })), words()).toBe(0);
    expect(ran.some((argv) => argv.includes("sudo"))).toBe(false);
  });

  // proves D-749 item B4: a refused step leaves JUNO installed and working at Basic, and says plainly what that means
  it("sets up a working Basic where nothing holds an AI, and says what that means", async () => {
    const setup = system({ administrator: () => ({ says: "It installs the sandbox.", steps: [["sudo", "one"], ["sudo", "two"]] }) });
    answers = { one: () => ({ code: 1, stderr: "he said no" }) };
    expect(await runSetup([], io(["no"], { setup, confinement: () => Promise.resolve(BASIC) }))).toBe(0);
    expect(words()).toMatch(/he said no[\s\S]*Protection: Basic\.[\s\S]*this computer does not hold a command you allow/);
    expect(ran.filter((argv) => argv.includes("two"))).toEqual([]);
    expect(ran.filter((argv) => argv.includes("--tasks"))).toHaveLength(1);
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
    // What the newer JUNO names of Claude's comes beside it, as itself does.
    expect(await runUpdate(["--claude"], { places: at, setup: system(), run: runMachineProgram, now: () => 0, patience: () => Promise.resolve(patience), net: () => Promise.resolve(net()) }, (line) => void said.push(line)), words()).toBe(0);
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
    expect(await fetchUpdate(updating({ version: NEW }), false, NEVER)).toBe("none");
  });

  // proves D-755: one whose files another program still holds stays as it was, and is fetched and tried again by itself
  it("that cannot take its place now is not given up", async () => {
    await installed();
    brought(next(), NEW);
    const { files } = platform();
    const replace = files.replace.bind(files);
    // What Windows says of a folder that a program runs from.
    const held = vi.spyOn(files, "replace").mockImplementation((from, to) => {
      if (from === join(base(at), "node")) throw new Error("EPERM");
      replace(from, to);
    });
    try {
      expect(await runSetup(["--update"], io([], { from: next() }))).toBe(1);
    } finally {
      held.mockRestore();
    }
    expect(words()).toMatch(/could not replace its own files \(EPERM\)[\s\S]*The JUNO you had is as it was/);
    expect(readFileSync(join(base(at), JUNO), "utf8")).toBe(OLD);
    rmSync(next(), { recursive: true });
    expect(await fetchUpdate(updating({ archive: await archive() }), false, NEVER)).toBe("ready");
  });

  /** Where JUNO is published, with `archive` as its download. */
  const updating = ({ version = NEW, archive = Buffer.from("x"), sha256 = createHash("sha256").update(archive).digest("hex"), file = "juno-test.tar.gz", room }: { version?: string; room?: number; archive?: Buffer; sha256?: string; file?: string }): UpdateIo => ({
    places: at, setup: system(), run: runMachineProgram, now: () => Date.parse("2026-12-24T12:00:00Z"), patience: () => Promise.resolve(patience),
    net: () => Promise.resolve(net({ [`${FROM}/juno.json`]: JSON.stringify({ version, targets: { "test-x64": { file, sha256, room } } }), [`${FROM}/${file}`]: archive })),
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
    await expect(fetchUpdate(updating({ archive: whole, sha256: "0".repeat(64) }), true, NEVER)).rejects.toThrow(/is not what JUNO's list names, twice/);
    await expect(fetchUpdate(updating({ archive: whole.subarray(0, 100) }), true, NEVER)).rejects.toThrow(/could not be taken apart/);
    await expect(fetchUpdate(updating({ archive: whole, file: "../../elsewhere" }), true, NEVER)).rejects.toThrow();
    expect(readdirSync(base(at)).filter((name) => name.startsWith("next"))).toEqual([]);
    expect(await fetchUpdate(updating({ version: OLD }), true, NEVER)).toBe("none");
    expect(await fetchUpdate(updating({ archive: whole }), false, NEVER)).toBe("ready");
    expect(readFileSync(join(next(), JUNO), "utf8")).toBe(NEW);
    expect(readdirSync(base(at)).filter((name) => name.startsWith("next"))).toEqual(["next"]);
    // D-750: one there is no room for is not fetched.
    rmSync(next(), { recursive: true });
    const full = { ...updating({ archive: whole, room: 700e6 }), room: () => 50e6 };
    await expect(fetchUpdate(full, true, NEVER)).rejects.toThrow(/700 MB must be free on the drive that holds .*, and 50 MB is\. Nothing was changed/);
    expect(await fetchUpdate({ ...full, room: () => 700e6 }, false, NEVER)).toBe("ready");
    // What is ready waits: nothing more is fetched, or looked for.
    expect(updateDue(at, 24, Date.parse("2027-12-24T12:00:00Z"))).toBe(false);
    expect(await fetchUpdate({ ...updating({}), net: () => Promise.reject(new Error("asked")) }, true, NEVER)).toBe("ready");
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
