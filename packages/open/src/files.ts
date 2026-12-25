import { closeSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { platform } from "../../platform/src/index.js";
import type { PatchOperation } from "../../mediated/src/index.js";
import { ofCall } from "./words.js";

/**
 * JUNO's own hands on the project's files (Phase 3A Increment 3A.9; architecture §4.2): what engine `open` reads and
 * changes for its model, once the kernel has allowed the call. The kernel judged a path; a program at work in the same
 * folder could put a link in its way meanwhile. So each folder on the way is opened from the one above it and held, no
 * link is ever followed, and the file is opened from the last of them: what is opened is what was judged, or nothing is.
 */

/** A call that ran and came to nothing, in words for the model. */
export class CallFailed extends Error {
  override readonly name = "CallFailed";
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? "";
const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A file's text, or null when it is none. */
export function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return text.decode(bytes);
  } catch {
    return null;
  }
}

/** Where `path` really lies: links on the way are followed now, before the kernel is asked, and never again. What is not there yet keeps its name. */
export function realPlace(path: string): string {
  const rest: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync.native(at), ...rest);
    } catch (error: unknown) {
      // A link that leads nowhere is there, and is no name to write to.
      if (!["ENOENT", "ENOTDIR"].includes(codeOf(error)) || lstatSync(at, { throwIfNoEntry: false }) !== undefined || dirname(at) === at) return path;
      rest.unshift(basename(at));
    }
  }
}

export type Found = { readonly kind: "file"; readonly bytes: Buffer } | { readonly kind: "folder"; readonly names: readonly string[] } | { readonly kind: "large"; readonly bytes: number };

export class ProjectFiles {
  readonly #roots: readonly string[];

  /** `roots`: the session's folders by their real paths; what is above them is no AI's to change. */
  constructor(roots: readonly string[]) {
    this.#roots = roots;
  }

  /** Runs `work` with the folder that holds `path`, held open. `make`: folders that are missing on the way are made. */
  within<T>(path: string, work: (folder: number, name: string | undefined) => T, make = false): T {
    const { files } = platform();
    const root = this.#roots.find((each) => files.within(path, each) !== null) ?? dirname(path);
    const names = (files.within(path, root) ?? "").split("/").filter((name) => name !== "");
    const last = names.pop();
    let folder = files.openFolder(root);
    try {
      for (const name of names) {
        const at = files.held(folder, name);
        let next: number;
        try {
          next = files.openFolder(at);
        } catch (error: unknown) {
          if (!make || codeOf(error) !== "ENOENT") throw error;
          mkdirSync(at);
          next = files.openFolder(at);
        }
        files.closeFolder(folder);
        folder = next;
      }
      return work(folder, last);
    } finally {
      files.closeFolder(folder);
    }
  }

  read(path: string, most: number): Found {
    const { files } = platform();
    return this.within(path, (folder, name): Found => {
      const listed = (at: number): Found => ({ kind: "folder", names: readdirSync(files.held(at), { withFileTypes: true }).map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)).sort() });
      if (name === undefined) return listed(folder);
      const at = files.held(folder, name);
      if (lstatSync(at).isDirectory()) {
        const inner = files.openFolder(at);
        try {
          return listed(inner);
        } finally {
          files.closeFolder(inner);
        }
      }
      const fd = files.open(at, "read-at-once");
      try {
        const facts = fstatSync(fd);
        if (!facts.isFile()) throw new CallFailed(ofCall("failed", { why: `${path} is no ordinary file` }));
        return facts.size > most ? { kind: "large", bytes: facts.size } : { kind: "file", bytes: readFileSync(fd) };
      } finally {
        closeSync(fd);
      }
    });
  }

  /** The file as it is now; null when there is none. */
  content(path: string, most: number): Buffer | null {
    try {
      const found = this.read(path, most);
      if (found.kind === "file") return found.bytes;
      throw new CallFailed(found.kind === "large" ? ofCall("too_large", { path, bytes: found.bytes, most }) : ofCall("failed", { why: `${path} is a folder` }));
    } catch (error: unknown) {
      if (["ENOENT", "ENOTDIR"].includes(codeOf(error))) return null;
      throw error;
    }
  }

  /** Puts `content` in the file, where it is: it stays the same file, with its owner and its rights. Answers whether it was made. */
  write(path: string, content: Uint8Array): boolean {
    const { files } = platform();
    return this.within(path, (folder, name) => {
      if (name === undefined) throw new CallFailed(ofCall("failed", { why: `${path} is a folder` }));
      const at = files.held(folder, name);
      const there = lstatSync(at, { throwIfNoEntry: false }) !== undefined;
      const fd = there ? files.open(at, "change") : files.open(at, "make", 0o666);
      try {
        const facts = fstatSync(fd);
        if (!facts.isFile()) throw new CallFailed(ofCall("failed", { why: `${path} is no ordinary file` }));
        // Another name of it may lie outside the project, where no grant reaches.
        if (facts.nlink > 1) throw new CallFailed(ofCall("failed", { why: `${path} is one file with another that has a different name (a hard link), and JUNO does not change both` }));
        for (let done = 0; done < content.length; ) done += writeSync(fd, content, done, content.length - done, done);
        ftruncateSync(fd, content.length);
      } finally {
        closeSync(fd);
      }
      return !there;
    }, true);
  }

  remove(path: string): void {
    this.within(path, (folder, name) => {
      if (name !== undefined) unlinkSync(platform().files.held(folder, name));
    });
  }
}

export type Replacement = { readonly old: string; readonly new: string; readonly all: boolean };

/** `content` with one replacement made, and how many places it changed. Throws, in words for the model, when it does not fit. */
export function replaced(path: string, content: string, change: Replacement): { readonly content: string; readonly places: number } {
  // Read shows a file without the \r of Windows' line ends, so a model writes none: the file keeps its own.
  const own = content.includes("\r\n") && !change.old.includes("\r") ? (words: string) => words.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n") : (words: string) => words;
  const [from, to] = [own(change.old), own(change.new)];
  if (change.old === "") throw new CallFailed(ofCall("failed", { why: "old_string is empty; use Write to make a file" }));
  if (from === to) throw new CallFailed(ofCall("failed", { why: "old_string and new_string are the same" }));
  const places = content.split(from).length - 1;
  if (places === 0) throw new CallFailed(ofCall("failed", { why: `old_string does not stand in ${path}${nearest(content, change.old)}` }));
  if (places > 1 && !change.all) throw new CallFailed(ofCall("failed", { why: `old_string stands ${String(places)} times in ${path}; write more of the text around it, or set replace_all` }));
  return { content: change.all ? content.split(from).join(to) : content.slice(0, content.indexOf(from)) + to + content.slice(content.indexOf(from) + from.length), places };
}

/** What stands where the model may have meant, so it can write it again. */
function nearest(content: string, old: string): string {
  const wanted = old.split("\n").map((line) => line.trim());
  const first = wanted.find((line) => line !== "");
  const lines = content.split(/\r?\n/);
  const at = first === undefined ? -1 : lines.findIndex((line) => line.trim() === first);
  if (at < 0) return "; read the file again";
  const start = Math.max(0, at - wanted.indexOf(first ?? ""));
  return `. The file has, at line ${String(start + 1)}:\n${lines.slice(start, start + wanted.length).join("\n")}`;
}

const EXACT = "@@ exact";
const EXACT_ALL = "@@ exact all";

export type FileEdit = Replacement & { readonly path: string };

/** THE writing of several edits as the one patch the kernel judges (D-413): each edit a hunk of its file, in order. Null: it cannot be written exactly. */
export function patchOf(edits: readonly FileEdit[]): string | null {
  const files = new Map<string, string[]>();
  for (const { path, old, new: to, all } of edits) {
    if (`${old}${to}`.includes("\r") || `${old}${to}`.includes("\0")) return null;
    const lines = files.get(path) ?? [];
    lines.push(all ? EXACT_ALL : EXACT, ...old.split("\n").map((line) => `-${line}`), ...to.split("\n").map((line) => `+${line}`));
    files.set(path, lines);
  }
  return ["*** Begin Patch", ...[...files].flatMap(([path, lines]) => [`*** Update File: ${path}`, ...lines]), "*** End Patch", ""].join("\n");
}

/** The edits of a patch the kernel allowed, as `patchOf` wrote them. */
export function editsOf(operations: readonly PatchOperation[]): readonly FileEdit[] {
  return operations.flatMap((operation) => {
    if (operation.op !== "update" || operation.moveTo !== null) throw new CallFailed(ofCall("failed", { why: "this patch does more than change files" }));
    const edits: { path: string; all: boolean; old: string[]; new: string[] }[] = [];
    for (const line of operation.lines) {
      if (line === EXACT || line === EXACT_ALL) edits.push({ path: operation.path, all: line === EXACT_ALL, old: [], new: [] });
      else if (line.startsWith("-")) edits.at(-1)?.old.push(line.slice(1));
      else if (line.startsWith("+")) edits.at(-1)?.new.push(line.slice(1));
      else throw new CallFailed(ofCall("failed", { why: "this patch is not written as JUNO writes one" }));
    }
    return edits.map(({ path, all, old, new: to }) => ({ path, all, old: old.join("\n"), new: to.join("\n") }));
  });
}
