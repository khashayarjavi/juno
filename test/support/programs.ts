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
/** Where a test says a program is, in this system's own form: a grant names it, and nothing runs it. */
export const programAt = (name: string): string => (platform().system === "Windows" ? `C:\\Tools\\${name}.exe` : `/usr/bin/${name}`);
/** The command JUNO writes of that program and its words for the system's own shell: PowerShell on Windows (D-706). */
export const written = (name: string, ...words: readonly string[]): string => [...(platform().system === "Windows" ? ["&", `'${programAt(name)}'`] : [programAt(name)]), ...words.map((word) => `'${word}'`)].join(" ");
/** Where a trust level's program is, for a test that runs none: as the level says it, and on Windows at `programAt`. */
export const programOf = (name: string, asWritten: string): string => (platform().system === "Windows" ? programAt(name) : asWritten);
