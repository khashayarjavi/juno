import { lstatSync } from "node:fs";
import { basename, isAbsolute, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { commandText, platform, quoteArgument } from "../../platform/src/index.js";

export { commandText, displayLine, quoteArgument, quoted, shownName } from "../../platform/src/index.js";

/**
 * THE one place that builds every name a refusal or a remedy gives the operator (operator ruling D-247 item 1): the
 * journal's lock and take-over file, a socket, the journal, a checkpoint store, the anchor pin, the hook service's unit,
 * and every command to run. Each is built from the value the code itself uses, never from a literal and never from a
 * descriptor path:
 *   - a path is the one the code opened (the journal as given, a socket as judged); a path under one of this process's
 *     descriptors (`/proc/self/fd/<n>/…`, how the services hold the journal, D-213) is named by the folder that very
 *     descriptor holds, as the kernel names it (`operatorPath`, and `operatorText` for any text, a Node error included);
 *   - a JUNO command is this copy's own Node (`process.execPath`) and this copy's own `juno.js`, found from where this
 *     module itself was loaded (the build puts both under one `dist`);
 *   - a command never names anything a workspace or the Claude Code user can name (operator ruling D-251): a refusal
 *     about such an entry points to the guide's fixed command instead (`guidePointer`);
 *   - the hook service's unit is `HOOK_SERVICE_UNIT`, the name the guide installs `docs/examples/juno-hook.service`
 *     under (a test pins the two together).
 * Commands are argument vectors; `commandText` writes one for the operator, quoted as a POSIX shell reads it, between
 * backticks. JUNO itself never runs these strings (CLAUDE.md §2 rule 8); a test runs every one as an argument vector.
 */

/** The journal's one-writer lock (D-025, D-064, D-069). */
export const LOCK_FILE = "runner.lock";
/** Held only while a stale lock is cleared, so two runners never clear one lock together (D-243). */
export const TAKEOVER_FILE = "runner.lock.takeover";
/**
 * The journal's liveness pipe (D-270): a named pipe in the journal folder that every lock holder keeps open for reading
 * while it holds the lock. The kernel closes it when the holder dies, in whatever PID namespace it ran.
 */
export const LIVENESS_PIPE = "runner.lock.pipe";
/** The hook service's systemd user unit, as the guide installs it (Part E step 11; `docs/examples/juno-hook.service`). */
export const HOOK_SERVICE_UNIT = platform().service.unit;
/** The `juno` command's entry file and the Slice 1 runner's, under `dist`, as the build lays them out (tsconfig.build.json). */
const JUNO_ENTRY = new URL("../../runner/src/juno.js", import.meta.url);
const RUNNER_ENTRY = new URL("../../runner/src/main.js", import.meta.url);
/** The JUNO commands that hold a journal's lock (D-221, D-243): a test pins this list to the entry-point registry. */
export const LOCK_HOLDING_COMMANDS: readonly (readonly string[])[] = [["hook", "serve"], ["checkpoint", "restore"]];

/**
 * Every descriptor path in `text` (`/proc/self/fd/<n>`, `/proc/<pid>/fd/<n>`, `/dev/fd/<n>`) replaced by the folder the
 * descriptor holds, so no refusal ever names a handle the operator cannot use (D-243, D-247). A descriptor this process
 * no longer holds is said so in words; it is never printed as a path.
 */
export function operatorText(text: string): string {
  return platform().files.withNames(text);
}

/** A path as the operator can use it: absolute, normalised, and never a descriptor path (D-247). */
export function operatorPath(path: string): string {
  return operatorText(isAbsolute(path) ? posix.normalize(path) : path);
}

/** The journal's lock file, named from the journal folder the code opened. */
export function lockFileOf(journal: string): string {
  return join(operatorPath(journal), LOCK_FILE);
}

/** The take-over file beside the lock (D-243). */
export function takeoverFileOf(journal: string): string {
  return join(operatorPath(journal), TAKEOVER_FILE);
}

/** The journal's liveness pipe, as the operator names it (D-270). */
export function livenessPipeOf(journal: string): string {
  return join(operatorPath(journal), LIVENESS_PIPE);
}

/** The name of the user `uid`, as the system has it; `the user with uid <n>` when it has none. */
export function userName(uid: number): string {
  return platform().accounts.nameOf(uid);
}

/** The owner of `path` (not following a final link), by name; null when it cannot be read. */
export function ownerName(path: string): string | null {
  try {
    return userName(lstatSync(path).uid);
  } catch {
    return null;
  }
}

/** `argv` run as root, through `sudo` (D-249). Only ever for a command built from JUNO's own configured values (D-251). */
export function asRootCommand(argv: readonly string[]): readonly string[] {
  return platform().service.asAdministrator(argv);
}

/**
 * The guide a refusal points to when the fix would need a command naming something in a workspace (operator ruling
 * D-251): such a refusal says what is wrong in plain words, names the entry only as an escaped quotation, and points to
 * the guide's section holding the fixed command. A test pins each section's title to the guide's text.
 */
export const OPERATOR_GUIDE = "docs/operator-setup.md";
/** The guide's sections a refusal may point to, by the words of their bold title in "When something goes wrong". */
export const GUIDE_SECTIONS = {
  specialBits: "A refusal names a set-user-ID, set-group-ID or sticky bit in the workspace",
} as const;

/** Where in the guide the fixed command for `section` is: its title, in the guide's "When something goes wrong" part. */
export function guidePointer(section: keyof typeof GUIDE_SECTIONS): string {
  return `see the guide (${OPERATOR_GUIDE}), "When something goes wrong", the item "${GUIDE_SECTIONS[section]}", which holds the command to run; JUNO prints no command that names something in a workspace (D-251)`;
}

/** This copy of JUNO's `juno.js`. */
export function junoEntry(): string {
  return fileURLToPath(JUNO_ENTRY);
}

/** A `juno` command run with this copy's own Node and `juno.js` (never `juno` from a PATH, which the guide does not set). */
export function junoCommand(args: readonly string[]): readonly string[] {
  return [process.execPath, junoEntry(), ...args];
}

/** The hook service's unit, under the user's own systemd (as the runner; Part E step 11). */
export function serviceCommand(verb: "start" | "stop" | "restart" | "status"): readonly string[] {
  return platform().service.command(verb);
}

/** The hook service's last lines of log, under the user's own systemd (as the runner): what says why it stopped (D-552). */
export function serviceLogCommand(): readonly string[] {
  return platform().service.logCommand();
}

/** The agent account's launcher unit, or the tool servers' (system units, D-511, P2-R4): restarted from the operator's admin account (D-564). */
export function launcherServiceCommand(verb: "restart" | "status", which: "agent" | "extension" = "agent"): readonly string[] {
  return platform().service.launcherCommand(verb, which);
}

/** `.` as `[.]`, so the pattern matches the file name but never `pgrep`'s own command line, which holds the pattern. */
const literal = (text: string): string => text.replace(/[\\^$*+?()[\]{}|]/g, "\\$&").replaceAll(".", "[.]");

/**
 * Lists every JUNO process that can hold a journal's lock: `juno.js` running one of `LOCK_HOLDING_COMMANDS`, or the
 * Slice 1 runner. It prints nothing when none runs (exit 1).
 */
export function noJunoProcessCommand(): readonly string[] {
  const juno = literal(basename(junoEntry()));
  const runner = literal(fileURLToPath(RUNNER_ENTRY).split("/").slice(-3).join("/"));
  return platform().service.findPrograms(`${juno} (${LOCK_HOLDING_COMMANDS.map((words) => words.join(" ")).join("|")})|${runner}`);
}

/** Removes exactly these files. */
export function removeCommand(paths: readonly string[]): readonly string[] {
  return platform().service.removeFiles(paths.map(operatorPath));
}

/**
 * The remedy for a file only a JUNO process that is no longer running could have left: check that none runs, then
 * remove exactly these files, as the user that owns them (D-243, D-247).
 */
export function removeIfNoJunoRuns(paths: readonly string[], owner: string | null): string {
  const as = owner === null ? "as the user that owns them" : `as ${owner}`;
  return `if no JUNO process runs on this machine (no service, no checkpoint restore, no runner: ${as}, ${commandText(noJunoProcessCommand())} prints nothing), remove ${paths.length === 1 ? "it" : "them"} ${as}: ${commandText(removeCommand(paths))}`;
}

/**
 * Why a service cannot listen on its socket `path` (`EADDRINUSE`): something is there that the start could not prove
 * left by a JUNO process that is no longer running (a live listener, or a file that is not a socket of this user, D-243).
 */
export function socketInUse(path: string): string {
  return `the socket ${operatorPath(path)} cannot be listened on (EADDRINUSE): something is already there (another process listening on it, or a file that is not a socket this service's user left); ${removeIfNoJunoRuns([path], ownerName(path))}`;
}

/** How a usage line names the `juno` command: this copy's own Node and juno.js, as the operator types them. */
export function junoProgramText(): string {
  return junoCommand([]).map(quoteArgument).join(" ");
}
