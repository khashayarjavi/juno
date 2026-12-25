/**
 * What stands in the place of a kept path that is not there: something of JUNO's that the program may not change, and that
 * git, the operator's own beside it too, reads as if nothing were there. Every other one is an empty folder.
 */
export const STAND_INS: Readonly<Record<string, string>> = { config: "", "config.worktree": "", commondir: ".\n" };
