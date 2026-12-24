import { rm } from "node:fs/promises";
import { platform } from "../../packages/platform/src/index.js";

/** The machine's real git, where the system keeps it. */
export const GIT = platform().programs.git;

/** Whether the system keeps a file's mode bits. Where it does not (Windows), who may use a file is where it lies (§5.6). */
export const KEEPS_MODES = platform().files.programMark;
/** The mode a file made with `mode` shows here: Windows shows only whether it may be written. */
export const modeKept = (mode: number): number => (KEEPS_MODES ? mode : (mode & 0o200) === 0 ? 0o444 : 0o666);
/** Whether the system starts a script by its first line (`#!`), as a stand-in for a program is written. */
export const STARTS_SCRIPTS = platform().system !== "Windows";
/** Whether a folder can be moved while a service holds the journal under it. Windows moves none. */
export const HELD_FOLDERS_MOVE = platform().system !== "Windows";
/** Whether the system lets a program in by its group, as the phone's relay is (D-436). Windows has no such groups. */
export const HAS_GROUPS = KEEPS_MODES;
/** Whether the system gives each folder its own letter-case rule and tells of mounts, which D-178 reads (Linux). */
export const JUDGES_MOUNTS = platform().system === "Linux";
/** Whether `..` after a link goes to the link's target's parent, as Linux and macOS take it. JUNO refuses it on Windows. */
export const UP_AFTER_LINK = platform().system !== "Windows";
/** An absolute path outside every test's folders, in this system's own form. */
export const OUTSIDE_FILE = platform().system === "Windows" ? "C:\\Windows\\win.ini" : "/etc/passwd";
/** Where a trust level's program is, for a test that runs none: as the level says it; on Windows as Windows writes one, and `cat` is the one that prints a file there. */
export const programOf = (name: string, asWritten: string): string => (platform().system !== "Windows" ? asWritten : name === "cat" ? platform().programs.print : `C:\\Tools\\${name}.exe`);

/**
 * Removes a test's folder. Windows lets go of a folder an ended program worked in up to 0.1 s after the program, and
 * `rmSync` does not try such a folder again (Node.js, lib/internal/fs/rimraf.js: only one that was not empty); this does.
 */
export function folderRemoved(path: string): Promise<void> {
  return rm(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
}
