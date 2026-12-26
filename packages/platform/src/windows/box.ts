import { closeSync, existsSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { win32 } from "node:path";
import process from "node:process";
import type { Boxer } from "../box/boxed.js";
import { holdsRoot, ledTo, linkNotKept } from "../box/links.js";
import { ownFolder } from "../box/own-folder.js";
import { GIT_DRIVE, GIT_FOLDER } from "./command.js";

/**
 * Windows' own process isolation, through Microsoft's MXC (D-673, D-674): its program is started with a request file; its
 * Node library, which asks for a later Node.js, is not used.
 */

const env = (name: string): string | undefined => process.env[name];

/** Where MXC's program is in the folder of the parts JUNO brings. */
export const mxcProgram = (parts: string): string => win32.join(parts, "node_modules", "@microsoft", "mxc-sdk", "bin", process.arch, "wxc-exec.exe");

/** What a box may change, and what of that it may not. */
interface Reach {
  readonly write: readonly string[];
  readonly closed: readonly string[];
}

const lower = (path: string): string => win32.normalize(path).toLowerCase();
const within = (path: string, folder: string): boolean => lower(path) === lower(folder) || lower(path).startsWith(`${lower(folder)}\\`);

/** One path of a request: what the box may read and not change, or what it may not have at all. */
interface Said {
  readonly how: "read" | "refuse";
  readonly path: string;
}

/**
 * How a kept path is said to Windows. A path that may be read is opened to the box wherever a link in it leads, and a
 * program of another box may have put that link there (3A.7's third review). So it may be read only where no link is on its
 * way and no box alive could put one there (`others`); else it is refused, which opens nothing. Of a path that is a link,
 * the folder of each link on the way is refused, for the box could put its own in the link's place, and what they lead to
 * in the project is kept as itself.
 */
export function keptOnWindows(path: string, write: readonly string[], others: Iterable<Reach>): readonly Said[] {
  const root = write.find((each) => within(path, each));
  if (root === undefined) return [{ how: "read", path }];
  const roots = write.filter((each) => existsSync(each)).map((each) => realpathSync.native(each));
  const { links, end, there } = ledTo(win32.join(existsSync(root) ? realpathSync.native(root) : root, win32.relative(root, path)));
  const inRoot = (each: string): boolean => roots.some((one) => within(each, one));
  const itself = (each: string): Said => {
    const contested = [...others].some((other) => other.write.some((one) => within(each, one) || within(each, realpathSync.native(one))) && !other.closed.some((one) => within(each, one)));
    return { how: contested ? "refuse" : "read", path: each };
  };
  if (links.length === 0) return [itself(path)];
  if (links.some((link) => roots.some((one) => lower(win32.dirname(link)) === lower(one))) || (!there && inRoot(end))) throw new Error(linkNotKept(path));
  const refused = links.map((link) => win32.dirname(link)).filter(inRoot);
  return [...refused.map((each): Said => ({ how: "refuse", path: each })), ...(inRoot(end) && !refused.some((each) => within(end, each)) ? [itself(end)] : [])];
}

const root = env("SystemRoot") ?? "C:\\Windows";
const shell = win32.join(root, "System32", "WindowsPowerShell", "v1.0");

/** What every program JUNO starts on Windows is told, held or not, with the box's own folder as its home. */
export function plain(home: string): Readonly<Record<string, string>> {
  // JUNO makes only what lies right in the box's own folder: a program of another box could lead it elsewhere through a
  // folder between (3A.7's sixth review). What lies deeper the bridge makes and takes away, with the program's rights.
  const data = ownFolder(home, "AppData");
  const folders = { TEMP: ownFolder(home, "tmp"), APPDATA: win32.join(data, "Roaming"), LOCALAPPDATA: win32.join(data, "Local") };
  return {
    ...{ SystemRoot: root, windir: root, SystemDrive: root.slice(0, 2), COMSPEC: win32.join(root, "System32", "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD" },
    ...{ PATH: [win32.dirname(process.execPath), win32.join(root, "System32"), root, shell].join(";"), PSModulePath: win32.join(shell, "Modules"), PSModuleAnalysisCachePath: win32.join(folders.LOCALAPPDATA, "ModuleAnalysisCache") },
    ...{ ...folders, TMP: folders.TEMP, JUNO_TEMP: folders.TEMP, USERPROFILE: home, HOME: home },
    ...{ PROCESSOR_ARCHITECTURE: env("PROCESSOR_ARCHITECTURE") ?? "", NUMBER_OF_PROCESSORS: String(cpus().length) },
  };
}

/** The folders a box may change, as the system writes them; and what of the refused is closed there: all but a link to the whole of them. */
export function closedIn(folders: readonly string[], refuse: readonly string[]): { readonly roots: readonly string[]; readonly refused: readonly string[] } {
  const roots = folders.filter((each) => existsSync(each)).map((each) => realpathSync.native(each));
  return { roots, refused: refuse.filter((path) => !existsSync(path) || !holdsRoot(realpathSync.native(path), roots)) };
}

/**
 * Windows renames no folder while a file below it is open, so JUNO holds every closed and every kept file open for as long
 * as the box lives (D-676). `refused`: what the person's own account may not open, a program held below it may not either.
 */
export function heldOpen(refused: readonly string[], kept: readonly string[]): readonly number[] {
  return [...refused, ...kept].filter((path) => existsSync(path)).flatMap((path) => {
    try {
      return [openSync(path, "r")];
    } catch (error: unknown) {
      if (refused.includes(path) && ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
      throw error;
    }
  });
}

/** What the program that makes a box runs with itself: never the held program's own folder, for Windows looks for its parts there too. */
export const maker = (): { readonly cwd: string; readonly env: Readonly<Record<string, string>> } => ({
  cwd: win32.join(root, "System32"),
  env: { SystemRoot: root, PATH: win32.join(root, "System32"), TEMP: env("TEMP") ?? "", TMP: env("TMP") ?? "", LOCALAPPDATA: env("LOCALAPPDATA") ?? "", USERPROFILE: env("USERPROFILE") ?? "" },
});

/** A file for that program alone, in a folder of its own where the box may not look; `gone` takes both away. */
export function request(home: string, what: unknown): { readonly path: string; readonly gone: () => void } {
  const asked = mkdtempSync(win32.join(env("TEMP") ?? win32.dirname(home), "juno-ask-"));
  const path = win32.join(asked, "request.json");
  writeFileSync(path, JSON.stringify(what), { mode: 0o600 });
  return { path, gone: () => rmSync(asked, { recursive: true, force: true }) };
}

/** A letter no drive of this computer has, for the box's own. */
function freeLetter(): string {
  const letter = [..."JKLMNOPQRSTUVWXYZHGFED"].find((each) => !existsSync(`${each}:\\`));
  if (letter === undefined) throw new Error("every letter from D to Z is a drive of this computer, so none is left for git");
  return `${letter}:`;
}

/**
 * git looks at every folder above its own, and Windows lets a held program look at none (D-773): it works on a drive that
 * begins at the folder the program starts in. The setting is for a git that would ask for that folder's real name when it
 * knows links; a link that is there stays one.
 */
export function driveForGit(cwd: string): { readonly drive: string; readonly place: string; readonly git: Readonly<Record<string, string>> } {
  const [drive, place] = [freeLetter(), realpathSync.native(cwd)];
  return { drive, place, git: { [GIT_DRIVE]: drive, [GIT_FOLDER]: place, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.symlinks", GIT_CONFIG_VALUE_0: "false" } };
}

/** `own`: JUNO's own program, which gives the held program the drive git needs from inside the box (D-774); null where Windows runs it not. */
export function windowsBoxer(program: string, own: string | null): Boxer {
  // Windows PowerShell always looks in this folder too, and finds none of its own commands when it may not read it.
  const modules = win32.join(env("ProgramFiles") ?? "C:\\Program Files", "WindowsPowerShell");
  const alive = new Set<Reach>();
  return {
    how: "Windows' own process isolation can hold a program an AI starts: of your files it reaches the project's folder and its own, and beside them only the system's and your installed programs",
    endsWhole: true,
    sharesLoopback: false,
    box: (words, _port, cwd, given, { home, write, read, refuse: named, keep }) => {
      const { refused: refuse } = closedIn([home, ...write], named);
      const { drive, place, git } = driveForGit(cwd);
      const variables = { ...plain(home), ...(own === null ? {} : git), ...given };
      const said = keep.flatMap((path) => keptOnWindows(path, [home, ...write], alive));
      const [mayRead, mayNot] = (["read", "refuse"] as const).map((how) => said.filter((each) => each.how === how).map(({ path }) => path)) as [string[], string[]];
      const asked = request(home, {
        version: "1.0.0",
        containment: "processcontainer",
        process: { cwd, env: Object.entries(variables).map(([name, value]) => `${name}=${value}`) },
        filesystem: { readwritePaths: [home, ...write], readonlyPaths: [win32.dirname(process.execPath), ...(existsSync(modules) ? [modules] : []), ...(own === null ? [] : [own]), ...read, ...mayRead], deniedPaths: [...refuse, ...mayNot] },
        ui: { disable: false, clipboard: "none", injection: false },
      });
      const held = heldOpen(refuse, keep);
      const reach: Reach = { write: [home, ...write], closed: [...refuse, ...mayRead, ...mayNot] };
      alive.add(reach);
      return {
        program,
        args: [asked.path, "--", ...(own === null ? [] : [own, "--at", drive, place]), ...words],
        ...maker(),
        release: () => {
          alive.delete(reach);
          for (const fd of held) closeSync(fd);
          asked.gone();
        },
      };
    },
  };
}
