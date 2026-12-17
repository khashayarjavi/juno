import { execFile } from "node:child_process";

/** What a program run on the machine gave back: its exit code and its output. */
export type ProgramResult = { readonly code: number; readonly stdout: string; readonly stderr: string };

/**
 * Runs one of the machine's programs for `juno install` (D-552): `program` with `argv`, never through a shell
 * (CLAUDE.md §2 rule 8). The runner's modules run no program themselves (the runner's structural test); the installer
 * reaches the machine through here. A program that cannot start answers exit code 127 with Node's error as its stderr.
 */
export function runMachineProgram(program: string, argv: readonly string[]): Promise<ProgramResult> {
  return new Promise((resolve) => {
    execFile(program, [...argv], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === "number" ? error.code : 127;
      resolve({ code, stdout, stderr: error !== null && stderr === "" ? error.message : stderr });
    });
  });
}
