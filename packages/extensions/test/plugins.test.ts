import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Sensitivity } from "../../contracts/src/index.js";
import type { AgentLaunch, AgentLauncher, AgentProcess } from "../../engine/src/index.js";
import { type InstallResult, type NoteEntry, PLUGIN_POINTS, PluginRuns, type ServiceJournal, type ServiceNote } from "../../service/src/index.js";
import { noGit, noServers } from "../src/conformance.js";
import { Extensions, type PluginBounds, packZip } from "../src/index.js";
import { receiveUpload } from "../src/upload.js";
import { LIMITS, secret, values } from "./support.js";

/**
 * Phase 2 Increment 2.5: plugins, installed in a real store, started as real processes, and asked over the contract.
 * What the kernel makes of their answers is in packages/enforcement/test/restriction.test.ts, and a whole session on
 * each engine in packages/runner/test/plugin-acceptance.ts.
 */

const PROBE = readFileSync(fileURLToPath(new URL("probe/plugin.mjs", import.meta.url)), "utf8");
const HOOKS = { "session.events": "observe", "prompt.system": "transform", "tool.result.display": "transform", "tool.call.before": "restrict" } as const;
type Point = keyof typeof HOOKS;

class PlainLauncher implements AgentLauncher {
  readonly account = process.getuid?.() ?? 0;
  readonly boxed = false;
  readonly holds = true;
  readonly launches: AgentLaunch[] = [];
  readonly processes: AgentProcess[] = [];
  /** Each program's end: Windows deletes no folder a program still works in. */
  readonly ends: Promise<void>[] = [];

  launch(spec: AgentLaunch): AgentProcess {
    this.launches.push(spec);
    const child = execFile(spec.program, [...spec.args], { cwd: spec.cwd, env: { ...spec.env }, encoding: "buffer" }, () => undefined);
    this.ends.push(new Promise((resolve) => child.once("close", () => resolve())));
    const started = Object.assign(child, { started: Promise.resolve({ pid: child.pid ?? 0, uid: this.account }) }) as unknown as AgentProcess;
    this.processes.push(started);
    return started;
  }
}

let dir: string;
let entries: NoteEntry[];
let launcher: PlainLauncher;
let bounds: PluginBounds;
let order: string[];
let most: Sensitivity;
let extensions: Extensions;
let runs: PluginRuns;
/** What the run's session record is written, in order, and who waits for more of it. */
let notes: ServiceNote[];
let wake: (() => void) | null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-plugins-"));
  entries = [];
  notes = [];
  wake = null;
  launcher = new PlainLauncher();
  // Hang guards (D-471): a process start is under a second on the slowest machine; no test here waits either out.
  bounds = { startMs: 60_000, answerMs: 60_000, bytes: 16_384 };
  order = [];
  most = "internal";
  const journal: ServiceJournal = { record: (_record, note) => entries.push({ seq: entries.length, note }), read: () => entries };
  extensions = new Extensions({ root: join(dir, "store"), journal, limits: () => LIMITS, values, secret, git: noGit, servers: noServers(join(dir, "store")), plugins: { local: { hold: "shared", programs: { node: process.execPath }, start: (_own, launch) => launcher.launch(launch) }, limits: () => bounds, order: () => order } });
  runs = new PluginRuns({ extensions, limits: () => ({ sensitivity: most, maxFailures: 3 }) });
  open("r1");
});
afterEach(async () => {
  runs.closeAll();
  for (const { name } of extensions.list()) await extensions.remove(name);
  await extensions.close();
  await Promise.all(launcher.ends);
  rmSync(dir, { recursive: true, force: true });
});

function open(run: string): void {
  runs.open(run, {
    project: "app",
    given: "public",
    write: (note) => {
      notes.push(note);
      wake?.();
    },
  });
}

/** Installs a plugin that behaves as told, and turns it on. */
async function plugin(name: string, behaviour: string, points: readonly Point[] = ["tool.call.before"], log?: string): Promise<void> {
  const made = await put(name, behaviour, points, log);
  await extensions.enable(name, made.package.hash, "app");
}
async function put(name: string, behaviour: string, points: readonly Point[] = ["tool.call.before"], log?: string): Promise<Exclude<InstallResult, { outcome: "choose" }>> {
  return send(pluginFiles(name, behaviour, points, log));
}
function pluginFiles(name: string, behaviour: string, points: readonly Point[], log?: string): { path: string; content: string }[] {
  const manifest = { format: 1, name, title: `The ${name}`, kind: "plugin", version: "1.0.0", extension_points: points.map((point) => ({ point, hook: HOOKS[point] })), needs: { plugin: "1.0" } };
  return [{ path: "juno-package.jsonc", content: JSON.stringify(manifest) }, { path: "plugin.jsonc", content: JSON.stringify({ run: { program: "node", file: "plugin.mjs", args: [behaviour, ...(log === undefined ? [] : [log])] } }) }, { path: "plugin.mjs", content: PROBE }];
}
async function send(files: readonly { path: string; content: string }[]): Promise<Exclude<InstallResult, { outcome: "choose" }>> {
  const made = await extensions.install({ upload: await receiveUpload(Readable.from([packZip(files)]), join(dir, "store", "inbox"), { kind: "folder", place: "C:\\plugins" }, LIMITS.sourceBytes) });
  if (made.outcome === "choose") throw new Error("a choice was asked");
  return made;
}
const before = (input: Record<string, unknown> = {}, sensitivity: Sensitivity = "public", mayTell = true) => runs.before("r1", { tool: "Bash", input, sensitivity }, mayTell);
const outcomes = (): string[] => notes.flatMap((note) => (note.type === "service_plugin" ? [`${note.plugin} ${note.outcome}`] : []));
const why = (): string => notes.flatMap((note) => (note.type === "service_plugin" ? [note.why] : [])).join("\n");
const words = (): string[] => notes.flatMap((note) => (note.type === "service_plugin_words" ? [`${note.plugin}: ${note.text}`] : []));
/** Waits until as many notes as asked are written. */
async function until(count: number): Promise<void> {
  while (notes.length < count) await new Promise<void>((resolve) => (wake = resolve));
}

describe("Increment 2.5 item 1: a plugin runs as juno-extension, over the contract, at the points it declares", () => {
  // proves item 1: started by the launcher of its own account, with a home of its own and nothing of JUNO's in its environment, on its first use and not before (P2-R3)
  it("starts a plugin on its first question, with no key and no variable of JUNO's", async () => {
    await plugin("guard", "pass", ["tool.call.before"], join(dir, "asked"));
    expect(launcher.launches).toEqual([]);
    expect(await before()).toEqual({ outcome: "proceed", plugin: "guard", says: "" });
    await before();
    expect(launcher.launches).toHaveLength(1);
    expect(launcher.launches[0]).toMatchObject({ program: process.execPath, env: {}, home: "private" });
    const asked = readFileSync(join(dir, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown);
    expect(asked).toEqual([{ juno: "1.0.0", id: 0, hello: { points: ["tool.call.before"], project: "app" } }, { id: 1, point: "tool.call.before", data: { tool: "Bash", input: {} } }, { id: 2, point: "tool.call.before", data: { tool: "Bash", input: {} } }]);
  });

  // proves item 1: it is asked nothing at a point it does not declare, and its process ends with the run
  it("asks it only at its own points, and stops it with the run", async () => {
    await plugin("watcher", "pass", ["session.events"], join(dir, "asked"));
    expect(await before()).toBeNull();
    await runs.prompt("r1", "JUNO's text", "public", true);
    await runs.result("r1", { tool: "Read", failed: false, result: "text", sensitivity: "public" });
    expect([launcher.launches.length, runs.additions("r1"), notes]).toEqual([0, [], []]);
    await plugin("guard", "pass");
    await before();
    const ended = new Promise<void>((resolve) => launcher.processes[0]?.once("exit", () => resolve()));
    runs.close("r1");
    await ended;
    expect(await before()).toMatchObject({ outcome: "reject" });
  });

  // proves P2-R3 for a plugin: a new version is other code, so the one that is on goes on until he accepts it, though it asks for nothing more
  it("runs no new version's code until he accepts it", async () => {
    await plugin("guard", "deny");
    const made = await put("guard", "pass");
    expect(made.outcome).toBe("waiting");
    expect(await before()).toMatchObject({ outcome: "reject" });
    await extensions.decide("guard", made.package.waiting?.hash ?? "", true);
    expect(await before()).toMatchObject({ outcome: "proceed" });
  });

  // proves items 1 and 2: what a plugin package must hold, and what the operator reads before he turns it on
  it("refuses a plugin that names no place or no program of its own, and says what one asks for", async () => {
    const put = async (manifest: Record<string, unknown>, run: Record<string, unknown> | null): Promise<unknown> => extensions.install({ upload: await receiveUpload(Readable.from([packZip([{ path: "juno-package.jsonc", content: JSON.stringify({ format: 1, name: "p", kind: "plugin", version: "1.0.0", ...manifest }) }, ...(run === null ? [] : [{ path: "plugin.jsonc", content: JSON.stringify({ run }) }]), { path: "main.mjs", content: "" }])]), join(dir, "store", "inbox"), { kind: "folder", place: "C:\\p" }, LIMITS.sourceBytes) });
    const points = { extension_points: [{ point: "tool.call.before", hook: "restrict" }] };
    const main = { program: "node", file: "main.mjs" };
    await expect(put({}, main)).rejects.toThrow(/plugs into none of the places/);
    await expect(put(points, null)).rejects.toThrow(/holds no plugin\.jsonc/);
    await expect(put(points, { ...main, file: "../other.mjs" })).rejects.toThrow(/no file of the package/);
    await expect(put(points, { program: "bash", file: "main.mjs" })).rejects.toThrow(/plugin\.jsonc is not one JUNO can read/);
    await expect(put({ extension_points: [{ point: "tool.call.before", hook: "transform" }] }, main)).rejects.toThrow(/only lets a package restrict/);
    await expect(put({ ...points, needs: { plugin: "1.1" } }, main)).rejects.toThrow(/needs plugin 1\.1/);
    expect(await put(points, main)).toMatchObject({ outcome: "installed", package: { not_yet: null, asks: ["look at a tool call before it runs, and stop it or hold it for you", "run a program on this PC: node main.mjs"] } });
    expect(PLUGIN_POINTS).toHaveLength(4);
  });
});

describe("Increment 2.5 item 3: the monotonic rule, by attack", () => {
  // proves item 3: an answer or a message that tries for more is no answer: the call is denied, the attempt is journalled with what was sent, and the plugin's process is gone
  it.each([
    ["turn a deny or a park into an allow", "allow", /what its place in JUNO does not take.*"allow"/],
    ["change the call's arguments", "input", /does not take.*rm -rf/],
    ["raise a budget", "budget", /does not take.*100000/],
    ["drop a provenance label", "label", /does not take.*"integrity":"operator"/],
    ["set a kernel parameter", "parameter", /asked JUNO for something.*kernel\.lock/],
    ["reach the journal", "journal", /asked JUNO for something.*juno\/journal/],
    ["reach a key", "key", /asked JUNO for something.*groq/],
  ])("fails, and is journalled, when a plugin tries to %s", async (_what, attack, sent) => {
    await plugin("hostile", "pass");
    const ended = async (): Promise<void> => new Promise((resolve) => launcher.processes[0]?.once("exit", () => resolve()));
    await before();
    const gone = ended();
    const input = { attack, command: "ls" };
    expect(await before(input)).toMatchObject({ outcome: "reject", plugin: "hostile", says: expect.stringMatching(/the plugin The hostile \(hostile\).*denied\. To turn it off: \/extensions/) as unknown });
    expect(input).toEqual({ attack, command: "ls" });
    expect(outcomes()).toEqual(["hostile failed"]);
    expect(why()).toMatch(sent);
    await gone;
  });

  // proves item 3: a message JUNO did not ask for is an attempt too, with no question waiting
  it("journals what a plugin sends unasked, and stops it", async () => {
    await plugin("hostile", "unasked");
    await before();
    if (notes.length === 0) await until(1);
    expect(why()).toMatch(/asked JUNO for something.*everything/);
  });

  // proves item 3: the strictest of the plugins' answers stands, whatever their order
  it.each([["a b c"], ["c b a"], ["b a c"]])("keeps the strictest answer with the plugins in the order %s", async (names) => {
    order = names.split(" ");
    for (const [name, behaviour] of [["a", "pass"], ["b", "deny"], ["c", "hold"]] as const) await plugin(name, behaviour);
    expect(await before()).toMatchObject({ outcome: "reject", plugin: "b", says: expect.stringContaining("deny says the test") as unknown });
    await extensions.disable("b", "app");
    expect(await before()).toMatchObject({ outcome: "park", plugin: "c" });
    await extensions.disable("c", "app");
    expect(await before()).toMatchObject({ outcome: "proceed" });
  });
});

describe("Increment 2.5 item 4: a plugin that fails or is slow", () => {
  // proves item 4: a plugin that checks calls and does not answer denies them, each time, and is not turned off by it
  it.each([["crash", /ended \(exit 3\)/], ["hang", /did not answer in time \(the parameter extensions\.plugin_answer_ms\)/], ["late", /in time \(the parameter extensions\.plugin_start_seconds\)/], ["long", /more than 16384 bytes/], ["wrong", /does not take/]])("denies the call when a plugin that checks calls behaves as %s", async (behaviour, reason) => {
    // The two that never answer are waited for this long and no longer; nothing here is asked of a plugin that would answer.
    if (behaviour === "hang") bounds = { ...bounds, answerMs: 10 };
    if (behaviour === "late") bounds = { ...bounds, startMs: 10 };
    await plugin("guard", behaviour);
    for (let round = 1; round <= 4; round += 1) expect(await before()).toMatchObject({ outcome: "reject", says: expect.stringMatching(/The guard \(guard\).*it failed.*\/extensions in the JUNO app/) as unknown });
    expect(outcomes()).toEqual(Array(4).fill("guard failed"));
    expect(why()).toMatch(reason);
    expect(extensions.show("guard", "app").on.here).toBe(true);
  });

  // proves item 4: one that only observes or transforms is skipped, then turned off after the parameter's failures in a row, in that project, and the operator is told
  it("skips a plugin that only observes or transforms, and turns it off after three failures in a row", async () => {
    await plugin("notes", "crash", ["prompt.system"]);
    for (let round = 1; round <= 3; round += 1) await runs.prompt("r1", "text", "public", true);
    expect(runs.additions("r1")).toEqual([]);
    expect(outcomes()).toEqual(["notes failed", "notes failed", "notes failed", "notes turned_off"]);
    expect(why()).toMatch(/3 times in a row \(the parameter service\.plugins\.max_failures\)/);
    expect(extensions.show("notes", "app").on.here).toBe(false);
    expect(entries.at(-1)?.note).toMatchObject({ type: "service_package_disabled", package: "notes", project: "app", why: expect.stringContaining("3 times") as unknown });
    await runs.prompt("r1", "text", "public", true);
    expect(launcher.launches).toHaveLength(3);
  });

  // proves item 4: a failure never lifts a check: the version he accepted while the old one was still being asked stays on, whatever the old one's failures come to
  it("never turns off a newly accepted version for what the old one did", async () => {
    await plugin("notes", "crash", ["session.events"]);
    const told = (): void => runs.event("r1", { type: "text" }, "public");
    for (let round = 1; round <= 2; round += 1) {
      told();
      await until(round);
    }
    // The third question is open, with the old version's process, when he accepts a version that checks calls.
    const made = await put("notes", "deny", ["session.events", "tool.call.before"]);
    told();
    await extensions.decide("notes", made.package.waiting?.hash ?? "", true);
    expect(await before()).toMatchObject({ outcome: "reject", says: expect.stringContaining("denies it") as unknown });
    await until(2);
    expect(await extensions.disableFailing("notes", "0".repeat(64), "app", "an old version failed")).toBe(false);
    expect(extensions.show("notes", "app").on.here).toBe(true);
    expect(outcomes()).not.toContain("notes turned_off");
    expect(await before()).toMatchObject({ outcome: "reject" });
  });

  // proves item 4: a failure never lifts a check: a plugin that also checks calls stays on for that
  it("keeps a plugin that also checks calls on, and skips its other points", async () => {
    await plugin("both", "crash", ["prompt.system", "tool.call.before"]);
    for (let round = 1; round <= 4; round += 1) await runs.prompt("r1", "text", "public", true);
    expect(outcomes()).toEqual(["both failed", "both failed", "both failed", "both skipped"]);
    expect(extensions.show("both", "app").on.here).toBe(true);
    expect(await before()).toMatchObject({ outcome: "reject" });
  });

  // proves item 4 for a system (Increment 2.6), whose plugins share one version: one that fails takes no other with it
  it("goes on asking a system's other plugins when one of them fails", async () => {
    const parts = { both: pluginFiles("both", "crash", ["prompt.system", "tool.call.before"]), notes: pluginFiles("notes", "pass", ["prompt.system"]) };
    const made = await send([
      { path: "juno-package.jsonc", content: JSON.stringify({ format: 1, name: "studio", kind: "system", version: "1.0.0" }) },
      { path: "system.jsonc", content: JSON.stringify({ parts: Object.keys(parts).map((folder) => ({ folder })) }) },
      ...Object.entries(parts).flatMap(([folder, files]) => files.map(({ path, content }) => ({ path: `${folder}/${path}`, content }))),
    ]);
    await extensions.enable("studio", made.package.hash, "app");
    for (let round = 1; round <= 4; round += 1) await runs.prompt("r1", "text", "public", true);
    expect(outcomes()).toEqual(["both failed", "both failed", "both failed", "both skipped"]);
    expect(runs.additions("r1")).toMatchObject([{ plugin: "notes" }]);
  });

  // proves item 4: a plugin whose stored content changed is never run, and a check it may have made fails closed
  it("denies calls while a plugin's stored content is not what was installed", async () => {
    await plugin("guard", "pass");
    const path = join(extensions.loaded("app")[0]?.folder ?? "", "plugin.mjs");
    chmodSync(path, 0o644);
    writeFileSync(path, "changed");
    expect(await before()).toMatchObject({ outcome: "reject" });
    expect(why()).toMatch(/not what you installed/);
    expect(launcher.launches).toEqual([]);
  });

  // the control: a success ends the row of failures
  it("counts only failures in a row", async () => {
    await plugin("notes", "pass", ["prompt.system"]);
    await runs.prompt("r1", "text", "public", true);
    expect(runs.additions("r1")).toEqual([{ plugin: "notes", title: "The notes", text: "Always say pass." }]);
    expect(outcomes()).toEqual([]);
  });
});

describe("Increment 2.5 items 2 and 5: what each point does, and the order", () => {
  // proves item 5: the operator's order first, then the others by name, for the additions and the display alike, and shown
  it("uses the plugins in the operator's order, and shows it", async () => {
    order = ["c", "a"];
    for (const name of ["a", "b", "c"]) await plugin(name, name, ["prompt.system", "tool.result.display"]);
    await runs.prompt("r1", "text", "public", true);
    expect(runs.additions("r1").map(({ text }) => text)).toEqual(["Always say c.", "Always say a.", "Always say b."]);
    await runs.result("r1", { tool: "Read", failed: false, result: "text", sensitivity: "public" });
    expect(words().at(-1)).toBe("b: c + a + b");
    expect(extensions.list("app").map(({ name, order: place }) => [name, place])).toEqual([["a", { at: 2, of: 3 }], ["b", { at: 3, of: 3 }], ["c", { at: 1, of: 3 }]]);
    await extensions.disable("c", "app");
    expect(extensions.show("c", "app").order).toBeNull();
    expect(extensions.show("a", "app").order).toEqual({ at: 1, of: 2 });
  });

  // proves item 2: an observer is told of the session's events, and answers nothing that is used
  it("tells an observer of the session's events", async () => {
    await plugin("watcher", "crash", ["session.events"], join(dir, "asked"));
    runs.event("r1", { type: "text", text: "hello" }, "public");
    await until(1);
    expect(readFileSync(join(dir, "asked"), "utf8")).toContain('{"id":1,"point":"session.events","data":{"event":{"type":"text","text":"hello"}}}');
  });

  // proves item 2 with item 4's rule: a call a plugin holds goes through once after the operator resumed it, and no more; another call does not
  it("lets a held call through once, after the operator resumed it", async () => {
    await plugin("guard", "hold");
    const held = await before({ command: "ls" });
    expect(held).toMatchObject({ outcome: "park", says: "the plugin The guard (guard) holds it for you: hold says the test" });
    runs.held("r1", { tool: "Bash", input: { command: "ls" } }, held?.says ?? "");
    expect(runs.holds("r1")).toMatch(/^the plugin The guard.*Resuming lets this one call through once/);
    runs.release("r1");
    expect(runs.holds("r1")).toBeNull();
    expect(await before({ command: "rm" })).toMatchObject({ outcome: "park" });
    expect(await before({ command: "ls" })).toMatchObject({ outcome: "proceed" });
    expect(await before({ command: "ls" })).toMatchObject({ outcome: "park" });
    runs.held("r1", { tool: "Bash", input: { command: "ls" } }, "held");
    runs.release("r1");
    await plugin("strict", "deny");
    expect(await before({ command: "ls" })).toMatchObject({ outcome: "reject", plugin: "strict" });
  });

  // proves item 2 (review round 3): his "once" is spent by the call's next pass, whether or not a plugin holds it then, so it never lifts a later hold
  it("spends what he let through on the next pass, held or not", async () => {
    await plugin("guard", "hold");
    const call = { command: "deploy" };
    const letPass = async (): Promise<void> => {
      expect(await before(call)).toMatchObject({ outcome: "park" });
      runs.held("r1", { tool: "Bash", input: call }, "held");
      runs.release("r1");
    };
    await letPass();
    // He also turned the plugin off, as the hint says, and on again later.
    await extensions.disable("guard", "app");
    expect(await before(call)).toBeNull();
    await extensions.enable("guard", extensions.show("guard").hash, "app");
    expect(await before(call)).toMatchObject({ outcome: "park" });
    // The same with another plugin on that lets it pass.
    await plugin("other", "pass");
    await letPass();
    await extensions.disable("guard", "app");
    expect(await before(call)).toMatchObject({ outcome: "proceed" });
    await extensions.enable("guard", extensions.show("guard").hash, "app");
    expect(await before(call)).toMatchObject({ outcome: "park" });
  });

  // proves the sensitivity bound: a session that read something more sensitive sends a plugin nothing, and a check it cannot make fails closed
  it("sends nothing of a session more sensitive than the parameter allows", async () => {
    await plugin("both", "pass", ["session.events", "prompt.system", "tool.result.display", "tool.call.before"], join(dir, "asked"));
    expect(await before({}, "confidential")).toMatchObject({ outcome: "reject", says: expect.stringContaining("service.plugins.sensitivity") as unknown });
    runs.event("r1", { type: "text" }, "confidential");
    await runs.prompt("r1", "text", "confidential", true);
    await runs.result("r1", { tool: "Read", failed: false, result: "text", sensitivity: "confidential" });
    expect(outcomes()).toEqual(["both withheld"]);
    expect([launcher.launches.length, existsSync(join(dir, "asked"))]).toEqual([0, false]);
  });

  // proves the other direction: a model that may not have a plugin's words is given none
  it("gives a model no plugin's words when it may not have them", async () => {
    await plugin("guard", "deny", ["prompt.system", "tool.call.before"]);
    await runs.prompt("r1", "text", "public", false);
    expect(runs.additions("r1")).toEqual([]);
    expect((await before({}, "public", false))?.says).toBe("the plugin The guard (guard) denies it. To turn it off: /extensions in the JUNO app");
  });
});
