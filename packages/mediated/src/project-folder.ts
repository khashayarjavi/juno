import { lstatSync } from "node:fs";
import { SealedChanges, type SealedWorkspace } from "../../enforcement/src/index.js";
import { type FolderReading, workPathOf } from "../../service/src/index.js";

/**
 * The reading of a folder of a project for the packages' part (Phase 2 Increment 2.2): its files' bytes, read only in the
 * sealed context (D-228), which follows no link and holds the checkpoint's bounds. This process looks only at whether the
 * folder is there; null when it is not.
 */
export function projectFolderReader(sealed: SealedWorkspace): (path: string) => Promise<FolderReading | null> {
  const changes = new SealedChanges(sealed);
  return async (path) => {
    if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return null;
    const work = workPathOf(sealed.workspace, path);
    if (work === null) return { ok: false, reason: "it is outside JUNO's workspace" };
    const scanned = await changes.scan(work, { ignore: [], gitignore: false, known: {}, content: true });
    if (!scanned.ok) return scanned;
    return { ok: true, unread: scanned.uncaptured, files: scanned.files.map(({ path: name, sha256 = "" }) => ({ path: name, bytes: scanned.contents.get(sha256) ?? Buffer.alloc(0) })) };
  };
}
