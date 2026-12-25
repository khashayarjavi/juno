import { existsSync } from "node:fs";
import { homedir, release } from "node:os";
import { win32 } from "node:path";
import process from "node:process";
import type { EarlierJuno, PlatformPlaces, PlatformSetup } from "../contract.js";

/** Windows' own parts of JUNO's setup (Phase 3A Increment 3A.7; D-733). */

const env = (name: string): string | undefined => process.env[name];
const local = (): string => env("LOCALAPPDATA") ?? win32.join(homedir(), "AppData", "Local");
/** Where Windows looks for a person's own commands. */
const commandFile = (): string => win32.join(local(), "Microsoft", "WindowsApps", "juno.cmd");
const system = win32.join(env("SystemRoot") ?? "C:\\Windows", "System32");
const powershell = win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
/** One of JUNO's own scripts, by the PowerShell every Windows has. */
const script = (at: PlatformPlaces, name: string, ...words: readonly string[]): readonly string[] => [powershell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", win32.join(at.code, "scripts", "windows", name), ...words];

const lines = (...text: readonly string[]): string => text.map((line) => `${line}\r\n`).join("");
/** Windows 10 of 2018 (1809), the first with the curl and tar that JUNO Setup uses. */
const OLDEST = 17_763;

/**
 * The `juno` command. It names no folder, since a person's name may hold letters a command file cannot write: it finds JUNO
 * from where it lies itself. Windows reads such a file as it goes, so whatever may replace or remove it stands in one block
 * that it has read whole. Windows removes no program that runs, so what an uninstall left goes last.
 */
const COMMAND = lines(
  "@echo off",
  "rem JUNO. JUNO Setup writes this file.",
  "setlocal",
  'for %%I in ("%~dp0..") do set "JUNO=%%~fI"',
  'set "OPENS="',
  'if "%~1"=="" set "OPENS=1"',
  'if "%~1"=="app" set "OPENS=1"',
  // One line, because this file is replaced while it runs; and no brackets, because a bracket in his own words would close them.
  'if defined OPENS if exist "%JUNO%\\next\\ready" "%JUNO%\\next\\node\\node.exe" "%JUNO%\\next\\app\\dist\\runner\\src\\juno.js" setup --update & rmdir /s /q "%JUNO%\\next" & "%~f0" %*',
  '"%JUNO%\\node\\node.exe" "%JUNO%\\app\\dist\\runner\\src\\juno.js" %*',
  "set JUNO_CODE=%ERRORLEVEL%",
  // A window opened for JUNO alone would close on the words that say what went wrong.
  'if not "%JUNO_CODE%"=="0" if "%~1"=="" pause',
  'if exist "%JUNO%\\leave" (goto) 2>nul & rmdir /s /q "%JUNO%\\node" & rmdir /s /q "%JUNO%\\bin" & del /q "%JUNO%\\leave" & rmdir "%JUNO%" 2>nul',
  "exit /b %JUNO_CODE%",
);

export const windowsSetup: PlatformSetup = {
  target: `windows-${process.arch}`,
  npm: ["win32", process.arch],
  refusal: () => (Number(release().split(".")[2]) >= OLDEST ? null : "JUNO needs Windows 11, or Windows 10 of version 1809 or later"),
  before: [
    // https://github.com/microsoft/mxc/blob/main/docs/telemetry.md, read 2026-12-24; the director's ruling (D-725 item 2).
    "What holds your AIs on Windows is Microsoft's own sandbox program (MXC). It sends Microsoft four events about itself, with random numbers that tie them together: that a sandbox's program started, that it was done, that something failed and of what kind, and that a program ended. Microsoft requires them, and neither you nor JUNO can switch them off. Microsoft says what it collects: https://github.com/microsoft/mxc/blob/main/docs/telemetry.md",
  ],
  // Windows' sandbox needs no administrator; where this Windows has none, none can add it.
  administrator: () => null,
  window: (code) => win32.join(code, "dist", "app", "window", "juno-window.exe"),
  files: (at) => [
    { path: `${at.command}.cmd`, mode: 0o755, text: COMMAND },
    // The person's own folder that Windows looks in for commands.
    ...(existsSync(win32.dirname(commandFile())) ? [{ path: commandFile(), mode: 0o755, text: lines("@echo off", "rem JUNO. JUNO Setup writes this file.", 'call "%LOCALAPPDATA%\\JUNO\\bin\\juno.cmd" %*') }] : []),
  ],
  outside: () => [commandFile()],
  menu: (at, opens) => ({
    add: script(at, "juno-menu.ps1", "add", opens),
    remove: script(at, "juno-menu.ps1", "remove"),
    instead: [{ path: win32.join(env("APPDATA") ?? win32.join(homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", "JUNO.cmd"), mode: 0o755, text: lines("@echo off", opens === "window" ? 'start "" "%LOCALAPPDATA%\\JUNO\\app\\dist\\app\\window\\juno-window.exe"' : 'call "%LOCALAPPDATA%\\JUNO\\bin\\juno.cmd"') }],
  }),
  approver: (at) => ({
    key: (setting) => script(at, "juno-own-approve.ps1", "key", setting),
    sign: (method, request) => script(at, "juno-own-approve.ps1", "sign", method, request),
    forget: script(at, "juno-own-approve.ps1", "forget"),
  }),
  unpack: (archive, folder) => [win32.join(system, "tar.exe"), "-xzf", archive, "-C", folder],
  // Windows itself answers, automatic settings and a company's script among them.
  proxy: (url) => ({
    argv: [powershell, "-NoProfile", "-NonInteractive", "-Command", "& { param($to) $by = [Net.WebRequest]::GetSystemWebProxy().GetProxy([uri]$to); if ($by -and $by.AbsoluteUri -ne ([uri]$to).AbsoluteUri) { $by.AbsoluteUri } }", url],
    read: (stdout) => (/^https?:\/\/\S+$/.exec(stdout.trim())?.[0] ?? null),
  }),
  earlier: (at) => {
    // Its own files on Windows tell of it: a wsl.exe with nothing behind it would offer to install one, and wait for a key.
    const own = win32.dirname(at.code);
    if (!["projects.json", "juno.log"].some((name) => existsSync(win32.join(own, name)))) return null;
    const inside = (account: string, ...words: readonly string[]): readonly string[] => [win32.join(system, "wsl.exe"), "-d", "Ubuntu-24.04", "-u", account, "--exec", ...words];
    const node = (account: string, file: string): EarlierJuno["read"] => ({ argv: inside(account, "/opt/node22/bin/node", "--input-type=module", "-"), input: win32.join(at.code, "scripts", "windows", "earlier", file) });
    return {
      where: "WSL", projects: win32.join(own, "projects.json"), start: inside("juno-runner", "/usr/local/bin/juno", "up"), read: node("juno-runner", "read.mjs"), remove: node("root", "remove.mjs"),
      sendBack: (project) => script(at, "juno-move.ps1", "send", project), journal: (file) => script(at, "juno-move.ps1", "journal", file), forget: script(at, "juno-move.ps1", "forget"),
    };
  },
  opens: { window: "open JUNO from the Start menu or your desktop", terminal: "open JUNO from the Start menu or your desktop" },
};
