import { lstatSync } from "node:fs";
import { join } from "node:path";
import { type EffectiveParameters, defineParameter } from "../../config/src/index.js";

/**
 * What an AI may read in a project and never change, because the operator's own programs run what it names, outside any
 * sandbox (B-557, B-123): git runs the hooks and the programs of its settings the next time he uses it there.
 */

export const KEPT_PATHS = defineParameter({
  id: "project.kept_paths",
  type: "string",
  pattern: "^[^\\s/]+(/[^\\s/]+)*( [^\\s/]+(/[^\\s/]+)*)*$",
  max_length: 4096,
  default: ".git/config .git/config.worktree .git/hooks .git/commondir .git/modules .git/worktrees",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "enforcement",
  doc: "Files and folders of a project that no AI may change, at any depth, because your own programs run what they name; paths with /, separated by spaces, case is ignored.",
});

const kept = (effective: EffectiveParameters): readonly (readonly string[])[] => effective.read(KEPT_PATHS).split(" ").map((path) => path.toLowerCase().split("/"));

/** THE rule of whether a change of `path` (in the project, with `/`) is one of a kept path: it, below it, or in the place of a folder above it. */
export function changesKept(path: string, effective: EffectiveParameters): boolean {
  const parts = path.toLowerCase().split("/").filter((part) => part !== "");
  return kept(effective).some((each) => parts.some((_, at) => each.every((part, i) => at + i >= parts.length || parts[at + i] === part)));
}

/**
 * The paths a sandbox keeps in a project, for the folders in it that hold a repository (`repositories`, the project itself
 * among them). Where the folder of a kept path is not there, or is a file that points elsewhere, that place itself is
 * kept: whoever could make it would choose what lies below.
 */
export function keptIn(project: string, repositories: readonly string[], effective: EffectiveParameters): readonly string[] {
  const found = new Set<string>();
  for (const repository of repositories) {
    for (const path of effective.read(KEPT_PATHS).split(" ")) {
      const parts = path.split("/");
      let at = join(project, repository);
      for (const [index, part] of parts.entries()) {
        at = join(at, part);
        if (index < parts.length - 1 && !(lstatSync(at, { throwIfNoEntry: false })?.isDirectory() ?? false)) break;
      }
      found.add(at);
    }
  }
  return [...found];
}
