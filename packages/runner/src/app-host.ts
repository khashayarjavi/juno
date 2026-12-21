import { readFileSync, rmSync } from "node:fs";
import process from "node:process";
import { INSTALL_LAYOUT } from "./layout.js";
import { runTerminalApp } from "./terminal-app.js";

/**
 * `juno app` (Phase 1 Increment 1.12 item 1; D-576): the WSL side of the JUNO shortcut. The Windows app
 * (scripts/windows/juno-app.ps1) starts JUNO, shows any problem, then runs:
 *
 *   juno app open [--project <id>]   the terminal app, on that project, else the last one, else the project list; its
 *                                    /add, /send-back, /renew, /trust and /projects write a request and end it
 *   juno app open --list             the terminal app on the project list (after /projects): the last project is
 *                                    forgotten, and the one he picks becomes the last
 *   juno app request                 prints that request (one JSON line, or {} when there is none) and removes it, so
 *                                    the Windows app does each request once
 *
 * The request file and the last project live in JUNO's service account's own settings folder; their places are
 * INSTALL_LAYOUT's alone (D-413).
 */

export type AppHostIo = {
  readonly requestFile: string;
  readonly lastFile: string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly openApp: (args: readonly string[]) => Promise<number>;
};

const USAGE = "usage: juno app open [--project <id> | --list] | juno app request\n";

export async function runAppHost(args: readonly string[], io: AppHostIo): Promise<number> {
  const [command, ...rest] = args;
  const list = rest.length === 1 && rest[0] === "--list";
  if (command === "open" && (rest.length === 0 || list || (rest.length === 2 && rest[0] === "--project" && /^[a-z][a-z0-9-]{0,59}$/.test(rest[1] ?? "")))) {
    // A request left from an app that ended some other way is not done later by surprise.
    rmSync(io.requestFile, { force: true });
    if (list) rmSync(io.lastFile, { force: true });
    return io.openApp([...(list ? [] : rest), "--last", io.lastFile, "--app-request", io.requestFile]);
  }
  if (command === "request" && rest.length === 0) {
    let text: string;
    try {
      text = readFileSync(io.requestFile, "utf8");
    } catch {
      io.out("{}\n");
      return 0;
    }
    rmSync(io.requestFile, { force: true });
    let request: unknown;
    try {
      request = JSON.parse(text);
    } catch {
      request = null;
    }
    const valid = typeof request === "object" && request !== null && !Array.isArray(request) && Object.values(request).every((value) => typeof value === "string" && /^[a-z0-9-]{1,60}$/.test(value));
    io.out(`${valid ? JSON.stringify(request) : "{}"}\n`);
    return 0;
  }
  io.err(USAGE);
  return 2;
}

export function runAppCommand(args: readonly string[]): Promise<number> {
  return runAppHost(args, {
    requestFile: INSTALL_LAYOUT.appRequest,
    lastFile: INSTALL_LAYOUT.lastProject,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    openApp: (appArgs) => runTerminalApp(appArgs),
  });
}
