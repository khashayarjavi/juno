import { rmSync } from "node:fs";
import process from "node:process";
import { ID } from "../../service/src/index.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { runTerminalApp } from "./terminal-app.js";
import { type LinkIo, WINDOW_TOKEN, type WindowsAnswer, WindowsLink, type WindowsRequest, giveAnswer, nextNews, requestId, systemLinkIo } from "./windows-link.js";

/**
 * `juno app` (Phase 1 Increment 1.12 item 1, D-576; the director's ruling of 2026-12-22, D-591, D-592): the WSL side of
 * the JUNO shortcut. The Windows app (scripts/windows/juno-app.ps1) starts JUNO, shows any problem, then runs:
 *
 *   juno app open [--window <token>] [--project <id> | --list]
 *                                    JUNO's window: the terminal app, on that project, else the last one, else the
 *                                    project list (--list: the last project is forgotten). With the token the Windows
 *                                    app made, its /add, /send-back, /renew and /trust ask that app and wait there
 *   juno app wait <token> [--opened] waits, then prints one JSON line: what the operator asked ({"action", "id", ...}),
 *                                    {"ended":true} once JUNO's window is gone, or {"missing":true} when it never opened
 *   juno app answer <token> <id>     the result of that request, one JSON object on standard input, shown in JUNO's
 *                                    window; prints {"heard":true}, or false when no window waits for it any more
 *
 * The links and the last project live in JUNO's service account's own settings folder; their places are INSTALL_LAYOUT's
 * alone (D-413), and the link's rules windows-link.ts's.
 */

export type AskWindows = (request: WindowsRequest, signal: AbortSignal) => Promise<WindowsAnswer>;

export type AppHostIo = {
  readonly link: LinkIo;
  readonly lastFile: string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** Standard input, whole. */
  readonly input: () => Promise<string>;
  readonly openApp: (args: readonly string[], windows: AskWindows | null) => Promise<number>;
};

const USAGE = "usage: juno app open [--window <token>] [--project <id> | --list] | juno app wait <token> [--opened] | juno app answer <token> <id>\n";

export async function runAppHost(args: readonly string[], io: AppHostIo): Promise<number> {
  const [command, ...rest] = args;
  const windowed = command === "open" && rest[0] === "--window";
  const token = windowed ? rest[1] : rest[0];
  const where = windowed ? rest.slice(2) : rest;
  const tokenGood = token !== undefined && WINDOW_TOKEN.test(token);
  const list = where.length === 1 && where[0] === "--list";
  if (command === "open" && (!windowed || tokenGood) && (where.length === 0 || list || (where.length === 2 && where[0] === "--project" && ID.test(where[1] ?? "")))) {
    if (list) rmSync(io.lastFile, { force: true });
    const opened = windowed && token !== undefined ? WindowsLink.open(io.link, token) : null;
    try {
      return await io.openApp([...(list ? [] : where), "--last", io.lastFile], opened === null ? null : (request, signal) => opened.ask(request, signal));
    } finally {
      opened?.end();
    }
  }
  if (command === "wait" && tokenGood && (rest.length === 1 || (rest.length === 2 && rest[1] === "--opened"))) {
    io.out(`${JSON.stringify(await nextNews(io.link, token, rest.length === 2))}\n`);
    return 0;
  }
  if (command === "answer" && tokenGood && rest.length === 2 && requestId(rest[1] ?? "")) {
    try {
      io.out(`${JSON.stringify({ heard: giveAnswer(io.link, token, rest[1] ?? "", await io.input()) })}\n`);
      return 0;
    } catch (error: unknown) {
      io.err(`juno app answer: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }
  io.err(USAGE);
  return 2;
}

export function runAppCommand(args: readonly string[]): Promise<number> {
  return runAppHost(args, {
    link: systemLinkIo(INSTALL_LAYOUT.appWindows),
    lastFile: INSTALL_LAYOUT.lastProject,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    input: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin as AsyncIterable<Buffer>) chunks.push(chunk);
      return Buffer.concat(chunks).toString("utf8");
    },
    openApp: runTerminalApp,
  });
}
