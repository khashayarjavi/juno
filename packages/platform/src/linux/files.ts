import { closeSync, constants, fsyncSync, openSync, readlinkSync, renameSync } from "node:fs";
import { isAbsolute } from "node:path";
import process from "node:process";
import type { FileUse, PlatformFiles } from "../contract.js";
import { paths } from "../posix.js";
import { caseFoldingRefusals, systemFilesystemIo } from "./filesystem.js";
import { superblockRefusals, systemSuperblockIo } from "./superblock.js";

const { O_APPEND, O_CREAT, O_DIRECTORY, O_EXCL, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_RDWR, O_TRUNC, O_WRONLY } = constants;
const FLAGS: Readonly<Record<FileUse, number>> = {
  read: O_RDONLY | O_NOFOLLOW,
  "read-at-once": O_RDONLY | O_NOFOLLOW | O_NONBLOCK,
  change: O_RDWR | O_NOFOLLOW,
  add: O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW,
  replace: O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW,
  make: O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,
};

const DESCRIPTOR = /(?:\/proc\/(?:self|thread-self|\d+)\/fd|\/dev\/fd)\/(\d+)/g;

/** The folder a descriptor of this process holds, as the kernel names it; null when it holds none any more. */
function heldFolder(prefix: string, fd: string): string | null {
  const owner = /^\/proc\/(\d+)\//.exec(prefix)?.[1];
  const at = owner === undefined || Number(owner) === process.pid ? `/proc/self/fd/${fd}` : `/proc/${owner}/fd/${fd}`;
  try {
    const target = readlinkSync(at);
    return isAbsolute(target) && !target.endsWith(" (deleted)") ? target : null;
  } catch {
    return null;
  }
}

export const files: PlatformFiles = {
  ...paths,
  folds: false,
  programMark: true,
  heldPaths: Object.freeze(["/proc/self/fd/*"]),
  nothing: "/dev/null",
  open: (path, use, mode = 0o600) => openSync(path, FLAGS[use], mode),
  openFolder: (path) => openSync(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW),
  // The descriptor alone holds it here.
  holdBy: () => undefined,
  held: (folder, name) => `/proc/self/fd/${String(folder)}${name === undefined ? "" : `/${name}`}`,
  withNames: (text) => text.replace(DESCRIPTOR, (prefix: string, fd: string) => heldFolder(prefix, fd) ?? `(a folder JUNO held open as descriptor ${fd} and has closed)`),
  replace: renameSync,
  patiently: (step) => step(),
  whoHolds: () => Promise.resolve([]),
  syncFolder: (path) => {
    const fd = openSync(path, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  },
  letterCaseRefusals: (paths, options) => caseFoldingRefusals(paths, systemFilesystemIo(), options),
  fixedLetterCaseRefusals: (paths, rerun) => superblockRefusals(paths, systemSuperblockIo(), rerun),
};
