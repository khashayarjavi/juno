import { foundProgram, npmProgram } from "../programs-found.js";
import { APPROVAL_WAYS } from "../approval-ways.js";
import { closeSync, existsSync, fsyncSync, writeSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { PLATFORM_CONTRACT, type Platform, type PlatformAccounts, type PlatformConfinement, type PlatformPrograms, type PlatformSecrets, type PlatformService } from "../contract.js";
import { socketChannels } from "../posix.js";
import { accounts } from "./accounts.js";
import { isolationRefusal, processUids } from "./agent-account.js";
import { files } from "./files.js";
import { holdPipe, makePipe, pipeHasReader } from "./liveness.js";
import { HOOK_SERVICE_UNIT, INSTALL_LAYOUT } from "./places.js";
import { processes } from "./processes.js";
import { BASIC, foundBox } from "../box/boxed.js";
import { placesUnder } from "../places.js";
import { linuxSetup } from "./setup.js";
import { BUBBLEWRAP, linuxBoxer } from "./box.js";

/**
 * The Linux driver (Phase 3A Increments 3A.1 and 3A.7; P3A-R8: inside WSL too). JUNO is installed for one person, and
 * Linux's own namespaces hold what an AI starts (box.ts, level Strong). The installation of Phase 2, which an
 * administrator made with accounts of their own (R2, D-511; level Medium), runs from its own folder and stays what it is
 * until it is moved (D-729).
 */

/**
 * Whether this is that installation: its code lies where only an administrator puts it (there, or beside it while it is put
 * in place or was the one before); the tests of its accounts name it.
 */
export const withAccounts = (program: string): boolean => ["", ".next", ".previous"].some((which) => program.startsWith(pathToFileURL(`${INSTALL_LAYOUT.code}${which}/`).href)) || process.env["JUNO_TEST_ACCOUNTS"] === "1";
const accountsOfItsOwn = withAccounts(import.meta.url);

const programs: PlatformPrograms = Object.freeze({
  git: "/usr/bin/git",
  gitNothing: "/dev/null",
  ssh: "/usr/bin/ssh",
  hash: "/usr/bin/sha256sum",
  list: "/usr/bin/ls",
  print: "/usr/bin/cat",
  limit: "/usr/bin/prlimit",
  refuse: "/bin/false",
  containers: "docker",
  searchPath: "/usr/bin:/bin",
  // The accounts JUNO makes there have the programs its guide installs; a person has their own, and those JUNO brings.
  find: (name: string, written: string) => (accountsOfItsOwn ? written : foundProgram(name, written, [""])),
  npm: () => npmProgram([""]),
  commandShell: null,
});

/** Where this person's programs keep their data. The variable counts only when it is a whole path, as its standard says. */
const dataHome = (): string => {
  const named = process.env["XDG_DATA_HOME"];
  return named?.startsWith("/") === true ? named : join(homedir(), ".local", "share");
};

const background = (argv: readonly string[]) => ({ argv: ["/usr/bin/setsid", ...argv], through: null });

const ownService: PlatformService = {
  unit: "juno",
  command: (verb) => ["juno", "service", verb],
  logCommand: () => ["juno", "service", "log"],
  launcherCommand: (verb) => ["juno", "service", verb],
  asAdministrator: (argv) => ["sudo", ...argv],
  findPrograms: (pattern) => ["pgrep", "-af", pattern],
  background,
  removeFiles: (paths) => ["rm", ...paths],
};

const service: PlatformService = {
  unit: HOOK_SERVICE_UNIT,
  command: (verb) => (verb === "status" ? ["systemctl", "--user", "status", HOOK_SERVICE_UNIT, "--no-pager"] : ["systemctl", "--user", verb, HOOK_SERVICE_UNIT]),
  logCommand: () => ["journalctl", "--user", "--unit", HOOK_SERVICE_UNIT, "--no-pager", "--lines", "20"],
  launcherCommand: (verb, which) => ["sudo", "systemctl", verb, `juno-${which}-launcher.service`],
  asAdministrator: (argv) => ["sudo", ...argv],
  findPrograms: (pattern) => ["pgrep", "-af", pattern],
  background,
  removeFiles: (paths) => ["rm", ...paths],
};

const confinement: PlatformConfinement = {
  level: "medium",
  how: `every AI program runs as ${INSTALL_LAYOUT.agent}, an account of its own that cannot read JUNO's keys or journal`,
  refusal: (pid, account) => isolationRefusal(processUids(pid), account, accounts.self.started),
  // The launchers of the separate accounts start the programs, and JUNO asks the system about each process (`refusal`).
  find: () => Promise.resolve({ level: confinement.level, how: confinement.how, why: "the AI's programs can use the network, and read files every account of this machine may read", start: null }),
};

// The getters stay getters: which account this program acts as is asked each time.
const ownAccounts: PlatformAccounts = { ...accounts, separate: false };

const ownConfinement: PlatformConfinement = {
  level: "basic",
  how: BASIC,
  refusal: () => "Linux holds an AI's program by its sandbox here, not by an account",
  find: (_parts, scratch) => foundBox(existsSync(BUBBLEWRAP) ? linuxBoxer : `bubblewrap, the program that makes Linux's sandbox, is not installed (${BUBBLEWRAP})`, accounts.self.acting, scratch),
};

const secrets: PlatformSecrets = {
  how: accountsOfItsOwn ? "a file only your JUNO account can read" : "a file only your account can read",
  keep: (path, text) => {
    const fd = files.open(path, "make", 0o600);
    try {
      writeSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  },
};

export const linux: Platform = Object.freeze({
  contract: PLATFORM_CONTRACT,
  system: "Linux",
  files,
  liveness: { make: (folder: string, shown: string, name: string) => makePipe(folder, shown, name), hold: holdPipe, held: pipeHasReader },
  channels: socketChannels(107),
  processes: { ...processes, pid: process.pid },
  accounts: accountsOfItsOwn ? accounts : ownAccounts,
  programs,
  service: accountsOfItsOwn ? service : ownService,
  confinement: accountsOfItsOwn ? confinement : ownConfinement,
  secrets,
  // Under WSL the operator approves on Windows' side of the same machine (D-573, D-585): Linux itself has no such prompt.
  approval: { ways: APPROVAL_WAYS },
  setup: linuxSetup,
  places: accountsOfItsOwn ? INSTALL_LAYOUT : placesUnder(join(dataHome(), "juno"), userInfo().username, join, "node"),
});
