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
