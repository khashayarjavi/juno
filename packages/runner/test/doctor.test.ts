import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { RecordingLauncher, type StandInProcess } from "../../engine/src/index.js";
import type { AgentLauncher, LauncherConfig } from "../../engine/src/index.js";
import { type DoctorIo, doctorChecks, runDoctor } from "../src/doctor.js";
import type { EnginesFile } from "../src/engines.js";
import { launcherConfig } from "../src/install.js";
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
  "The accounts and their isolation",
  "JUNO's service",
  "OpenCode, through the agent launcher",
  "The sealed container",
  "The Claude Agent SDK",
  "Claude Code's sign-in as the agent account",
  "Your provider keys",
  "The journal and its anchors",
  "JUNO stays up while you are logged in to Windows",
  "How you approve",
  "The account your tool servers run as",
];

/** A launcher whose programs print and exit as `answers` says (OpenCode's version, Claude Code's sign-in status). */
class AnsweringLauncher extends RecordingLauncher {
  constructor(private readonly answers: (program: string, args: readonly string[]) => { readonly code: number; readonly output: string }) {
    super();
  }
  override launch(spec: Parameters<AgentLauncher["launch"]>[0]): ReturnType<AgentLauncher["launch"]> {
    const started = super.launch(spec) as StandInProcess;
    // This program ends when it has answered, not when its input closes (the stand-in's own rule).
    started.stdin.removeAllListeners("finish");
    const answer = this.answers(spec.program, spec.args);
    void started.started.then(() => {
      started.stdout.write(answer.output);
      started.stdout.end();
      started.emit("exit", answer.code, null);
    });
    return started;
  }
}

type Machine = { -readonly [K in keyof DoctorIo]: DoctorIo[K] } & { launched: AnsweringLauncher };

/** Everything in place, as `juno install` and `juno claude-login` leave it. */
function machine(): Machine {
  const launched = new AnsweringLauncher((program, args) => (program === OPENCODE ? { code: 0, output: "2.5.1\n" } : program === L.node ? { code: 0, output: "v22\n" } : args.join(" ") === "auth status" ? { code: 0, output: '{"loggedIn":true,"email":"someone@example.com"}\n' } : { code: 1, output: "" }));
  const engines: EnginesFile = { schema: 1, launcher: { socket: L.launcherSocket, account: 4242 }, servers: { socket: L.extensionLauncherSocket, account: 4343, programs: { node: L.node } }, exchange: L.exchange, engines: { open: { program: OPENCODE, providers: L.providers }, "claude-sdk": { sdk: SDK, program: CLAUDE } } };
  return {
    launched,
    uid: 1001,
    account: (name) => (name === L.runner ? { uid: 1001, home: "/home/juno-runner" } : name === L.agent ? { uid: 4242, home: L.agentHome } : name === L.extension ? { uid: 4343, home: L.extensionHome } : null),
    owned: (path) => ([SDK, CLAUDE].includes(path) ? { uid: 0, mode: 0o100755 } : null),
    isSocket: (path) => path === L.launcherSocket || path === L.extensionLauncherSocket,
    launcherConfig: (): LauncherConfig => launcherConfig([OPENCODE, CLAUDE]),
    enginesFile: () => engines,
    openCodePin: () => "2.5.1",
    service: () => Promise.resolve(["open", "claude-sdk"]),
    launcher: () => launched,
    sealed: () => Promise.resolve(null),
    providers: () => Promise.resolve([{ name: "groq", ok: true, detail: "its address answered your key" }]),
    journal: () => Promise.resolve({ kind: "verified" as const, waiting: 0 }),
    keepUp: () => ({ linger: true, enabled: true, record: { logon_at: "2026-12-20T08:00:00.000Z", idle_timeout: "-1" } }),
    approval: () => Promise.resolve({ setting: "auto", now: "device" as const }),
    own: null,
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
    // Both programs ran as the agent account through the launcher: OpenCode in a private home, Claude Code in the
    // account's own home (where its sign-in is); what `auth status` printed (the account's details) is never shown.
    expect(io.launched.launches.map((launch) => [launch.program, launch.args.join(" "), launch.home])).toEqual([
      [OPENCODE, "--version", "private"],
      [CLAUDE, "auth status", "account"],
      [L.node, "--version", "private"],
    ]);
    expect(text).not.toContain("example.com");
  });

  // proves the ruling of 2026-12-22, item 3 (D-586): the doctor names the current method, and says so when the setting
  // asks for another one
  it("shows how the operator approves", async () => {
    const io = machine();
    expect((await report(io)).text).toMatch(/How you approve: OK\. with JUNO's approval window and Windows' own confirmation/);
    io.approval = () => Promise.resolve({ setting: "auto", now: "hello" });
    expect((await report(io)).text).toMatch(/How you approve: OK\. with Windows Hello \(your PIN, fingerprint or face\)\.\n/);
    io.approval = () => Promise.resolve({ setting: "hello", now: "device" });
    expect((await report(io)).text).toMatch(/your setting asks for hello: set up a Windows PIN if this PC has none, then run JUNO Setup to switch/);
  });

  // proves item 2 (each check prints the exact problem and the one command that fixes it): each piece broken in turn
  it("names the problem and its fix for each broken piece", async () => {
    const broken: [string, (io: Machine) => void, RegExp, RegExp][] = [
      ["not the service's account", (io) => (io.uid = 1000), /this is not juno-runner/, /open the JUNO command prompt \(double-click juno-prompt\.cmd/],
      ["the agent account's home", (io) => (io.account = (name) => (name === L.runner ? { uid: 1001, home: "/home/juno-runner" } : { uid: 4242, home: "/var/lib/juno-agent" })), /home is \/var\/lib\/juno-agent/, /usermod --home \/home\/juno-agent/],
      ["the launcher stopped", (io) => (io.isSocket = () => false), /agent launcher is not running/, /systemctl restart juno-agent-launcher.service/],
      ["the service", (io) => (io.service = () => Promise.reject(new Error("connect ENOENT"))), /does not answer/, /systemctl --user restart juno-hook.service/],
      ["OpenCode's version", (io) => (io.openCodePin = () => "2.6.0"), /is not version 2.6.0/, /sudo juno install/],
      ["the sealed container", (io) => (io.sealed = () => Promise.resolve("docker: permission denied")), /sealed container did not run: docker: permission denied/, /rootless Docker/],
      ["the SDK not set up", (io) => (io.enginesFile = () => ({ ...machine().enginesFile(), engines: { open: { program: OPENCODE, providers: L.providers } } })), /not set up/, /--claude-sdk/],
      ["the SDK writable by others", (io) => (io.owned = () => ({ uid: 0, mode: 0o100777 })), /not root's alone/, /install it with sudo/],
      ["Claude Code signed out", (io) => (io.launcher = () => new AnsweringLauncher((program) => (program === OPENCODE ? { code: 0, output: "2.5.1\n" } : { code: 1, output: "" }))), /not signed in as juno-agent/, /sudo juno claude-login/],
      ["a refused key", (io) => (io.providers = () => Promise.resolve([{ name: "groq", ok: false, detail: "it refused your key (HTTP 401)" }])), /groq: it refused your key/, /type `\/keys` in JUNO/],
      ["the journal", (io) => (io.journal = () => Promise.resolve({ kind: "mismatch" as const, why: "a record does not verify" })), /journal does not verify/, /stop using JUNO and send the agent what .*juno journal report/],
      ["anchoring stalled", (io) => (io.journal = () => Promise.resolve({ kind: "overdue" as const, why: "journal record \"x\" has 4 entries waiting for their anchor since 2026-12-20T00:00:00.000Z, longer than the anchor schedule's window of 120 s allows" })), /journal verifies, but journal record "x" has 4 entries waiting/, /make sure this PC's disk is not full/],
      ["no linger", (io) => (io.keepUp = () => ({ linger: false, enabled: true, record: null })), /services do not run without a login/, /loginctl enable-linger juno-runner/],
      ["the logon task never ran", (io) => (io.keepUp = () => ({ linger: true, enabled: true, record: null })), /logon task that starts JUNO has never run/, /juno-keepup\.cmd/],
      ["the idle timeout", (io) => (io.keepUp = () => ({ linger: true, enabled: true, record: { logon_at: "2026-12-20T08:00:00.000Z", idle_timeout: "15000" } })), /instanceIdleTimeout to 15000, so WSL stops JUNO/, /juno-keepup\.cmd/],
      // Phase 2 Increment 2.4 item 8: the tool servers' account, and an install from before it.
      ["the tool servers' account missing", (io) => (io.account = (name) => (name === L.extension ? null : machine().account(name))), /juno-extension is missing/, /sudo juno install/],
      ["an engines file from before tool servers", (io) => (io.enginesFile = () => ({ ...machine().enginesFile(), servers: undefined })), /names no launcher for juno-extension/, /sudo juno install/],
      ["tool servers as the engines' account", (io) => (io.enginesFile = () => ({ ...machine().enginesFile(), servers: { socket: L.extensionLauncherSocket, account: 4242, programs: { node: L.node } } })), /names uid 4242 for tool servers/, /sudo juno install/],
      ["the tool servers' launcher stopped", (io) => (io.isSocket = (path) => path === L.launcherSocket), /tool servers' launcher is not running/, /systemctl restart juno-extension-launcher.service/],
      ["no approval key from Setup", (io) => (io.approval = () => Promise.resolve({ setting: "auto", now: "other" as const })), /has not made an approval key/, /double-click JUNO Setup again/],
      ["a settings file JUNO refuses", (io) => (io.approval = () => Promise.reject(new Error("approval.method: it must be one of auto, hello, device"))), /approval\.method: it must be one of/, /sudo juno install/],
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
    expect(text).toMatch(/6\. Claude Code's sign-in as the agent account: PROBLEM\. Claude Code is signed in as juno-agent, but claude could not do a real task: JUNO denied its call of Read\./);
    expect(text).toMatch(/7\. Your provider keys: OK\. groq: its address answered your key; m did a real task\./);
    // No model yet: nothing to try, and it says so. No service: no task, and no OK.
    io.task = () => Promise.resolve({ set_up: false });
    expect((await report(io)).text).toMatch(/Your provider keys: OK\. .*no model is set up yet/);
    io.service = () => Promise.reject(new Error("connect ENOENT"));
    expect((await report(io)).text).toMatch(/6\. .*PROBLEM\. .*nothing real was tried[\s\S]*fix check 2 first/);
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
      { check: NAMES[5], passed: true, says: expect.stringContaining("m did a real task"), fix: null },
      { check: NAMES[6], passed: null, says: expect.stringContaining("no provider keys"), fix: null },
    ]);
    said = "";
    io.task = () => Promise.reject(new Error("engine claude-sdk is not running in JUNO's service"));
    expect(await runDoctor(["--tasks"], { ...io, out: (text) => (said += text) })).toBe(1);
    expect(said).toContain("is not running in JUNO's service");
  });

  // proves item 2 (each check prints the exact problem): a program the launcher refuses is that check's problem, and does
  // not end the doctor (found by the upgrade check, 2026-12-23)
  it("reports a program the launcher refused, and goes on", async () => {
    const io = machine();
    const unhandled: unknown[] = [];
    const note = (error: unknown): void => void unhandled.push(error);
    process.on("unhandledRejection", note);
    try {
      io.launcher = () => ({
        account: 4242,
        boxed: false,
        launch: (spec) => {
          const started = new RecordingLauncher().launch(spec);
          const refused = Object.assign(Object.create(started) as typeof started, { started: Promise.reject(new Error("the agent launcher refused: not in its list")) });
          void refused.started.catch(() => (started as StandInProcess).emit("error", new Error("the agent launcher refused: not in its list")));
          return refused;
        },
      });
      const { code, text } = await report(io);
      expect(code).toBe(1);
      expect(text.match(/PROBLEM\. the agent launcher refused: not in its list/g)).toHaveLength(3);
      expect(text).toContain("8. The journal and its anchors: OK");
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  // proves item 2 (in order): a check that needs an earlier one says so instead of running it
  it("says a later check waits on an earlier one", async () => {
    const io = machine();
    io.enginesFile = () => ({ ...machine().enginesFile(), engines: {} });
    const results = await doctorChecks(io);
    expect(results[5]?.verdict).toMatchObject({ ok: false, problem: expect.stringContaining("check 5"), fix: "fix check 5 first" });
    expect(io.launched.launches.map((launch) => launch.args.join(" "))).not.toContain("auth status");
  });

  // proves R1: with engine open removed, OpenCode and the provider keys are not part of this copy, and say so as OK
  it("passes OpenCode and the providers when engine open is not part of this copy", async () => {
    const io = machine();
    io.openCodePin = () => null;
    io.providers = () => Promise.resolve(null);
    const results = await doctorChecks(io);
    expect(results[2]?.verdict).toMatchObject({ ok: true, says: expect.stringContaining("not part of this copy") });
    expect(results[6]?.verdict).toMatchObject({ ok: true, says: expect.stringContaining("not part of this copy") });
  });
});

describe("Increment 1.11 item 3: the doctor's journal check, with entries waiting for their anchor (D-570)", () => {
  // proves item 3: entries waiting for their anchor within the window are OK, with their count, and "normal"
  it("says OK, with the count and normal, for entries waiting within the anchor window", async () => {
    const io = machine();
    io.journal = () => Promise.resolve({ kind: "verified" as const, waiting: 3 });
    const { code, text } = await report(io);
    expect(code).toBe(0);
    expect(text).toContain("8. The journal and its anchors: OK. every record verifies and agrees with its anchors; 3 entries waiting for their anchor; normal.");
  });

  // proves P3A-R7 (D-699): anchors the public repository lacks are said, with since when, and are no problem
  it("says how many anchors wait to be copied to the public repository, and since when, and is still OK", async () => {
    const offline = machine();
    offline.journal = () => Promise.resolve({ kind: "verified" as const, waiting: 0, copies: { uncopied: 5, since: "2026-12-23T08:00:00.000Z" } });
    const said = await report(offline);
    expect(said.code).toBe(0);
    expect(said.text).toContain("8. The journal and its anchors: OK. every record verifies, and agrees with its anchors; 5 anchor(s) not yet copied to your public repository, the oldest from 2026-12-23T08:00:00.000Z");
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
