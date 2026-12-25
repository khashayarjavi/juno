import { type FSWatcher, chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readlinkSync, realpathSync, rmSync, rmdirSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import type { BoxKeeper, Boxer } from "../box/boxed.js";
import { holdsRoot, ledTo, linkNotKept } from "../box/links.js";
import { ownFolder } from "../box/own-folder.js";
import { unheldBoxer } from "../box/unheld.js";
import { markedProcesses } from "./agent-launcher.mjs";
import { files } from "./files.js";

/**
 * Linux's own namespaces, through bubblewrap, which every distribution brings (Phase 3A Increment 3A.7; D-730): a program
 * in a box sees a disk that holds only what it was given, a network that holds only itself, and no process but its own.
 */

/** The system's own program for it, as its distribution installs it: never one found through a search path. */
export const BUBBLEWRAP = "/usr/bin/bwrap";

/** What every program of Linux reads to run at all: the system's own programs, and what they are told of this machine. */
const SYSTEM = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"];
const SETTINGS = ["alternatives", "ca-certificates", "ca-certificates.conf", "debian_version", "fonts", "group", "hosts", "ld.so.cache", "ld.so.conf", "ld.so.conf.d", "locale.alias", "localtime", "nsswitch.conf", "os-release", "passwd", "pki", "protocols", "services", "shells", "ssl", "terminfo", "timezone"].map((name) => `/etc/${name}`);

/**
 * What stands in the place of a kept path that is not there: something of JUNO's that the program may not change, and that
 * git, the operator's own beside it too, reads as if nothing were there. Every other one is an empty folder.
 */
const STAND_INS: Readonly<Record<string, string>> = { config: "", "config.worktree": "", commondir: ".\n" };

/** Where the box's first program finds the places meant (bridge.mjs). */
const MEANT = "/run/juno-meant.json";

/** The stand-ins on the disk, and how many boxes use each: the last one to end takes it away. */
const standing = new Map<string, number>();

const isFolder = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** Linux's own flag for a handle that only says which place it is: it waits for no pipe and needs no right to read. */
const O_PATH = 0o10000000;

/** What one place on the disk is. */
interface Place {
  readonly identity: string;
  readonly kind: "file" | "folder" | "link" | "other";
}

/** Works on what lies at `path` through a handle, so that no program of a box can put something else there meanwhile; refuses a path that a link leads to. */
function atPlace<Result>(path: string, work: (fd: number) => Result): Result {
  const fd = openSync(path, O_PATH | constants.O_NOFOLLOW);
  try {
    if (readlinkSync(files.held(fd)) !== path) throw new Error(`${path} is reached through a link, so JUNO cannot say what a program would get there`);
    return work(fd);
  } finally {
    closeSync(fd);
  }
}

const absent = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** What lies at `path` itself; null when nothing does. */
function placeAt(path: string): Place | null {
  try {
    return atPlace(path, (fd) => {
      const facts = fstatSync(fd);
      return { identity: `${String(facts.dev)}:${String(facts.ino)}`, kind: facts.isSymbolicLink() ? "link" : facts.isDirectory() ? "folder" : facts.isFile() ? "file" : "other" };
    });
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}

/** The whole text of the file at `path`; null for anything else, and for one longer than a stand-in is. */
function shortText(path: string): string | null {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const facts = fstatSync(fd);
    return facts.isFile() && facts.size <= 16 ? readFileSync(fd, "utf8") : null;
  } finally {
    closeSync(fd);
  }
}

function standIn(path: string): void {
  const text = STAND_INS[basename(path)];
  atPlace(dirname(path), (folder) => {
    const at = files.held(folder, basename(path));
    if (text === undefined) mkdirSync(at, { mode: 0o755 });
    else writeFileSync(at, text, { flag: "wx", mode: 0o644 });
  });
}

/** Whether what lies at `path` is only a stand-in, one a JUNO that ended without a word left there among them. */
function isStandIn(path: string): boolean {
  const text = STAND_INS[basename(path)];
  // An empty folder or file could be the operator's own, and one that was left is one git makes too.
  return text !== undefined && text !== "" && placeAt(path)?.kind === "file" && shortText(path) === text;
}

function letGo(path: string): void {
  const left = (standing.get(path) ?? 1) - 1;
  if (left > 0) {
    standing.set(path, left);
    return;
  }
  standing.delete(path);
  try {
    atPlace(dirname(path), (folder) => {
      const at = files.held(folder, basename(path));
      if (isFolder(at)) rmdirSync(at);
      else if (shortText(at) === STAND_INS[basename(path)]) unlinkSync(at);
    });
  } catch {
    // The operator put something of theirs there: it is theirs, and stays.
  }
}

/** Every folder above `path` that is one of `roots` or in one. */
const above = (path: string, roots: readonly string[]): string[] => {
  const folder = dirname(path);
  return folder !== path && roots.some((root) => folder === root || folder.startsWith(`${root}/`)) ? [...above(folder, roots), folder] : [];
};

/** A path as the system itself writes it; one that is not there yet, by its folder. */
const real = (path: string): string => (existsSync(path) || dirname(path) === path ? realpathSync.native(path) : join(real(dirname(path)), basename(path)));

/** What lies at `path`: which file, "nothing", or "closed" where a folder above it lets nobody look, as a held program can make its own. */
const identity = (path: string): string => {
  try {
    const facts = lstatSync(path);
    return `${String(facts.dev)}:${String(facts.ino)}`;
  } catch (error) {
    return absent(error) ? "nothing" : "closed";
  }
};

/**
 * What is refused for `path`: itself; nothing where nothing lies there; what a link leads to; and where nobody can look, the
 * folder that is closed.
 */
const refusedAt = (path: string): readonly string[] => {
  const there = identity(path);
  if (there === "nothing") return [];
  if (there === "closed") return refusedAt(dirname(path));
  return placeAt(path)?.kind === "link" ? [real(path)].filter((target) => existsSync(target)) : [path];
};

/** Of the program JUNO started, the one that is the box's first: with it everything in the box ends, says Linux. */
function firstOf(outer: number): number | null {
  try {
    const [first] = readFileSync(`/proc/${String(outer)}/task/${String(outer)}/children`, "utf8").split(" ");
    return first === undefined || first === "" ? null : Number(first);
  } catch {
    return null;
  }
}

/** When a process started; null when it is over: Linux lets go of a box's first program once all the others are gone. */
function startOf(pid: number): number | null {
  try {
    const { state, start } = statOf(readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
    return state === "Z" ? null : start;
  } catch {
    return null;
  }
}
const statOf = (text: string): { readonly state: string; readonly start: number } => {
  const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
  return { state: fields[0] ?? "", start: Number(fields[19]) };
};

/**
 * Bubblewrap ends a moment before the last program of its box does, so a box is over when its first program is; and a box
 * whose closed files (`paths`) were replaced from outside is ended.
 */
function keeperOf(paths: readonly string[]): BoxKeeper {
  let first: number | null = null;
  let start: number | null = null;
  let unwatch: () => void = () => undefined;
  const know = (pid: number): void => {
    first ??= firstOf(pid);
    start ??= first === null ? null : startOf(first);
  };
  const lives = (): boolean => first !== null && start !== null && startOf(first) === start;
  const was = new Map(paths.map((path) => [path, identity(path)]));
  return {
    opened: (pid, end) => {
      know(pid);
      unwatch = watched(was, end);
    },
    end: (pid) => {
      know(pid);
      if (!lives()) return false;
      try {
        return process.kill(first ?? 0, "SIGKILL");
      } catch {
        return false; // It ended in this moment.
      }
    },
    ended: async () => {
      unwatch();
      while (lives()) await new Promise((resolve) => setTimeout(resolve, 1));
    },
  };
}

/** What every program JUNO starts here is told, held or not. */
const plain = (home: string): Readonly<Record<string, string>> => ({ PATH: [dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(":"), HOME: home, TMPDIR: ownFolder(home, "tmp"), LANG: "C.UTF-8" });

/** Level Basic (D-760). */
export const linuxUnheld = unheldBoxer(plain, (mark) => Promise.resolve(markedProcesses(mark)));

export const linuxBoxer: Boxer = {
  how: "Linux's own sandbox can hold a program an AI starts: of your files it reaches the project's folder and its own, and beside them only the system's and your installed programs",
  endsWhole: true,
  sharesLoopback: false,
  box: (words, _port, cwd, given, { home, write, read, refuse, keep }) => {
    const bin = dirname(process.execPath);
    const writable = [home, ...write].map(real);
    const roots = [home, ...write];
    const inRoot = (path: string): boolean => writable.some((root) => path === root || path.startsWith(`${root}/`));
    // A path in what the box may change is taken as it is named and never where a link leads: a program of an earlier box
    // may have put the link there (3A.7's third review). One outside is JUNO's own.
    const named = (path: string): string => {
      const root = roots.find((each) => path === each || path.startsWith(`${each}/`));
      return root === undefined ? real(path) : join(real(root), path.slice(root.length));
    };
    const inPlace: string[] = [];
    const own: string[] = [];
    const asked = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-ask-")));
    const release = (): void => {
      for (const path of own) letGo(path);
      rmSync(asked, { recursive: true, force: true });
    };
    try {
      // One folder is asked for once: its stand-in is made before the box is, so that nothing is ever open for a moment.
      for (const path of new Set(keep.map(named))) {
        const place = placeAt(path);
        if (place?.kind === "link") {
          // Linux can hold no link in its place, only the folder it lies in; so for each link on the way, and what they lead
          // to in the project, too.
          const { links, end, there } = ledTo(path);
          const loose = [...links.filter((link) => writable.includes(dirname(link))), ...(there || !inRoot(end) ? [] : [end])];
          if (loose.length > 0) throw new Error(linkNotKept(path));
          inPlace.push(...links.map(dirname).filter(inRoot), ...[end].filter(inRoot));
          continue;
        }
        inPlace.push(path);
        if (place === null) standIn(path);
        else if (!standing.has(path) && !isStandIn(path)) continue;
        standing.set(path, (standing.get(path) ?? 0) + 1);
        own.push(path);
      }
      const [closed, closedFolder] = [join(asked, "closed"), join(asked, "closed-folder")];
      writeFileSync(closed, "");
      mkdirSync(closedFolder);
      for (const path of [closed, closedFolder]) chmodSync(path, 0);
      const refused = [...new Set(refuse.map(named).flatMap(refusedAt))].filter((path) => !holdsRoot(path, writable));
      // The later word on a path is the stronger one. A folder above a refused or kept path is held in its place by being a
      // mount itself, which nothing in the box can rename (3A.0's attack).
      const mounts = new Map<string, readonly [string, string]>();
      for (const path of [bin, join(dirname(bin), "lib"), ...read].filter((each) => existsSync(each)).map(named)) mounts.set(path, ["--ro-bind", path]);
      const held = [...refused, ...inPlace].flatMap((each) => above(each, writable));
      for (const path of [...writable, ...held]) mounts.set(path, ["--bind", path]);
      // A kept folder stays read-only all the way down, also where a refused path in it makes a folder of it a mount.
      for (const path of [...inPlace, ...held.filter((each) => inPlace.some((kept) => each.startsWith(`${kept}/`)))]) mounts.set(path, ["--ro-bind", path]);
      for (const path of refused) mounts.set(path, ["--ro-bind", isFolder(path) ? closedFolder : closed]);
      // Bubblewrap finds each place anew, by its name. So the box's first program, JUNO's own, looks whether each is the one
      // meant here, and ends before the held program starts when another box has put something else there meanwhile.
      const meant = Object.fromEntries([...mounts].filter(([path]) => inRoot(path)).map(([path, [, from]]) => {
        const place = placeAt(from);
        if (place === null || place.kind === "link") throw new Error(`${path} was changed while JUNO made the sandbox. Try again`);
        return [path, place.identity];
      }));
      const list = join(asked, "meant.json");
      writeFileSync(list, JSON.stringify(meant));
      const system = SYSTEM.flatMap((path) => {
        const facts = lstatSync(path, { throwIfNoEntry: false });
        return facts === undefined ? [] : facts.isSymbolicLink() ? ["--symlink", readlinkSync(path), path] : ["--ro-bind", path, path];
      });
      return {
        program: BUBBLEWRAP,
        args: [
          ...["--unshare-all", "--new-session", "--die-with-parent", "--cap-drop", "ALL"],
          ...system,
          ...SETTINGS.flatMap((path) => ["--ro-bind-try", path, path]),
          ...["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"],
          ...[...mounts].sort(([a], [b]) => a.length - b.length).flatMap(([path, [how, from]]) => [how, from, path]),
          ...["--ro-bind", list, MEANT],
          ...["--chdir", real(cwd), "--", ...words],
        ],
        env: { ...plain(home), ...given, JUNO_MEANT: MEANT },
        keeper: keeperOf([...refused, ...inPlace]),
        release,
      };
    } catch (error) {
      release();
      throw error;
    }
  },
};

/**
 * Linux closes a file in the box, not its name: when a program outside puts another file in the place of one that is
 * closed there (an editor that saves a secret file), the new one would be open. So the box ends then, at once, and the next
 * is made as the project is by then. Lets go of its watches when called.
 */
function watched(was: ReadonlyMap<string, string>, end: () => void): () => void {
  const paths = [...was.keys()];
  const watches: FSWatcher[] = [];
  const close = (): void => {
    for (const one of watches) one.close();
  };
  try {
    for (const folder of new Set(paths.map((path) => dirname(path)))) {
      const inIt = paths.filter((path) => dirname(path) === folder);
      const look = (): void => {
        if (inIt.some((path) => identity(path) !== was.get(path))) end();
      };
      const one = watch(folder, { persistent: false }, look);
      one.on("error", end);
      watches.push(one);
      look();
    }
  } catch (error) {
    // Linux gives a person so many watches, and programs in a box count too.
    close();
    throw error;
  }
  return close;
}
