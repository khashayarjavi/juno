import type { FolderReading } from "../../service/src/index.js";
import type { Manifest } from "./manifest.js";
import { packageName } from "./skill.js";
import type { PackageTree, TreeEntry } from "./tree.js";

/** Skills in a project's own folder (plan item 5): what JUNO read there, as a place to install from. */

type Read = Extract<FolderReading, { readonly ok: true }>;

/**
 * The files JUNO read, as a package's place. A file starting with `#!` counts as a program to run: the reading gives
 * contents, not file modes, so a skill's hash depends on its content alone.
 */
export function readingTree(files: Read["files"]): PackageTree {
  const contents = new Map(files.map(({ path, bytes }) => [path, bytes]));
  return {
    entries: files.map(({ path, bytes }): TreeEntry => ({ path, kind: "file", executable: bytes.subarray(0, 2).toString("latin1") === "#!", size: bytes.length })),
    read: (entries) => Promise.resolve(entries.map(({ path }) => contents.get(path) ?? Buffer.alloc(0))),
    close: () => undefined,
  };
}

/** A skill found in a project carries the project in its name, so two projects' skills of one name never mix. */
export function inProject(manifest: Manifest, project: string): Manifest {
  return { ...manifest, title: manifest.title ?? manifest.name, name: packageName(`${manifest.name.slice(0, 24).replace(/-+$/, "")}-in-${project}`) };
}

/** Where such a skill came from, as its package keeps it. */
export function projectPlace(project: string, path: string): string {
  return `${path} in the project ${project}`;
}
