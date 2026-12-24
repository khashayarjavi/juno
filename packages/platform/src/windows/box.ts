import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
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

export function windowsBoxer(program: string): Boxer {
  const root = env("SystemRoot") ?? "C:\\Windows";
  const shell = win32.join(root, "System32", "WindowsPowerShell", "v1.0");
  // Windows PowerShell always looks in this folder too, and finds none of its own commands when it may not read it.
  const modules = win32.join(env("ProgramFiles") ?? "C:\\Program Files", "WindowsPowerShell");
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
      // The request says what the box may use, so it lies where the box may not look.
      const asked = mkdtempSync(win32.join(env("TEMP") ?? win32.dirname(home), "juno-ask-"));
      const request = win32.join(asked, "request.json");
      writeFileSync(
        request,
        JSON.stringify({
          version: "1.0.0",
          containment: "processcontainer",
          process: { cwd, env: Object.entries(variables).map(([name, value]) => `${name}=${value}`) },
          filesystem: { readwritePaths: [home, ...write], readonlyPaths: [win32.dirname(process.execPath), ...(existsSync(modules) ? [modules] : []), ...read, ...keep], deniedPaths: refuse },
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
      return {
        program,
        args: [request, "--", ...words],
        // Never the held program's own folder: MXC's program is held by nothing, and Windows looks for its parts there too.
        cwd: win32.join(root, "System32"),
        env: { SystemRoot: root, PATH: win32.join(root, "System32"), TEMP: env("TEMP") ?? "", TMP: env("TMP") ?? "", LOCALAPPDATA: env("LOCALAPPDATA") ?? "", USERPROFILE: env("USERPROFILE") ?? "" },
        release: () => {
          for (const fd of held) closeSync(fd);
          rmSync(asked, { recursive: true, force: true });
        },
      };
    },
  };
}
