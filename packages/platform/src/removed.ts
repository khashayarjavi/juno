import { rm } from "node:fs/promises";

/**
 * Removes the folder of a program that has ended, and says whether it is gone. Windows lets go of such a program's
 * folder up to 0.1 s after it ended; what still stays after 55 tries (5.5 s between them) is an ended program's own
 * folder, which no other program is given: never a reason to stop JUNO's service. The tries are counted here, as Node's
 * own count starts again for every folder within a folder.
 */
export async function folderRemoved(path: string): Promise<boolean> {
  for (let left = 55; ; left -= 1) {
    try {
      await rm(path, { recursive: true, force: true });
      return true;
    } catch {
      if (left === 0) return false;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}
