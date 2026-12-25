import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";
import { PLATFORM_CONTRACT, PROTECTION_LEVELS, type Platform } from "./contract.js";

/**
 * The platform conformance suite (spec/architecture.md §5.6; Phase 3A Increment 3A.1; D-680): what every driver must do
 * on its own system, proven from the system and never from what the driver says of itself. `folder` is an empty folder of
 * the caller's own, by its real path; the suite leaves its files in it. A driver is used only when every property holds.
 */

export type PlatformProperty = { readonly name: string; readonly run: (platform: Platform, folder: string) => Promise<void> | void };
export type PlatformResult = { readonly name: string; readonly passed: boolean; readonly detail: string };

class Broken extends Error {
  override readonly name = "Broken";
}
function must(holds: boolean, otherwise: string): asserts holds {
  if (!holds) throw new Broken(otherwise);
}
function refused(work: () => number, what: string): void {
  let fd: number;
  try {
    fd = work();
  } catch {
    return;
  }
  closeSync(fd);
  throw new Broken(what);
}
const made = (folder: string, name: string): string => {
  const path = join(folder, name);
  mkdirSync(path);
  return path;
};
/** A link in the way this system lets an ordinary user make one to a folder. */
const link = (target: string, at: string): void => symlinkSync(target, at, "junction");

export const PLATFORM_PROPERTIES: readonly PlatformProperty[] = [
  {
    name: "it names its contract, its system and its level",
    run: (platform) => {
      must(platform.contract === PLATFORM_CONTRACT, `contract ${String(platform.contract)}, not ${String(PLATFORM_CONTRACT)}`);
      must(platform.system !== "", "no name");
      must(PROTECTION_LEVELS.includes(platform.confinement.level) && platform.confinement.how !== "", "no protection level, or none said in words");
      must(platform.secrets.how !== "", "it does not say where a secret is kept");
    },
  },
  {
    name: "a file is opened for exactly the use asked",
    run: ({ files }, folder) => {
      const at = join(made(folder, "uses"), "file");
      refused(() => files.open(at, "read"), "a file that is not there was opened to read");
      refused(() => files.open(at, "change"), "a file that is not there was opened to change");
      const write = (use: "make" | "add" | "replace", text: string): void => {
        const fd = files.open(at, use);
        writeSync(fd, text);
        closeSync(fd);
      };
      write("make", "one");
      refused(() => files.open(at, "make"), "a file already there was made again");
      write("add", " two");
      must(readFileSync(at, "utf8") === "one two", "adding did not write at the end");
      write("replace", "three");
      must(readFileSync(at, "utf8") === "three", "replacing left what was there before");
    },
  },
  {
    name: "no folder is entered through a link",
    run: ({ files }, folder) => {
      const base = made(folder, "links");
      const real = made(base, "real");
      link(real, join(base, "link"));
      closeSync(files.openFolder(real));
      refused(() => files.openFolder(join(base, "link")), "a link to a folder was opened as the folder");
      writeFileSync(join(base, "plain"), "");
      refused(() => files.openFolder(join(base, "plain")), "a file was opened as a folder");
    },
  },
  {
    name: "a folder held open stays that folder when its path is given to another",
    run: ({ files }, folder) => {
      const base = made(folder, "held");
      const first = made(base, "folder");
      writeFileSync(join(first, "mark"), "first");
      const fd = files.openFolder(first);
      try {
        const before = files.held(fd, "mark");
        try {
          renameSync(first, join(base, "moved"));
          writeFileSync(join(made(base, "folder"), "mark"), "second");
        } catch {
          // A system that lets nobody move a held folder keeps the promise too.
        }
        must(readFileSync(before, "utf8") === "first", "the held folder's entry is another folder's");
        const now = lstatSync(`${files.held(fd)}/.`);
        must(now.ino === fstatSync(fd).ino, "the held folder's path names another folder");
        must(!files.withNames(`at ${files.held(fd, "mark")}`).includes(files.held(fd)) || files.held(fd) === first, "a held folder is shown to the operator by a path he cannot use");
      } finally {
        closeSync(fd);
      }
      files.syncFolder(base);
    },
  },
  {
    name: "a file of a held folder can be replaced once the new one holds the folder",
    run: ({ files }, folder) => {
      const base = made(folder, "replaced");
      writeFileSync(join(base, "file"), "old");
      const [outer, inner] = [files.openFolder(base), files.openFolder(base)];
      try {
        writeFileSync(join(base, "new"), "new");
        files.holdBy(inner, "new");
        renameSync(files.held(inner, "new"), files.held(inner, "file"));
        must(readFileSync(files.held(outer, "file"), "utf8") === "new", "the file still holds what it held");
      } finally {
        files.closeFolder(inner);
        files.closeFolder(outer);
      }
    },
  },
  {
    name: "the empty file is empty, and stays so",
    run: ({ files }) => {
      const fd = openSync(files.nothing, constants.O_RDWR);
      writeSync(fd, "something");
      closeSync(fd);
      must(readFileSync(files.nothing, "utf8") === "", "what was written to it is there");
    },
  },
  {
    name: "a name of another letter case is refused, or the system says how it is stored",
    run: async ({ files }, folder) => {
      const base = made(folder, "case");
      writeFileSync(join(base, "Name"), "upper");
      writeFileSync(join(base, "name"), "lower");
      const folds = readFileSync(join(base, "Name"), "utf8") === "lower";
      const refusals = await files.letterCaseRefusals([{ what: "the folder", path: base }]);
      must(!folds || refusals.length > 0 || basename(realpathSync.native(join(base, "nAME"))) === "Name", "a folder whose names fold letter case was accepted, and the system does not say how a name is stored");
    },
  },
  {
    name: "a file keeps the mark that it is a program, or the driver says that none is kept",
    run: ({ files }, folder) => {
      const path = join(made(folder, "program-mark"), "program");
      writeFileSync(path, "");
      chmodSync(path, 0o700);
      const facts = lstatSync(path);
      const marked = (facts.mode & 0o111) !== 0;
      chmodSync(path, 0o600);
      const after = lstatSync(path);
      must((marked && (after.mode & 0o111) === 0) === files.programMark, "the driver says otherwise");
    },
  },
  {
    name: "the sign of life ends with its holder",
    run: async ({ liveness }, folder) => {
      const base = made(folder, "liveness");
      const unmade = await liveness.make(base, base, "sign");
      must(unmade === null, `the sign could not be made: ${unmade ?? ""}`);
      const holding = liveness.hold(base, "sign");
      must(holding !== null, "the sign could not be held");
      try {
        must(liveness.held(base, "sign", holding.pipe) === true, "a held sign is not seen");
        must(liveness.held(base, "sign", { dev: holding.pipe.dev, ino: holding.pipe.ino + 1 }) === null, "another sign was taken for the one recorded");
      } finally {
        closeSync(holding.fd);
      }
      must(liveness.held(base, "sign", holding.pipe) === false, "a sign nobody holds is still seen as held");
    },
  },
  {
    name: "it knows this program among the programs that run",
    run: ({ processes, accounts }) => {
      must(processes.pid === process.pid, "it takes this program for another");
      must(processes.isRunning(process.pid) === true, "this program is not seen as running");
      const start = processes.startTime(process.pid);
      must(start === processes.startTime(process.pid), "when this program started is told differently each time");
      must((start === null) === (processes.pidNamespace() === null), "process numbers are to be trusted, and when this program started is not told");
      must((processes.hostId() ?? "") !== "" && processes.hostId() === processes.hostId(), "the machine is not told");
      must((processes.bootId() ?? "") !== "" && processes.bootId() === processes.bootId(), "the machine's start is not told");
      must(!processes.oneNumbering || processes.pidNamespace() === null, "all processes are numbered in one row, and yet in a namespace");
      must(processes.isRunning(0x3ffffe) !== true, "a program that is not there is seen as running");
      const holds = processes.accountsOf(process.pid);
      must(holds !== null && holds.includes(accounts.self.acting), "this program's own account is not told");
      must(processes.accountsOf(0x7fffffff) === null, "a program that is not there has an account");
      must(accounts.nameOf(accounts.self.acting) !== "", "this account has no name");
    },
  },
  {
    name: "it finds a program where it is, and says so when it is nowhere",
    run: ({ programs, files }) => {
      const node = programs.find("node", process.execPath);
      must(node === process.execPath && files.refusal(node) === null, "it does not find the program JUNO runs on");
      must(process.platform === "linux" || programs.find("juno-no-such-program", "/juno/no/such/program") === null, "it finds a program that is not there");
    },
  },
  {
    name: "a secret is kept from every other account, and never over another file",
    run: ({ secrets, files }, folder) => {
      const at = join(made(folder, "secrets"), "secret");
      secrets.keep(at, "a decoy");
      const fd = files.open(at, "read");
      const facts = fstatSync(fd);
      closeSync(fd);
      must(process.platform === "win32" || (facts.mode & 0o077) === 0, "another account may read it");
      let over = true;
      try {
        secrets.keep(at, "another");
      } catch {
        over = false;
      }
      must(!over, "a secret was written over a file that was there");
    },
  },
  {
    name: "a program under JUNO's own account never serves an engine",
    run: ({ confinement, accounts }) => {
      must(confinement.refusal(process.pid, accounts.self.started) !== null, "JUNO's own process was accepted as an AI's program");
    },
  },
  {
    name: "every way to approve has its words, and one is for a key set up by hand",
    run: ({ approval }) => {
      must(approval.ways.some(({ key }) => key === null), "no way is for a key set up by hand");
      must(new Set(approval.ways.map(({ id }) => id)).size === approval.ways.length && approval.ways.every(({ words }) => words !== ""), "two ways share a name, or one has no words");
    },
  },
];

/** Runs every property; one that fails says why, and the others still run. */
export async function runPlatformConformance(platform: Platform, folder: string): Promise<readonly PlatformResult[]> {
  const results: PlatformResult[] = [];
  for (const [index, { name, run }] of PLATFORM_PROPERTIES.entries()) {
    const own = join(folder, String(index));
    mkdirSync(own);
    try {
      await run(platform, own);
      results.push({ name, passed: true, detail: "" });
    } catch (error: unknown) {
      results.push({ name, passed: false, detail: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
