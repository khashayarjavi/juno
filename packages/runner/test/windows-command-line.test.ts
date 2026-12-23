import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { accessSync, chmodSync, constants, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { windowsArguments, windowsArgv } from "./windows-command-line.js";

/**
 * The field fix of 2026-12-21 (D-580, D-582): JUNO Setup failed at its first step on the operator's PC because Windows
 * PowerShell 5.1 quoted every argument, and wsl.exe ran `"-d" "Ubuntu-24.04" ...` as a shell command. Every Windows
 * script now makes its command lines with juno-start.ps1's ConvertTo-WindowsCommandLine. Here, under pwsh:
 *   - every argument, however written, splits back whole by Windows' rules (windows-command-line.ts, the documented
 *     CommandLineToArgvW rules), and wsl.exe's options are written bare;
 *   - Invoke-Program hands that line to a real program, which receives exactly the arguments (on Linux .NET splits the
 *     line by the same rules: the path the tests run is the path Windows runs);
 *   - no Windows script contains a character Windows PowerShell 5.1 would misread (it reads a file with no byte-order
 *     mark as the ANSI code page, where UTF-8's bytes for some characters become quotes).
 * The same properties on a real Windows, under powershell.exe 5.1, are CI's verify-windows job (windows-native/run.ps1).
 *
 * Hang guard (D-471): each test starts pwsh once (cold 0.9 s here, about 4 s at half a CPU, D-469) and node once or
 * twice (60 ms): about 1 s here, x 3 for the slowest supported machine, x 3 for a busy runner: 30 s.
 */
const GUARD_MS = 30_000;
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WINDOWS = join(ROOT, "scripts", "windows");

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
  if (PWSH === null) console.log("windows-command-line: no pwsh on this machine; CI runs these tests (JUNO_PWSH_REQUIRED=1)");
  return PWSH !== null;
}

function run(program: string, args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(program, [...args], { env: { PATH: process.env["PATH"], HOME: dir, DOTNET_CLI_TELEMETRY_OPTOUT: "1", POWERSHELL_TELEMETRY_OPTOUT: "1" } }, (error, out, err) =>
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, out: String(out), err: String(err) }),
    );
  });
}

/** Arguments that a naive quoting gets wrong: spaces, quotes, backslashes before quotes and at the end, empty, options. */
const HARD = ["plain", "two words", 'a "quoted" word', "ends\\", "ends\\\\", 'mid\\"dle', "x\\y", "", " ", "tab\there", "C:\\Program Files\\x\\", "caf\u00e9", "-d", "--exec", '"', "\\\\server\\share\\", "a\nb"];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-windows-command-line-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Runs PowerShell with juno-start.ps1 loaded and the arguments (as JSON in a file) in $hard. */
async function withStart(body: string): Promise<{ code: number; out: string; err: string }> {
  writeFileSync(join(dir, "hard.json"), JSON.stringify(HARD));
  writeFileSync(join(dir, "probe.ps1"), `$ErrorActionPreference = 'Stop'\n. '${join(WINDOWS, "juno-start.ps1")}'\n$hard = [string[]]@((Get-Content -LiteralPath '${join(dir, "hard.json")}' -Raw) | ConvertFrom-Json)\n${body}\n`);
  return run(PWSH ?? "pwsh", ["-NoProfile", "-NonInteractive", "-File", join(dir, "probe.ps1")]);
}

describe("The field fix of 2026-12-21: Windows command lines by Windows' rules (D-580)", () => {
  // proves D-580: whatever an argument holds, the command line splits back into exactly it, and options stay bare
  it(
    "makes a command line that splits back into exactly the arguments, with wsl.exe's options bare",
    async () => {
      if (!pwshHere()) return;
      const ran = await withStart(`[Console]::Out.Write((ConvertTo-WindowsCommandLine $hard))`);
      expect(ran.err).toBe("");
      expect(windowsArgv(ran.out)).toEqual(HARD);
      const options = await withStart(`[Console]::Out.Write((ConvertTo-WindowsCommandLine @('-d', 'Ubuntu-24.04', '-u', 'juno-runner', '--cd', '/srv/juno-work', '--exec', '/usr/local/bin/juno', 'up')))`);
      expect(options.out).toBe("-d Ubuntu-24.04 -u juno-runner --cd /srv/juno-work --exec /usr/local/bin/juno up");
      // What wsl.exe matches its options against is the raw text: none of them may be quoted.
      expect(windowsArguments(options.out).map(({ raw }) => raw)).toEqual(["-d", "Ubuntu-24.04", "-u", "juno-runner", "--cd", "/srv/juno-work", "--exec", "/usr/local/bin/juno", "up"]);
    },
    GUARD_MS,
  );

  // proves D-580: Invoke-Program, the one way the scripts start a program, delivers every argument whole
  it(
    "starts a program with exactly the arguments given",
    async () => {
      if (!pwshHere()) return;
      const echo = join(dir, "echo-args");
      writeFileSync(echo, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n`);
      chmodSync(echo, 0o755);
      const ran = await withStart(`$r = Invoke-Program '${echo}' $hard\n[Console]::Out.Write($r.Out)`);
      expect(ran.err).toBe("");
      expect(JSON.parse(ran.out)).toEqual(HARD);
    },
    GUARD_MS,
  );

  // proves D-580: an argument that no command line can carry is refused, never cut
  it(
    "refuses an argument holding NUL rather than cutting it",
    async () => {
      if (!pwshHere()) return;
      const ran = await withStart(`try { ConvertTo-WindowsCommandLine @("a$([char]0)b") | Out-Null; 'passed' } catch { 'refused' }`);
      expect(ran.out.trim()).toBe("refused");
    },
    GUARD_MS,
  );

  // proves D-413 for command lines: the scripts make them in one place only. No script quotes arguments by hand, calls
  // a program through PowerShell's own argument passing (which 5.1 gets wrong), or gives Start-Process a list.
  it("makes every Windows command line in juno-start.ps1 only", () => {
    for (const name of readdirSync(WINDOWS).filter((file) => file.endsWith(".ps1"))) {
      const text = readFileSync(join(WINDOWS, name), "utf8");
      const code = text
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("#"))
        .join("\n");
      expect(code, name).not.toMatch(/\$start\.Arguments\s*=(?!\s*ConvertTo-WindowsCommandLine)/);
      expect(code, name).not.toMatch(/ArgumentList\.Add/);
      expect(code, name).not.toMatch(/-ArgumentList\s+(?!\(ConvertTo-WindowsCommandLine)/);
      // A native program called directly (& $Wsl ..., & powershell.exe ...): only a script of JUNO's may be called so.
      for (const call of code.matchAll(/&\s+(\([^)]*\)|\S+)/g)) expect(call[1], `${name}: ${call[0]}`).toMatch(/^\(Join-Path \$PSScriptRoot '[a-z-]+\.ps1'\)$/);
      if (name !== "juno-start.ps1") expect(code, name).not.toMatch(/function (New-StartInfo|Invoke-Program|ConvertTo-WindowsArgument)\b/);
    }
  });

  // proves D-582: Windows PowerShell 5.1 reads a script without a byte-order mark in the ANSI code page; a UTF-8 "…"
  // or "—" there becomes bytes 5.1 may read as a quote, and the script breaks. Every Windows script is plain ASCII.
  it("keeps every Windows script plain ASCII, as 5.1 reads it", () => {
    for (const name of readdirSync(WINDOWS).filter((file) => /\.(ps1|cmd|json)$/.test(file))) {
      const text = readFileSync(join(WINDOWS, name), "utf8");
      expect([...text].filter((c) => c.charCodeAt(0) > 0x7e || (c.charCodeAt(0) < 0x20 && c !== "\n" && c !== "\r" && c !== "\t")), name).toEqual([]);
    }
    expect([...readFileSync(join(ROOT, "JUNO Setup.cmd"), "utf8")].filter((c) => c.charCodeAt(0) > 0x7e)).toEqual([]);
  });
});
