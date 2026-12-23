import { platform } from "../../packages/platform/src/index.js";

/** The machine's real git, where the system keeps it. */
export const GIT = platform().programs.git;
