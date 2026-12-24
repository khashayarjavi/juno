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

/** The same for a program that reads `input`: a whole file's text, never a command line. */
export function runProgramWithInput(program: string, argv: readonly string[], input: string): Promise<ProgramResult> {
  return new Promise((resolve) => {
    const child = execFile(program, [...argv], { encoding: "utf8", maxBuffer: 1024 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 127, stdout, stderr: error !== null && stderr === "" ? error.message : stderr });
    });
    // A program that ended early closes its input; its exit code already says why.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

/**
 * Starts one of the machine's programs and leaves it to itself: this program may end, and nothing of it is waited for or
 * read (JUNO's own service, D-731). Resolves once it runs, with its number; or with why it could not start.
 */
export function startMachineProgram(program: string, argv: readonly string[]): Promise<{ readonly pid: number } | { readonly why: string }> {
  return new Promise((resolve) => {
    const child = execFile(program, [...argv], { windowsHide: true });
    child.once("error", (error) => {
      resolve({ why: error.message });
    });
    child.once("spawn", () => {
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.destroy();
      child.unref();
      resolve({ pid: child.pid ?? -1 });
    });
  });
}

/**
 * Runs one of the machine's programs with a time bound and its own environment, for importing and exporting a project
 * (`juno project receive|export`, D-574): never through a shell (CLAUDE.md §2 rule 8). `code` is null when the program
 * was stopped at `timeoutMs`. `input` is given on its standard input; `encoding` latin1 keeps every byte of its output;
 * `maxOutput` bounds that output.
 */
export function runBoundedProgram(program: string, argv: readonly string[], options: { readonly timeoutMs: number; readonly env: Readonly<Record<string, string>>; readonly input?: string; readonly encoding?: "utf8" | "latin1"; readonly maxOutput?: number; readonly signal?: AbortSignal }): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(program, [...argv], { encoding: options.encoding ?? "utf8", maxBuffer: options.maxOutput ?? 256 * 1024 * 1024, timeout: options.timeoutMs, killSignal: "SIGKILL", env: { ...options.env }, ...(options.signal === undefined ? {} : { signal: options.signal }) }, (error, stdout, stderr) => {
      if (error === null) return resolve({ code: 0, stdout, stderr });
      const stopped = error.killed === true || error.signal !== null || options.signal?.aborted === true;
      resolve({ code: stopped ? null : typeof error.code === "number" ? error.code : 127, stdout, stderr: stderr === "" ? error.message : stderr });
    });
    if (options.input === undefined) return;
    // A program that ended early closes its input; its exit code already says why.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.input);
  });
}
