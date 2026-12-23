import { execFile } from "node:child_process";

/**
 * What a program of the system says, read once when JUNO starts: some systems tell which machine this is, and when it
 * started, in no other way. Null when it cannot be read, and the caller then refuses.
 */
export function told(program: string, argv: readonly string[], pattern: RegExp): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(program, argv, { shell: false, timeout: 10_000, windowsHide: true }, (error, stdout) => {
      resolve(error === null ? (pattern.exec(stdout)?.[1] ?? null) : null);
    });
  });
}
