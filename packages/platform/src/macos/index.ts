import { APPROVAL_WAYS } from "../approval-ways.js";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, realpathSync, renameSync, writeSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { PLATFORM_CONTRACT, type Platform, type PlatformFiles } from "../contract.js";
import { holdPipe, makePipe, pipeHasReader } from "../linux/liveness.js";
import { paths, socketChannels } from "../posix.js";
import { placesUnder } from "../places.js";
import { macosSetup } from "./setup.js";
import { foundBox } from "../box/boxed.js";
import { UNHELD } from "../box/unheld.js";
import { foundProgram, npmProgram } from "../programs-found.js";
import { spellingRefusals } from "../stored-names.js";
import { told } from "../told.js";
import { GIT_PROGRAM, macosBoxer, macosUnheld } from "./box.js";

/**
 * The macOS driver (Phase 3A Increment 3A.2; D-682). A folder held open is named by its volume and number (`/.vol`),
 * which stay its own whatever it is renamed to. What holds an AI's program is in box.ts.
 */

const here = process.platform === "darwin";
const machine = here ? await told("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], /"IOPlatformUUID" = "([0-9A-Fa-f-]{36})"/) : null;
const boot = here ? await told("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], /^([0-9A-Fa-f-]{36})\s*$/) : null;

const { O_APPEND, O_CREAT, O_DIRECTORY, O_EXCL, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_RDWR, O_TRUNC, O_WRONLY } = constants;
const FLAGS = {
  read: O_RDONLY | O_NOFOLLOW,
  "read-at-once": O_RDONLY | O_NOFOLLOW | O_NONBLOCK,
  change: O_RDWR | O_NOFOLLOW,
  add: O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW,
  replace: O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW,
  make: O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,
} as const;
const HELD = /\/\.vol\/\d+\/\d+/g;

export const files: PlatformFiles = {
  ...paths,
  folds: true,
  programMark: true,
  heldPaths: Object.freeze(["/.vol/*"]),
  nothing: "/dev/null",
  open: (path, use, mode = 0o600) => openSync(path, FLAGS[use], mode),
  openFolder: (path) => openSync(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW),
  // The descriptor alone holds it here.
  holdBy: () => undefined,
  held: (folder, name) => {
    const { dev, ino } = fstatSync(folder);
    return `/.vol/${String(dev)}/${String(ino)}${name === undefined ? "" : `/${name}`}`;
  },
  withNames: (text) =>
    text.replace(HELD, (held) => {
      try {
        const path = realpathSync.native(held);
        return path.startsWith("/.vol/") ? "(a folder JUNO held open)" : path;
      } catch {
        return "(a folder JUNO held open, which is gone)";
      }
    }),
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
  letterCaseRefusals: (paths) => Promise.resolve(spellingRefusals(paths)),
  // Names always fold here, and the kernel is built for it: nothing can be switched on later.
  fixedLetterCaseRefusals: () => [],
};

const id = (read: (() => number) | undefined): number => read?.() ?? -1;

export const macos: Platform = Object.freeze({
  contract: PLATFORM_CONTRACT,
  system: "macOS",
  files,
  liveness: { make: (folder: string, shown: string, name: string) => makePipe(folder, shown, name), hold: holdPipe, held: pipeHasReader },
  channels: socketChannels(103),
  processes: {
    pid: process.pid,
    bareEnvironment: () => ({}),
    hostId: () => (machine === null || hostname() === "" ? null : `${machine}/${hostname()}`),
    bootId: () => boot,
    pidNamespace: () => null,
    oneNumbering: true,
    isRunning: (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch (error: unknown) {
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        return code === "ESRCH" ? false : code === "EPERM" ? true : null;
      }
    },
    startTime: () => null,
    accountsOf: (pid: number) => (pid === process.pid ? [id(process.getuid), id(process.geteuid)] : null),
  },
  accounts: {
    separate: false,
    self: {
      get started() { return id(process.getuid); },
      get acting() { return id(process.geteuid); },
      get group() { return id(process.getgid); },
      get actingGroup() { return id(process.getegid); },
    },
    nameOf: (account: number) => (account === id(process.getuid) ? userInfo().username : `the user with uid ${String(account)}`),
    inGroup: () => false,
    lists: () => ({ accounts: null, groups: null }),
  },
  programs: Object.freeze({
    git: GIT_PROGRAM,
    gitNothing: "/dev/null",
    ssh: "/usr/bin/ssh",
    hash: "/usr/bin/sha256sum",
    list: "/usr/bin/ls",
    print: "/bin/cat",
    containers: "docker",
    searchPath: "/usr/bin:/bin",
    find: (name: string, written: string) => (name === "git" && existsSync(GIT_PROGRAM) ? GIT_PROGRAM : foundProgram(name, written, [""])),
    npm: () => npmProgram([""]),
    commandShell: null,
  }),
  service: {
    unit: "juno",
    command: (verb: string) => ["juno", "service", verb],
    logCommand: () => ["juno", "service", "log"],
    asAdministrator: (argv: readonly string[]) => argv,
    findPrograms: (pattern: string) => ["pgrep", "-lf", pattern],
    // macOS has no program for this; its own Perl has the call, as the sandbox's first program uses it (D-704).
    background: (argv: readonly string[]) => ({ argv: ["/usr/bin/perl", "-MPOSIX", "-e", "POSIX::setsid(); exec { $ARGV[0] } @ARGV or die $!", ...argv], through: null }),
    removeFiles: (paths: readonly string[]) => ["rm", ...paths],
  },
  confinement: {
    level: "basic",
    how: UNHELD,
    refusal: () => "macOS holds an AI's program by its sandbox, not by an account",
    find: (_parts: string, scratch: string) => foundBox([{ level: "strong", boxer: here ? macosBoxer : "this is not macOS" }], macosUnheld, process.getuid?.() ?? 0, scratch),
  },
  secrets: {
    how: "a file only your account can read",
    keep: (path: string, text: string) => {
      const fd = files.open(path, "make", 0o600);
      try {
        writeSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    },
  },
  approval: { ways: APPROVAL_WAYS },
  setup: macosSetup,
  // Not in "Application Support": a command an AI runs may start only with a path of plain words (D-733).
  places: placesUnder(join(homedir(), "Library", "JUNO"), userInfo().username, join, "node"),
} satisfies Platform);
