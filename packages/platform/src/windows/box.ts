import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { win32 } from "node:path";
import process from "node:process";
import type { Boxer } from "../box/boxed.js";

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

/**
 * How a kept path is said to Windows. A path that may be read is opened to the box wherever a link in it leads, and a
 * program of another box may have put that link there (3A.7's third review). So it may be read only where it is no link and
 * no box alive could make it one (`others`). Else it is refused, which opens nothing: the path itself, and for a link the
 * folder it lies in, for the box could put its own in the link's place.
 */
export function keptOnWindows(path: string, write: readonly string[], others: Iterable<Reach>): { readonly how: "read" | "refuse"; readonly path: string } {
  const root = write.find((each) => within(path, each));
  if (root === undefined) return { how: "read", path };
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    if (lower(win32.dirname(path)) === lower(root)) throw new Error(`${path} is a link, which this computer's sandbox cannot keep from being changed. Put what it leads to in its place, then start again`);
    return { how: "refuse", path: win32.dirname(path) };
  }
  const contested = [...others].some((other) => other.write.some((each) => within(path, each)) && !other.closed.some((each) => within(path, each)));
  const there = existsSync(path) ? path : win32.dirname(path);
  const straight = existsSync(there) && lower(realpathSync.native(there)) === lower(win32.join(realpathSync.native(root), win32.relative(root, there)));
  return { how: contested || !straight ? "refuse" : "read", path };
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
    box: (words, _port, cwd, given, { home, write, read, refuse, keep }) => {
      const folders = { TEMP: win32.join(home, "tmp"), APPDATA: win32.join(home, "AppData", "Roaming"), LOCALAPPDATA: win32.join(home, "AppData", "Local") };
      for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true });
      const variables = {
        ...{ SystemRoot: root, windir: root, SystemDrive: root.slice(0, 2), COMSPEC: win32.join(root, "System32", "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD" },
        ...{ PATH: [win32.dirname(process.execPath), win32.join(root, "System32"), root, shell].join(";"), PSModulePath: win32.join(shell, "Modules") },
        ...{ ...folders, TMP: folders.TEMP, USERPROFILE: home, HOME: home },
        ...{ PROCESSOR_ARCHITECTURE: env("PROCESSOR_ARCHITECTURE") ?? "", NUMBER_OF_PROCESSORS: String(cpus().length) },
        ...given,
      };
      const said = keep.map((path) => keptOnWindows(path, [home, ...write], alive));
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
