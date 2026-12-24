import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** Opens a folder to its own account again; what others may do there stays. */
function opened(folder: string): void {
  const { mode } = lstatSync(folder);
  if ((mode & 0o700) !== 0o700) chmodSync(folder, (mode & 0o777) | 0o700);
}

/**
 * A folder in the one that a box's program has of its own, made where it is not there. A program held there before may have
 * closed it, or put a link or a file in its place: that is taken away, and never followed (3A.7's fourth review). One name
 * and no path: a program held there now could else swap a folder on the way for a link (3A.7's sixth review).
 */
export function ownFolder(home: string, name: string): string {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  opened(home);
  const at = join(home, name);
  const there = lstatSync(at, { throwIfNoEntry: false });
  if (there?.isDirectory() === true) {
    opened(at);
    return at;
  }
  if (there !== undefined) unlinkSync(at);
  mkdirSync(at, { mode: 0o700 });
  return at;
}
