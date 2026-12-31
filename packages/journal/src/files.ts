import { platform } from "../../platform/src/index.js";
import { closeSync, fsyncSync, mkdirSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Durable file operations for the journal. All synchronous: an append runs to
 * completion before anything else in the runner can touch the same files.
 */

/**
 * Reads a journal file, or null when there is none. The file itself is never reached through a symbolic link
 * (D-213): a link where a journal file should be is an error, not a file.
 */
export function readOptional(path: string): Buffer | null {
  let fd: number;
  try {
    fd = platform().files.open(path, "read");
  } catch (error: unknown) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
  try {
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Makes `path` and the folders above it that are missing, one at a time. Node's own way of making them all (`recursive`)
 * never returns for a path below a held folder that was deleted meanwhile, so JUNO froze for good (B-693): here it fails.
 */
export function ensureDir(path: string): void {
  if (made(path)) return;
  const above = dirname(path);
  if (above !== path) ensureDir(above);
  ensureWithin(path);
}

/** Makes `path` in the folder it belongs in, and never that one: a journal that was taken away is not begun anew (D-751). */
export function ensureWithin(path: string): void {
  if (!made(path)) throw Object.assign(new Error(`ENOENT: the folder ${path} cannot be made: the folder it belongs in is gone`), { code: "ENOENT" });
}

/** Makes one folder, or finds it there; false when the folder above it is missing. */
function made(path: string): boolean {
  try {
    mkdirSync(path, { mode: 0o700 });
    return true;
  } catch (error: unknown) {
    if (isNotFound(error)) return false;
    if (statSync(path, { throwIfNoEntry: false })?.isDirectory() === true) return true;
    throw error;
  }
}

export function fsyncDir(path: string): void {
  platform().files.syncFolder(path);
}

function writeAll(fd: number, data: Uint8Array): void {
  let offset = 0;
  while (offset < data.length) {
    offset += writeSync(fd, data, offset, data.length - offset);
  }
}

/** Appends to the end of a file (O_APPEND) and flushes it to disk. `flush` false: for a journal that is thrown away (D-791). */
export function appendDurably(path: string, data: string, flush = true): void {
  const fd = platform().files.open(path, "add", 0o600);
  try {
    writeAll(fd, Buffer.from(data, "utf8"));
    if (flush) fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Replaces a file in one step: write a temporary file, flush it, rename it over the target, flush the directory. */
export function replaceDurably(path: string, data: Uint8Array | string, flush = true): void {
  const temporary = `${path}.${String(process.pid)}.tmp`;
  const fd = platform().files.open(temporary, "replace", 0o600);
  try {
    writeAll(fd, typeof data === "string" ? Buffer.from(data, "utf8") : data);
    if (flush) fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  platform().files.replace(temporary, path);
  if (flush) fsyncDir(dirname(path));
}

/** Removes a file and flushes its folder, so the removal survives a power loss. A file that is not there is not an error. */
export function removeDurably(path: string): void {
  rmSync(path, { force: true });
  fsyncDir(dirname(path));
}
