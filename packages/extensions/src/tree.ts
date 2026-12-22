import { PackageRefusal } from "./refusal.js";

/** The longest path in a package, in characters; a link names one, so it is no longer either. */
export const PATH_MAX = 1_024;

/** The most folders a path may go down, so that checking one is quick. */
const DEPTH_MAX = 64;

/** One entry of the place a package is taken from, before any of it is read. */
export type TreeEntry = { readonly path: string; readonly kind: "file" | "link" | "other"; readonly executable: boolean; readonly size: number };

/** A zip file or a git commit, opened: what it lists, and the bytes of the entries asked for. Nothing is unpacked to disk. */
export interface PackageTree {
  readonly entries: readonly TreeEntry[];
  read(entries: readonly TreeEntry[]): Promise<readonly Buffer[]>;
  close(): void;
}

/** THE rule for an entry's path (D-413): inside the folder it came in, in one spelling only. Null when it is, else why not. */
export function pathRefusal(path: string): string | null {
  const shown = JSON.stringify(path.slice(0, 200));
  if (path.length === 0 || path.length > PATH_MAX) return `it holds a file whose name is empty or too long (${shown})`;
  if (/[\p{Cc}]/u.test(path)) return `it holds a file name with a control character (${shown})`;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.split("/").includes("..")) return `it holds a path that leaves the package (${shown})`;
  if (path.includes("\\")) return `it holds a file name with a backslash (${shown})`;
  if (path.split("/").length > DEPTH_MAX) return `it holds a path more than ${String(DEPTH_MAX)} folders deep (${shown})`;
  if (path.split("/").some((part) => Buffer.byteLength(part) > 255)) return `it holds a file or folder name longer than 255 bytes (${shown})`;
  if (path.split("/").some((part) => part === "" || part === ".")) return `it holds a path JUNO does not take as it is written (${shown})`;
  return null;
}

/** Refuses a place that lists a path leaving it, a path twice, or one path as both a file and a folder. */
export function judgeEntries(entries: readonly TreeEntry[]): void {
  const paths = new Set<string>();
  for (const { path } of entries) {
    const refusal = pathRefusal(path);
    if (refusal !== null) throw new PackageRefusal(refusal);
    if (paths.has(path)) throw new PackageRefusal(`it holds the same path twice (${JSON.stringify(path)})`);
    paths.add(path);
  }
  for (const path of paths) {
    for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1)) {
      if (paths.has(path.slice(0, at))) throw new PackageRefusal(`it holds ${JSON.stringify(path.slice(0, at))} as a file and as a folder`);
    }
  }
}
