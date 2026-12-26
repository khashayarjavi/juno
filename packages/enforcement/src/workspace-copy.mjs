// The sealed workspace copy (operator ruling of 2026-11-20 on PR #60, item 1; DECISIONS.md D-228).
//
// This module is the only code that reads a hook workspace's files into a checkpoint, judges whether a checkpoint could
// be restored, or writes a checkpoint back. JUNO runs it in a fresh container (packages/enforcement/src/host-restore.ts,
// `dockerSealedLauncher`): rootless, as the runner's own host identity with every capability dropped and no new
// privileges, no network, a read-only image, and one mount: the workspace (read-only unless it restores). Its input
// (a checkpoint's manifest and bytes) arrives on standard input and its output leaves on standard output, so neither
// the checkpoint store nor anything else of the runner's is mounted. A link planted in the workspace, a name swapped
// while it is read, or a path handed to it can therefore reach only the workspace itself and the image's own public
// files: nothing the Claude Code user cannot reach already.
//
// What it accepts from a workspace (item 2): regular files (their names and their bytes) and folders. Never a symbolic
// link, a device, a FIFO or a socket; never a set-user-ID, set-group-ID or sticky bit; never a file with a second name
// (a hard link); never a folder on another file system or one the runner could not read, change and enter. Anything
// else refuses the checkpoint, so the workspace is not reversible (D-221). A restore writes fixed modes: every file it
// writes is FILE_MODE and every folder it owns DIR_MODE, whatever the workspace held.
//
// How it undoes (operator ruling 2 of 2026-11-20 on D-233, DECISIONS.md D-234): it never walks or deletes what the
// session made. One rename moves the session's folder as it stands aside, whole, to a name beside it (kept for the
// operator, never removed by JUNO), and the folder is made again from the checkpoint. So the undo's cost is the
// checkpoint's (at most its `limits`), and nothing the folder holds (its size, its depth, a
// mount, a link, a locked or sticky folder) can stop it; `undoRefusals` judges the only things that can.
//
// Even in the container every step is taken relative to an open folder handle and never follows a link (D-221, D-227):
// each folder is opened O_DIRECTORY | O_NOFOLLOW from the handle above it, every file O_NOFOLLOW, the entry opened
// must be the one listed, and files are created O_CREAT | O_EXCL | O_NOFOLLOW (never written in place). No shell.
//
// It imports only node's own modules, so its text runs as it is: `node --input-type=module -e <text>` plus SEALED_MAIN.

import { Buffer } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import { accessSync, closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeSync } from "node:fs";
import process from "node:process";

/** The mode every file a restore writes gets: read and write for the runner and, through the access list's mask, for juno-agent. */
export const FILE_MODE = 0o660;
/** The mode every folder a restore owns gets: read, write and enter for the runner and, through the mask, for juno-agent. */
export const DIR_MODE = 0o770;
/**
 * The bounds of a checkpoint (D-136's, registered parameters since Increment 1.10, D-559): `entries`, the most files and
 * folders one checkpoint or capture lists; `bytes`, the most file bytes one keeps. Every request JUNO sends names them
 * (`limits`), from the parameters `checkpoint.max_entries` and `checkpoint.max_bytes`; this program holds no value of
 * its own, so a request that names none is refused before anything is read.
 */
let limits = null;
/** Sets the bounds this run judges by (the request's `limits`; tests set them directly). Throws when they are not two positive whole numbers. */
export function setLimits(value) {
  const ok = (n) => Number.isSafeInteger(n) && n > 0;
  if (value === null || typeof value !== "object" || !ok(value.entries) || !ok(value.bytes)) throw new Refusal("the request names no checkpoint bounds (limits: entries and bytes)");
  limits = { entries: value.entries, bytes: value.bytes };
}
const bound = () => {
  if (limits === null) throw new Refusal("no checkpoint bounds were given");
  return limits;
};

const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const FILE_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY;
// A name is a string when JUNO wrote it (a manifest's, always valid UTF-8) and a Buffer when it was read from a folder:
// folders are listed as bytes, so a name that is not valid UTF-8 is acted on as the bytes it is, never as a string node
// would have changed (review round 7 on PR #61, D-231).
/**
 * How this program reaches folders and files. In the sealed container it is Linux's own way, and the modes it gives are
 * the fixed ones. When JUNO runs it itself (`workspace-run.mjs`, Phase 3A Increment 3A.3, D-684), the platform's driver
 * takes its place (`useSystem`), and what it makes gets the modes the user's own files have.
 *   folds   the system may take two spellings of a name for one file
 *   make    makes a file that is not there yet; with the mode of the file it takes the place of, when it takes one's
 *   patiently  a step that another program can stand in the way of for a moment, done again for a short time where the system has that (D-745, D-767)
 *   rename, unlink  how an undo gives a file another name and takes one away
 *   holdBy  a folder is held by this entry of it from now on, where the system needs one: any other can be replaced
 */
let system = {
  folds: false,
  at: (fd, name) => (typeof name === "string" ? `/proc/self/fd/${String(fd)}/${name}` : Buffer.concat([Buffer.from(`/proc/self/fd/${String(fd)}/`), name])),
  self: (fd) => `/proc/self/fd/${String(fd)}`,
  root: (path) => openSync(path, DIR_FLAGS),
  enter: (fd, name) => openSync(at(fd, name), DIR_FLAGS),
  read: (fd, name) => openSync(at(fd, name), FILE_FLAGS),
  make: (fd, name) => openSync(at(fd, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600),
  close: closeSync,
  holdBy: () => undefined,
  patiently: (step) => step(),
  rename: renameSync,
  unlink: unlinkSync,
  fixed: true,
};
export function useSystem(own) {
  system = own;
}
const at = (fd, name) => system.at(fd, name);
const self = (fd) => system.self(fd);
const close = (fd) => system.close(fd);
/** Makes a folder nobody else may enter while it is filled, or, in the user's own project, an ordinary one of his. */
const makeFolder = (fd, name) => mkdirSync(at(fd, name), system.fixed ? 0o700 : 0o777);
const settleFolder = (fd) => void (system.fixed && fchmodSync(fd, DIR_MODE));
/** The mode of a file just made: the fixed one, or, in the user's own project, what his files get. */
const settleFile = (fd) => void (system.fixed && fchmodSync(fd, FILE_MODE));
const user = () => process.geteuid?.() ?? 0;
const namesIn = (fd) => readdirSync(self(fd), { encoding: "buffer" }).sort(Buffer.compare);
/** The name as a string when its bytes are valid UTF-8 (and so recorded exactly), else null. */
const utf8 = (bytes) => {
  const text = bytes.toString("utf8");
  return Buffer.from(text, "utf8").equals(bytes) ? text : null;
};
const nameOf = (bytes) => utf8(bytes) ?? `<bytes ${bytes.toString("hex")}>`;
const code = (error) => (error !== null && typeof error === "object" && typeof error.code === "string" ? error.code : "error");
const plain = (name) => name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\0");
const shown = (rel) => (rel === "" ? "the workspace root" : JSON.stringify(rel));
const octal = (mode) => (mode & 0o7777).toString(8);
const kindOf = (stats) =>
  stats.isDirectory() ? "folder" : stats.isFile() ? "file" : stats.isSymbolicLink() ? "symbolic link" : stats.isFIFO() ? "FIFO" : stats.isSocket() ? "socket" : stats.isCharacterDevice() || stats.isBlockDevice() ? "device" : "entry of an unknown kind";

class Refusal extends Error {}
/**
 * What a failure says (round 3 of PR #66, D-248): a refusal this program wrote, which names entries only by their path
 * from the workspace root, through JSON; never Node's own text, which names this process's descriptor paths.
 */
const said = (error) => (error instanceof Refusal ? error.message : `a step failed (${code(error)})`);
const entryName = (path) => (path === null ? "an entry whose name is not valid UTF-8" : path === "" ? "the session's folder" : JSON.stringify(path));

/** The kernel's own answer (access(2), access lists included): may this process read, change and enter the folder? */
export function kernelMayChange(folder) {
  try {
    accessSync(folder, constants.R_OK | constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// The sealed program knows neither the host's path of the workspace nor its user names. Each entry refused for such a
// bit is collected here, as its path from the workspace root, and returned in its own field of the answer (`bits`);
// the host writes the remedy's command from that field, never from any text (round 3 of PR #66, D-248).
export const bitEntries = new Set();
const bitsRefusal = (rel, mode) => {
  bitEntries.add(rel);
  return bitsText(rel, mode);
};
const bitsText = (rel, mode) =>
  `${shown(rel)} has a set-user-ID, set-group-ID or sticky bit (mode ${octal(mode)}), which JUNO never takes from a workspace and never recreates; remove the bit as its owner, then try again (D-223, D-225, D-228)`;

/** Why the folder at `fd` stops a checkpoint or a restore, or null. */
function folderRefusal(fd, rel, top, mayChange) {
  const stats = fstatSync(fd);
  if (stats.dev !== top.dev) return `${shown(rel)} is on another file system (a mount inside the workspace); it is refused, never partly copied or restored`;
  if ((stats.mode & 0o7000) !== 0) return bitsRefusal(rel, stats.mode);
  if (!mayChange(self(fd))) return `juno-runner cannot read, change and enter ${shown(rel)}: give it the guide's access list on the workspace (D-221)`;
  return null;
}

/**
 * Opens the workspace root `root` (a path under /work) below the open folder `baseFd` that stands for /work, one
 * component at a time, never following a link. The caller closes the handle it gets.
 */
export function openRootAt(baseFd, root) {
  if (root !== "/work" && !root.startsWith("/work/")) return { ok: false, reason: "the folder JUNO named is not inside the workspace" };
  const parts = root === "/work" ? [] : root.slice("/work/".length).split("/");
  if (!parts.every(plain)) return { ok: false, reason: "the folder JUNO named is not a plain path" };
  let fd;
  try {
    fd = system.enter(baseFd, ".");
  } catch (error) {
    return { ok: false, reason: `the workspace cannot be opened as a folder (${code(error)})` };
  }
  for (const part of parts) {
    let next;
    try {
      next = system.enter(fd, part);
    } catch (error) {
      close(fd);
      return { ok: false, reason: `the session's folder is not a folder reached without a symbolic link (at ${JSON.stringify(part)}: ${code(error)})` };
    }
    close(fd);
    fd = next;
  }
  return { ok: true, fd };
}

/** `openRootAt` from a path: the folder `base` stands for /work. */
export function openRoot(base, root) {
  let baseFd;
  try {
    baseFd = system.root(base);
  } catch (error) {
    return { ok: false, reason: `the workspace ${base} cannot be opened as a folder without following a link (${code(error)})` };
  }
  try {
    return openRootAt(baseFd, root);
  } finally {
    close(baseFd);
  }
}

/**
 * Lists the folder at `rootFd` as a checkpoint takes it: only files and folders, each file read through its own handle.
 * Every mode in the manifest is the fixed one a restore writes (FILE_MODE, DIR_MODE): JUNO keeps names and bytes, not
 * modes. `strict` (the comparison after a restore) also requires every file to be this user's own with FILE_MODE and
 * one name, and every folder this user owns to have DIR_MODE. Returns `{ ok, manifest, contents }` or `{ ok: false, reason }`.
 */
export function listTree(rootFd, options = {}) {
  const mayChange = options.mayChange ?? kernelMayChange;
  const uid = options.uid ?? user();
  const manifest = [];
  const contents = new Map();
  let bytes = 0;
  const fail = (reason) => {
    throw new Refusal(reason);
  };
  let top;
  const walk = (fd, rel) => {
    const why = folderRefusal(fd, rel, top, mayChange);
    if (why !== null) fail(why);
    if (options.strict === true && system.fixed) {
      const here = fstatSync(fd);
      if (here.uid === uid && (here.mode & 0o7777) !== DIR_MODE) fail(`${shown(rel)} is the runner's folder with mode ${octal(here.mode)}, not ${octal(DIR_MODE)}`);
    }
    let names;
    try {
      names = namesIn(fd);
    } catch (error) {
      return fail(`${shown(rel)} cannot be listed (${code(error)})`);
    }
    for (const raw of names) {
      const name = utf8(raw);
      if (name === null) fail(`${shown(rel)} holds a name that is not valid UTF-8 (${nameOf(raw)}): JUNO takes from a workspace only names it can record exactly; rename it (D-231)`);
      const path = rel === "" ? name : `${rel}/${name}`;
      if (manifest.length >= bound().entries) fail(`the workspace has more than ${String(bound().entries)} entries`);
      let seen;
      try {
        seen = lstatSync(at(fd, name));
      } catch (error) {
        return fail(`${JSON.stringify(path)} changed while it was listed (${code(error)})`);
      }
      if (!seen.isDirectory() && !seen.isFile()) fail(`${JSON.stringify(path)} is a ${kindOf(seen)}: JUNO takes only files and folders from a workspace, never a link, device, FIFO or socket, so it cannot checkpoint this workspace (D-228)`);
      if ((seen.mode & 0o7000) !== 0) fail(bitsRefusal(path, seen.mode));
      let child;
      try {
        child = seen.isDirectory() ? system.enter(fd, name) : system.read(fd, name);
      } catch (error) {
        return fail(`${JSON.stringify(path)} changed while it was listed (${code(error)})`);
      }
      try {
        const held = fstatSync(child);
        if (held.dev !== seen.dev || held.ino !== seen.ino || held.isDirectory() !== seen.isDirectory() || held.isFile() !== seen.isFile()) fail(`${JSON.stringify(path)} changed while it was listed`);
        if ((held.mode & 0o7000) !== 0) fail(bitsRefusal(path, held.mode));
        if (held.isDirectory()) {
          manifest.push({ path, type: "directory", mode: DIR_MODE });
          walk(child, path);
          continue;
        }
        // A file with no name left was replaced while it was held (review round 6 on PR #61): changed, not a hard link.
        if (held.nlink === 0) fail(`${JSON.stringify(path)} changed while it was listed`);
        if (held.nlink !== 1) fail(`${JSON.stringify(path)} has ${String(held.nlink)} names (a hard link): JUNO takes a file from a workspace only when it has one name there and nowhere else; copy it so it has one (D-157, D-228)`);
        if (options.strict === true && system.fixed && (held.uid !== uid || (held.mode & 0o7777) !== FILE_MODE)) fail(`${JSON.stringify(path)} is not the runner's own file with mode ${octal(FILE_MODE)}`);
        if (held.size + bytes > bound().bytes) fail(`the workspace holds more than ${String(bound().bytes)} bytes`);
        const data = readFileSync(child);
        bytes += data.length;
        if (bytes > bound().bytes) fail(`the workspace holds more than ${String(bound().bytes)} bytes`);
        const sha256 = createHash("sha256").update(data).digest("hex");
        if (options.content === true) contents.set(sha256, data);
        manifest.push({ path, type: "file", mode: FILE_MODE, sha256 });
      } finally {
        close(child);
      }
    }
    return undefined;
  };
  try {
    top = fstatSync(rootFd);
    manifest.push({ path: "", type: "directory", mode: DIR_MODE });
    walk(rootFd, "");
  } catch (error) {
    return { ok: false, reason: error instanceof Refusal ? error.message : `cannot list the workspace: ${code(error)}` };
  }
  return { ok: true, manifest, contents };
}

/**
 * The manifest by path, or why it is not one this module wrote: only files and folders, the fixed modes, plain paths
 * named once, every parent a folder named before it, the root a folder. A checkpoint holding anything else (a link,
 * a special bit) is refused before anything changes (D-223, D-228).
 */
export function wanted(manifest) {
  if (!Array.isArray(manifest)) return "the checkpoint's manifest is not a list";
  const map = new Map();
  for (const entry of manifest) {
    if (entry === null || typeof entry !== "object" || typeof entry.path !== "string") return "the checkpoint holds an entry that is not one";
    if (map.has(entry.path)) return `the checkpoint names ${JSON.stringify(entry.path)} twice`;
    if (!(entry.path === "" ? [] : entry.path.split("/")).every(plain)) return `the checkpoint names a path that is not plain: ${JSON.stringify(entry.path)}`;
    if (entry.type === "directory") {
      if (entry.mode !== DIR_MODE) return entry.mode & 0o7000 ? bitsRefusal(entry.path, entry.mode) : `the checkpoint gives ${shown(entry.path)} mode ${octal(entry.mode)}, not the fixed ${octal(DIR_MODE)} a sealed checkpoint records (D-228)`;
    } else if (entry.type === "file") {
      if (entry.mode !== FILE_MODE) return entry.mode & 0o7000 ? bitsRefusal(entry.path, entry.mode) : `the checkpoint gives ${shown(entry.path)} mode ${octal(entry.mode)}, not the fixed ${octal(FILE_MODE)} a sealed checkpoint records (D-228)`;
      if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) return `the checkpoint's ${JSON.stringify(entry.path)} has no content hash`;
    } else return `the checkpoint holds ${shown(entry.path)} as a ${String(entry.type)}: JUNO restores only files and folders (D-228)`;
    if (entry.path !== "") {
      const parent = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
      if (map.get(parent)?.type !== "directory") return `the checkpoint names ${JSON.stringify(entry.path)} before a folder above it`;
    }
    map.set(entry.path, entry);
  }
  if (map.get("")?.type !== "directory") return "the checkpoint's root is not a folder";
  return map;
}

const rootParts = (root) => {
  if (typeof root !== "string" || !root.startsWith("/work/")) return null;
  const parts = root.slice("/work/".length).split("/");
  return parts.every(plain) ? parts : null;
};

/**
 * Why the session's folder `root` could not be undone as it now stands; empty when it can (operator ruling 1 of D-234:
 * "reversibility is a property of every write"). The undo moves the folder aside whole, with one rename beside it, and
 * makes it again from the checkpoint (ruling 2), so what the folder holds does not matter: neither its size, nor its
 * depth, nor a mount, a link or a locked or sticky folder inside it. What matters is the way to it: every folder from
 * /work down to the one holding it must be a folder (no link), on the workspace's file system, with no special bit,
 * that the runner can read, change and enter (the rename and the new folder are made in the last of them); and the
 * folder itself, if it exists, must not be a mount (a mount cannot be renamed). Reads names on the way only: its cost
 * is the folder's depth below /work, never what it holds.
 */
export function undoRefusals(baseFd, root, options = {}) {
  const parts = rootParts(root);
  if (parts === null) return [`the folder JUNO named is not a folder inside the workspace: JUNO undoes a session's folder by moving it aside inside the workspace, so it cannot undo the workspace itself (D-234)`];
  const mayChange = options.mayChange ?? kernelMayChange;
  const top = fstatSync(baseFd);
  let fd = baseFd;
  let rel = "";
  try {
    for (let index = 0; index < parts.length; index += 1) {
      const why = folderRefusal(fd, rel, top, mayChange);
      if (why !== null) return [`${why}; it holds the session's folder, which JUNO moves aside to undo it (D-234)`];
      const name = parts[index];
      const path = rel === "" ? name : `${rel}/${name}`;
      let seen;
      try {
        seen = lstatSync(at(fd, name));
      } catch (error) {
        // Gone: the undo makes it again (D-232).
        if (code(error) === "ENOENT") return [];
        return [`${shown(path)} cannot be read (${code(error)})`];
      }
      if (index === parts.length - 1) {
        if (seen.isDirectory() && seen.dev !== top.dev) return [`${shown(path)} is on another file system (a mount on the session's folder), which cannot be moved aside (D-234)`];
        return [];
      }
      if (!seen.isDirectory()) return [`${shown(path)}, above the session's folder, is a ${kindOf(seen)}, not a folder reached without a link (D-234)`];
      let next;
      try {
        next = system.enter(fd, name);
      } catch (error) {
        return [`${shown(path)} changed while it was judged (${code(error)})`];
      }
      const held = fstatSync(next);
      if (fd !== baseFd) close(fd);
      fd = next;
      rel = path;
      if (held.dev !== seen.dev || held.ino !== seen.ino) return [`${shown(path)} changed while it was judged`];
    }
  } finally {
    if (fd !== baseFd) close(fd);
  }
  return [];
}

/** The name the session's folder `name` is moved aside to, in the same folder: kept for the operator, never removed by JUNO. */
export function asideName(name, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const suffix = `juno-undone-${stamp}-${randomBytes(4).toString("hex")}`;
  return Buffer.byteLength(`${name}.${suffix}`) <= 255 ? `${name}.${suffix}` : suffix;
}

/** Every file's bytes of `manifest` from `content`, each checked against its hash; throws on the first that is missing or wrong. */
function contentsOf(manifest, content) {
  const bytes = new Map();
  for (const entry of manifest) {
    if (entry.type !== "file" || bytes.has(entry.sha256)) continue;
    const data = content(entry.sha256);
    if (!Buffer.isBuffer(data) || createHash("sha256").update(data).digest("hex") !== entry.sha256) throw new Refusal(`the checkpoint's content for ${JSON.stringify(entry.path)} does not match its hash`);
    bytes.set(entry.sha256, data);
  }
  return bytes;
}

/**
 * Undoes the session's folder `root` (operator ruling 2 of D-234): every check first (the manifest, every byte against
 * its hash, `undoRefusals`), then one rename moves the folder as it stands aside, whole, to `asideName` beside it (kept
 * for the operator, never removed by JUNO), and the folder is made again from the checkpoint: every file JUNO's own with
 * FILE_MODE, every folder DIR_MODE. Its cost is the checkpoint's, never what the folder held. Answers
 * `{ refused: [...] }` (nothing was changed), `{ failed, kept }` (something was), or `{ restored: manifest, kept }`;
 * `kept` is where the old folder now is (a path under /work), or null when there was none.
 */
export function undoTo(baseFd, root, manifest, content, options = {}) {
  const want = wanted(manifest);
  if (typeof want === "string") return { refused: [want] };
  let bytes;
  try {
    bytes = contentsOf(manifest, content);
  } catch (error) {
    return { refused: [said(error)] };
  }
  const refusals = undoRefusals(baseFd, root, options);
  if (refusals.length > 0) return { refused: refusals };
  const uid = options.uid ?? user();
  const parts = rootParts(root);
  const name = parts[parts.length - 1];
  let fd = baseFd;
  let made = false;
  let kept = null;
  // Where the old folder is kept is said by the host, from `kept`, as a path on the host (D-248).
  const stop = (reason) => (made || kept !== null ? { failed: reason, kept } : { refused: [reason] });
  try {
    // 1. The folders above it: each opened never following a link, or made again when gone.
    for (const part of parts.slice(0, -1)) {
      let madeHere = false;
      try {
        makeFolder(fd, part);
        madeHere = true;
        made = true;
      } catch (error) {
        if (code(error) !== "EEXIST") return stop(`the folder ${JSON.stringify(part)} above the session's folder cannot be made again (${code(error)})`);
      }
      let next;
      try {
        next = system.enter(fd, part);
        if (madeHere) settleFolder(next);
      } catch (error) {
        return stop(`the session's folder is not a folder reached without a symbolic link (at ${JSON.stringify(part)}: ${code(error)})`);
      }
      if (fd !== baseFd) close(fd);
      fd = next;
    }
    // 2. The folder as it stands goes aside whole: one rename, whatever it holds or is.
    let exists = true;
    try {
      lstatSync(at(fd, name));
    } catch (error) {
      if (code(error) !== "ENOENT") return stop(`the session's folder cannot be read (${code(error)})`);
      exists = false;
    }
    if (exists) {
      const aside = asideName(name);
      try {
        lstatSync(at(fd, aside));
        return stop(`${JSON.stringify(aside)} already exists beside the session's folder`);
      } catch (error) {
        if (code(error) !== "ENOENT") return stop(`${JSON.stringify(aside)}, beside the session's folder, cannot be read (${code(error)})`);
      }
      try {
        renameSync(at(fd, name), at(fd, aside));
      } catch (error) {
        return stop(`the session's folder cannot be moved aside (${code(error)})`);
      }
      kept = `${root.slice(0, root.length - name.length)}${aside}`;
    }
    // 3. Made again, empty, as JUNO's own, then filled from the checkpoint.
    try {
      makeFolder(fd, name);
      made = true;
    } catch (error) {
      return stop(`the session's folder could not be made again (${code(error)}): something made it while it was undone`);
    }
    let fresh;
    try {
      fresh = system.enter(fd, name);
    } catch (error) {
      return stop(`the session's folder could not be opened once made again (${code(error)})`);
    }
    try {
      const stats = fstatSync(fresh);
      if (stats.uid !== uid) return stop("the session's folder made again is not JUNO's own folder");
      // Its mode stays 0700 (so, through the access list's mask, no one else's) while it is filled; `restoreTree` gives
      // it DIR_MODE last, with every other folder (review round 10's note, D-236).
      try {
        restoreTree(fresh, manifest, (hash) => bytes.get(hash), { uid });
      } catch (error) {
        return stop(`the restore stopped part way: ${said(error)}`);
      }
      const after = listTree(fresh, { strict: true, uid, ...(options.mayChange === undefined ? {} : { mayChange: options.mayChange }) });
      if (!after.ok) return stop(`the folder after the restore is not the checkpoint: ${after.reason}`);
      return { restored: after.manifest, kept };
    } finally {
      close(fresh);
    }
  } finally {
    if (fd !== baseFd) close(fd);
  }
}

/**
 * Removes the entry `name` of the folder `dirFd`, whatever it is, never following a link. A folder is emptied one level
 * at a time: its files are removed and its folders are moved up into `dirFd` under fresh names, to be removed in turn,
 * so removing a tree of any depth holds two folder handles at most (review round 8 on PR #61, D-232).
 */
export function remove(dirFd, name) {
  const unlinked = (fd, entry) => {
    try {
      unlinkSync(at(fd, entry));
      return true;
    } catch (error) {
      if (code(error) === "ENOENT") return true;
      if (code(error) !== "EISDIR" && code(error) !== "EPERM") throw error;
      return false;
    }
  };
  const queue = [name];
  while (queue.length > 0) {
    const current = queue.pop();
    if (unlinked(dirFd, current)) continue;
    const fd = system.enter(dirFd, current);
    try {
      for (const inner of namesIn(fd)) {
        if (unlinked(fd, inner)) continue;
        const hoisted = `.juno-removing-${randomBytes(12).toString("hex")}`;
        renameSync(at(fd, inner), at(dirFd, hoisted));
        queue.push(hoisted);
      }
    } finally {
      close(fd);
    }
    rmdirSync(at(dirFd, current));
  }
}

function sameBytes(dirFd, name, sha256) {
  let fd;
  try {
    fd = system.read(dirFd, name);
  } catch {
    return false;
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || stats.size > bound().bytes) return false;
    return createHash("sha256").update(readFileSync(fd)).digest("hex") === sha256;
  } catch {
    return false;
  } finally {
    close(fd);
  }
}

/** Whether an existing entry stays as it is: a folder the checkpoint holds, or the runner's own file with the checkpoint's bytes, FILE_MODE and one name. */
function keeps(dirFd, name, stats, want, uid) {
  if (want === undefined) return false;
  if (want.type === "directory") return stats.isDirectory();
  return stats.isFile() && stats.nlink === 1 && stats.uid === uid && (!system.fixed || (stats.mode & 0o7777) === FILE_MODE) && sameBytes(dirFd, name, want.sha256);
}

/**
 * Brings the folder at `rootFd` back to `manifest`, with each file's bytes from `content` (each checked against its
 * hash before anything changes). `undoTo` runs it on the folder it has just made again, empty (anything another process
 * puts there meanwhile is removed, never followed); this throws on the first step that fails.
 */
export function restoreTree(rootFd, manifest, content, options = {}) {
  const want = wanted(manifest);
  if (typeof want === "string") throw new Refusal(want);
  const uid = options.uid ?? user();
  const bytes = new Map();
  for (const entry of manifest) {
    if (entry.type !== "file" || bytes.has(entry.sha256)) continue;
    const data = content(entry.sha256);
    if (!Buffer.isBuffer(data) || createHash("sha256").update(data).digest("hex") !== entry.sha256) throw new Refusal(`the checkpoint's content for ${JSON.stringify(entry.path)} does not match its hash`);
    bytes.set(entry.sha256, data);
  }
  // 1. Remove what the checkpoint lacks, or holds as another type, or (for a file) holds otherwise.
  const prune = (fd, rel) => {
    for (const name of namesIn(fd)) {
      // A name that is not valid UTF-8 is in no checkpoint (none records one), so it is removed as the bytes it is.
      const text = utf8(name);
      const path = text === null ? null : rel === "" ? text : `${rel}/${text}`;
      try {
        pruneOne(fd, name, path);
      } catch (error) {
        throw error instanceof Refusal ? error : new Refusal(`${entryName(path)} could not be read or removed (${code(error)})`);
      }
    }
  };
  const pruneOne = (fd, name, path) => {
    let stats;
    try {
      stats = lstatSync(at(fd, name));
    } catch (error) {
      if (code(error) === "ENOENT") return;
      throw error;
    }
    const entry = path === null ? undefined : want.get(path);
    if (!keeps(fd, name, stats, entry, uid)) {
      remove(fd, name);
      return;
    }
    if (entry.type !== "directory") return;
    let child;
    try {
      child = system.enter(fd, name);
    } catch {
      // Swapped for something else since it was read: removed as what it now is.
      remove(fd, name);
      return;
    }
    try {
      prune(child, path);
    } finally {
      close(child);
    }
  };
  const folders = new Map([["", rootFd]]);
  // 2's one step: an entry the checkpoint holds, made where it is missing, in manifest order (every folder first).
  const createOne = (entry) => {
    const slash = entry.path.lastIndexOf("/");
    const parent = folders.get(slash < 0 ? "" : entry.path.slice(0, slash));
    const name = slash < 0 ? entry.path : entry.path.slice(slash + 1);
    if (parent === undefined) throw new Refusal(`the folder above ${JSON.stringify(entry.path)} was not restored`);
    let exists = true;
    try {
      lstatSync(at(parent, name));
    } catch (error) {
      if (code(error) !== "ENOENT") throw error;
      exists = false;
    }
    if (entry.type === "directory") {
      if (!exists) makeFolder(parent, name);
      folders.set(entry.path, system.enter(parent, name));
      return;
    }
    if (exists) return;
    const data = bytes.get(entry.sha256);
    if (data === undefined) throw new Refusal(`no content for ${JSON.stringify(entry.path)}`);
    const fd = system.make(parent, name);
    try {
      for (let offset = 0; offset < data.length; ) offset += writeSync(fd, data, offset, data.length - offset);
      settleFile(fd);
    } finally {
      close(fd);
    }
  };
  try {
    prune(rootFd, "");
    // 2. Create what is missing, in manifest order (every folder before what it holds).
    for (const entry of manifest) {
      if (entry.path === "") continue;
      try {
        createOne(entry);
      } catch (error) {
        throw error instanceof Refusal ? error : new Refusal(`${entryName(entry.path)} could not be restored (${code(error)})`);
      }
    }
    // 3. Every folder the runner owns gets DIR_MODE, the deepest first. A folder of another user's keeps its own mode,
    // which the runner may not change.
    for (const entry of [...manifest].reverse()) {
      if (entry.type !== "directory") continue;
      const fd = folders.get(entry.path);
      if (fd === undefined) continue;
      try {
        const stats = fstatSync(fd);
        if (stats.uid === uid && (stats.mode & 0o7777) !== DIR_MODE) settleFolder(fd);
      } catch (error) {
        throw new Refusal(`${entryName(entry.path)} could not be given its mode (${code(error)})`);
      }
    }
  } finally {
    for (const [path, fd] of folders) if (path !== "") close(fd);
  }
}

// Phase 1 Increment 1.7 (D-546): the files of one change, kept before it runs, and put back by an undo. The same rules
// as a folder's checkpoint: every step from the session's folder down to a file is taken through a folder handle that
// never follows a link; a file is taken only when it is a regular file with one name and no special bit; a folder on
// the way must be on the session's folder's file system with no special bit. A file that does not exist yet is kept as
// absent, so its undo removes it.

/** A path below the session's folder, as its parts, or null when it is not plain. */
const relParts = (path) => {
  if (typeof path !== "string" || path === "" || path.length > 4096) return null;
  const parts = path.split("/");
  return parts.every(plain) ? parts : null;
};

/**
 * Opens the folder that holds the last of `parts`, below the folder at `rootFd`, never following a link. `make`: a
 * missing folder on the way is made (DIR_MODE); otherwise a missing one answers `{ absent: true }`. Answers `{ fd }`,
 * which the caller closes, and throws a Refusal for anything else on the way.
 */
function openParent(rootFd, parts, top, make) {
  let fd = system.enter(rootFd, ".");
  try {
    for (const [index, part] of parts.slice(0, -1).entries()) {
      const here = parts.slice(0, index + 1).join("/");
      let next;
      try {
        next = system.enter(fd, part);
      } catch (error) {
        if (code(error) !== "ENOENT") throw new Refusal(`${JSON.stringify(here)} is not a folder reached without a symbolic link (${code(error)})`);
        if (!make) {
          close(fd);
          fd = -1;
          return { absent: true };
        }
        makeFolder(fd, part);
        next = system.enter(fd, part);
        settleFolder(next);
      }
      close(fd);
      fd = next;
      const stats = fstatSync(fd);
      if (stats.dev !== top.dev) throw new Refusal(`${JSON.stringify(here)} is on another file system (a mount inside the workspace)`);
      if ((stats.mode & 0o7000) !== 0) throw new Refusal(bitsRefusal(here, stats.mode));
    }
    const held = fd;
    fd = -1;
    return { fd: held };
  } finally {
    if (fd !== -1) close(fd);
  }
}

/** What a system answers while another program holds a file, or where the user may not change it (D-767): the refusal then names the file (`held`). */
const HELD = ["EPERM", "EACCES", "EBUSY"];
const heldIn = (error) => (Array.isArray(error?.held) ? { held: error.held } : {});
const inTheWay = (error, path, words) => Object.assign(new Refusal(words), HELD.includes(code(error)) ? { held: [path] } : {});

/** The bytes of the file `name` in the folder `dirFd` (its path `path`), or null when there is none; a Refusal for anything else. */
function readOne(dirFd, name, path, listed = false) {
  let seen;
  try {
    seen = lstatSync(at(dirFd, name));
  } catch (error) {
    if (code(error) === "ENOENT") return null;
    throw new Refusal(`${JSON.stringify(path)} cannot be read (${code(error)})`);
  }
  // Where two spellings of a name are one file, the file of another spelling is not this one (D-683).
  if (system.folds && !listed && !namesIn(dirFd).some((held) => held.toString("utf8").normalize("NFC") === name.normalize("NFC"))) return null;
  if (!seen.isFile()) throw new Refusal(`${JSON.stringify(path)} is a ${kindOf(seen)}: JUNO keeps only regular files (D-228, D-546)`);
  if ((seen.mode & 0o7000) !== 0) throw new Refusal(bitsRefusal(path, seen.mode));
  let fd;
  try {
    fd = listed ? system.read(dirFd, name) : system.patiently(() => system.read(dirFd, name));
  } catch (error) {
    throw inTheWay(error, path, `${JSON.stringify(path)} changed while it was read (${code(error)})`);
  }
  try {
    const held = fstatSync(fd);
    if (held.dev !== seen.dev || held.ino !== seen.ino || !held.isFile() || held.nlink === 0) throw new Refusal(`${JSON.stringify(path)} changed while it was read`);
    if (held.nlink !== 1) throw new Refusal(`${JSON.stringify(path)} has ${String(held.nlink)} names (a hard link): JUNO keeps a file only when it has one name (D-157, D-546)`);
    if (held.size > bound().bytes) throw new Refusal(`${JSON.stringify(path)} holds more than ${String(bound().bytes)} bytes`);
    return readFileSync(fd);
  } finally {
    close(fd);
  }
}

/** Every path of `paths` as its parts, each plain and named once; a Refusal otherwise. */
function plainPaths(paths) {
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > bound().entries) throw new Refusal("the request names no file, or too many");
  const seen = new Set();
  return paths.map((path) => {
    const parts = relParts(path);
    if (parts === null) throw new Refusal(`${JSON.stringify(path)} is not a plain path inside the session's folder`);
    if (seen.has(path)) throw new Refusal(`${JSON.stringify(path)} is named twice`);
    seen.add(path);
    return { path, parts };
  });
}

/**
 * The files `paths` (relative to the folder at `rootFd`) as they are now: each one's content hash and bytes, or a null
 * hash for a file that does not exist. At most `limits.bytes` in all. Throws a Refusal for anything it will not keep.
 */
export function readFiles(rootFd, paths) {
  const top = fstatSync(rootFd);
  const files = [];
  const contents = new Map();
  let bytes = 0;
  for (const { path, parts } of plainPaths(paths)) {
    const parent = openParent(rootFd, parts, top, false);
    if ("absent" in parent) {
      files.push({ path, sha256: null });
      continue;
    }
    try {
      const data = readOne(parent.fd, parts.at(-1), path);
      if (data === null) {
        files.push({ path, sha256: null });
        continue;
      }
      bytes += data.length;
      if (bytes > bound().bytes) throw new Refusal(`the change's files hold more than ${String(bound().bytes)} bytes`);
      const sha256 = createHash("sha256").update(data).digest("hex");
      contents.set(sha256, data);
      files.push({ path, sha256 });
    } finally {
      close(parent.fd);
    }
  }
  return { files, contents };
}

/** A file's content now as an undo is told to expect it (`now`), or null when `path` was changed by somebody since. */
const hashOf = (data) => (data === null ? null : createHash("sha256").update(data).digest("hex"));

/**
 * Puts the files `items` (`{ path, sha256, now? }`, a null hash for "absent") back below the folder at `rootFd`, each
 * file's bytes from `content`. Every check first, changing nothing (a Refusal when one fails): the paths, every byte
 * against its hash, and every file there now a regular file with one name in a folder the runner may change. `now`: the
 * content JUNO's own record says the file holds; a file that holds anything else was changed by somebody else since, and
 * nothing is changed (`touched` names each such file; D-685). Without `now`, whatever is there is replaced. Then each file
 * as it stands is read and replaced; its bytes are answered unless `now` named them, for JUNO keeps those first (B-594); where two spellings are one file, the
 * files to remove first, so a name that only changed its letter case comes back. Answers `{ put, contents }`. In the user's
 * own project all files change or none (D-767): when one cannot be put back, those before it get what they held again.
 */
export function putFiles(rootFd, items, content, options = {}) {
  const mayChange = options.mayChange ?? kernelMayChange;
  const top = fstatSync(rootFd);
  if (!Array.isArray(items)) throw new Refusal("the request names no file");
  const named = plainPaths(items.map((item) => (item !== null && typeof item === "object" ? item.path : null)));
  const bytes = new Map();
  for (const item of items) {
    if (item.sha256 === null) continue;
    if (typeof item.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(item.sha256)) throw new Refusal(`${JSON.stringify(item.path)} has no content hash`);
    const data = content(item.sha256);
    if (!Buffer.isBuffer(data) || createHash("sha256").update(data).digest("hex") !== item.sha256) throw new Refusal(`the kept content for ${JSON.stringify(item.path)} does not match its hash`);
    bytes.set(item.sha256, data);
  }
  const changedSince = (index, data) => items[index].now !== undefined && hashOf(data) !== items[index].now;
  // 1. Every check, changing nothing.
  const touched = [];
  for (const [index, { path, parts }] of named.entries()) {
    const parent = openParent(rootFd, parts, top, false);
    if ("absent" in parent) {
      if (changedSince(index, null)) touched.push(path);
      continue;
    }
    try {
      if (!mayChange(self(parent.fd))) throw new Refusal(`juno-runner cannot change the folder holding ${JSON.stringify(path)}: give it the guide's access list on the workspace (D-221)`);
      if (changedSince(index, readOne(parent.fd, parts.at(-1), path))) touched.push(path);
    } finally {
      close(parent.fd);
    }
  }
  if (touched.length > 0) throw Object.assign(new Refusal(`changed since JUNO's change: ${touched.map((path) => JSON.stringify(path)).join(", ")}`), { touched });
  return {
    change: () => {
      const put = [];
      const replaced = new Map();
      const before = [];
      try {
        putEach(put, replaced, before);
      } catch (error) {
        if (!system.fixed && takenBack(before, put)) throw Object.assign(error, { unchanged: true });
        // Stopped part way: what was put back so far, and the bytes of every file already moved out of the way (the one
        // being put back when it stopped included), so the undo journals them and loses none (D-547).
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { partial: { put, contents: replaced } });
      }
      return { put, contents: replaced };
    },
  };

  /** Gives each file of `before` what it held, the last one first, and takes it off `put`; whether every one of them holds exactly that now. A file somebody else changed meanwhile is his, and left. */
  function takenBack(before, put) {
    return [...before].reverse().map((one) => {
      try {
        if (!heldAgain(one)) return false;
        const listed = put.findIndex(({ path }) => path === named[one.index].path);
        if (listed !== -1) put.splice(listed, 1);
        return true;
      } catch {
        return false;
      }
    }).every(Boolean);
  }

  function heldAgain({ index, was, mode }) {
    const { path, parts } = named[index];
    const parent = openParent(rootFd, parts, top, false);
    if ("absent" in parent) return was === null;
    try {
      const name = parts.at(-1);
      const now = hashOf(readOne(parent.fd, name, path));
      if (now === hashOf(was)) return true;
      if (now !== items[index].sha256) return false;
      if (was === null) takeAway(parent.fd, name, now);
      else if (now === null) writeNew(parent.fd, name, was, mode & 0o777);
      else putOver(parent.fd, name, was, lstatSync(at(parent.fd, name), { bigint: true }), now, mode);
      return true;
    } finally {
      close(parent.fd);
    }
  }

  function putEach(put, replaced, before) {
    const order = !system.folds ? named.entries() : [...named.entries()].sort(([left], [right]) => Number(items[left].sha256 !== null) - Number(items[right].sha256 !== null) || left - right);
    for (const [index, { path, parts }] of order) {
      const want = items[index].sha256;
      const parent = openParent(rootFd, parts, top, want !== null);
      if ("absent" in parent) {
        put.push({ path, replaced: null });
        continue;
      }
      try {
        const name = parts.at(-1);
        const now = readOne(parent.fd, name, path);
        if (changedSince(index, now)) throw new Refusal(`${JSON.stringify(path)} was changed while it was put back`);
        const was = hashOf(now);
        if (was !== null && items[index].now === undefined) replaced.set(was, now);
        const there = now === null ? null : lstatSync(at(parent.fd, name), { bigint: true });
        before.push({ index, was: now, mode: Number(there?.mode ?? 0) });
        if (system.fixed) {
          if (now !== null) system.unlink(at(parent.fd, name));
          if (want !== null) writeNew(parent.fd, name, bytes.get(want));
        } else if (want !== null) putOver(parent.fd, name, bytes.get(want), there, was);
        else if (now !== null) takeAway(parent.fd, name, was);
        put.push({ path, replaced: was });
      } catch (error) {
        // It still is the file it was, with what somebody else may have written in it since: his, and not to be judged again.
        if (error?.intact === true) before.pop();
        throw error instanceof Refusal ? error : inTheWay(error, path, `${JSON.stringify(path)} could not be put back (${code(error)})`);
      } finally {
        close(parent.fd);
      }
    }
  }
}

/**
 * Makes the file `name`, which must not exist, with these bytes, and runs `place` on it, if any, before it is let go. A
 * program an AI left running may see the name and put another file, or a link, there. So nothing here changes what a name
 * leads to; `name` and what `place` answers must be the very file written, or it is told (review round 1 of PR #140). The
 * file is held open until then: the system gives its number to no other one meanwhile.
 */
function writeNew(dirFd, name, data, mode, place = () => name) {
  const fd = system.make(dirFd, name, mode);
  try {
    const made = fstatSync(fd, { bigint: true });
    const still = (entry) => {
      const found = lstatSync(at(dirFd, entry), { bigint: true, throwIfNoEntry: false });
      if (found === undefined || found.dev !== made.dev || found.ino !== made.ino) throw new Refusal(`another program changed ${JSON.stringify(entry)} while JUNO put it back`);
    };
    for (let offset = 0; offset < data.length; ) offset += writeSync(fd, data, offset, data.length - offset);
    settleFile(fd);
    still(name);
    still(place(still));
  } finally {
    close(fd);
  }
}

/** A name beside a file, for the moment JUNO needs one there. */
const besideName = () => `.juno-undo-${randomBytes(8).toString("hex")}`;

/** In the user's own project, a file is written whole beside its place, then takes it: never half a file there, whatever stops JUNO. `was`: the facts of the file it replaces, and `held` the hash of what that holds. */
function putOver(dirFd, name, data, was, held, mode = was === null ? undefined : Number(was.mode)) {
  if (was === null) return writeNew(dirFd, name, data);
  const beside = besideName();
  try {
    // With the mode the file had (whether it can be run, too) from the moment it is there: never set by its name.
    writeNew(dirFd, beside, data, mode & 0o777, (still) => {
      // Where the folder is held by one of its files, that could be the very one to replace: from here the new one holds it.
      system.holdBy(dirFd, beside);
      takePlace(dirFd, beside, name, held, hashOf(data), still);
      return name;
    });
  } catch (error) {
    try {
      system.unlink(at(dirFd, beside));
    } catch {
      // It was never made, or it has taken its place.
    }
    throw error;
  }
  return undefined;
}

const move = (dirFd, from, to) => system.rename(at(dirFd, from), at(dirFd, to));
const changedMeanwhile = (name) => new Refusal(`${JSON.stringify(name)} was changed while it was put back`);

// While JUNO waits for a program that holds a file, that program may write in it, or put another in its place: what a person
// saves in that moment is his (D-767 item 7). So after each wait JUNO looks again: a file goes only as what JUNO read in it,
// and nothing takes a name that is not free.

/** Moves `name` aside and answers where it is, once it is sure to hold what JUNO read in it (`held`, a hash); else it has its name again. */
function moveAside(dirFd, name, held) {
  const aside = besideName();
  try {
    system.patiently(() => move(dirFd, name, aside));
  } catch (error) {
    throw Object.assign(error, { intact: true });
  }
  try {
    if (hashOf(readOne(dirFd, aside, name)) !== held) throw changedMeanwhile(name);
  } catch (error) {
    giveBack(dirFd, aside, name);
    throw Object.assign(error, { intact: true });
  }
  return aside;
}

/** Gives the file `aside` its name again. When something else has the name by now, both stay, and the refusal says where. */
function giveBack(dirFd, aside, name) {
  try {
    system.patiently(() => moveToFree(dirFd, aside, name));
  } catch {
    throw new Refusal(`${JSON.stringify(name)} could not have its place again; what it held is beside it, in ${JSON.stringify(aside)}`);
  }
}

function moveToFree(dirFd, from, name) {
  if (lstatSync(at(dirFd, name), { throwIfNoEntry: false }) !== undefined) throw changedMeanwhile(name);
  move(dirFd, from, name);
}

/** Removes the file moved `aside`, once more only as what JUNO read in it. */
const dropAside = (dirFd, aside, name, held) =>
  system.patiently(() => {
    if (hashOf(readOne(dirFd, aside, name)) !== held) throw changedMeanwhile(name);
    system.unlink(at(dirFd, aside));
  });

/** Runs `step` while `name` is aside; when it fails, the file has its name again. */
function whileAside(dirFd, name, held, step) {
  const aside = moveAside(dirFd, name, held);
  try {
    step(aside);
  } catch (error) {
    giveBack(dirFd, aside, name);
    throw Object.assign(error, { intact: true });
  }
}

/** Removes the file `name` of the user's own project, which holds `held`. */
function takeAway(dirFd, name, held) {
  whileAside(dirFd, name, held, (aside) => dropAside(dirFd, aside, name, held));
}

/**
 * Gives the new file `beside`, whose content has the hash `fresh`, the place of `name`, which holds `held` (D-767). Windows
 * replaces no read-only file, and none that another program has open, but it renames both when that program lets others
 * delete it. So where the one step is refused, the old file goes aside first. When any step fails, it has its name again.
 */
function takePlace(dirFd, beside, name, held, fresh, still) {
  try {
    move(dirFd, beside, name);
    return;
  } catch (error) {
    if (!HELD.includes(code(error))) throw error;
  }
  whileAside(dirFd, name, held, (aside) => {
    system.patiently(() => {
      // Nothing but the file JUNO wrote gets the place: a link to a folder would, once the old file is aside.
      still(beside);
      moveToFree(dirFd, beside, name);
    });
    try {
      dropAside(dirFd, aside, name, held);
    } catch (error) {
      // A program that runs can be renamed and not removed: the new file goes, and the old one stays.
      system.unlink(at(dirFd, moveAside(dirFd, name, fresh)));
      throw error;
    }
  });
}

/**
 * Increment 1.10 (D-558): which paths a project's checkpoint leaves out. `patterns` are lines in the .gitignore syntax
 * (the registered list `checkpoint.ignore`, then the project's own .gitignore): a blank line or one starting with `#` is
 * none; `!` re-includes; a trailing `/` matches folders only; a pattern with a `/` before its end is anchored at the
 * project's folder, otherwise it matches a name at any depth; `*`, `?`, `[...]` and `**` as git reads them. The last
 * pattern that matches decides. A folder left out is never entered, so nothing beneath it is listed or read.
 */
export function ignoreRules(patterns) {
  const rules = [];
  for (const raw of Array.isArray(patterns) ? patterns : []) {
    if (typeof raw !== "string") continue;
    let line = raw.replace(/(?<!\\)\s+$/, "");
    if (line === "" || line.startsWith("#")) continue;
    let negate = false;
    if (line.startsWith("!")) {
      negate = true;
      line = line.slice(1);
    } else if (line.startsWith("\\!") || line.startsWith("\\#")) line = line.slice(1);
    let dirOnly = false;
    if (line.endsWith("/")) {
      // Git strips one trailing slash; a pattern still ending with one ("build//") matches no path (review round 2 of
      // PR #118, note 1: never judge a path git keeps as left out).
      dirOnly = true;
      line = line.slice(0, -1);
      if (line.endsWith("/")) continue;
    }
    if (line === "") continue;
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    const tokens = globTokens(line);
    // A malformed glob (an unclosed `[`, a lone `\` at its end) matches nothing in git: such a rule decides nothing.
    if (tokens === null) continue;
    rules.push({ negate, dirOnly, tokens: [...(anchored ? [] : [{ kind: "dirs" }]), ...tokens] });
  }
  return rules;
}

/**
 * A glob's tokens (D-558): a literal character; `?` (one character of a name); `*` (any run within a name); `**` alone
 * between slashes (any run, across folders); `**` followed by `/` (nothing, or any folders); a `[...]` class. Matched by
 * `globMatch` in time proportional to the pattern's length times the path's, never by a backtracking regular expression:
 * the project's own `.gitignore` is the project's text, and no pattern of it may stall the service (review round 1 of
 * PR #118). `null` for a glob git's matcher refuses, and so never matches: a `[` with no closing `]`, or a `\` with
 * nothing after it (review round 2 of PR #118, note 1).
 */
function globTokens(glob) {
  const tokens = [];
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      const before = index === 0 || glob[index - 1] === "/";
      const after = glob[index + 2] === undefined || glob[index + 2] === "/";
      if (before && after) {
        if (glob[index + 2] === "/") {
          tokens.push({ kind: "dirs" });
          index += 2;
        } else {
          tokens.push({ kind: "all" });
          index += 1;
        }
        continue;
      }
      tokens.push({ kind: "name" });
      index += 1;
    } else if (char === "*") tokens.push({ kind: "name" });
    else if (char === "?") tokens.push({ kind: "one" });
    else if (char === "\\") {
      if (index + 1 >= glob.length) return null;
      tokens.push({ kind: "char", char: glob[index + 1] });
      index += 1;
    } else if (char === "[") {
      if (glob.indexOf("]", index + 2) === -1) return null;
      const end = glob.indexOf("]", index + 2);
      let body = glob.slice(index + 1, end);
      const negate = body.startsWith("!") || body.startsWith("^");
      if (negate) body = body.slice(1);
      const ranges = [];
      for (let at = 0; at < body.length; at += 1) {
        let low = body[at];
        if (low === "\\" && at + 1 < body.length) low = body[(at += 1)];
        if (body[at + 1] === "-" && at + 2 < body.length) {
          let high = body[at + 2];
          at += 2;
          if (high === "\\" && at + 1 < body.length) high = body[(at += 1)];
          ranges.push([low.codePointAt(0), high.codePointAt(0)]);
        } else ranges.push([low.codePointAt(0), low.codePointAt(0)]);
      }
      tokens.push({ kind: "class", negate, ranges });
      index = end;
    } else tokens.push({ kind: "char", char });
  }
  return tokens;
}

/** Whether one character matches a token that stands for one character. */
function oneMatches(token, char) {
  if (token.kind === "char") return token.char === char;
  if (char === "/") return false;
  if (token.kind === "one") return true;
  const code = char.codePointAt(0);
  const inside = token.ranges.some(([low, high]) => code >= low && code <= high);
  return token.negate ? !inside : inside;
}

/** Whether `tokens` match all of `text`: dynamic programming over (token, position), O(tokens × length), no backtracking. */
export function globMatch(tokens, text) {
  const length = text.length;
  let next = new Array(length + 1).fill(false);
  next[length] = true;
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    const row = new Array(length + 1).fill(false);
    // For "dirs": whether some slash at or after j has `next` true just after it.
    let slashAhead = false;
    for (let at = length; at >= 0; at -= 1) {
      if (token.kind === "name") row[at] = next[at] || (at < length && text[at] !== "/" && row[at + 1]);
      else if (token.kind === "all") row[at] = next[at] || (at < length && row[at + 1]);
      else if (token.kind === "dirs") {
        if (at < length && text[at] === "/" && next[at + 1]) slashAhead = true;
        row[at] = next[at] || slashAhead;
      } else row[at] = at < length && oneMatches(token, text[at]) && next[at + 1];
    }
    next = row;
  }
  return next[0];
}

/** Whether `rules` leave out the path `rel` (relative to the project's folder), a folder when `folder`. */
export function isIgnored(rules, rel, folder) {
  let out = false;
  for (const rule of rules) {
    if (rule.dirOnly && !folder) continue;
    if (globMatch(rule.tokens, rel)) out = !rule.negate;
  }
  return out;
}

/** A file's identity as the capture compares it: size, change and modification times (ns), inode. */
const fingerprint = (stats) => `${String(stats.size)}:${String(stats.mtimeNs)}:${String(stats.ctimeNs)}:${String(stats.ino)}`;

/** The project's own .gitignore lines, or null with why when it cannot be read as one plain file. */
function gitignoreLines(rootFd) {
  try {
    const data = readOne(rootFd, ".gitignore", ".gitignore");
    return data === null ? { lines: [] } : { lines: data.toString("utf8").split(/\r?\n/) };
  } catch (error) {
    return { lines: [], why: said(error) };
  }
}

/**
 * Increment 1.10 (D-558): what a project's folder holds outside its ignored paths, as a capture takes it before a
 * shell command (and lists it at admission). `request`: `{ ignore, gitignore, known, content }`. Walks the folder at
 * `rootFd`, never entering an ignored folder; each file is named with its fingerprint, and, when `content` is asked and
 * its fingerprint differs from `known[path]`, read through its own handle (its hash and bytes answered). A file JUNO
 * cannot keep (a link, a device, a FIFO or socket, a special bit, a second name, a name that is not UTF-8, a folder on
 * another file system, more bytes than the bound) is named in `uncaptured` with why; it is never a refusal of the
 * whole capture. More than `limits.entries` files and folders not ignored refuses the capture (a Refusal).
 */
export function scanTree(rootFd, request) {
  const { entries, bytes: maxBytes } = bound();
  const known = request !== null && typeof request === "object" && request.known !== null && typeof request.known === "object" ? request.known : {};
  const content = request?.content === true;
  const given = Array.isArray(request?.ignore) ? request.ignore.filter((line) => typeof line === "string") : [];
  const uncaptured = [];
  const project = request?.gitignore === true ? gitignoreLines(rootFd) : { lines: [] };
  if (project.why !== undefined) uncaptured.push({ path: ".gitignore", why: `the project's .gitignore was not read: ${project.why}` });
  const patterns = [...given, ...project.lines.map((line) => line.replace(/\r$/, "")).filter((line) => line.trim() !== "" && !line.startsWith("#"))];
  const rules = ignoreRules(patterns);
  const top = fstatSync(rootFd, { bigint: true });
  const files = [];
  const contents = new Map();
  let listed = 0;
  let read = 0;
  const walk = (fd, rel) => {
    let names;
    try {
      names = namesIn(fd);
    } catch (error) {
      uncaptured.push({ path: rel, why: `the folder cannot be listed (${code(error)})` });
      return;
    }
    for (const raw of names) {
      const name = utf8(raw);
      const shownPath = rel === "" ? nameOf(raw) : `${rel}/${nameOf(raw)}`;
      let seen;
      try {
        seen = lstatSync(at(fd, name ?? raw), { bigint: true });
      } catch (error) {
        uncaptured.push({ path: shownPath, why: `it changed while it was listed (${code(error)})` });
        continue;
      }
      const path = rel === "" ? (name ?? "") : `${rel}/${name ?? ""}`;
      if (name !== null && isIgnored(rules, path, seen.isDirectory())) continue;
      listed += 1;
      if (listed > entries) throw new Refusal(`the project holds more than ${String(entries)} files and folders that the checkpoint does not ignore (the parameter checkpoint.max_entries)`);
      if (name === null) {
        uncaptured.push({ path: shownPath, why: "its name is not valid UTF-8, so JUNO cannot record it exactly (D-231)" });
        continue;
      }
      if ((Number(seen.mode) & 0o7000) !== 0) {
        uncaptured.push({ path, why: bitsText(path, Number(seen.mode)) });
        continue;
      }
      if (seen.isDirectory()) {
        if (seen.dev !== top.dev) {
          uncaptured.push({ path, why: "it is on another file system (a mount inside the project)" });
          continue;
        }
        let child;
        try {
          child = system.enter(fd, name);
        } catch (error) {
          uncaptured.push({ path, why: `the folder cannot be opened without following a link (${code(error)})` });
          continue;
        }
        try {
          walk(child, path);
        } finally {
          close(child);
        }
        continue;
      }
      if (!seen.isFile()) {
        uncaptured.push({ path, why: `it is a ${kindOf(seen)}: JUNO keeps only regular files` });
        continue;
      }
      if (seen.nlink !== 1n) {
        uncaptured.push({ path, why: `it has ${String(seen.nlink)} names (a hard link): JUNO keeps a file only when it has one name (D-157)` });
        continue;
      }
      if (seen.size > BigInt(maxBytes)) {
        uncaptured.push({ path, why: `it holds more than ${String(maxBytes)} bytes (the parameter checkpoint.max_bytes)` });
        continue;
      }
      const fp = fingerprint(seen);
      if (!content || known[path] === fp) {
        files.push({ path, fp });
        continue;
      }
      if (read + Number(seen.size) > maxBytes) {
        uncaptured.push({ path, why: `this capture already keeps ${String(maxBytes)} bytes (the parameter checkpoint.max_bytes)` });
        continue;
      }
      let data;
      try {
        data = readOne(fd, name, path, true);
      } catch (error) {
        uncaptured.push({ path, why: said(error) });
        continue;
      }
      if (data === null) continue;
      read += data.length;
      const sha256 = createHash("sha256").update(data).digest("hex");
      contents.set(sha256, data);
      files.push({ path, fp, sha256 });
    }
  };
  walk(rootFd, "");
  return { rules: patterns, files, uncaptured, contents };
}

const base64Of = (contents) => Object.fromEntries([...contents].map(([hash, data]) => [hash, data.toString("base64")]));

/**
 * The sealed program's entry. `argv`: `<checkpoint|check|restore|files|put|scan> <base> <root> <dev> <ino>`, where `base` is the folder
 * standing for /work (the mount, in the sealed context) and `dev`/`ino` are what JUNO's own handle on the workspace
 * reads: a different folder (one put in its place before the mount) is refused before anything is read or changed.
 * Every operation reads its request as JSON from `input`, with the bounds (`limits`, D-559); `check` and `restore` read
 * `{ manifest, contents? }` (contents: hash → base64), `files` `{ paths }`, `put` `{ files, contents }`, `scan` the
 * capture's request (D-558). Prints one JSON object.
 */
export async function main(argv, input) {
  const [op, base, root, dev, ino] = argv;
  // Every answer carries, in its own field, the entries refused for a special bit (D-248); never inside a text.
  const answer = (value) => process.stdout.write(JSON.stringify(bitEntries.size === 0 ? value : { ...value, bits: [...bitEntries] }));
  // What is said before anything could have changed. For a restore that is `refused`: the one answer JUNO reads as
  // "nothing was changed"; any other end of a restore run (an error later, no answer at all) counts as changed (D-230).
  const early = (reason) => answer(op === "restore" || op === "put" ? { refused: [reason] } : { error: reason });
  let baseFd;
  try {
    baseFd = system.root(base);
  } catch (error) {
    return early(`the workspace cannot be opened as a folder (${code(error)}); nothing was read or changed`);
  }
  try {
    const identity = fstatSync(baseFd, { bigint: true });
    if (String(identity.dev) !== dev || String(identity.ino) !== ino) return early("the folder mounted for the workspace is not the one JUNO opened (it was replaced); nothing was read or changed");
    let request = null;
    if (!["checkpoint", "check", "restore", "files", "put", "scan"].includes(op)) return answer({ error: `unknown operation ${String(op)}` });
    try {
      request = JSON.parse(await input());
    } catch {
      return early("the request is not JSON; nothing was changed");
    }
    // D-559: the bounds come with every request, from the registered parameters; none, and nothing is read or changed.
    try {
      setLimits(request?.limits);
    } catch (error) {
      return early(`${said(error)}; nothing was read or changed`);
    }
    // The undo never opens the folder as it stands (D-234): it judges the way to it, moves it aside and makes it again.
    if (op === "check") return answer({ refusals: [...(typeof wanted(request?.manifest) === "string" ? [wanted(request?.manifest)] : []), ...undoRefusals(baseFd, root)] });
    if (op === "restore") {
      const contents = request?.contents !== null && typeof request?.contents === "object" ? request.contents : {};
      try {
        return answer(undoTo(baseFd, root, request?.manifest, (hash) => (typeof contents[hash] === "string" ? Buffer.from(contents[hash], "base64") : Buffer.alloc(0))));
      } catch (error) {
        // Thrown after a check passed: the folder may have changed (D-230).
        return answer({ failed: `the restore stopped part way: ${said(error)}`, kept: null });
      }
    }
    const opened = openRootAt(baseFd, root);
    if (!opened.ok) return early(opened.reason);
    // D-546: one change's files, kept before it runs (a read-only mount), and put back by an undo (a writable one).
    if (op === "files") {
      try {
        const read = readFiles(opened.fd, request?.paths);
        return answer({ files: read.files, contents: base64Of(read.contents) });
      } catch (error) {
        return answer({ error: said(error), ...heldIn(error) });
      } finally {
        close(opened.fd);
      }
    }
    // D-558: what the project holds outside its ignored paths (a read-only mount), with the bytes asked for.
    if (op === "scan") {
      try {
        const scanned = scanTree(opened.fd, request);
        return answer({ scanned: { rules: scanned.rules, files: scanned.files, uncaptured: scanned.uncaptured }, contents: base64Of(scanned.contents) });
      } catch (error) {
        return answer({ error: said(error) });
      } finally {
        close(opened.fd);
      }
    }
    if (op === "put") {
      try {
        const contents = request?.contents !== null && typeof request?.contents === "object" ? request.contents : {};
        let planned;
        try {
          planned = putFiles(opened.fd, request?.files, (hash) => (typeof contents[hash] === "string" ? Buffer.from(contents[hash], "base64") : Buffer.alloc(0)));
        } catch (error) {
          return answer({ refused: [`${said(error)}; nothing was changed`], ...(Array.isArray(error?.touched) ? { touched: error.touched } : {}), ...heldIn(error) });
        }
        try {
          const done = planned.change();
          return answer({ put: done.put, contents: base64Of(done.contents) });
        } catch (error) {
          if (error?.unchanged === true) return answer({ refused: [`${said(error)}; nothing was changed`], ...heldIn(error) });
          const partial = error !== null && typeof error === "object" && "partial" in error ? error.partial : { put: [], contents: new Map() };
          return answer({ stopped: said(error), put: partial.put, contents: base64Of(partial.contents), ...heldIn(error) });
        }
      } finally {
        close(opened.fd);
      }
    }
    try {
      // The copy's mount is read-only, where the kernel answers every write test "no": whether the runner could undo
      // the folder is judged by the `check` run, on a writable mount, which reads no file (D-228).
      const listed = listTree(opened.fd, { content: true, mayChange: () => true });
      if (!listed.ok) return answer({ error: listed.reason });
      return answer({ manifest: listed.manifest, contents: Object.fromEntries([...listed.contents].map(([hash, data]) => [hash, data.toString("base64")])) });
    } finally {
      close(opened.fd);
    }
  } finally {
    close(baseFd);
  }
}

/** Reads standard input to its end. */
export async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
