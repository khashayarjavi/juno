import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { platform } from "../../platform/src/index.js";
import type { ContentHash } from "../../contracts/src/index.js";
import { blobFile, journalRoot } from "./layout.js";

/**
 * Destroys the stored bytes of payloads (D-793). The chain covers each payload's digest, never its bytes (spec §3.4.5,
 * D-025), so it verifies as before; the words are gone from the disk. THE only removal from the journal's store: the
 * session layer alone calls it, for the records its own record says were erased.
 */
export function eraseBlobs(root: unknown, refs: Iterable<ContentHash>): void {
  const checked = journalRoot(root);
  const folders = new Set<string>();
  for (const ref of refs) {
    const path = blobFile(checked, ref);
    rmSync(path, { force: true });
    folders.add(dirname(path));
  }
  // The removal is on the disk before this answers: a power loss brings none of the words back.
  for (const folder of folders) {
    try {
      platform().files.syncFolder(folder);
    } catch {
      // A folder that was never there: nothing of it was removed.
    }
  }
}
