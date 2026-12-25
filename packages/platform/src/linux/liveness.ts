import { execFile } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, statSync } from "node:fs";
import { join } from "node:path";
import type { FileIdentity } from "../contract.js";

/** The liveness sign as this system can give it: a named pipe, whose readers the kernel counts (D-270). */

const isCode = (error: unknown, code: string): boolean => error instanceof Error && "code" in error && error.code === code;

/** The pipe's file, judged without following a link: a named pipe owned by the journal folder's owner, else null. */
function pipeFile(root: string, name: string): FileIdentity | null {
  try {
    const pipe = lstatSync(join(root, name));
    return pipe.isFIFO() && pipe.uid === statSync(root).uid ? { dev: pipe.dev, ino: pipe.ino } : null;
  } catch {
    return null;
  }
}

/**
 * Whether any process holds the journal's liveness pipe open for reading (D-270). Opening a named pipe for writing
 * without waiting fails with ENXIO exactly when no process has it open for reading; the kernel counts readers in every
 * PID namespace, and a process's end is closed when it dies. Anything else (no pipe, not a named pipe of the journal
 * folder's owner, not the very pipe `recorded` names, a file swapped in between, any other error) is null: JUNO
 * cannot tell.
 */
export function pipeHasReader(root: string, name: string, recorded: FileIdentity): boolean | null {
  const before = pipeFile(root, name);
  if (before === null || before.dev !== recorded.dev || before.ino !== recorded.ino) return null;
  let fd: number;
  try {
    fd = openSync(join(root, name), constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch (error: unknown) {
    if (!isCode(error, "ENXIO")) return null;
    // ENXIO is also what a socket gives: the file must still be the very pipe judged.
    const after = pipeFile(root, name);
    return after !== null && after.dev === before.dev && after.ino === before.ino ? false : null;
  }
  try {
    const opened = fstatSync(fd);
    return opened.isFIFO() && opened.dev === before.dev && opened.ino === before.ino ? true : null;
  } finally {
    closeSync(fd);
  }
}

/**
 * Opens the journal's liveness pipe for reading and keeps it open (D-270); null when there is none to hold. The file is
 * opened close-on-exec (as Node opens every file), so no program a holder starts holds it after the holder dies.
 */
export function holdPipe(root: string, name: string): { readonly fd: number; readonly pipe: FileIdentity } | null {
  const before = pipeFile(root, name);
  if (before === null) return null;
  let fd: number;
  try {
    fd = openSync(join(root, name), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const opened = fstatSync(fd);
    if (opened.isFIFO() && opened.dev === before.dev && opened.ino === before.ino) return { fd, pipe: before };
  } catch {
    // Not held: closed below.
  }
  closeSync(fd);
  return null;
}

/** The program that makes the liveness pipe, by absolute path (no shell; CLAUDE.md §2 rule 8). */
export const MKFIFO = "/usr/bin/mkfifo";

/**
 * Makes the journal's liveness pipe when the journal folder has none (D-270): `mkfifo -m 600` on the journal's path as
 * given (`shown`), since a program JUNO starts cannot use the folder handle this process holds (`root`). It is then
 * judged through `root` like any other: a pipe made anywhere else is not held, and a lock with no pipe held says so.
 * Answers why it could not be made, or null.
 */
export function makePipe(root: string, shown: string, name: string, program = MKFIFO): Promise<string | null> {
  try {
    lstatSync(join(root, name));
    return Promise.resolve(pipeFile(root, name) === null ? `${join(shown, name)} is there but is not a named pipe of the journal folder's owner` : null);
  } catch (error: unknown) {
    if (!isCode(error, "ENOENT")) return Promise.resolve(`${join(shown, name)} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  return new Promise((resolve) => {
    execFile(program, ["-m", "600", "--", join(shown, name)], { shell: false, timeout: 10_000 }, (error) => {
      resolve(error === null ? (pipeFile(root, name) === null ? `${join(shown, name)} was made but is not a named pipe of the journal folder's owner` : null) : `${program} could not make ${join(shown, name)}: ${error.message}`);
    });
  });
}
