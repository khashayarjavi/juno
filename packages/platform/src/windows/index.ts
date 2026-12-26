import { APPROVAL_WAYS } from "../approval-ways.js";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { type BigIntStats, type Stats, closeSync, constants, existsSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeSync } from "node:fs";
import { type Server, Socket, connect } from "node:net";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { type FileIdentity, type FileUse, PLATFORM_CONTRACT, type Platform, type PlatformFiles } from "../contract.js";
import { placesUnder } from "../places.js";
import { windowsSetup } from "./setup.js";
import { foundProgram, npmProgram } from "../programs-found.js";
import { foundBox } from "../box/boxed.js";
import { UNHELD } from "../box/unheld.js";
import { spellingRefusals } from "../stored-names.js";
import { told } from "../told.js";
import { GIT_PROGRAM, mxcProgram, onAnotherDrive, windowsBoxer } from "./box.js";
import { containerBoxer, containerProgram, mayGive, rightsTakenBack, runs, windowsUnheld } from "./container.js";
import { powershellAsWritten, powershellCommand, powershellRun } from "./command.js";

/**
 * The Windows driver (Phase 3A Increment 3A.2; D-682, D-683). Windows has no "never through a link" for a program like
 * JUNO, and no path that follows a folder whatever it is renamed to. So the driver looks before and after: what it opened
 * must be the very file or folder the path names, by the system's own number, with no link on the way; else it refuses.
 */

const env = (name: string): string | undefined => process.env[name];
const here = process.platform === "win32";
const root = env("SystemRoot") ?? "C:\\Windows";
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
function opened(path: string, flags: number, mode: number, kind: "any" | "folder"): number {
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

/**
 * The folders this process holds open: the name each was opened by, and one of its entries held open too. Windows renames
 * no folder while something in it is open, so a held folder that holds anything stays where it is. An empty one can be
 * moved; the look before each use notices.
 */
const folders = new Map<number, { readonly path: string; readonly entry: number | null }>();
function anEntry(folder: string): number | null {
  for (const { name } of readdirSync(folder, { withFileTypes: true })) {
    try {
      return opened(win32.join(folder, name), O_RDONLY, 0, "any");
    } catch {
      // A link, or one that somebody holds for himself: the next.
    }
  }
  return null;
}
function heldPath(folder: number): string {
  const path = folders.get(folder)?.path;
  const now = fstatSync(folder, { bigint: true });
  if (path === undefined) throw new Error("a folder JUNO did not open is not held");
  const named = look(path);
  if (named === null || named.isSymbolicLink() || !same(named, now) || realpathSync.native(path) !== path) throw new LinkRefused(path);
  return path;
}

/** The system's number for a file has more digits than a script's number holds: its lowest 53 bits tell files on one disk apart. */
const identity = (facts: BigIntStats): FileIdentity => ({ dev: Number(BigInt.asUintN(53, facts.dev)), ino: Number(BigInt.asUintN(53, facts.ino)) });

/** Names Windows gives to devices, in any folder and with any ending. */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:[ .:].*)?$/i;
const parts = (path: string): string[] => path.slice(3).split(/[\\/]/);
/** Only `C:\folder\name`: Windows reads every other form as something else than it says (a device, a share, another folder, another name). */
function refusal(path: string): string | null {
  const said = JSON.stringify(path);
  if (!/^[A-Za-z]:[\\/]/.test(path)) return `${said} does not start with a drive, like C:\\`;
  const names = parts(path);
  for (const [index, name] of names.entries()) {
    if (name === "" && index === names.length - 1) continue;
    if (name === "" || name === "." || name === "..") continue;
    if (DEVICE.test(name)) return `${said} holds a name Windows keeps for a device (${name})`;
    if (/[<>:"|?*]/.test(name) || [...name].some((sign) => sign < " ")) return `${said} holds a character Windows allows in no name, or reads as something else`;
    if (/[ .]$/.test(name)) return `${said} holds a name that ends in a dot or a space, which Windows drops`;
  }
  return null;
}
/** A word that names no drive is taken from the folder it is used in, unless Windows, or the shell, would take it from elsewhere. */
function formRefusal(text: string): string | null {
  if (/^[A-Za-z]:[\\/]/.test(text)) return refusal(text);
  const said = JSON.stringify(text);
  if (/^[A-Za-z]:/.test(text)) return `${said} starts with a drive letter and no \\ after it`;
  if (/^[\\/]/.test(text)) return `${said} starts with ${text.slice(0, 1)} and names no drive`;
  return text.includes("\\") ? `${said} holds a backslash` : null;
}
const top = (path: string): string => path.slice(0, 1).toUpperCase();
const under = (path: string, folder: string): string | null => {
  const [way, from] = [parts(path).filter((name) => name !== ""), parts(folder).filter((name) => name !== "")];
  return top(path) === top(folder) && from.every((name, index) => way[index] === name) ? way.slice(from.length).join("/") : null;
};
const fold = (path: string): string => path.toUpperCase();
const inside = (path: string, folder: string | undefined): boolean => folder !== undefined && folder !== "" && under(fold(path), fold(folder)) !== null;

export const files: PlatformFiles = {
  refusal,
  formRefusal,
  formRule: "JUNO cannot be sure which file Windows would open. Write a full path like C:\\folder\\file, or a name inside the project with / (D-173, D-683)",
  names: (path) => parts(path).filter((name) => name !== ""),
  within: under,
  // Windows keeps a person's own folder from every other ordinary person, and its own from all but an administrator.
  // JUNO reads no access list: anything elsewhere counts as open to all.
  holder: (path, { mode }) => {
    const readOnly = (mode & 0o200) === 0;
    if (inside(path, root) || inside(path, env("ProgramFiles"))) return { uid: ADMINISTRATORS, mode: 0o755 };
    return inside(path, homedir()) || inside(path, tmpdir()) ? { uid: PERSON, mode: (readOnly ? 0o400 : 0o600) | ((mode & 0o170000) === 0o040000 ? 0o100 : 0) } : { uid: OTHERS, mode: 0o777 };
  },
  writable: (path) => {
    const facts = lstatSync(path, { throwIfNoEntry: false });
    return facts !== undefined && files.holder(path, facts).uid !== ADMINISTRATORS && (facts.mode & 0o200) !== 0;
  },
  top: (path) => win32.parse(path).root,
  folds: true,
  programMark: false,
  heldPaths: Object.freeze([]),
  nothing: "\\\\.\\NUL",
  open: (path, use, mode = 0o600) => {
    const fd = opened(path, FLAGS[use], mode, "any");
    if (use === "replace") ftruncateSync(fd);
    return fd;
  },
  openFolder: (path) => {
    const fd = opened(path, O_RDONLY, 0, "folder");
    const real = realpathSync.native(path);
    folders.set(fd, { path: real, entry: anEntry(real) });
    return fd;
  },
  closeFolder: (folder) => {
    const entry = folders.get(folder)?.entry ?? null;
    folders.delete(folder);
    if (entry !== null) closeSync(entry);
    closeSync(folder);
  },
  holdBy: (folder, name) => {
    const path = heldPath(folder);
    for (const [fd, held] of folders) {
      if (held.path !== path) continue;
      const entry = opened(win32.join(path, name), O_RDONLY, 0, "any");
      if (held.entry !== null) closeSync(held.entry);
      folders.set(fd, { path, entry });
    }
  },
  held: (folder, name) => (name === undefined ? heldPath(folder) : win32.join(heldPath(folder), name)),
  withNames: (text) => text,
  replace: (from, to) => files.patiently(() => renameSync(from, to)),
  patiently: (step) => {
    for (const until = Date.now() + HELD_MS; ; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)) {
      try {
        return step();
      } catch (error: unknown) {
        if (!isCode(error, "EPERM", "EACCES", "EBUSY") || Date.now() >= until) throw error;
      }
    }
  },
  whoHolds: (path) => whoHolds(path),
  // Windows writes a folder's own entries down with the file's, and lets nobody flush a folder.
  syncFolder: () => undefined,
  letterCaseRefusals: (paths) => Promise.resolve(spellingRefusals(paths)),
  // Names always fold here, and the kernel is built for it: nothing can be switched on later.
  fixedLetterCaseRefusals: () => [],
};
/** How long a virus scanner or an indexer may keep a new file from its place: a fifth of the 25 s the hook waits for JUNO's answer. */
const HELD_MS = 5_000;
/** How long Windows may take to name who holds a file: it compiles the question first; then nobody is named. */
const NAMING_MS = 20_000;
const powershell = (): string => win32.join(system(), "WindowsPowerShell", "v1.0", "powershell.exe");
const ownScript = (name: string): readonly string[] => ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL(`../../../../scripts/windows/${name}`, import.meta.url))];
const whoHolds = (path: string): Promise<readonly string[]> =>
  new Promise((resolve) => {
    execFile(powershell(), [...ownScript("juno-holders.ps1"), path], { windowsHide: true, timeout: NAMING_MS }, (error, stdout) => {
      resolve(error === null ? stdout.split(/\r?\n/).map((name) => name.trim()).filter((name) => name !== "") : []);
    });
  });
/** JUNO's own numbers for who a file belongs to, since Windows has none. */
const ADMINISTRATORS = 0, PERSON = 1, OTHERS = 2;

const isCode = (error: unknown, ...codes: string[]): boolean => error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code);
const sign = (folder: string, name: string): BigIntStats | null => {
  const facts = look(win32.join(folder, name));
  return facts?.isFile() === true ? facts : null;
};

const newPipe = (): string => `\\\\.\\pipe\\juno-${randomBytes(24).toString("hex")}`;
/**
 * The pipe the file at `path` names. When there is no such file, a new name, which nobody can have taken: the caller hears
 * that nobody listens, as with any channel. A file that is there and cannot be read, or holds something else, throws: it
 * says nothing about who listens.
 */
function pipeAt(path: string): string {
  let fd: number;
  try {
    fd = files.open(path, "read");
  } catch (error: unknown) {
    if (isCode(error, "ENOENT")) return newPipe();
    throw error;
  }
  try {
    const pipe = readFileSync(fd, "utf8");
    if (!/^\\\\\.\\pipe\\juno-[0-9a-f]{48}$/.test(pipe)) throw new Error(`${path} is not a channel of JUNO's`);
    return pipe;
  } finally {
    closeSync(fd);
  }
}
function connected(path: string): Socket {
  try {
    return connect(pipeAt(path));
  } catch (error: unknown) {
    return new Socket().destroy(error instanceof Error ? error : new Error(String(error)));
  }
}

const base = win32.join(env("LOCALAPPDATA") ?? win32.join(homedir(), "AppData", "Local"), "JUNO");
/** What JUNO gave its containers, until it is taken back. */
const ledgers = win32.join(base, "containers");

export const windows: Platform = Object.freeze({
  contract: PLATFORM_CONTRACT,
  system: "Windows",
  files,
  // The sign is a file its holder opens for itself alone: Windows refuses every other program while the holder lives.
  liveness: {
    make: (folder: string, shown: string, name: string) => {
      try {
        if (look(win32.join(folder, name)) === null) closeSync(opened(win32.join(folder, name), FLAGS.make, 0o600, "any"));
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
  // A named pipe, which Windows lets only this person's programs, and administrators, both read and write; whoever makes
  // it first owns its name, so the name is new and random, and the file at the channel's path holds it.
  channels: {
    listen: (server: Server, path: string) =>
      new Promise<void>((resolve, reject) => {
        const pipe = newPipe();
        server.once("error", reject);
        try {
          const fd = files.open(path, "make", 0o600);
          writeSync(fd, pipe);
          closeSync(fd);
        } catch (error: unknown) {
          server.off("error", reject);
          reject(isCode(error, "EEXIST") ? Object.assign(new Error(`listen EADDRINUSE: address already in use ${path}`), { code: "EADDRINUSE" }) : error instanceof Error ? error : new Error(String(error)));
          return;
        }
        server.once("close", () => rmSync(path, { force: true }));
        server.listen(pipe, () => {
          server.off("error", reject);
          resolve();
        });
      }),
    connect: connected,
    address: pipeAt,
    is: (facts: Stats) => facts.isFile(),
    left: (error: Error) => isCode(error, "ENOENT", "ECONNREFUSED"),
    longest: null,
  },
  processes: {
    pid: process.pid,
    bareEnvironment: () => ({ SystemRoot: root }),
    hostId: () => (machine === null || hostname() === "" ? null : `${machine}/${hostname()}`),
    bootId: () => boot,
    pidNamespace: () => null,
    oneNumbering: true,
    isRunning: (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch (error: unknown) {
        return isCode(error, "ESRCH") ? false : isCode(error, "EPERM") ? true : null;
      }
    },
    startTime: () => null,
    accountsOf: (pid: number) => (pid === process.pid ? [PERSON] : null),
  },
  // Windows has no account numbers of this kind; the person's name is all there is to say.
  accounts: {
    separate: false,
    self: { started: PERSON, acting: PERSON, group: PERSON, actingGroup: PERSON },
    nameOf: (account: number) => (account === PERSON ? userInfo().username : account === ADMINISTRATORS ? "Administrators" : "another person"),
    inGroup: () => false,
    lists: () => ({ accounts: null, groups: null }),
  },
  programs: Object.freeze({
    git: GIT_PROGRAM,
    // Git for Windows takes this name for itself, and cannot open the empty device by its full name.
    gitNothing: "/dev/null",
    ssh: system("OpenSSH", "ssh.exe"),
    hash: "/usr/bin/sha256sum",
    list: "/usr/bin/ls",
    print: system("more.com"),
    containers: "docker",
    searchPath: `${system()};${root}`,
    find: (name: string, written: string) => (name === "git" && existsSync(GIT_PROGRAM) ? GIT_PROGRAM : win32.parse(written).root.length === 3 && existsSync(written) ? written : foundProgram(name, "", [".exe", ".cmd", ".bat"], env("PATH") ?? env("Path"), ";")),
    npm: () => npmProgram([".cmd"], env("PATH") ?? env("Path"), ";"),
    commandShell: { name: "PowerShell", program: powershell(), write: powershellCommand, asWritten: powershellAsWritten, run: powershellRun },
  }),
  service: {
    unit: "juno",
    command: (verb: string) => ["juno", "service", verb],
    logCommand: () => ["juno", "service", "log"],
    asAdministrator: (argv: readonly string[]) => argv,
    findPrograms: () => ["tasklist", "/fi", "imagename eq node.exe"],
    // Node.js ends what it started when it ends itself: juno-background.ps1 stands between.
    background: (argv: readonly string[]) => ({ argv: [powershell(), ...ownScript("juno-background.ps1"), ...argv], through: "starter" as const }),
    removeFiles: (paths: readonly string[]) => ["del", ...paths],
  },
  confinement: {
    level: "basic",
    how: UNHELD,
    refusal: () => "Windows holds an AI's program by its own process isolation, not by an account",
    find: async (parts: string, scratch: string) => {
      const [program, own] = [mxcProgram(parts), containerProgram(parts)];
      await rightsTakenBack(own, ledgers);
      return foundBox([
        {
          level: "strong",
          boxer: here && existsSync(program) ? windowsBoxer(program) : "Microsoft's program that asks Windows to hold others is not installed",
          // Microsoft's keeps git from every drive but Windows' own (D-773).
          ...(here && existsSync(own) ? { beside: { boxer: containerBoxer(own, ledgers), serves: async (cwd, closed) => onAnotherDrive(cwd) && (await mayGive(own, [cwd, ...closed])), how: "A project on another drive than Windows' own is held by JUNO's own container instead, where git can work, if you may change the rights on its folder and on the files JUNO closes in it: JUNO lets that one container in, and takes it back when it stops" } } : {}),
        },
        { level: "strong", boxer: here && existsSync(own) ? containerBoxer(own, ledgers) : "JUNO's own program that holds others is not installed" },
      ], windowsUnheld(await runs(own) ? own : null), 0, scratch);
    },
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
  approval: { ways: APPROVAL_WAYS },
  setup: windowsSetup,
  places: placesUnder(base, userInfo().username, win32.join, "node.exe"),
} satisfies Platform);
