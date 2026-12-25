import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Where `path` really lies: links on the way are followed now, before the kernel is asked, and never again. What is not there yet keeps its name. */
export function realPlace(path: string): string {
  const rest: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync.native(at), ...rest);
    } catch (error: unknown) {
      // A link that leads nowhere is there, and is no name to write to.
      if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") || lstatSync(at, { throwIfNoEntry: false }) !== undefined || dirname(at) === at) return path;
      rest.unshift(basename(at));
    }
  }
}
