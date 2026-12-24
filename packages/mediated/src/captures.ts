import { z } from "zod";
import { type IgnoreRule, ignoreRules, isIgnored } from "../../enforcement/src/index.js";
import type { ChangeFile } from "./changes.js";

/**
 * Phase 1 Increment 1.10 (layer L1; D-558): a project's files kept as each is first changed, not the folder copied whole.
 *
 * In an `edit` or `build` session the project's folder is a reversible workspace in `files` mode: admission lists what
 * the folder holds outside its ignored paths (the registered `checkpoint.ignore`, and the project's .gitignore), and
 * keeps no byte. A write or an edit keeps the files it may change before it runs (D-546). A shell command has the
 * folder's files that are not ignored captured before it runs: every file whose fingerprint (size, times, inode)
 * differs from the one last kept is read into the checkpoint store, so the cost is what changed since the last capture,
 * never the folder's size. After its result, the folder is listed again, and every file whose fingerprint moved, that
 * appeared or that went is the command's change, undoable file by file like an edit's. Ignored paths are never kept and
 * never undone, and a write there is judged irreversible.
 */

/** The note of a files-mode workspace's admission: its ignore lines as they stood, and how many entries it lists. */
export const FilesCheckpointNote = z.strictObject({
  type: z.literal("files_checkpoint"),
  root: z.string().startsWith("/work/"),
  workspace: z.string(),
  rules: z.array(z.string()),
  entries: z.number().int().min(0),
  uncaptured: z.array(z.strictObject({ path: z.string(), why: z.string() })),
  taken_by: z.literal("sealed"),
});
export type FilesCheckpointNote = z.infer<typeof FilesCheckpointNote>;

/**
 * The note journalled before a shell command is handed out when some of its effect could not be captured: the files (or
 * the whole folder, `path` its root) whose change JUNO could not undo, each with why. Said before the command runs,
 * never after (Increment 1.10 item 1).
 */
export const ShellUncapturedNote = z.strictObject({
  type: z.literal("shell_uncaptured"),
  call_seq: z.number().int(),
  tool_use_id: z.string().nullable(),
  files: z.array(z.strictObject({ path: z.string(), why: z.string() })).min(1),
});

/** A files-mode workspace as a session holds it: its ignore rules, and each file's fingerprint and hash as last kept. */
export type FilesRoot = { readonly rules: readonly string[]; readonly matcher: readonly IgnoreRule[]; readonly known: Map<string, { readonly fp: string; readonly sha256: string }> };

/** A files-mode workspace from its admission note's ignore lines. */
export function filesRoot(rules: readonly string[]): FilesRoot {
  return { rules, matcher: ignoreRules(rules), known: new Map() };
}

/** Why `canonical` (a path strictly inside `root`) is left out of `root`'s checkpoint, or null when it is kept: it, or a folder on the way to it, matches. */
export function ignoredReason(root: string, files: FilesRoot, canonical: string): string | null {
  if (!canonical.startsWith(`${root}/`)) return null;
  const parts = canonical.slice(root.length + 1).split("/");
  for (let index = 0; index < parts.length; index += 1) {
    const rel = parts.slice(0, index + 1).join("/");
    const folder = index < parts.length - 1;
    // The same judgement as the sealed walk's (workspace-copy.mjs `scanTree`): each name on the way, a folder as a folder,
    // the last as a file; so what a write is judged and what a capture keeps never disagree (D-413).
    if (isIgnored(files.matcher, rel, folder)) {
      return `is left out of its project's checkpoint (${folder ? `the folder ${rel}/ is ignored` : "it is ignored"}: the parameter checkpoint.ignore or the project's .gitignore), so JUNO keeps no copy of it and cannot undo a change to it (D-558)`;
    }
  }
  return null;
}

/** Whether `path`, or a folder on the way to it, was named as not capturable (a folder not walked hides what is in it). */
function uncapturedAlong(uncaptured: ReadonlySet<string>, path: string): boolean {
  const parts = path.split("/");
  return parts.some((_, index) => uncaptured.has(parts.slice(0, index + 1).join("/")));
}

/** One capture of a workspace before a shell command: every file kept (path → fingerprint and hash), and every path JUNO could not keep. */
export type Before = { readonly files: ReadonlyMap<string, { readonly fp: string; readonly sha256: string }>; readonly uncaptured: ReadonlySet<string> };

/**
 * THE change a shell command made to one workspace (D-413, D-558): every file kept before it ran whose fingerprint moved
 * or that is gone (its content before: the kept hash), and every file not there before that is there now (before:
 * null). A path JUNO could not keep before, or one under a folder it could not walk, is never counted as made by the
 * command, so an undo never removes it.
 */
export function shellChange(root: string, before: Before, after: readonly { readonly path: string; readonly fp: string }[]): ChangeFile[] {
  const now = new Map(after.map((file) => [file.path, file.fp]));
  const files: ChangeFile[] = [];
  for (const [path, kept] of before.files) {
    if (now.get(path) !== kept.fp) files.push({ root, path: `${root}/${path}`, before: kept.sha256 });
  }
  for (const [path] of now) {
    if (!before.files.has(path) && !uncapturedAlong(before.uncaptured, path)) files.push({ root, path: `${root}/${path}`, before: null });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * D-743: `moved` without the files that hold what they held before the command. A fingerprint moves too when a file is
 * only touched; an undo would take that for the last change and give back nothing. `now`: what those files hold; one that could not be read stays a change.
 */
export function trueChange(root: string, moved: readonly ChangeFile[], now: readonly { readonly path: string; readonly sha256: string | null }[]): ChangeFile[] {
  const holds = new Map(now.map(({ path, sha256 }) => [`${root}/${path}`, sha256]));
  return moved.filter(({ path, before }) => before === null || holds.get(path) !== before);
}
