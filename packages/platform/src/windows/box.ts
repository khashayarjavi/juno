import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { cpus } from "node:os";
import { win32 } from "node:path";
import process from "node:process";
import type { Boxer } from "../box/boxed.js";
import { holdsRoot, ledTo, linkNotKept } from "../box/links.js";
import { ownFolder } from "../box/own-folder.js";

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

/**
 * Windows names a folder in `packages` for each box, and nobody takes it away. Those of boxes that are gone leave the
 * box's own folder in one step, before its program starts, and are deleted where no box may look: a held program could
 * else put a link in a folder's place, and JUNO would delete what it leads to (3A.7's fifth review).
 */
function cleared(packages: string, home: string): void {
  if (readdirSync(packages).length === 0) return;
  const away = mkdtempSync(win32.join(win32.dirname(home), "juno-gone-"));
  try {
    renameSync(packages, win32.join(away, "Packages"));
    mkdirSync(packages, { mode: 0o700 });
  } catch {
    // Windows may still hold a file there open: the next box finds it closed.
  }
  void rm(away, { recursive: true, force: true }).catch(() => undefined);
}

export function windowsBoxer(program: string): Boxer {
  const root = env("SystemRoot") ?? "C:\\Windows";
  const shell = win32.join(root, "System32", "WindowsPowerShell", "v1.0");
  // Windows PowerShell always looks in this folder too, and finds none of its own commands when it may not read it.
  const modules = win32.join(env("ProgramFiles") ?? "C:\\Program Files", "WindowsPowerShell");
  const alive = new Set<Reach>();
  return {
    how: "Windows' own process isolation can hold a program an AI starts: of your files it reaches the project's folder and its own, and beside them only the system's and your installed programs",
    endsWhole: true,
    sharesLoopback: false,
    box: (words, _port, cwd, given, { home, write, read, refuse: named, keep }) => {
      const roots = [home, ...write].filter((each) => existsSync(each)).map((each) => realpathSync.native(each));
      const refuse = named.filter((path) => !existsSync(path) || !holdsRoot(realpathSync.native(path), roots));
      const folders = { TEMP: ownFolder(home, "tmp"), APPDATA: ownFolder(home, "AppData", "Roaming"), LOCALAPPDATA: ownFolder(home, "AppData", "Local") };
      const packages = ownFolder(home, "AppData", "Local", "Packages");
      if (![...alive].some(({ write: [other] }) => other === home)) cleared(packages, home);
      const variables = {
        ...{ SystemRoot: root, windir: root, SystemDrive: root.slice(0, 2), COMSPEC: win32.join(root, "System32", "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD" },
        ...{ PATH: [win32.dirname(process.execPath), win32.join(root, "System32"), root, shell].join(";"), PSModulePath: win32.join(shell, "Modules"), PSModuleAnalysisCachePath: win32.join(folders.LOCALAPPDATA, "ModuleAnalysisCache") },
        ...{ ...folders, TMP: folders.TEMP, JUNO_TEMP: folders.TEMP, USERPROFILE: home, HOME: home },
        ...{ PROCESSOR_ARCHITECTURE: env("PROCESSOR_ARCHITECTURE") ?? "", NUMBER_OF_PROCESSORS: String(cpus().length) },
        ...given,
      };
      const said = keep.flatMap((path) => keptOnWindows(path, [home, ...write], alive));
      const [mayRead, mayNot] = (["read", "refuse"] as const).map((how) => said.filter((each) => each.how === how).map(({ path }) => path)) as [string[], string[]];
      // The request says what the box may use, so it lies where the box may not look.
      const asked = mkdtempSync(win32.join(env("TEMP") ?? win32.dirname(home), "juno-ask-"));
      const request = win32.join(asked, "request.json");
      writeFileSync(
        request,
        JSON.stringify({
          version: "1.0.0",
          containment: "processcontainer",
          process: { cwd, env: Object.entries(variables).map(([name, value]) => `${name}=${value}`) },
          filesystem: { readwritePaths: [home, ...write], readonlyPaths: [win32.dirname(process.execPath), ...(existsSync(modules) ? [modules] : []), ...read, ...mayRead], deniedPaths: [...refuse, ...mayNot] },
          ui: { disable: false, clipboard: "none", injection: false },
        }),
        { mode: 0o600 },
      );
      // Windows refuses a file by its path, and would let a folder above it be renamed: it renames none while a file below
      // is open, so JUNO holds every refused file open for as long as the box lives (D-676).
      const held = [...refuse, ...keep].filter((path) => existsSync(path)).flatMap((path) => {
        try {
          return [openSync(path, "r")];
        } catch (error: unknown) {
          // What the person's own account may not open, a program held below it may not either.
          if (refuse.includes(path) && ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
          throw error;
        }
      });
      const reach: Reach = { write: [home, ...write], closed: [...refuse, ...mayRead, ...mayNot] };
      alive.add(reach);
      return {
        program,
        args: [request, "--", ...words],
        // Never the held program's own folder: MXC's program is held by nothing, and Windows looks for its parts there too.
        cwd: win32.join(root, "System32"),
        env: { SystemRoot: root, PATH: win32.join(root, "System32"), TEMP: env("TEMP") ?? "", TMP: env("TMP") ?? "", LOCALAPPDATA: env("LOCALAPPDATA") ?? "", USERPROFILE: env("USERPROFILE") ?? "" },
        release: () => {
          alive.delete(reach);
          for (const fd of held) closeSync(fd);
          rmSync(asked, { recursive: true, force: true });
        },
      };
    },
  };
}
