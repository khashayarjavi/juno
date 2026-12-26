import { renameSync, unlinkSync } from "node:fs";
import process from "node:process";
import { platform } from "../../platform/src/index.js";
import { type CopySystem, main, readStdin, useSystem } from "./workspace-copy.mjs";

/** The user's own project, reached by the platform's driver. */
export function ownSystem(): CopySystem {
  const files = platform().files;
  return {
    folds: files.folds,
    // A name that is not UTF-8 stays the bytes it is.
    at: (folder, name) => (typeof name === "string" ? files.held(folder, name) : Buffer.concat([Buffer.from(files.held(folder, "x")).subarray(0, -1), name])),
    self: (folder) => files.held(folder),
    root: files.openFolder,
    enter: (folder, name) => files.openFolder(files.held(folder, name)),
    read: (folder, name) => files.open(files.held(folder, name), "read-at-once"),
    // What an ordinary program of the person's makes: their own umask decides.
    make: (folder, name, mode) => {
      if (mode === undefined) return files.open(files.held(folder, name), "make", 0o666);
      const umask = process.umask(0);
      try {
        return files.open(files.held(folder, name), "make", mode);
      } finally {
        process.umask(umask);
      }
    },
    close: files.closeFolder,
    holdBy: files.holdBy,
    patiently: files.patiently,
    rename: renameSync,
    unlink: unlinkSync,
    fixed: false,
  };
}

/**
 * The workspace copy, run by JUNO itself (Phase 3A Increment 3A.3; D-684): the same program the sealed container runs,
 * with the platform's driver in the place of Linux's own ways, for a project in the folder of the person JUNO runs for.
 * `programSealedLauncher` starts it, one process a request, which Node lets touch that folder alone.
 */
export async function runWorkspaceCopy(argv: readonly string[]): Promise<void> {
  useSystem(ownSystem());
  await main(argv, readStdin);
}
