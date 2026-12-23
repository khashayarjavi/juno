import { type BigIntStats, closeSync, constants, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, realpathSync, writeSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { win32 } from "node:path";
import process from "node:process";
import { type FileIdentity, type FileUse, PLATFORM_CONTRACT, type Platform, type PlatformFiles } from "../contract.js";
import { placesUnder } from "../places.js";
import { told } from "../told.js";

/**
 * The Windows driver (Phase 3A Increment 3A.2; D-682, D-683). Windows has no "never through a link" for a program like
 * JUNO, and no path that follows a folder whatever it is renamed to. So the driver looks before and after: what it opened
 * must be the very file or folder the path names, by the system's own number, with no link on the way; else it refuses.
 */

const here = process.platform === "win32";
const root = process.env["SystemRoot"] ?? "C:\\Windows";
const system = (...parts: string[]): string => win32.join(root, "System32", ...parts);
const machine = here ? await told(system("reg.exe"), ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid", "/reg:64"], /MachineGuid\s+REG_SZ\s+([0-9A-Fa-f-]{36})/) : null;
// Windows counts its own starts here.
const boot = here ? await told(system("reg.exe"), ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters", "/v", "BootId"], /BootId\s+REG_DWORD\s+(0x[0-9A-Fa-f]+)/) : null;

const { O_APPEND, O_CREAT, O_EXCL, O_RDONLY, O_RDWR, O_WRONLY } = constants;
/** libuv's own flag: no other program may open the file while it is held. Windows alone has it. */
const ALONE = 0x10000000;
const FLAGS: Readonly<Record<FileUse, number>> = {
  read: O_RDONLY,
  "read-at-once": O_RDONLY,
  change: O_RDWR,
  add: O_WRONLY | O_APPEND | O_CREAT,
  // Emptied only once it is known to be the file named.
  replace: O_WRONLY | O_CREAT,
  make: O_WRONLY | O_CREAT | O_EXCL,
};

class LinkRefused extends Error {
  readonly code = "ELOOP";
  constructor(path: string) {
    super(`ELOOP: a link, or another file than the one named, open '${path}'`);
  }
}
const look = (path: string): BigIntStats | null => lstatSync(path, { bigint: true, throwIfNoEntry: false }) ?? null;
const same = (a: BigIntStats, b: BigIntStats): boolean => a.dev === b.dev && a.ino === b.ino;
/** Opens `path` when it is no link, and is still what was opened afterwards. */
function opened(path: string, flags: number, mode: number, kind: "file" | "folder"): number {
  const before = look(path);
  if (before?.isSymbolicLink() === true) throw new LinkRefused(path);
  if (kind === "folder" && before !== null && !before.isDirectory()) throw Object.assign(new Error(`ENOTDIR: not a directory, open '${path}'`), { code: "ENOTDIR" });
  const fd = openSync(path, flags, mode);
  try {
    const now = fstatSync(fd, { bigint: true });
    const after = look(path);
    if (after === null || after.isSymbolicLink() || !same(now, after) || (before !== null && !same(now, before))) throw new LinkRefused(path);
    return fd;
  } catch (error: unknown) {
    closeSync(fd);
    throw error;
  }
}

/** The folders this process holds open, and the name each was opened by. */
const folders = new Map<number, string>();
function heldPath(folder: number): string {
  const path = folders.get(folder);
  const now = fstatSync(folder, { bigint: true });
  if (path === undefined) throw new Error("a folder JUNO did not open is not held");
  const named = look(path);
  if (named === null || named.isSymbolicLink() || !same(named, now) || realpathSync.native(path) !== path) throw new LinkRefused(path);
  return path;
}

/** The system's number for a file has more digits than a script's number holds: its lowest 53 bits tell files on one disk apart. */
const identity = (facts: BigIntStats): FileIdentity => ({ dev: Number(BigInt.asUintN(53, facts.dev)), ino: Number(BigInt.asUintN(53, facts.ino)) });

export const files: PlatformFiles = {
  root: win32.parse(root).root,
  nothing: "\\\\.\\NUL",
  open: (path, use, mode = 0o600) => {
    const fd = opened(path, FLAGS[use], mode, "file");
    if (use === "replace") ftruncateSync(fd);
    return fd;
  },
  openFolder: (path) => {
    const fd = opened(path, O_RDONLY, 0, "folder");
    folders.set(fd, realpathSync.native(path));
    return fd;
  },
  held: (folder, name) => (name === undefined ? heldPath(folder) : win32.join(heldPath(folder), name)),
  withNames: (text) => text,
  // Windows writes a folder's own entries down with the file's, and lets nobody flush a folder.
  syncFolder: () => undefined,
  letterCaseRefusals: (paths) => Promise.resolve(folding(paths.map(({ what }) => what))),
  fixedLetterCaseRefusals: (paths) => folding(paths.map(({ what }) => what)),
};
const folding = (what: readonly string[]): string[] => what.map((each) => `${each} is on a system that takes names of another letter case for the same file`);

const isCode = (error: unknown, ...codes: string[]): boolean => error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code);
const sign = (folder: string, name: string): BigIntStats | null => {
  const facts = look(win32.join(folder, name));
  return facts?.isFile() === true ? facts : null;
};

export const windows: Platform = Object.freeze({
  contract: PLATFORM_CONTRACT,
  system: "Windows",
  files,
  // The sign is a file its holder opens for itself alone: Windows refuses every other program while the holder lives.
  liveness: {
    make: (folder: string, shown: string, name: string) => {
      try {
        if (look(win32.join(folder, name)) === null) closeSync(opened(win32.join(folder, name), FLAGS.make, 0o600, "file"));
      } catch (error: unknown) {
        if (!isCode(error, "EEXIST")) return Promise.resolve(`${win32.join(shown, name)} could not be made: ${error instanceof Error ? error.message : String(error)}`);
      }
      return Promise.resolve(sign(folder, name) === null ? `${win32.join(shown, name)} is there but is not an ordinary file` : null);
    },
    hold: (folder: string, name: string) => {
      if (sign(folder, name) === null) return null;
      try {
        const fd = openSync(win32.join(folder, name), O_RDWR | ALONE);
        const facts = fstatSync(fd, { bigint: true });
        const named = sign(folder, name);
        if (named !== null && same(named, facts)) return { fd, pipe: identity(facts) };
        closeSync(fd);
        return null;
      } catch {
        return null;
      }
    },
    held: (folder: string, name: string, recorded: FileIdentity) => {
      const is = (): boolean => {
        const facts = sign(folder, name);
        const now = facts === null ? null : identity(facts);
        return now !== null && now.dev === recorded.dev && now.ino === recorded.ino;
      };
      if (!is()) return null;
      try {
        closeSync(openSync(win32.join(folder, name), O_RDONLY));
        return is() ? false : null;
      } catch (error: unknown) {
        return isCode(error, "EBUSY") && is() ? true : null;
      }
    },
  },
  processes: {
    pid: process.pid,
    hostId: () => (machine === null || hostname() === "" ? null : `${machine}/${hostname()}`),
    bootId: () => boot,
    pidNamespace: () => null,
    isRunning: (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch (error: unknown) {
        return isCode(error, "ESRCH") ? false : isCode(error, "EPERM") ? true : null;
      }
    },
    startTime: () => null,
    accountsOf: (pid: number) => (pid === process.pid ? [-1] : null),
  },
  // Windows has no account numbers of this kind; the person's name is all there is to say.
  accounts: {
    self: { started: -1, acting: -1, group: -1, actingGroup: -1 },
    nameOf: () => userInfo().username,
    inGroup: () => false,
    lists: () => ({ accounts: null, groups: null }),
  },
  programs: Object.freeze({
    git: win32.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Git", "cmd", "git.exe"),
    ssh: system("OpenSSH", "ssh.exe"),
    hash: "/usr/bin/sha256sum",
    list: "/usr/bin/ls",
    print: system("more.com"),
    limit: null,
    refuse: system("choice.exe"),
    containers: "docker",
    searchPath: `${system()};${root}`,
  }),
  service: {
    unit: "juno",
    command: (verb: string) => ["juno", "service", verb],
    logCommand: () => ["juno", "service", "log"],
    launcherCommand: (verb: string) => ["juno", "service", verb],
    asAdministrator: (argv: readonly string[]) => argv,
    findPrograms: () => ["tasklist", "/fi", "imagename eq node.exe"],
    removeFiles: (paths: readonly string[]) => ["del", ...paths],
  },
  confinement: {
    level: "basic",
    how: "nothing but JUNO's own judgement of every call holds an AI program on Windows yet",
    refusal: () => "JUNO does not hold AI programs on Windows yet (Increment 3A.4)",
  },
  secrets: {
    how: "a file in your own profile, which Windows keeps from every other ordinary account",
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
  approval: {
    ways: Object.freeze([
      { id: "hello", key: "JUNO Windows Hello", words: "Windows Hello (your PIN, fingerprint or face)" },
      { id: "device", key: "JUNO device key", words: "JUNO's approval window and Windows' own confirmation (a key Windows keeps for you)" },
      { id: "other", key: null, words: "a signing key set up by hand, not by JUNO Setup" },
    ]),
  },
  places: placesUnder(win32.join(process.env["LOCALAPPDATA"] ?? win32.join(homedir(), "AppData", "Local"), "JUNO"), userInfo().username, win32.join, "node.exe"),
} satisfies Platform);
