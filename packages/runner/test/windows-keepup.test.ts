import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { windowsArgv } from "./windows-command-line.js";
import { INSTALL_LAYOUT } from "../src/layout.js";
import { type KeepUpRecord, runUp } from "../src/up.js";

/**
 * Phase 1 Increment 1.11 item 2 (D-569): the Windows side of "JUNO stays up from Windows logon to logoff", run under
 * PowerShell (pwsh) with wsl.exe and Task Scheduler stood in for:
 *   - juno-keepup.ps1 sets `instanceIdleTimeout=-1` in .wslconfig's [general] section (Microsoft's documented setting,
 *     https://learn.microsoft.com/en-us/windows/wsl/wsl-config) keeping every other line, and registers the logon task
 *     that runs juno-up.ps1;
 *   - juno-up.ps1 hands `juno up --logon --idle-timeout <what .wslconfig says>` to WSL as juno-runner, in the very form
 *     `juno up` accepts (one layout, D-413);
 *   - juno.cmd runs `juno up` (which shows "starting JUNO… (N s)") before it opens the terminal, and stops with the
 *     reason instead of opening a terminal on a service that is down.
 * CI provides pwsh and requires it (JUNO_PWSH_REQUIRED=1 in the verify job); elsewhere JUNO_PWSH or `pwsh` on the PATH.
 *
 * Hang guard (D-471): a test starts pwsh once or twice (cold start about 4 s each at half a CPU on the slow-disk shape,
 * as measured for windows-project.test.ts) and a node stand-in for wsl.exe (under 0.2 s): about 8.5 s of work on the
 * slowest supported machine, × about 3.5 for a busy runner, rounded to 30 s.
 */
const GUARD_MS = 30_000;

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const KEEPUP = join(ROOT, "scripts", "windows", "juno-keepup.ps1");
const UP = join(ROOT, "scripts", "windows", "juno-up.ps1");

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

type Run = { readonly code: number | null; readonly out: string; readonly err: string };
function run(program: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((resolve) => {
    execFile(program, [...args], { env }, (error, out, err) => resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, out: String(out), err: String(err) }));
  });
}

function pwshHere(): boolean {
  if (REQUIRED) expect(PWSH, "JUNO_PWSH_REQUIRED=1 but no pwsh: set JUNO_PWSH or put pwsh on the PATH").not.toBeNull();
  if (PWSH === null) console.log("windows-keepup: no pwsh on this machine; CI runs these tests (JUNO_PWSH_REQUIRED=1)");
  return PWSH !== null;
}

let dir: string;
let env: NodeJS.ProcessEnv;
let wslArgs: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-windows-keepup-"));
  wslArgs = join(dir, "wsl-args.json");
  const wsl = join(dir, "wsl");
  writeFileSync(wsl, `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(wslArgs)}, JSON.stringify(process.argv.slice(2)));\n`);
  chmodSync(wsl, 0o755);
  env = { PATH: process.env["PATH"], HOME: join(dir), USERPROFILE: dir, TMPDIR: dir, JUNO_WSL: wsl, JUNO_WSLCONFIG: join(dir, ".wslconfig"), JUNO_TASK_FILE: join(dir, "task.txt"), JUNO_ANSWER: "n", DOTNET_CLI_TELEMETRY_OPTOUT: "1", POWERSHELL_TELEMETRY_OPTOUT: "1" };
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function pwsh(script: string, args: readonly string[] = []): Promise<Run> {
  return run(PWSH ?? "pwsh", ["-NoProfile", "-NonInteractive", "-File", script, ...args], env);
}

describe("Increment 1.11 item 2: JUNO stays up from Windows logon to logoff (D-569)", () => {
  // proves item 2: the one-time setup sets Microsoft's documented instanceIdleTimeout=-1 in [general], replacing the
  // old value and keeping every other line of the operator's .wslconfig (no networking mode is touched), and registers
  // the logon task that runs juno-up.ps1 hidden
  it(
    "sets instanceIdleTimeout=-1 in [general], keeps every other line, and registers the logon task",
    async () => {
      if (!pwshHere()) return;
      writeFileSync(join(dir, ".wslconfig"), "# mine\n[wsl2]\nmemory=8GB\n\n[general]\ninstanceIdleTimeout = 15000\n");
      const result = await pwsh(KEEPUP);
      expect(result.err).toBe("");
      expect(result.code).toBe(0);
      expect(readFileSync(join(dir, ".wslconfig"), "utf8").split(/\r?\n/)).toEqual(["# mine", "[wsl2]", "memory=8GB", "", "[general]", "instanceIdleTimeout=-1", ""]);
      const [name, program, line] = readFileSync(join(dir, "task.txt"), "utf8").split(/\r?\n/);
      expect([name, program]).toEqual(["JUNO keep up", "powershell.exe"]);
      expect(windowsArgv(line ?? "")).toEqual(["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", UP]);
      expect(result.out).toContain("applies the next time you log on to Windows");
      expect(existsSync(wslArgs)).toBe(false);
    },
    GUARD_MS,
  );

  // proves item 2: with no .wslconfig, or one without [general], the setting is added in its own [general] section
  it(
    "adds a [general] section when there is none, and creates .wslconfig when it is missing",
    async () => {
      if (!pwshHere()) return;
      expect((await pwsh(KEEPUP)).code).toBe(0);
      expect(readFileSync(join(dir, ".wslconfig"), "utf8").split(/\r?\n/)).toEqual(["[general]", "instanceIdleTimeout=-1", ""]);
      writeFileSync(join(dir, ".wslconfig"), "[wsl2]\nswap=0\n");
      expect((await pwsh(KEEPUP)).code).toBe(0);
      expect(readFileSync(join(dir, ".wslconfig"), "utf8").split(/\r?\n/)).toEqual(["[wsl2]", "swap=0", "", "[general]", "instanceIdleTimeout=-1", ""]);
    },
    GUARD_MS,
  );

  // proves item 2 and D-413: the logon task asks WSL, as juno-runner in the workspace, for `juno up --logon` with the
  // idle timeout .wslconfig sets, and `juno up` itself accepts exactly that and records it for the doctor
  it(
    "the logon task hands WSL the `juno up --logon` that `juno up` accepts, with what .wslconfig says",
    async () => {
      if (!pwshHere()) return;
      writeFileSync(join(dir, ".wslconfig"), "[wsl2]\ninstanceIdleTimeout=5\n[general]\ninstanceIdleTimeout=-1\n");
      expect((await pwsh(UP)).code).toBe(0);
      const argv = JSON.parse(readFileSync(wslArgs, "utf8")) as string[];
      const prefix = ["-d", "Ubuntu-24.04", "-u", INSTALL_LAYOUT.runner, "--cd", INSTALL_LAYOUT.workspace, "--exec", INSTALL_LAYOUT.command, "up"];
      expect(argv).toEqual([...prefix, "--logon", "--idle-timeout", "-1"]);
      const records: KeepUpRecord[] = [];
      const code = await runUp(argv.slice(prefix.length), { answers: () => Promise.resolve(true), start: () => Promise.resolve(0), tick: () => Promise.resolve(), record: (value) => records.push(value), now: () => new Date("2026-12-20T08:00:00Z"), seconds: 1, out: () => undefined, err: () => undefined });
      expect(code).toBe(0);
      expect(records).toEqual([{ logon_at: "2026-12-20T08:00:00.000Z", idle_timeout: "-1" }]);
      // No .wslconfig: the task says so, and the doctor will name the setup step.
      rmSync(join(dir, ".wslconfig"));
      expect((await pwsh(UP)).code).toBe(0);
      expect((JSON.parse(readFileSync(wslArgs, "utf8")) as string[]).slice(-1)).toEqual(["(none)"]);
    },
    GUARD_MS,
  );

  // proves item 2: juno.cmd starts JUNO first (`juno up`, which waits and shows "starting JUNO… (N s)"), and when it
  // does not start, shows why and waits for a key instead of opening a terminal on a service that is down
  it("juno.cmd runs `juno up` before it opens the terminal, and stops with the reason when JUNO does not start", () => {
    const launcher = readFileSync(join(ROOT, "scripts", "windows", "juno.cmd"), "utf8").replaceAll("\r\n", "\n");
    const up = launcher.indexOf(`wsl.exe -d %JUNO_DISTRO% -u ${INSTALL_LAYOUT.runner} --cd ${INSTALL_LAYOUT.workspace} --exec ${INSTALL_LAYOUT.command} up\n`);
    const terminal = launcher.indexOf("wt.exe new-tab");
    expect(up).toBeGreaterThan(launcher.indexOf("chcp 65001"));
    expect(terminal).toBeGreaterThan(up);
    const failed = launcher.slice(up, terminal);
    expect(failed).toContain("if not %ERRORLEVEL%==0 (");
    expect(failed).toContain("pause");
    expect(failed).toContain("exit /b 1");
  });
});
