import { closeSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { platform } from "./index.js";

/**
 * JUNO's own hands on a project's files, for every engine (D-413). A program at work in the folder could put a link in
 * the way of a path the kernel judged, so each folder on the way is opened from the one above it and held, no link is
 * ever followed, and the file is opened from the last of them: what is opened is what was judged, or nothing is.
 */
export class HeldRefused extends Error {
  override readonly name = "HeldRefused";
}

/** Runs `work` with the folder that holds `path`, held open. `make`: folders that are missing on the way are made. */
export function heldWithin<T>(roots: readonly string[], path: string, work: (folder: number, name: string | undefined) => T, make = false): T {
  const { files } = platform();
  const root = roots.find((each) => files.within(path, each) !== null) ?? dirname(path);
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
        if (!make || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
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

/** Puts `content` in the file, where it is: it stays the same file, with its owner and its rights. Answers whether it was made. */
export function heldWrite(roots: readonly string[], path: string, content: Uint8Array): boolean {
  const { files } = platform();
  return heldWithin(roots, path, (folder, name) => {
    if (name === undefined) throw new HeldRefused(`${path} is a folder`);
    const at = files.held(folder, name);
    const there = lstatSync(at, { throwIfNoEntry: false }) !== undefined;
    const fd = there ? files.open(at, "change") : files.open(at, "make", 0o666);
    try {
      const facts = fstatSync(fd);
      if (!facts.isFile()) throw new HeldRefused(`${path} is no ordinary file`);
      // Another name of it may lie outside the project, where no grant reaches.
      if (facts.nlink > 1) throw new HeldRefused(`${path} is one file with another that has a different name (a hard link), and JUNO does not change both`);
      for (let done = 0; done < content.length; ) done += writeSync(fd, content, done, content.length - done, done);
      ftruncateSync(fd, content.length);
    } finally {
      closeSync(fd);
    }
    return !there;
  }, true);
}
