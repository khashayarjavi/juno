import { execFile } from "node:child_process";
import type { CapabilityCall } from "./call.js";

/**
 * Adapters (spec §2.1 `providers`, §2.4). An adapter turns a parsed call into
 * exactly one outbound invocation: a program and an argv array. It runs
 * nothing itself; `executeOutbound` runs the invocation it planned, so what
 * the conformance suite inspects is what is executed (DECISIONS.md D-033).
 */

/** One execFile call: the program and its argv array (§2.4 structural channel). */
export type OutboundInvocation = {
  readonly file: string;
  readonly args: readonly string[];
};

export interface Adapter {
  /** The provider id a capability lists in `providers`. */
  readonly id: string;
  /** Builds the outbound invocation for a call already parsed against the capability's interface. */
  plan(call: CapabilityCall): OutboundInvocation;
}

export type InvocationResult = {
  /** The program's exit code, or null when a signal ended it. */
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
};

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * Runs an outbound invocation with execFile and an argv array; there is no
 * shell. A non-zero exit is a result, not an error. Failing to start the
 * program at all (for example, it does not exist) rejects.
 */
export function executeOutbound(invocation: OutboundInvocation, options: { readonly env?: Readonly<Record<string, string>>; readonly timeoutMs?: number; readonly cwd?: string; readonly signal?: AbortSignal } = {}): Promise<InvocationResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted === true) {
      reject(new Error(`${invocation.file} was not started: what asked for it has ended`));
      return;
    }
    const child = execFile(
      invocation.file,
      [...invocation.args],
      // `env`, when given, is the program's whole environment: nothing of this process's own is passed on (D-208).
      // `timeoutMs`, when given, ends the program (SIGKILL) once it has run that long and answers at once, with no exit
      // code (so not a success), without waiting for programs it started (git's ssh, D-209) to let go of its output;
      // those see their input close when it ends.
      // `cwd`, when given, is the folder the program starts in (the anchor destination's read-back runs outside every
      // repository, D-213).
      { encoding: "buffer", maxBuffer: MAX_OUTPUT_BYTES, shell: false, ...(options.env === undefined ? {} : { env: { ...options.env } }), ...(options.cwd === undefined ? {} : { cwd: options.cwd }) },
      (error, stdout, stderr) => {
        if (timer !== null) clearTimeout(timer);
        options.signal?.removeEventListener("abort", aborted);
        if (error === null) {
          resolve({ exitCode: 0, signal: null, stdout, stderr });
        } else if (typeof error.code === "string") {
          // The program did not start, or its output overflowed: not a program result.
          reject(error);
        } else {
          resolve({ exitCode: error.code ?? null, signal: error.signal ?? null, stdout, stderr });
        }
      },
    );
    // No capability has a stdin channel: the program sees end of input at once instead of waiting on it.
    child.stdin?.end();
    // `signal`, when given, ends the program as the time limit does.
    const ended = (why: string): void => {
      child.kill("SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ exitCode: null, signal: "SIGKILL", stdout: Buffer.alloc(0), stderr: Buffer.from(`${why}\n`) });
    };
    const aborted = (): void => ended("ended with what asked for it");
    options.signal?.addEventListener("abort", aborted, { once: true });
    const timer =
      options.timeoutMs === undefined || child.pid === undefined
        ? null
        : setTimeout(() => ended(`ended after ${String(options.timeoutMs)} ms`), options.timeoutMs);
  });
}
