/** What starts a program by its name, found as the machine finds it, on a system whose shell reads POSIX words (D-764). */
export const BY_NAME = "/usr/bin/env";

/** Words of a command, in any system's shell, that start another program named after them, wherever among their words it stands (D-764). */
export const PROGRAM_STARTERS: ReadonlySet<string> = new Set(
  "env command exec xargs nohup time timeout nice ionice stdbuf setsid watch find parallel busybox sudo doas sh bash dash zsh start start-process call then do else if while ! &".split(" "),
);
