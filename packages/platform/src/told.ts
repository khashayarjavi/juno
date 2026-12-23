import { execFile } from "node:child_process";
import process from "node:process";

/**
 * What a program of the system says, read once when JUNO starts: some systems tell which machine this is, and when it
 * started, in no other way. Null when it cannot be read, and the caller then refuses. A program that Node lets start none
 * (the undo's own, D-684) is told nothing either.
 */
export function told(program: string, argv: readonly string[], pattern: RegExp): Promise<string | null> {
  if ((process.permission as { has(scope: string): boolean } | undefined)?.has("child") === false) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(program, argv, { shell: false, timeout: 10_000, windowsHide: true }, (error, stdout) => {
      resolve(error === null ? (pattern.exec(stdout)?.[1] ?? null) : null);
    });
  });
}
