import { platform } from "../../packages/platform/src/index.js";

/** The machine's real git, where the system keeps it. */
export const GIT = platform().programs.git;

/** Whether the system keeps a file's mode bits. Where it does not (Windows), who may use a file is where it lies (§5.6). */
export const KEEPS_MODES = platform().files.programMark;
/** The mode a file made with `mode` shows here: Windows shows only whether it may be written. */
export const modeKept = (mode: number): number => (KEEPS_MODES ? mode : (mode & 0o200) === 0 ? 0o444 : 0o666);
