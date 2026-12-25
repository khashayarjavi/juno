import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type DoctorIo, doctorChecks, runDoctor } from "../src/doctor.js";
import type { EnginesFile } from "../src/engines.js";
import { INSTALL_LAYOUT } from "../src/layout.js";
import { doctorParameters, systemDoctorIo } from "../src/optional-commands.js";
import { operatorSettings } from "../src/settings.js";

// Phase 1 Increment 1.10 item 2 (D-564): `juno doctor` checks every real piece in order, and prints OK or the exact
// problem and the one command that fixes it. Each piece is shown on a stand-in machine: all in place, then each broken.

const L = INSTALL_LAYOUT;
const OPENCODE = "/opt/opencode/bin/opencode";
const CLAUDE = "/usr/local/lib/claude/cli.js";
const SDK = "/usr/local/lib/claude/sdk.mjs";
const NAMES = [
  "What holds your AIs",
  "JUNO's service",
  "OpenCode",
  "The program that keeps and undoes your files",
  "Claude",
  "Your provider keys",
  "The journal and its anchors",
  "How you approve",
];

type Machine = { -readonly [K in keyof DoctorIo]: DoctorIo[K] };

/** Everything in place, as `juno setup` and `juno claude-login` leave it. */
function machine(): Machine {
  const engines: EnginesFile = { schema: 1, exchange: L.exchange, engines: { open: { program: OPENCODE, providers: L.providers }, "claude-sdk": { sdk: SDK, program: CLAUDE } } };
  return {
    exists: (path) => [OPENCODE, SDK, CLAUDE].includes(path),
    enginesFile: () => engines,
    openCodePin: () => "2.5.1",
    service: () => Promise.resolve(["open", "claude-sdk"]),
    confinement: () => Promise.resolve({ level: "strong", how: "a box of the system's own", why: null, start: null }),
    signedIn: () => Promise.resolve(true),
    sealed: () => Promise.resolve(null),
    providers: () => Promise.resolve([{ name: "groq", ok: true, detail: "its address answered your key" }]),
    journal: () => Promise.resolve({ kind: "verified" as const, waiting: 0 }),
    approval: () => Promise.resolve({ setting: "auto", now: "device" as const }),
    task: () => Promise.resolve({ set_up: true, ok: true, model: "m", steps: { read: true, edit: true, undo: true }, says: "m did a real task" }),
    within: (work) => work,
    seconds: 120,
    taskSeconds: 300,
    out: () => undefined,
  };
}

async function report(io: DoctorIo): Promise<{ readonly code: number; readonly text: string }> {
  let text = "";
  const code = await runDoctor([], { ...io, out: (said) => (text += said) });
  return { code, text };
}

describe("Increment 1.10 item 2: juno doctor (D-564)", () => {
  // proves item 2: every real piece is checked, in the ruling's order, and each prints OK; exit 0
  it("checks every piece in order, and says OK for each when all is in place", async () => {
    const io = machine();
    const { code, text } = await report(io);
    expect(code).toBe(0);
    const lines = text.split("\n").filter((line) => /^\d+\. /.test(line));
    expect(lines.map((line) => line.replace(/^\d+\. /, "").split(": ")[0])).toEqual(NAMES);
    expect(lines.every((line) => line.includes(": OK. "))).toBe(true);
    expect(text).toContain("everything JUNO runs on is in place");
  });

  // proves the ruling of 2026-12-22, item 3 (D-586): the doctor names the current method, and says so when the setting
  // asks for another one
  it("shows how the operator approves", async () => {
    const io = machine();
    expect((await report(io)).text).toMatch(/How you approve: OK\. with JUNO's approval window and Windows' own confirmation/);
    io.approval = () => Promise.resolve({ setting: "auto", now: "hello" });
    expect((await report(io)).text).toMatch(/How you approve: OK\. with Windows Hello \(your PIN, fingerprint or face\)\.\n/);
    io.approval = () => Promise.resolve({ setting: "hello", now: "device" });
    expect((await report(io)).text).toMatch(/your setting asks for hello: `juno setup` switches/);
  });

  // proves item 2 (each check prints the exact problem and the one command that fixes it): each piece broken in turn
  it("names the problem and its fix for each broken piece", async () => {
    const broken: [string, (io: Machine) => void, RegExp, RegExp][] = [
      ["nothing holds the AIs", (io) => (io.confinement = () => Promise.resolve({ level: "basic", how: "JUNO alone", why: "the sandbox did not start", start: null })), /JUNO starts none \(level Basic: the sandbox did not start\)/, /juno setup/],
      ["the engines file", (io) => (io.enginesFile = () => { throw new Error("engines.jsonc: no such file"); }), /no such file/, /juno setup/],
      ["the service", (io) => (io.service = () => Promise.reject(new Error("connect ENOENT"))), /does not answer/, /restart/],
      ["OpenCode gone", (io) => (io.exists = (path) => path !== OPENCODE), /OpenCode is not where/, /juno setup/],
      ["the program that keeps files", (io) => (io.sealed = () => Promise.resolve("permission denied")), /did not run: permission denied/, /juno setup/],
      ["Claude's programs gone", (io) => (io.exists = (path) => path !== CLAUDE), /Claude's programs are not where/, /juno setup/],
      ["Claude Code signed out", (io) => (io.signedIn = () => Promise.resolve(false)), /not signed in/, /juno claude-login/],
      ["a refused key", (io) => (io.providers = () => Promise.resolve([{ name: "groq", ok: false, detail: "it refused your key (HTTP 401)" }])), /groq: it refused your key/, /type `\/keys` in JUNO/],
      ["the journal", (io) => (io.journal = () => Promise.resolve({ kind: "mismatch" as const, why: "a record does not verify" })), /journal does not verify/, /stop using JUNO and send the agent what .*juno journal report/],
      ["anchoring stalled", (io) => (io.journal = () => Promise.resolve({ kind: "overdue" as const, why: "journal record \"x\" has 4 entries waiting for their anchor since 2026-12-20T00:00:00.000Z, longer than the anchor schedule's window of 120 s allows" })), /journal verifies, but journal record "x" has 4 entries waiting/, /make sure this PC's disk is not full/],
      ["no approval key from Setup", (io) => (io.approval = () => Promise.resolve({ setting: "auto", now: "other" as const })), /has no approval key/, /juno setup/],
      ["a settings file JUNO refuses", (io) => (io.approval = () => Promise.reject(new Error("approval.method: it must be one of auto, hello, device"))), /approval\.method: it must be one of/, /juno setup/],
      ["a check that hangs", (io) => (io.within = () => Promise.resolve(null)), /did not answer within 120 s/, /juno doctor/],
    ];
    for (const [what, breakIt, problem, fix] of broken) {
      const io = machine();
      breakIt(io);
      const { code, text } = await report(io);
      expect(code, what).toBe(1);
      const line = text.split("\n").findIndex((said) => said.includes("PROBLEM."));
      expect(text.split("\n")[line], what).toMatch(problem);
      expect(text.split("\n")[line + 1], what).toMatch(/^ {3}To fix it: /);
      expect(text.split("\n")[line + 1], what).toMatch(fix);
    }
  });

  // proves Phase 2 Increment 2.9 item 3 (D-667): a sign-in or a reachable key is not OK by itself; the engine's real task
  // is, and its failure is the check's problem, in its own words
  it("says OK for an engine only when it did a real task", async () => {
    const io = machine();
    const asked: [string, number][] = [];
    io.task = (engine, seconds) => (asked.push([engine, seconds]), Promise.resolve({ set_up: true, ok: engine === "open", model: "m", steps: { read: false, edit: false, undo: false }, says: engine === "open" ? "m did a real task" : "claude could not do a real task: JUNO denied its call of Read" }));
    const { code, text } = await report(io);
    expect(code).toBe(1);
    expect(asked).toEqual([["claude-sdk", 300], ["open", 300]]);
    expect(text).toMatch(/5\. Claude: PROBLEM\. Claude Code is signed in, but claude could not do a real task: JUNO denied its call of Read\./);
    expect(text).toMatch(/6\. Your provider keys: OK\. groq: its address answered your key; m did a real task\./);
    // No model yet: nothing to try, and it says so. No service: no task, and no OK.
    io.task = () => Promise.resolve({ set_up: false });
    expect((await report(io)).text).toMatch(/Your provider keys: OK\. .*no model is set up yet/);
    io.service = () => Promise.reject(new Error("connect ENOENT"));
    expect((await report(io)).text).toMatch(/5\. .*PROBLEM\. .*nothing real was tried[\s\S]*fix check 2 first/);
  });

  // proves item 3 (D-667): the JUNO shortcut's check at each start asks no model anything; Setup's asks only the tasks,
  // and is told which engine is not set up
  it("leaves the real tasks out of --problems, and does only them for --tasks", async () => {
    const io = machine();
    let tasks = 0;
    const answer = io.task;
    io.task = (engine, seconds) => ((tasks += 1), answer(engine, seconds));
    let said = "";
    expect(await runDoctor(["--problems"], { ...io, out: (text) => (said += text) })).toBe(0);
    expect([said, tasks]).toEqual(["[]\n", 0]);
    said = "";
    io.journal = () => Promise.reject(new Error("not asked for"));
    io.providers = () => Promise.resolve([]);
    expect(await runDoctor(["--tasks"], { ...io, out: (text) => (said += text) })).toBe(0);
    expect(tasks).toBe(1);
    expect(JSON.parse(said)).toEqual([
      { check: NAMES[4], passed: true, says: expect.stringContaining("m did a real task"), fix: null },
      { check: NAMES[5], passed: null, says: expect.stringContaining("no provider keys"), fix: null },
    ]);
    said = "";
    io.task = () => Promise.reject(new Error("engine claude-sdk is not running in JUNO's service"));
    expect(await runDoctor(["--tasks"], { ...io, out: (text) => (said += text) })).toBe(1);
    expect(said).toContain("is not running in JUNO's service");
  });

  // proves R1: with engine open removed, OpenCode and the provider keys are not part of this copy, and say so as OK
  it("passes OpenCode and the providers when engine open is not part of this copy", async () => {
    const io = machine();
    io.openCodePin = () => null;
    io.providers = () => Promise.resolve(null);
    const results = await doctorChecks(io);
    expect(results[2]?.verdict).toMatchObject({ ok: true, says: expect.stringContaining("not part of this copy") });
    expect(results[5]?.verdict).toMatchObject({ ok: true, says: expect.stringContaining("not part of this copy") });
  });
});

describe("Increment 1.11 item 3: the doctor's journal check, with entries waiting for their anchor (D-570)", () => {
  // proves item 3: entries waiting for their anchor within the window are OK, with their count, and "normal"
  it("says OK, with the count and normal, for entries waiting within the anchor window", async () => {
    const io = machine();
    io.journal = () => Promise.resolve({ kind: "verified" as const, waiting: 3 });
    const { code, text } = await report(io);
    expect(code).toBe(0);
    expect(text).toContain("7. The journal and its anchors: OK. every record verifies and agrees with its anchors; 3 entries waiting for their anchor; normal.");
  });

  // proves P3A-R7 (D-699): anchors the public repository lacks are said, with since when, and are no problem
  it("says how many anchors wait to be copied to the public repository, and since when, and is still OK", async () => {
    const offline = machine();
    offline.journal = () => Promise.resolve({ kind: "verified" as const, waiting: 0, copies: { uncopied: 5, since: "2026-12-23T08:00:00.000Z" } });
    const said = await report(offline);
    expect(said.code).toBe(0);
    expect(said.text).toContain("7. The journal and its anchors: OK. every record verifies, and agrees with its anchors; 5 anchor(s) not yet copied to your public repository, the oldest from 2026-12-23T08:00:00.000Z");
  });

  // proves kernel spec 0.7.1 (section 3.4.1): the doctor says whether the anchors are kept only here, or also off this computer
  it("says whether the anchors are kept only here or also off this computer", async () => {
    const said = async (copies: { uncopied: number; since: null } | null): Promise<string> => {
      const io = machine();
      io.journal = () => Promise.resolve({ kind: "verified" as const, waiting: 0, copies });
      return (await report(io)).text;
    };
    expect(await said(null)).toContain("agrees with its anchors; the anchors are kept on this computer only.");
    expect(await said({ uncopied: 0, since: null })).toContain("agrees with its anchors; a copy of every anchor is in your public repository too.");
  });

  // proves item 3: "stop using JUNO" only for a real mismatch; entries waiting too long are a PROBLEM without it
  it("says to stop using JUNO only for a real mismatch", async () => {
    const overdue = machine();
    overdue.journal = () => Promise.resolve({ kind: "overdue" as const, why: "4 entries waited too long" });
    const late = await report(overdue);
    expect(late.code).toBe(1);
    expect(late.text).toContain("PROBLEM. the journal verifies, but 4 entries waited too long.");
    expect(late.text).not.toContain("stop using JUNO");
    const mismatch = machine();
    mismatch.journal = () => Promise.resolve({ kind: "mismatch" as const, why: "rewritten" });
    expect((await report(mismatch)).text).toContain("stop using JUNO");
  });
});

describe("D-670: the doctor's settings are the operator's", () => {
  /** The operator's settings file with this text, for the length of `work`. */
  async function withSettings(text: string, work: (paths: { readonly config: string; readonly engines: string }) => Promise<void>): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), "juno-doctor-settings-"));
    try {
      const paths = { config: join(dir, "operator.jsonc"), engines: join(dir, "engines.jsonc") };
      writeFileSync(paths.config, text);
      await work(paths);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // proves note 4 of 2.9's round 3 (B-487): the file that sets the doctor's parameters is accepted, as the service reads
  // it too, and `juno doctor` runs by them
  it("takes doctor.task_seconds and doctor.check_seconds from his settings file", async () => {
    await withSettings('{ "schema": 1, "parameters": { "doctor.task_seconds": 900, "doctor.check_seconds": 60, "doctor.anchor_wait_intervals": 5, "project.grant.days": 60 } }', async (paths) => {
      await operatorSettings(paths);
      expect(systemDoctorIo(await doctorParameters(paths))).toMatchObject({ taskSeconds: 900, seconds: 60 });
    });
  });

  // proves D-413: the service takes the settable parameters from the one place the doctor's reader does
  it("has the service accept the same settings", () => {
    const source = readFileSync(new URL("../src/entry-points.ts", import.meta.url), "utf8");
    expect(source.match(/hostedParameters: .*/g)).toEqual(["hostedParameters: settableParameters({ engines: hosting?.parameters ?? [], extensions: extensions?.parameters ?? [] }),"]);
  });

  // proves the doctor still runs, by its defaults, on a settings file JUNO refuses: it is what says so
  it("keeps its defaults when the settings file is refused", async () => {
    await withSettings('{ "schema": 1, "parameters": { "doctor.task_seconds": 1 } }', async (paths) => {
      await expect(operatorSettings(paths)).rejects.toThrow(/doctor.task_seconds/);
      expect(systemDoctorIo(await doctorParameters(paths))).toMatchObject({ taskSeconds: 300, seconds: 120 });
    });
  });
});
