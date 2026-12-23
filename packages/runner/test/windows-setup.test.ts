import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { generateKeyPairSync } from "node:crypto";
import { accessSync, chmodSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { windowsArgv } from "./windows-command-line.js";
import { helloFakeKey } from "./windows-hello-fake.js";
import { anchorKeys, trustAnchorFromPem } from "../../enforcement/src/index.js";
import { currentApproval } from "../../service/src/index.js";

/**
 * Phase 1 Increment 1.12 item 5 (D-579): JUNO Setup, `scripts/windows/juno-setup.ps1` (what "JUNO Setup.cmd" runs),
 * under PowerShell (pwsh) with Windows' pieces stood in for:
 *   - wsl.exe: a stand-in that records every call (its arguments and the bytes it was given) and answers as Ubuntu would
 *     for the parts not under test here (the install itself is install.test.ts's; `juno up`, juno-keepup.ps1's);
 *   - the device key (D-585): an RSA key in the same form (JUNO_DEVICE_FAKE), its own answers and log;
 *   - Windows Hello: an RSA key in .NET's XML form (JUNO_HELLO_FAKE), whose public half Setup must send as JUNO's new anchor;
 *   - the windows: a file of answers (JUNO_UI_SCRIPT), every window's words logged (JUNO_UI_LOG);
 *   - the Start menu and desktop: a folder (JUNO_SHORTCUT_DIR) that receives each shortcut as JSON;
 *   - Task Scheduler and .wslconfig: juno-keepup.ps1's own stand-ins (JUNO_TASK_FILE, JUNO_WSLCONFIG).
 * CI provides pwsh and requires it (JUNO_PWSH_REQUIRED=1).
 *
 * Hang guard (D-471): the longest test starts pwsh twice (Setup, and juno-up.ps1 from it: measured cold 0.9 s each
 * here, about 4 s each at half a CPU on the slow-disk shape, D-469), git twice (under 50 ms each) and the wsl stand-in
 * about 20 times (node, about 60 ms each here): about 3.5 s here, × 3 on the slowest supported machine is about 11 s, ×
 * about 3 for a busy runner, rounded to 60 s. A test that runs Setup three or four times has that many times the guard.
 */
const GUARD_MS = 60_000;
const runFile = promisify(execFile);

const SCRIPT = fileURLToPath(new URL("../../../scripts/windows/juno-setup.ps1", import.meta.url));
const WINDOWS = fileURLToPath(new URL("../../../scripts/windows/", import.meta.url));
const GIT = "/usr/bin/git";

function findPwsh(): string | null {
  const named = process.env["JUNO_PWSH"];
  if (named !== undefined && named !== "") return named;
  for (const folder of (process.env["PATH"] ?? "").split(delimiter)) {
    try {
      accessSync(join(folder, "pwsh"), constants.X_OK);
      return join(folder, "pwsh");
    } catch {
      // not in this folder
    }
  }
  return null;
}
const PWSH = findPwsh();
const REQUIRED = process.env["JUNO_PWSH_REQUIRED"] === "1";

function pwshHere(): boolean {
  if (REQUIRED) expect(PWSH, "JUNO_PWSH_REQUIRED=1 but no pwsh: set JUNO_PWSH or put pwsh on the PATH").not.toBeNull();
  if (PWSH === null) console.log("windows-setup: no pwsh on this machine; CI runs these tests (JUNO_PWSH_REQUIRED=1)");
  return PWSH !== null;
}

type Run = { readonly code: number | null; readonly out: string; readonly err: string };
function run(program: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((resolve) => {
    execFile(program, [...args], { env }, (error, out, err) => resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, out: String(out), err: String(err) }));
  });
}

let dir: string;
let repo: string;
let env: NodeJS.ProcessEnv;
let helloSecret: string;
let devicePublic: ReturnType<typeof generateKeyPairSync>["publicKey"];
let helloPublic: ReturnType<typeof generateKeyPairSync>["publicKey"];

/** What Ubuntu answers, as the stand-in reads it for each call. */
type Machine = { ubuntu: number; claudeInstalled: boolean; npm: number; install: number; installSays: string; problems: unknown[]; tasks: unknown[]; approval: { code: number; out: string } };
function machine(set: Partial<Machine>): void {
  const all: Machine = { ubuntu: 0, claudeInstalled: true, npm: 0, install: 0, installSays: "juno install: done", problems: [], tasks: [{ check: "Claude Code's sign-in as the agent account", passed: true, says: "Claude did a real task", fix: null }, { check: "Your provider keys", passed: null, says: "no provider keys", fix: null }], approval: { code: 0, out: '{"setting":"auto","now":null}\n' }, ...set };
  writeFileSync(join(dir, "machine.json"), JSON.stringify(all));
}

/** Every wsl.exe call: its arguments and what it was given on standard input. */
function calls(): { argv: string[]; stdin: Buffer }[] {
  const file = join(dir, "wsl.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const call = JSON.parse(line) as { argv: string[]; stdin: string };
      return { argv: call.argv, stdin: Buffer.from(call.stdin, "base64") };
    });
}
/** The calls in brief: the account and the program (and its first word, for JUNO's own command). */
function brief(): string[] {
  return calls().map(({ argv }) => {
    if (argv[0] === "--shutdown") return "shutdown";
    const user = argv[3];
    const rest = argv.slice(argv.indexOf("--exec") + 1);
    const program = rest[0] === "/usr/local/bin/juno" ? `juno ${rest[1]}` : rest[0] === "/usr/bin/bash" ? `bash ${rest[1]?.split("/").pop()}` : rest[0] === "/usr/bin/env" ? `${rest[2]} ${rest[3]} ${rest.at(-1)}` : rest[0];
    return `${user}: ${program}`;
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-windows-setup-"));
  const hello = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const fake = helloFakeKey(hello.privateKey);
  helloSecret = fake.secret;
  helloPublic = hello.publicKey;
  writeFileSync(join(dir, "hello.xml"), fake.xml, { mode: 0o600 });
  const device = generateKeyPairSync("rsa", { modulusLength: 2048 });
  devicePublic = device.publicKey;
  writeFileSync(join(dir, "device.xml"), helloFakeKey(device.privateKey).xml, { mode: 0o600 });
  // The operator's Windows JUNO folder: Setup installs what it holds (its HEAD).
  repo = join(dir, "juno");
  mkdirSync(repo, { recursive: true });
  await runFile(GIT, ["-c", "init.defaultBranch=main", "init", "-q"], { cwd: repo });
  writeFileSync(join(repo, "README.md"), "JUNO\n");
  await runFile(GIT, ["-c", "user.name=t", "-c", "user.email=t@example.com", "add", "-A"], { cwd: repo });
  await runFile(GIT, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "juno"], { cwd: repo });
  // GitHub, standing in (D-583): a repository whose main is the folder's HEAD, so Setup finds nothing newer.
  await runFile(GIT, ["clone", "-q", "--bare", repo, join(dir, "github.git")]);
  const wsl = join(dir, "wsl");
  writeFileSync(
    wsl,
    `#!${process.execPath}
const fs = require("node:fs");
const chunks = [];
process.stdin.on("data", (d) => chunks.push(d));
process.stdin.on("end", () => {
  const argv = process.argv.slice(2);
  fs.appendFileSync(${JSON.stringify(join(dir, "wsl.log"))}, JSON.stringify({ argv, stdin: Buffer.concat(chunks).toString("base64") }) + "\\n");
  const m = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, "machine.json"))}, "utf8"));
  const has = (word) => argv.includes(word);
  const say = (out, code) => { process.stdout.write(out); process.exitCode = code; };
  if (has("/usr/bin/true")) return say("", m.ubuntu);
  if (has("/usr/bin/test")) return say("", m.claudeInstalled ? 0 : 1);
  if (has("approval")) return say(m.approval.out, m.approval.code);
  if (has("npm")) return say("added 1 package\\n", m.npm);
  if (argv.some((a) => a.endsWith("juno-install.sh"))) return say("1. ...\\n" + m.installSays + "\\n", m.install);
  if (has("--tasks")) return say(JSON.stringify(m.tasks) + "\\n", m.tasks.some((task) => task.passed === false) ? 1 : 0);
  if (has("doctor")) return say(JSON.stringify(m.problems) + "\\n", m.problems.length === 0 ? 0 : 1);
  return say("", 0);
});
`,
  );
  chmodSync(wsl, 0o755);
  machine({});
  env = {
    PATH: process.env["PATH"],
    HOME: join(dir, "profile"),
    TMPDIR: dir,
    JUNO_WSL: wsl,
    JUNO_GIT: GIT,
    JUNO_REPO: repo,
    JUNO_UPDATE_REPO: join(dir, "github.git"),
    JUNO_POWERSHELL: PWSH ?? "pwsh",
    JUNO_HELLO_FAKE: join(dir, "hello.xml"),
    JUNO_HELLO_FAKE_LOG: join(dir, "hello.log"),
    JUNO_DEVICE_FAKE: join(dir, "device.xml"),
    JUNO_DEVICE_FAKE_LOG: join(dir, "device.log"),
    JUNO_UI_LOG: join(dir, "ui.log"),
    JUNO_SHORTCUT_DIR: join(dir, "shortcuts"),
    JUNO_TASK_FILE: join(dir, "task.txt"),
    JUNO_WSLCONFIG: join(dir, ".wslconfig"),
    GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
    DOTNET_CLI_TELEMETRY_OPTOUT: "1",
    POWERSHELL_TELEMETRY_OPTOUT: "1",
  };
  writeFileSync(join(dir, "gitconfig"), "");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function setup(answers: Record<string, unknown>, extra: NodeJS.ProcessEnv = {}): Promise<Run> {
  writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));
  return run(PWSH ?? "pwsh", ["-NoProfile", "-NonInteractive", "-File", SCRIPT], { ...env, JUNO_UI_SCRIPT: join(dir, "answers.json"), ...extra });
}

const ui = (): string => (existsSync(join(dir, "ui.log")) ? readFileSync(join(dir, "ui.log"), "utf8") : "");
const gestures = (): string[] => (existsSync(join(dir, "hello.log")) ? readFileSync(join(dir, "hello.log"), "utf8").split("\n").filter(Boolean) : []);
const shortcut = (where: string): { target: string; arguments: string; icon: string; folder: string } | null => {
  const file = join(dir, "shortcuts", where, "JUNO.lnk");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { target: string; arguments: string; icon: string; folder: string }) : null;
};
const sentTo = (path: string): Buffer | undefined => calls().find(({ argv }) => argv.includes("/usr/bin/dd") && argv.includes(`of=${path}`))?.stdin;

describe("Increment 1.12 item 5: JUNO Setup, one double-click (D-579)", () => {
  // proves item 5 on a PC without Claude: Hello's public half becomes the anchor, JUNO installs from this folder, Claude
  // is installed after a yes and signed in through the browser, no AI model key is asked for (D-594: they live in JUNO),
  // keep-up and the start are done, the shortcut is made, and JUNO opens
  it(
    "installs everything, asks only what it must, and ends by opening JUNO",
    async () => {
      if (!pwshHere()) return;
      machine({ claudeInstalled: false, problems: [{ check: "Claude Code's sign-in as the agent account", problem: "not signed in", fix: "sign in" }] });
      const done = await setup({ setup: true, claude: true });
      expect(done.err).toBe("");
      expect(done.code).toBe(0);

      // Windows Hello: one gesture, to make the key; its public half, and nothing else of it, is the new anchor.
      expect(gestures()).toEqual(["create:ok"]);
      const line = sentTo("/opt/juno-setup/hello.pub")?.toString("utf8") ?? "";
      expect(line).toMatch(/^ssh-rsa [A-Za-z0-9+/=]+ JUNO Windows Hello\n$/);
      const anchor = trustAnchorFromPem(line);
      expect(anchorKeys(anchor)[0]?.export({ type: "spki", format: "der" })).toEqual(helloPublic.export({ type: "spki", format: "der" }));
      const body = helloSecret;
      for (const { argv, stdin } of calls()) expect(`${argv.join(" ")} ${stdin.toString("latin1")}`).not.toContain(body.slice(40, 100));

      // JUNO from this folder: its HEAD, as one bundle, cloned as root and installed with the Hello key and Claude.
      const bundle = sentTo("/opt/juno-setup/juno.bundle");
      expect(bundle?.subarray(0, 20).toString("latin1")).toMatch(/^# v[23] git bundle/);
      writeFileSync(join(dir, "sent.bundle"), bundle ?? Buffer.alloc(0));
      const head = (await runFile(GIT, ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" })).stdout.trim();
      expect((await runFile(GIT, ["bundle", "list-heads", join(dir, "sent.bundle")], { encoding: "utf8" })).stdout).toContain(head);
      const install = calls().find(({ argv }) => argv.some((a) => a.endsWith("juno-install.sh")))?.argv ?? [];
      expect(install.slice(0, 6)).toEqual(["-d", "Ubuntu-24.04", "-u", "root", "--exec", "/usr/bin/bash"]);
      expect(install.slice(6)).toEqual([
        "/opt/juno.next/scripts/install/juno-install.sh",
        "--add-anchor",
        "/opt/juno-setup/hello.pub",
        "--claude-sdk",
        "/opt/claude-agent-sdk/lib/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs",
        "--claude",
        "/opt/claude-code/bin/claude",
      ]);

      // In order: Ubuntu, the anchor, Claude installed, JUNO installed, WSL restarted, JUNO started, the
      // sign-in. The steps the operator would otherwise type, done for him.
      expect(brief()).toEqual([
        "root: /usr/bin/true",
        "juno-runner: juno approval",
        "root: /usr/bin/install",
        "root: /usr/bin/dd",
        "root: /usr/bin/test",
        "root: npm install @anthropic-ai/claude-agent-sdk@0.3.346",
        "root: /usr/bin/chmod",
        "root: npm install @anthropic-ai/claude-code@2.1.356",
        "root: /usr/bin/chmod",
        "root: /usr/bin/dd",
        "root: /usr/bin/chmod",
        "root: /usr/bin/rm",
        "root: /usr/bin/git",
        "root: bash juno-install.sh",
        "shutdown",
        "juno-runner: juno up",
        "juno-runner: juno doctor",
        "root: juno claude-login",
        "juno-runner: juno doctor",
      ]);
      // Phase 2 Increment 2.9 item 3 (D-667): last, the real task of each engine, and what it showed.
      expect(calls().at(-1)?.argv.slice(-2)).toEqual(["doctor", "--tasks"]);
      expect(ui()).toMatch(/JUNO is set up\.[\s\S]*Tried and working: Claude did a real task\./);
      expect(ui()).not.toMatch(/^problem:|no provider keys/m);
      expect(ui()).toMatch(/^confirm: JUNO Setup \| Use Claude in JUNO\?/m);
      expect(ui()).toContain("window: -d Ubuntu-24.04 -u root --cd /srv/juno-work --exec /usr/local/bin/juno claude-login");
      expect(ui()).toContain("your browser");

      // D-594: Setup never asks for an AI model key, nor sends him back to itself for one; /keys in JUNO does it.
      expect(ui()).not.toMatch(/^ask:|free AI model key|paste the key/im);
      expect(ui()).toContain("To add an AI model key, type /keys in JUNO");

      // Keep-up (juno-keepup.ps1): the setting and the logon task; then juno-up.ps1 recorded the start.
      expect(readFileSync(join(dir, ".wslconfig"), "utf8")).toContain("instanceIdleTimeout=-1");
      expect(readFileSync(join(dir, "task.txt"), "utf8")).toContain("juno-up.ps1");
      expect(calls().find(({ argv }) => argv.includes("up"))?.argv.slice(-4)).toEqual(["up", "--logon", "--idle-timeout", "-1"]);

      // The shortcut, twice, with its icon: it opens the app (juno-app.ps1) with no terminal; then JUNO opens.
      for (const where of ["Start menu", "Desktop"]) {
        const made = shortcut(where);
        expect(windowsArgv(made?.arguments ?? "")).toEqual(["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", join(WINDOWS, "juno-app.ps1")]);
        expect(made?.icon).toBe(join(WINDOWS, "juno.ico"));
        expect(existsSync(made?.icon ?? "")).toBe(true);
      }
      expect(readFileSync(join(WINDOWS, "juno.ico")).subarray(0, 4)).toEqual(Buffer.from([0, 0, 1, 0]));
      expect(ui()).toMatch(/^open: .*juno-app\.ps1$/m);
    },
    GUARD_MS,
  );

  // proves item 5 on an upgrade: Claude as it is (no question, no install, its engines kept by the install), no
  // sign-in when JUNO says Claude is signed in
  it(
    "upgrades without asking about what is already set up",
    async () => {
      if (!pwshHere()) return;
      machine({ claudeInstalled: true, problems: [] });
      const done = await setup({ setup: true });
      expect(done.code).toBe(0);
      expect(ui()).not.toContain("Use Claude in JUNO?");
      expect(brief().filter((step) => step.includes("provider"))).toEqual([]);
      expect(brief()).not.toContain("root: juno claude-login");
      expect(brief().filter((step) => step.includes("npm"))).toEqual([]);
      expect(calls().find(({ argv }) => argv.some((a) => a.endsWith("juno-install.sh")))?.argv).toContain("--claude-sdk");
      expect(shortcut("Desktop")).not.toBeNull();
    },
    GUARD_MS,
  );

  // proves Phase 2 Increment 2.9 item 3 (D-667): an engine that did no real task is a problem Setup shows with its reason
  // and what to do, though its sign-in is fine; Setup still ends, and says at its end what does not work yet
  it(
    "says in plain words which engine did not do a real task",
    async () => {
      if (!pwshHere()) return;
      machine({ tasks: [{ check: "Claude Code's sign-in as the agent account", passed: false, says: "Claude Code is signed in as juno-agent, but claude could not do a real task: JUNO denied its call of Read", fix: "do what the reason says" }, { check: "Your provider keys", passed: true, says: "a model did a real task", fix: null }] });
      expect((await setup({ setup: true })).code).toBe(0);
      expect(ui()).toMatch(/^problem: JUNO Setup \| JUNO is installed, but one of your AIs did not do a real task yet\.[\s\S]*JUNO denied its call of Read\.[\s\S]*What to do: do what the reason says\./m);
      expect(ui()).toMatch(/Tried and working: a model did a real task\.\nNot working yet: 1 of the 2 AIs JUNO tried, as shown before\./);
      expect(shortcut("Desktop")).not.toBeNull();

      rmSync(join(dir, "ui.log"));
      machine({ tasks: [] });
      expect((await setup({ setup: true })).code).toBe(0);
      expect(ui()).toContain("No AI is set up yet, so there was none to try.");
    },
    GUARD_MS,
  );

  // proves the refusals: no approval key made (D-584: Windows Hello and Windows' own window both cancelled), nothing
  // installed; an install that stops says why, in its own last words,
  // and no shortcut is made; Ubuntu not answering stops before anything
  it(
    "stops with what to do, and installs nothing, when a step cannot be done",
    async () => {
      if (!pwshHere()) return;
      expect((await setup({ setup: true }, { JUNO_HELLO_FAKE_ANSWER: "cancel", JUNO_DEVICE_FAKE_ANSWER: "cancel" })).code).toBe(1);
      expect(ui()).toContain("info: JUNO Setup | Windows Hello was not used: Windows Hello did not make JUNO's key (UserCanceled).");
      expect(ui()).toContain("problem: JUNO Setup | JUNO has no approval key yet, so nothing was installed.");
      expect(brief()).toEqual(["root: /usr/bin/true", "juno-runner: juno approval"]);

      rmSync(join(dir, "wsl.log"));
      rmSync(join(dir, "ui.log"));
      machine({ install: 1, installSays: "stopped: first install node 22 in /opt/node22" });
      expect((await setup({ setup: true })).code).toBe(1);
      expect(ui()).toContain("JUNO did not install. It said:\n1. ...\nstopped: first install node 22 in /opt/node22");
      expect(ui()).toContain("Nothing of yours was deleted.");
      expect(brief().at(-1)).toBe("root: bash juno-install.sh");
      expect(shortcut("Desktop")).toBeNull();

      rmSync(join(dir, "wsl.log"));
      machine({ ubuntu: 1 });
      expect((await setup({ setup: true })).code).toBe(1);
      expect(ui()).toContain("does not answer in WSL");
      expect(brief()).toEqual(["root: /usr/bin/true"]);

      // He says no at the start: nothing at all.
      rmSync(join(dir, "wsl.log"));
      expect((await setup({ setup: false })).code).toBe(0);
      expect(calls()).toEqual([]);
    },
    GUARD_MS,
  );
});

describe("The ruling of 2026-12-22: Setup never needs Windows Hello (D-584, D-585)", () => {
  const device = (): string[] => (existsSync(join(dir, "device.log")) ? readFileSync(join(dir, "device.log"), "utf8").split("\n").filter(Boolean) : []);
  const anchorGiven = (): string | undefined => {
    const argv = calls().findLast(({ argv: words }) => words.some((a) => a.endsWith("juno-install.sh")))?.argv ?? [];
    return argv[argv.indexOf("--add-anchor") + 1];
  };

  // proves items 1 and 2 (D-584, D-585): on a PC with no Windows Hello, Setup makes the device key, sends its public
  // half (named, so JUNO records the method), says which method and how to switch, and ends by opening JUNO; a second
  // run asks nothing about the key, and a run after a PIN is set up switches to Windows Hello
  it(
    "completes without Windows Hello, opens JUNO, and switches when a PIN is there",
    async () => {
      if (!pwshHere()) return;
      const done = await setup({ setup: true }, { JUNO_HELLO_FAKE_ANSWER: "missing" });
      expect(done.err).toBe("");
      expect(done.code).toBe(0);
      expect(gestures()).toEqual([]);
      expect(device()).toEqual(["create:ok"]);
      const line = sentTo("/opt/juno-setup/device.pub")?.toString("utf8") ?? "";
      expect(line).toMatch(/^ssh-rsa [A-Za-z0-9+/=]+ JUNO device key\n$/);
      expect(currentApproval(line)).toBe("device");
      expect(anchorKeys(trustAnchorFromPem(line))[0]?.export({ type: "spki", format: "der" })).toEqual(devicePublic.export({ type: "spki", format: "der" }));
      expect(anchorGiven()).toBe("/opt/juno-setup/device.pub");
      expect(ui()).toContain("Windows Hello is not set up on this PC, and JUNO does not need it.");
      expect(ui()).toContain('Clear the box "Require a password with this key", then choose OK.');
      expect(ui()).toContain("You approve JUNO's work in JUNO's own approval window");
      expect(ui()).toContain("To switch to Windows Hello, set up a PIN");
      expect(ui()).toMatch(/^open: .*juno-app\.ps1$/m);
      expect(ui()).not.toMatch(/^problem:/m);

      rmSync(join(dir, "ui.log"));
      expect((await setup({ setup: true }, { JUNO_HELLO_FAKE_ANSWER: "missing" })).code).toBe(0);
      expect(device()).toEqual(["create:ok"]);
      expect(ui()).not.toContain("Require a password with this key");

      expect((await setup({ setup: true })).code).toBe(0);
      expect(gestures()).toEqual(["create:ok"]);
      expect(anchorGiven()).toBe("/opt/juno-setup/hello.pub");
      expect(currentApproval(sentTo("/opt/juno-setup/hello.pub")?.toString("utf8") ?? "")).toBe("hello");
      expect(ui()).toContain("You approve JUNO's work with Windows Hello");
    },
    3 * GUARD_MS,
  );

  // proves item 1's setting: `device` uses the device method on a PC that has Windows Hello; `hello` without Windows
  // Hello still completes; settings JUNO refuses stop Setup in JUNO's words; an older JUNO (no such command) means auto
  it(
    "follows approval.method",
    async () => {
      if (!pwshHere()) return;
      machine({ approval: { code: 0, out: '{"setting":"device","now":"hello"}\n' } });
      expect((await setup({ setup: true })).code).toBe(0);
      expect(gestures()).toEqual([]);
      expect(anchorGiven()).toBe("/opt/juno-setup/device.pub");

      machine({ approval: { code: 0, out: '{"setting":"hello","now":"device"}\n' } });
      expect((await setup({ setup: true }, { JUNO_HELLO_FAKE_ANSWER: "missing" })).code).toBe(0);
      expect(anchorGiven()).toBe("/opt/juno-setup/device.pub");

      machine({ approval: { code: 2, out: "usage: juno ...\n" } });
      expect((await setup({ setup: true })).code).toBe(0);
      expect(anchorGiven()).toBe("/opt/juno-setup/hello.pub");

      rmSync(join(dir, "wsl.log"));
      machine({ approval: { code: 3, out: "approval.method must be one of auto, hello, device\n" } });
      expect((await setup({ setup: true })).code).toBe(1);
      expect(ui()).toContain("Your JUNO settings cannot be used: approval.method must be one of auto, hello, device");
      expect(brief()).toEqual(["root: /usr/bin/true", "juno-runner: juno approval"]);
    },
    4 * GUARD_MS,
  );
});

describe("The field fix of 2026-12-21: JUNO Setup brings its folder to the latest merged main first (D-583)", () => {
  const gitIn = (cwd: string, ...args: string[]): Promise<string> =>
    runFile(GIT, ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).then(({ stdout }) => stdout.trim());

  /** "GitHub" one commit ahead of the folder; the folder holds JUNO's Windows scripts, as the operator's clone does. */
  async function aheadOfTheFolder(): Promise<{ latest: string; old: string }> {
    const upstream = join(dir, "github work");
    await runFile(GIT, ["clone", "-q", join(dir, "github.git"), upstream]);
    mkdirSync(join(upstream, "scripts"), { recursive: true });
    cpSync(WINDOWS, join(upstream, "scripts", "windows"), { recursive: true });
    await gitIn(upstream, "add", "-A");
    await gitIn(upstream, "commit", "-q", "-m", "JUNO as the operator cloned it");
    await gitIn(upstream, "push", "-q", "origin", "HEAD:main");
    await gitIn(repo, "pull", "-q", "--ff-only", join(dir, "github.git"), "main");
    const old = await gitIn(repo, "rev-parse", "HEAD");
    // Merged after he cloned: the latest Setup names its shortcut differently, so its run can be told apart.
    const plan = join(upstream, "scripts", "windows", "juno-setup.json");
    writeFileSync(plan, readFileSync(plan, "utf8").replace('"shortcut_name": "JUNO"', '"shortcut_name": "JUNO latest"'));
    await gitIn(upstream, "commit", "-q", "-am", "merged after the operator cloned");
    await gitIn(upstream, "push", "-q", "origin", "HEAD:main");
    return { latest: await gitIn(upstream, "rev-parse", "HEAD"), old };
  }

  // proves item 4: the folder moves, detached, to exactly the commit GitHub names for main; the new JUNO Setup runs
  // from it (once: it does not ask to start again); and that commit is what is installed
  it(
    "updates the folder to the commit GitHub names, runs the new Setup, and installs that commit",
    async () => {
      if (!pwshHere()) return;
      const { latest } = await aheadOfTheFolder();
      const done = await setup({ setup: true });
      expect(done.err).toBe("");
      expect(done.code).toBe(0);
      expect(await gitIn(repo, "rev-parse", "HEAD")).toBe(latest);
      await expect(runFile(GIT, ["symbolic-ref", "-q", "HEAD"], { cwd: repo })).rejects.toThrow();
      expect(await gitIn(repo, "rev-parse", "main")).not.toBe(latest);
      expect(ui().match(/^confirm: JUNO Setup \| JUNO Setup installs JUNO/gm)).toHaveLength(1);
      expect(shortcut("Desktop")).toBeNull();
      expect(existsSync(join(dir, "shortcuts", "Desktop", "JUNO latest.lnk"))).toBe(true);
      writeFileSync(join(dir, "sent.bundle"), sentTo("/opt/juno-setup/juno.bundle") ?? Buffer.alloc(0));
      expect((await runFile(GIT, ["bundle", "list-heads", join(dir, "sent.bundle")], { encoding: "utf8" })).stdout).toContain(latest);
    },
    GUARD_MS,
  );

  // proves item 4's check: when what git downloads is not the commit GitHub named, nothing changes and nothing installs
  it(
    "refuses a download that is not the commit GitHub named, and changes nothing",
    async () => {
      if (!pwshHere()) return;
      const { old } = await aheadOfTheFolder();
      // git, standing in: GitHub's answer to ls-remote names another commit; every other call is the real git.
      const named = "0123456789abcdef0123456789abcdef01234567";
      const standIn = join(dir, "git-standin");
      writeFileSync(
        standIn,
        `#!${process.execPath}
const { execFileSync } = require("node:child_process");
const argv = process.argv.slice(2);
if (argv.includes("ls-remote")) { process.stdout.write(${JSON.stringify(named)} + "\\trefs/heads/main\\n"); process.exit(0); }
try { process.stdout.write(execFileSync(${JSON.stringify(GIT)}, argv, { stdio: ["inherit", "pipe", "inherit"] })); } catch (error) { process.exit(error.status ?? 1); }
`,
      );
      chmodSync(standIn, 0o755);
      const done = await setup({ setup: true }, { JUNO_GIT: standIn });
      expect(done.code).toBe(1);
      expect(ui()).toContain(`is not the one GitHub named (GitHub named ${named}`);
      expect(await gitIn(repo, "rev-parse", "HEAD")).toBe(old);
      expect(calls()).toEqual([]);
    },
    GUARD_MS,
  );

  // proves item 4 never strands him: offline, or with changed files in the folder, Setup says so in plain words and
  // installs the JUNO already there
  it(
    "offline, or with changed files, says so and installs the JUNO already in the folder",
    async () => {
      if (!pwshHere()) return;
      const { old } = await aheadOfTheFolder();
      writeFileSync(join(repo, "README.md"), "changed by hand\n");
      expect((await setup({ setup: true })).code).toBe(0);
      expect(ui()).toContain("were changed, so JUNO Setup does not replace them with the latest JUNO");
      expect(await gitIn(repo, "rev-parse", "HEAD")).toBe(old);
      expect(shortcut("Desktop")).not.toBeNull();

      await gitIn(repo, "checkout", "-q", "--", "README.md");
      rmSync(join(dir, "ui.log"));
      expect((await setup({ setup: true }, { JUNO_UPDATE_REPO: join(dir, "no such repository.git") })).code).toBe(0);
      expect(ui()).toContain("JUNO Setup could not reach GitHub to get the latest JUNO");
      expect(ui()).toContain("JUNO Setup goes on with the JUNO already in this folder.");
      expect(await gitIn(repo, "rev-parse", "HEAD")).toBe(old);
      expect(brief()).toContain("root: bash juno-install.sh");
    },
    GUARD_MS,
  );

  // proves item 4's data: GitHub's address and branch are JUNO Setup's data, not code (liquidity, north-star §4)
  it("takes GitHub's address and branch from juno-setup.json", () => {
    const plan = JSON.parse(readFileSync(join(WINDOWS, "juno-setup.json"), "utf8")) as { update: { repository: string; branch: string } };
    expect(plan.update).toMatchObject({ repository: "https://github.com/khashayarjavi/juno.git", branch: "main" });
    expect(readFileSync(join(WINDOWS, "juno-setup.ps1"), "utf8")).not.toContain("github.com/khashayarjavi");
  });
});

