import { execFile } from "node:child_process";
import { type FSWatcher, existsSync, mkdirSync, rmSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type Language, spoken } from "./bridge.js";
import { readTokens } from "./design.js";
import { loadLanguages } from "./languages.js";
import { menusIn } from "./menu.js";
import { type AppOptions, openApp } from "./open.js";
import { Settings, diskFiles } from "./settings.js";
import { OpenElsewhere, WindowShell, type WindowStood } from "./window.js";

export type DesktopIo = Pick<AppOptions, "connect" | "approver" | "take" | "claude"> & {
  /** Where this JUNO has the window's program; there is none in a copy without it. */
  readonly program: string;
  /** The folder the app keeps its settings and where he was in. */
  readonly folder: string;
  readonly err: (text: string) => void;
  /** Says a line to the window of a start that waits for this one (D-788). */
  readonly out?: (text: string) => void;
  /** Set where his click shows a window of a start: it hears how this one ends, and notes each step. */
  readonly starting?: { readonly mark: (step: string) => void };
};

const Stood = z.strictObject({ x: z.number().int(), y: z.number().int(), width: z.number().positive(), height: z.number().positive(), maximized: z.boolean() });

/** Where the window stood when it was last closed; one that does not read is nowhere. */
function lastStood(file: string): WindowStood | null {
  try {
    return Stood.parse(JSON.parse(diskFiles.read(file) ?? "null"));
  } catch {
    return null;
  }
}

/** Leaves the window of a start its words for the next click, in the language he reads (D-788). One that cannot be written leaves the English ones. */
function startingWords(folder: string, { words, direction }: Language): void {
  const said = (key: string): string => words[`start.${key}`] ?? "";
  try {
    writeFileSync(join(folder, "starting.json"), `${JSON.stringify({ starting: said("starting"), failed: said("failed"), stuck: said("stuck"), again: said("again"), close: said("close"), rtl: direction === "rtl" })}\n`, { mode: 0o600 });
  } catch {
    // The click after this one says it in English.
  }
}

/** Watches a folder. One that cannot be watched, or no longer, only means that a second start does not bring this window forward. */
function watched(folder: string, come: () => void): FSWatcher | null {
  try {
    return watch(folder, come).on("error", () => undefined);
  } catch {
    return null;
  }
}

/**
 * `juno app`: the desktop app, from its opening to its end; 1 when it could not open. JUNO is open once: a second start
 * brings the window that is there to the front, and ends (D-1021). `--opened`: his click opened it and no terminal shows
 * what is said here, so what went wrong is shown in a window of the system's own.
 */
export async function runDesktop(args: readonly string[], io: DesktopIo): Promise<number> {
  const [flag, named] = args;
  const opened = args.length === 1 && flag === "--opened";
  if (args.length !== 0 && !opened && (args.length !== 2 || flag !== "--window" || named === undefined)) {
    io.err("usage: juno app [--window <program>]\n");
    return 2;
  }
  const program = named ?? io.program;
  if (!existsSync(program)) {
    io.err(`juno app: the app's window is not part of this copy of JUNO: there is no ${program}. The terminal app works: juno\n`);
    return 1;
  }
  mkdirSync(io.folder, { recursive: true, mode: 0o700 });
  const data = join(io.folder, "app-window");
  const file = join(io.folder, "app-window.json");
  const settings = new Settings({ settings: join(io.folder, "app.jsonc"), place: join(io.folder, "app-place.json") });
  const language = spoken(loadLanguages(), settings.shown.language, [Intl.DateTimeFormat().resolvedOptions().locale]);
  startingWords(io.folder, language);
  const { app: size, least } = readTokens().windows;
  const shell = new WindowShell({ program, data, title: "JUNO", size, least, stood: { last: lastStood(file), keep: (stood) => diskFiles.write(file, `${JSON.stringify(stood)}\n`) }, menu: menusIn(language), trouble: io.err });
  // Another start of JUNO asks for this window here, with a file whose coming is all it says.
  const asks = join(data, "asks");
  mkdirSync(asks, { recursive: true, mode: 0o700 });
  const asked = watched(asks, () => shell.front());
  try {
    const { connect, approver, take, claude } = io;
    // The window of a start stays in front until the page has something to show: his conversations, or why it has none.
    let told = false;
    const shown = (): void => {
      if (!opened || told) return;
      told = true;
      io.out?.("juno-start: shown\n");
    };
    const mark = (step: string): void => {
      io.starting?.mark(step);
      if (step === "conversations listed" || step === "service not reached") shown();
    };
    const window = await openApp(shell, { connect, approver, take, claude, settings, mark });
    mark("app window opened");
    // A window he closed before that has nothing left to wait for.
    void window.closed.then(shown);
    await window.closed;
    return 0;
  } catch (error) {
    if (error instanceof OpenElsewhere) {
      asked?.close();
      const ask = join(asks, "front");
      writeFileSync(ask, "");
      rmSync(ask, { force: true });
      if (opened) io.out?.("juno-start: elsewhere\n");
      return 0;
    }
    const why = error instanceof Error ? error.message : String(error);
    io.err(`juno app: ${why}\n`);
    // A window of a start says this itself, with a way on; without one the system's own message window says it.
    if (opened && io.starting === undefined) await new Promise<void>((resolve) => execFile(program, ["--say", (language.words["window.failed"] ?? "{why}").replace("{why}", () => why)], { shell: false }, () => resolve()));
    return 1;
  } finally {
    asked?.close();
  }
}
