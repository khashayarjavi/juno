import { inject } from "vitest";

/**
 * D-468 item 5: the repository's sources as the run read them once, before any test (`test/support/structural-setup.ts`),
 * by repository-relative path. Every structural test that reads the source tree reads it here, so its own cost per file
 * is a lookup, whatever the size of the tree.
 */
let shared: ReadonlyMap<string, string> | undefined;

export function sharedSources(): ReadonlyMap<string, string> {
  if (shared === undefined) {
    const sources = inject("sources") as [string, string][] | undefined;
    // Never an empty tree: a check over no sources would pass vacuously (review round 3).
    if (sources === undefined || sources.length === 0) throw new Error("the run's one read of the source tree is missing (test/support/structural-setup.ts)");
    shared = new Map(sources);
  }
  return shared;
}

/** The shared sources whose repository-relative path passes `keep`, in the order the run read them. */
export function sourcesWhere(keep: (path: string) => boolean): [string, string][] {
  return [...sharedSources()].filter(([path]) => keep(path));
}

/** Whether any folder on `path` (below its first segment, above its file name) is one of `names`. */
export function inFolder(path: string, names: readonly string[]): boolean {
  return path.split("/").slice(1, -1).some((folder) => names.includes(folder));
}

/** Every package's own TypeScript source (`packages/<package>/src/**.ts`), repository-relative path to text. */
export function packageSources(): [string, string][] {
  return sourcesWhere((path) => /^packages\/[^/]+\/src\/.*\.ts$/.test(path));
}
