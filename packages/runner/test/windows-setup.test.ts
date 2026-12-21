import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { generateKeyPairSync } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { anchorKeys, trustAnchorFromPem } from "../../enforcement/src/index.js";

/**
 * Phase 1 Increment 1.12 item 5 (D-579): JUNO Setup, `scripts/windows/juno-setup.ps1` (what "JUNO Setup.cmd" runs),
 * under PowerShell (pwsh) with Windows' pieces stood in for:
 *   - wsl.exe: a stand-in that records every call (its arguments and the bytes it was given) and answers as Ubuntu would
 *     for the parts not under test here (the install itself is install.test.ts's; `juno up`, juno-keepup.ps1's);
 *   - Windows Hello: an RSA key in a PEM file (JUNO_HELLO_FAKE), whose public half Setup must send as JUNO's new anchor;
 *   - the windows: a file of answers (JUNO_UI_SCRIPT), every window's words logged (JUNO_UI_LOG);
 *   - the Start menu and desktop: a folder (JUNO_SHORTCUT_DIR) that receives each shortcut as JSON;
 *   - Task Scheduler and .wslconfig: juno-keepup.ps1's own stand-ins (JUNO_TASK_FILE, JUNO_WSLCONFIG).
 * CI provides pwsh and requires it (JUNO_PWSH_REQUIRED=1).
 *
 * Hang guard (D-471): the longest test starts pwsh twice (Setup, and juno-up.ps1 from it: measured cold 0.9 s each
 * here, about 4 s each at half a CPU on the slow-disk shape, D-469), git twice (under 50 ms each) and the wsl stand-in
 * about 20 times (node, about 60 ms each here): about 3.5 s here, × 3 on the slowest supported machine is about 11 s, ×
 * about 3 for a busy runner, rounded to 60 s.
 */
const GUARD_MS = 60_000;
const runFile = promisify(execFile);

const SCRIPT = new URL("../../../scripts/windows/juno-setup.ps1", import.meta.url).pathname;
const WINDOWS = new URL("../../../scripts/windows/", import.meta.url).pathname;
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
let helloPem: string;
let helloPublic: ReturnType<typeof generateKeyPairSync>["publicKey"];

/** What Ubuntu answers, as the stand-in reads it for each call. */
type Machine = { ubuntu: number; claudeInstalled: boolean; npm: number; install: number; installSays: string; problems: unknown[]; provider: number };
function machine(set: Partial<Machine>): void {
  const all: Machine = { ubuntu: 0, claudeInstalled: true, npm: 0, install: 0, installSays: "juno install: done", problems: [], provider: 0, ...set };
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
  helloPem = hello.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  helloPublic = hello.publicKey;
  writeFileSync(join(dir, "hello.pem"), helloPem, { mode: 0o600 });
  // The operator's Windows JUNO folder: Setup installs what it holds (its HEAD).
  repo = join(dir, "juno");
  mkdirSync(repo, { recursive: true });
  await runFile(GIT, ["init", "-q"], { cwd: repo });
  writeFileSync(join(repo, "README.md"), "JUNO\n");
  await runFile(GIT, ["-c", "user.name=t", "-c", "user.email=t@example.com", "add", "-A"], { cwd: repo });
  await runFile(GIT, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "juno"], { cwd: repo });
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
  if (has("npm")) return say("added 1 package\\n", m.npm);
  if (argv.some((a) => a.endsWith("juno-install.sh"))) return say("1. ...\\n" + m.installSays + "\\n", m.install);
  if (has("doctor")) return say(JSON.stringify(m.problems) + "\\n", m.problems.length === 0 ? 0 : 1);
  if (has("provider")) return say("juno provider: added\\n", m.provider);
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
    JUNO_POWERSHELL: PWSH ?? "pwsh",
    JUNO_HELLO_FAKE: join(dir, "hello.pem"),
    JUNO_HELLO_FAKE_LOG: join(dir, "hello.log"),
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
  // is installed after a yes and signed in through the browser, the free key goes in through standard input only,
  // keep-up and the start are done, the shortcut is made, and JUNO opens
  it(
    "installs everything, asks only what it must, and ends by opening JUNO",
    async () => {
      if (!pwshHere()) return;
      machine({ claudeInstalled: false, problems: [{ check: "Claude Code's sign-in as the agent account", problem: "not signed in", fix: "sign in" }] });
      const key = "not-a-real-free-key-0123456789";
      const done = await setup({ setup: true, claude: true, freekey: true, provider: "groq", model: "llama-3.3-70b-versatile", key });
      expect(done.err).toBe("");
      expect(done.code).toBe(0);

      // Windows Hello: one gesture, to make the key; its public half, and nothing else of it, is the new anchor.
      expect(gestures()).toEqual(["create:ok"]);
      const line = sentTo("/opt/juno-setup/hello.pub")?.toString("utf8") ?? "";
      expect(line).toMatch(/^ssh-rsa [A-Za-z0-9+/=]+ JUNO Windows Hello\n$/);
      const anchor = trustAnchorFromPem(line);
      expect(anchorKeys(anchor)[0]?.export({ type: "spki", format: "der" })).toEqual(helloPublic.export({ type: "spki", format: "der" }));
      const body = helloPem.split("\n").filter((l) => !l.startsWith("-----")).join("");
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

      // In order: Ubuntu, the anchor, Claude installed, JUNO installed, the key, WSL restarted, JUNO started, the
      // sign-in. The steps the operator would otherwise type, done for him.
      expect(brief()).toEqual([
        "root: /usr/bin/true",
        "root: /usr/bin/install",
        "root: /usr/bin/dd",
        "root: /usr/bin/test",
        "root: npm install @anthropic-ai/claude-agent-sdk@0.3.346",
        "root: /usr/bin/chmod",
        "root: npm install @anthropic-ai/claude-code",
        "root: /usr/bin/chmod",
        "root: /usr/bin/dd",
        "root: /usr/bin/chmod",
        "root: /usr/bin/rm",
        "root: /usr/bin/git",
        "root: bash juno-install.sh",
        "juno-runner: juno provider",
        "shutdown",
        "juno-runner: juno up",
        "juno-runner: juno doctor",
        "root: juno claude-login",
      ]);
      expect(ui()).toMatch(/^confirm: JUNO Setup \| Use Claude in JUNO\?/m);
      expect(ui()).toContain("window: -d Ubuntu-24.04 -u root --cd /srv/juno-work --exec /usr/local/bin/juno claude-login");
      expect(ui()).toContain("your browser");

      // The free key: only on the provider command's standard input; never an argument, never in a window's words.
      const provider = calls().find(({ argv }) => argv.includes("provider"));
      expect(provider?.argv.slice(-7)).toEqual(["provider", "add", "groq", "--model", "llama-3.3-70b-versatile", "--ceiling", "internal"]);
      expect(provider?.stdin.toString("utf8")).toBe(`${key}\n`);
      for (const { argv } of calls()) expect(argv.join(" ")).not.toContain(key);
      expect(ui()).not.toContain(key);

      // Keep-up (juno-keepup.ps1): the setting and the logon task; then juno-up.ps1 recorded the start.
      expect(readFileSync(join(dir, ".wslconfig"), "utf8")).toContain("instanceIdleTimeout=-1");
      expect(readFileSync(join(dir, "task.txt"), "utf8")).toContain("juno-up.ps1");
      expect(calls().find(({ argv }) => argv.includes("up"))?.argv.slice(-4)).toEqual(["up", "--logon", "--idle-timeout", "-1"]);

      // The shortcut, twice, with its icon: it opens the app (juno-app.ps1) with no terminal; then JUNO opens.
      for (const where of ["Start menu", "Desktop"]) {
        const made = shortcut(where);
        expect(made?.arguments).toBe(`-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${join(WINDOWS, "juno-app.ps1")}"`);
        expect(made?.icon).toBe(join(WINDOWS, "juno.ico"));
        expect(existsSync(made?.icon ?? "")).toBe(true);
      }
      expect(readFileSync(join(WINDOWS, "juno.ico")).subarray(0, 4)).toEqual(Buffer.from([0, 0, 1, 0]));
      expect(ui()).toMatch(/^open: .*juno-app\.ps1"$/m);
    },
    GUARD_MS,
  );

  // proves item 5 on an upgrade: Claude as it is (no question, no install, its engines kept by the install), no key asked
  // for when he skips it, no sign-in when JUNO says Claude is signed in
  it(
    "upgrades without asking about what is already set up",
    async () => {
      if (!pwshHere()) return;
      machine({ claudeInstalled: true, problems: [] });
      const done = await setup({ setup: true, freekey: false });
      expect(done.code).toBe(0);
      expect(ui()).not.toContain("Use Claude in JUNO?");
      expect(brief()).not.toContain("juno-runner: juno provider");
      expect(brief()).not.toContain("root: juno claude-login");
      expect(brief().filter((step) => step.includes("npm"))).toEqual([]);
      expect(calls().find(({ argv }) => argv.some((a) => a.endsWith("juno-install.sh")))?.argv).toContain("--claude-sdk");
      expect(shortcut("Desktop")).not.toBeNull();
    },
    GUARD_MS,
  );

  // proves the refusals: no Windows Hello, nothing installed; an install that stops says why, in its own last words,
  // and no shortcut is made; Ubuntu not answering stops before anything
  it(
    "stops with what to do, and installs nothing, when a step cannot be done",
    async () => {
      if (!pwshHere()) return;
      expect((await setup({ setup: true }, { JUNO_HELLO_FAKE_ANSWER: "cancel" })).code).toBe(1);
      expect(ui()).toContain("problem: JUNO Setup | Windows Hello did not make JUNO's approval key.");
      expect(ui()).toContain("Sign-in options > PIN (Windows Hello)");
      expect(brief()).toEqual(["root: /usr/bin/true"]);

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
