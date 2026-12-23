import { realpathSync } from "node:fs";
import type { NamedPath } from "./contract.js";

/**
 * Letter case where the system takes several spellings of a name for one file (Phase 3A Increment 3A.2; D-683): macOS
 * and Windows. The kernel is safe there because it judges the file, not the spelling: the resolver answers with the name
 * the folder holds. What is left is a rule the operator wrote: it must be spelled as the folder holds it, or it would
 * name nothing the kernel ever sees.
 */
export function spellingRefusals(paths: readonly NamedPath[]): string[] {
  const plain = (path: string): string => path.normalize("NFC").toUpperCase();
  return paths.flatMap(({ what, path }) => {
    let stored: string;
    try {
      stored = realpathSync.native(path);
    } catch {
      return [`${what} ${path} does not exist or cannot be read; on this system it must exist, so that JUNO knows how its name is stored (D-683)`];
    }
    return stored !== path && plain(stored) === plain(path) ? [`${what} is written ${path} and stored as ${stored}; write it as it is stored (D-683)`] : [];
  });
}
