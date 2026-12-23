import { closeSync, fsyncSync, writeSync } from "node:fs";
import process from "node:process";
import { PLATFORM_CONTRACT, type Platform, type PlatformConfinement, type PlatformPrograms, type PlatformSecrets, type PlatformService } from "../contract.js";
import { socketChannels } from "../posix.js";
import { accounts } from "./accounts.js";
import { isolationRefusal, processUids } from "./agent-account.js";
import { files } from "./files.js";
import { holdPipe, makePipe, pipeHasReader } from "./liveness.js";
import { HOOK_SERVICE_UNIT, INSTALL_LAYOUT } from "./places.js";
import { processes } from "./processes.js";

/**
 * The Linux driver (Phase 3A Increment 3A.1): what JUNO does on Linux today, inside WSL too, moved behind the contract
 * and unchanged. Its confinement is level Medium: the separate accounts of R2 (D-511) and P2-R4.
 */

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
});

const service: PlatformService = {
  unit: HOOK_SERVICE_UNIT,
  command: (verb) => (verb === "status" ? ["systemctl", "--user", "status", HOOK_SERVICE_UNIT, "--no-pager"] : ["systemctl", "--user", verb, HOOK_SERVICE_UNIT]),
  logCommand: () => ["journalctl", "--user", "--unit", HOOK_SERVICE_UNIT, "--no-pager", "--lines", "20"],
  launcherCommand: (verb, which) => ["sudo", "systemctl", verb, `juno-${which}-launcher.service`],
  asAdministrator: (argv) => ["sudo", ...argv],
  findPrograms: (pattern) => ["pgrep", "-af", pattern],
  removeFiles: (paths) => ["rm", ...paths],
};

const confinement: PlatformConfinement = {
  level: "medium",
  how: `every AI program runs as ${INSTALL_LAYOUT.agent}, an account of its own that cannot read JUNO's keys or journal`,
  refusal: (pid, account) => isolationRefusal(processUids(pid), account, accounts.self.started),
  // The launchers of the separate accounts start the programs, and JUNO asks the system about each process (`refusal`).
  find: () => Promise.resolve({ level: confinement.level, how: confinement.how, why: "the AI's programs can use the network, and read files every account of this machine may read", start: null }),
};

const secrets: PlatformSecrets = {
  how: "a file only your JUNO account can read",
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
  accounts,
  programs,
  service,
  confinement,
  secrets,
  // Under WSL the operator approves on Windows' side of the same machine (D-573, D-585): Linux itself has no such prompt.
  approval: {
    ways: Object.freeze([
      { id: "hello", key: "JUNO Windows Hello", words: "Windows Hello (your PIN, fingerprint or face)" },
      { id: "device", key: "JUNO device key", words: "JUNO's approval window and Windows' own confirmation (a key Windows keeps for you)" },
      { id: "other", key: null, words: "a signing key set up by hand, not by JUNO Setup" },
    ]),
  },
  places: INSTALL_LAYOUT,
});
