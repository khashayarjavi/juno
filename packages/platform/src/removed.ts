import { rm } from "node:fs/promises";

/**
 * Removes a folder an ended program worked in, or kept its own files in; whether it is gone. Windows lets go of it up to
 * 0.1 s after the program, and `rmSync` does not try such a folder again, whatever it is told: Node.js tries only one
 * that was not empty (lib/internal/fs/rimraf.js). This tries for 5.5 s in all, over fifty times that. It never throws:
 * what stays is an ended program's own, which no other program is given.
 */
export function folderRemoved(path: string): Promise<boolean> {
  return rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).then(() => true, () => false);
}
