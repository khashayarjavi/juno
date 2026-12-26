import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { win32 } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { BoxKeeper, Boxer } from "../box/boxed.js";
import { STAND_INS } from "../box/stand-ins.js";
import { UNHELD, unheldBoxer } from "../box/unheld.js";
import { identity, watched } from "../box/watched.js";
import { GIT_DRIVE, GIT_FOLDER } from "./command.js";
import { closedIn, heldOpen, keptOnWindows, maker, plain, request } from "./box.js";

/**
 * JUNO's own way to hold a program on Windows, where Microsoft's does not run (Phase 3A Increment 3A.12; D-760): Windows'
 * container for apps, through JUNO's own small program (packages/platform/windows-box). A container is known by a number of
 * its own, and reaches of the person's files only what names that number. So each box's folder gets an entry for it, and
 * what is closed or kept there is taken out of what it inherits. All of it stands in a ledger before it is done: JUNO
 * takes it back when it stops, and after a crash when it starts again.
 */

const run = promisify(execFile);

/** Where JUNO's own program is in the folder of the parts JUNO brings. */
export const containerProgram = (parts: string): string => win32.join(parts, "juno-box.exe");

/** Whether Windows runs `program` at all: Smart App Control may refuse one it does not know. Without words juno-box does nothing, and says how it is used. */
export async function runs(program: string): Promise<boolean> {
  try {
    await run(program, [], { ...maker(), windowsHide: true });
    return true;
  } catch (error: unknown) {
    // A program that ran and failed says its own number; one that did not run, the system's word.
    return typeof (error as { readonly code?: unknown }).code === "number";
  }
}

/** Whether the person may change the rights on each of `paths` that is there, as Windows says now: not where one belongs to another account, or the disk keeps none. */
export async function mayGive(program: string, paths: readonly string[]): Promise<boolean> {
  try {
    await run(program, ["--may", ...paths.filter((path) => existsSync(path)).map((path) => realpathSync.native(path))], { ...maker(), windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/** libuv's own flag: no other program may open the file while it is held. Windows alone has it. */
const ALONE = 0x10000000;
const SIGN = "alive";

/** What Node.js hears before it starts in a container that may use `roots`, as words of its own settings: it could load no file yet. */
const START = readFileSync(fileURLToPath(new URL("./node-start.mjs", import.meta.url)), "utf8");
const started = (roots: readonly string[]): string => `--preserve-symlinks-main --import data:text/javascript;base64,${Buffer.from(START.replace("const roots = [];", () => `const roots = ${JSON.stringify(roots)};`)).toString("base64")}`;

/** The stand-ins on the disk, and how many boxes use each. */
const standing = new Map<string, number>();

/** Puts something of JUNO's in the place of a kept path that is not there, which a program could else make its own. */
function stand(path: string): () => void {
  const text = STAND_INS[win32.basename(path)];
  if (!existsSync(path)) {
    if (realpathSync.native(win32.dirname(path)).toLowerCase() !== win32.dirname(path).toLowerCase()) throw new Error(`${path} is reached through a link, so JUNO cannot say what a program would get there`);
    if (text === undefined) mkdirSync(path);
    else writeFileSync(path, text, { flag: "wx" });
  } else if (!standing.has(path)) return () => undefined;
  standing.set(path, (standing.get(path) ?? 0) + 1);
  return () => {
    const left = (standing.get(path) ?? 1) - 1;
    if (left > 0) return void standing.set(path, left);
    standing.delete(path);
    try {
      if (statSync(path).isDirectory()) rmdirSync(path);
      else if (readFileSync(path, "utf8") === text) unlinkSync(path);
    } catch {
      // The operator put something of theirs there: it is theirs, and stays.
    }
  };
}

/** Takes back what the ledgers in `folder` name, and the folder with them. What cannot be taken back now stays for the next time. */
async function takenBack(program: string, folder: string): Promise<void> {
  try {
    await eachTakenBack(program, folder);
  } catch (error: unknown) {
    // Another JUNO that starts while this one stops may do the same work, and be done first.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function eachTakenBack(program: string, folder: string): Promise<void> {
  // The newest first: what it found on a file may be what an older one had put there.
  const ledgers = readdirSync(folder).filter((each) => each.endsWith(".jsonl")).map((name) => ({ name, made: statSync(win32.join(folder, name)).birthtimeMs })).sort((a, b) => b.made - a.made);
  for (const { name } of ledgers) await run(program, ["--undo", win32.join(folder, name)], { ...maker(), windowsHide: true }).catch(() => undefined);
  if (readdirSync(folder).every((name) => name === SIGN)) rmSync(folder, { recursive: true, force: true });
}

/** Takes back what a JUNO that ended without a word left: its own sign of life is one no other program can open while it lives. */
export async function rightsTakenBack(program: string, ledgers: string): Promise<void> {
  if (!existsSync(ledgers) || !existsSync(program)) return;
  for (const name of readdirSync(ledgers)) {
    const folder = win32.join(ledgers, name);
    try {
      closeSync(openSync(win32.join(folder, SIGN), constants.O_RDWR | ALONE));
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") continue;
    }
    await takenBack(program, folder);
  }
}

/** A letter no drive of this computer has, for the container's own; null where all of them are taken. */
function freeLetter(): string | null {
  const letter = [..."JKLMNOPQRSTUVWXYZHGFED"].find((each) => !existsSync(`${each}:\\`));
  return letter === undefined ? null : `${letter}:`;
}

/** The boxes of this JUNO: one container for each home, so that no project's program can use another's. `ledgers`: where every JUNO of this person writes down what it gave. */
export function containerBoxer(program: string, ledgers: string): Boxer {
  let own: { readonly folder: string; readonly sign: number } | null = null;
  const folderOfThis = (): string => {
    if (own !== null) return own.folder;
    const folder = win32.join(ledgers, randomBytes(12).toString("hex"));
    mkdirSync(folder, { recursive: true });
    own = { folder, sign: openSync(win32.join(folder, SIGN), constants.O_RDWR | constants.O_CREAT | ALONE) };
    return folder;
  };
  return {
    how: "JUNO holds a program an AI starts in Windows' own container for apps: of your files it reaches the project's folder and its own, and beside them only the system's and your installed programs. For that, Windows is told to let that one container into those folders, and JUNO takes it back when it stops",
    endsWhole: true,
    sharesLoopback: false,
    over: async () => {
      if (own === null) return;
      const { folder, sign } = own;
      own = null;
      closeSync(sign);
      await takenBack(program, folder);
    },
    box: (words, _port, cwd, given, { home, write, read, refuse: named, keep }) => {
      mkdirSync(home, { recursive: true });
      const { roots, refused } = closedIn([home, ...write], named);
      const inRoot = (path: string): boolean => roots.some((root) => path.toLowerCase().startsWith(`${root.toLowerCase()}\\`));
      const ledger = folderOfThis();
      const name = `JUNO.${createHash("sha256").update(`${ledger}\n${realpathSync.native(home).toLowerCase()}`).digest("hex").slice(0, 32)}`;
      const undo: (() => void)[] = [];
      const release = (): void => {
        for (const each of undo) each();
      };
      try {
        // No other box can put a link where JUNO looks between this and the change: juno-box holds each in its place meanwhile.
        const said = keep.flatMap((path) => keptOnWindows(path, [home, ...write], [])).filter(({ path }) => inRoot(path));
        const kept = said.filter(({ how }) => how === "read").map(({ path }) => path);
        const closed = [...new Set([...refused.filter((path) => existsSync(path)).map((path) => realpathSync.native(path)).filter(inRoot), ...said.filter(({ how }) => how === "refuse").map(({ path }) => path)])];
        for (const path of kept) undo.push(stand(path));
        const node = win32.dirname(process.execPath);
        const nothing = win32.join(plain(home)["TEMP"] ?? home, "juno-nothing");
        // git looks at every folder above its own, and Windows lets a container look at none (D-773): it works on a drive
        // that begins at the folder the program starts in. The setting is for a git that would ask for that folder's real
        // name when it knows links; a link that is there stays one. Only a box that was given git's settings has it.
        const [drive, place] = [given["GIT_CONFIG_GLOBAL"] === undefined ? null : freeLetter(), realpathSync.native(cwd)];
        const git = drive === null ? {} : { [GIT_DRIVE]: drive, [GIT_FOLDER]: place, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.symlinks", GIT_CONFIG_VALUE_0: "false" };
        const settings = { ...plain(home), ...git, NODE_OPTIONS: started([...roots, node, ...read]), ...given };
        const asked = request(home, {
          name, ledger: win32.join(ledger, `${name}.jsonl`), cwd, words, nothing, drives: drive === null ? [] : [[drive, place]],
          env: Object.entries(settings).map(([variable, value]) => `${variable}=${value}`),
          write: roots, read: [...new Set([node, ...read].filter((each) => existsSync(each)).map((each) => realpathSync.native(each)))].filter((path) => !inRoot(path)),
          keep: kept, refuse: closed,
        });
        undo.push(asked.gone);
        for (const fd of heldOpen(closed, kept)) undo.push(() => closeSync(fd));
        return { program, args: [asked.path], ...maker(), keeper: watching([...closed, ...kept]), release };
      } catch (error) {
        release();
        throw error;
      }
    },
  };
}

/** Ends the box when what is closed or kept in it is replaced from outside: the new file would be open. */
function watching(paths: readonly string[]): BoxKeeper {
  const was = new Map(paths.map((path) => [path, identity(path)]));
  let unwatch: () => void = () => undefined;
  return {
    opened: (_pid, end) => {
      unwatch = watched(was, end);
    },
    // JUNO's program is ended as any other, and the job with it.
    end: () => false,
    ended: () => Promise.resolve(unwatch()),
  };
}

/** Level Basic on Windows: the job alone, which ends everything a program started with it; without `program`, where Windows runs none of JUNO's own, Windows' own command ends what it still can. */
export function windowsUnheld(program: string | null): Boxer {
  if (program !== null) {
    return {
      how: UNHELD,
      endsWhole: true,
      sharesLoopback: true,
      box: (words, _port, cwd, given, { home }) => {
        const asked = request(home, { name: null, cwd, words, env: Object.entries({ ...plain(home), ...given }).map(([variable, value]) => `${variable}=${value}`) });
        return { program, args: [asked.path], ...maker(), release: asked.gone };
      },
    };
  }
  const boxer = unheldBoxer(plain, () => Promise.resolve([]));
  return {
    ...boxer,
    box: (...asked) => ({ ...boxer.box(...asked), keeper: { opened: () => undefined, end: (pid) => (execFile(win32.join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "taskkill.exe"), ["/pid", String(pid), "/t", "/f"], { windowsHide: true }, () => undefined), true), ended: () => Promise.resolve() } }),
  };
}
