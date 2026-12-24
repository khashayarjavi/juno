import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readTokens } from "./design.js";
import { type AppOptions, openApp } from "./open.js";
import { Settings } from "./settings.js";
import { WindowShell } from "./window.js";

/** Where a built JUNO has the window's program, beside this package's own files; null in a copy without one. */
export function windowProgram(folder: URL = new URL("../window/", import.meta.url)): string | null {
  return ["juno-window", "juno-window.exe"].map((name) => fileURLToPath(new URL(name, folder))).find((path) => existsSync(path)) ?? null;
}

export type DesktopIo = Pick<AppOptions, "connect" | "approver" | "take" | "claude"> & {
  /** The folder the app keeps its settings and where he was in. */
  readonly folder: string;
  readonly err: (text: string) => void;
};

/** `juno app`: the desktop app, from its opening to its end; 1 when it could not open. */
export async function runDesktop(args: readonly string[], io: DesktopIo): Promise<number> {
  const [flag, named] = args;
  if (args.length !== 0 && (args.length !== 2 || flag !== "--window" || named === undefined)) {
    io.err("usage: juno app [--window <program>]\n");
    return 2;
  }
  const program = named ?? windowProgram();
  if (program === null || !existsSync(program)) {
    io.err(`juno app: the app's window is not part of this copy of JUNO${program === null ? "" : `: there is no ${program}`}. The terminal app works: juno\n`);
    return 1;
  }
  mkdirSync(io.folder, { recursive: true, mode: 0o700 });
  const shell = new WindowShell({ program, data: join(io.folder, "app-window"), title: "JUNO", size: readTokens().windows.app, trouble: io.err });
  try {
    const { connect, approver, take, claude } = io;
    const window = await openApp(shell, { connect, approver, take, claude, settings: new Settings({ settings: join(io.folder, "app.jsonc"), place: join(io.folder, "app-place.json") }) });
    await window.closed;
    return 0;
  } catch (error) {
    io.err(`juno app: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
