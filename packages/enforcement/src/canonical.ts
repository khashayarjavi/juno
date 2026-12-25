import { platform } from "../../platform/src/index.js";
import { z } from "zod";
import { type WorkloadTarget, WorkloadTarget as WorkloadTargetSchema, executeOutbound } from "../../registry/src/index.js";
import { WorkFolders, type WorkRoot, parseAtBoundary } from "../../contracts/src/index.js";

/**
 * Canonical scope (spec §2.7.1 "Data fields and scope", v0.6 C4; "Paths that do not exist yet", v0.6.1 V6-2;
 * DECISIONS.md D-113).
 *
 * Step 4 judges every path on its canonical form: symlinks resolved against the volume the effect will touch. A path
 * that does not exist yet is resolved through its longest existing ancestor: the ancestor is canonicalized and must lie
 * in scope, and the missing remainder must hold no `..`, no symlink and no empty component. A path that cannot be
 * resolved (a symlink loop, a permission error, a remainder that fails those conditions) is outside scope. An existing
 * regular file with a link count above 1 is reported `hardLinked` (D-157).
 *
 * Resolution runs where the effect runs, by an operator-fixed program the model never names: the workload image's own
 * node with `RESOLVER_SCRIPT`. It is not in any capability's program enum; the boundary's caller runs it before the
 * boundary judges, and the boundary judges only what it returned.
 */

/**
 * `hardLinked`: the path is an existing regular file with a link count above 1 (D-157). It is the same file as another
 * path, which may lie in any source or none, so a clearance or scope decision cannot judge it by its path.
 * `redirected`: the canonical form (what the kernel resolves) differs from the raw path's lexical normalization in any
 * way (operator ruling 2 of 2026-11-08, D-168). Clearance and scope decisions read it at the safe default: the highest
 * declared class for a read (mode C's classifier), and never reversible for a write (step 4, as D-158).
 * `unwritable`: the existing folders on the canonical path (from the view's root down to the folder the path would be
 * written in) that the resolving user could not read, change and enter (D-221, D-223). A restore runs as that user, so a write
 * below one of them inside a reversible workspace, or in a workspace one of them holds, could not be undone: never
 * reversible (D-234). `mounts`: the existing folders on the same way that lie on another file system than the view's root.
 * `folding` and `unjudged` (D-238): the folders listed on the way (from the view's root down to the one holding the
 * path's last existing part) that the kernel shows to fold case, and those holding no name to ask it with.
 */
export type CanonicalPath =
  | { readonly ok: true; readonly canonical: string; readonly hardLinked?: true; readonly redirected?: true; readonly unwritable?: readonly string[]; readonly mounts?: readonly string[]; readonly folding?: readonly string[]; readonly unjudged?: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/**
 * A raw absolute path's lexical normalization (operator ruling 2 of 2026-11-08, DECISIONS.md D-168): empty and `.`
 * components dropped, each `..` taking away the component before it as text (never above `/`), no trailing slash.
 * Plain paths have the same canonical form; a path whose canonical form differs from it in any way (a symlink in any
 * component, `..` after a symlink, a path that leaves `/` by `..`) is `redirected`.
 */
export function lexicalNormal(path: string): string {
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return "/" + segments.join("/");
}
/** Raw path (as the call carries it, joined to `cwd`) → its canonical form, or why it has none. */
export type CanonicalPaths = ReadonlyMap<string, CanonicalPath>;

export interface PathResolver {
  /**
   * The host folder the resolved paths name, or null when they name a container's volume, which the runner never names
   * on the host. A service checks it is a workspace its start-up check judged (D-194).
   */
  readonly hostRoot?: string | null;
  /** Resolves each raw absolute path. Every path asked for is answered; one the resolver cannot answer is `ok: false`. */
  resolve(paths: readonly string[]): Promise<CanonicalPaths>;
}

/**
 * The resolver, as one self-contained node program. Arguments: the path prefix the program's filesystem view maps
 * from and to (`/work` and `/work` in the workload; a host directory in unit tests), then the raw paths. It prints one
 * JSON array: per path, `{ path, canonical }` or `{ path, error }`.
 */
export const RESOLVER_SCRIPT = String.raw`
const fs = require("node:fs");
const [from, given, ...paths] = process.argv.slice(1);
// D-683: a system may write paths with \ and takes / as well: every host path is read in the one form. A part that such a
// system would open under another name (a stream, a device, a dropped dot or space, a \ of its own) is refused.
const other = require("node:path").sep !== "/";
const plain = (p) => other ? p.split("\\").join("/") : p;
const to = plain(given);
const reread = (part) => other && part !== "." && part !== ".." && (/[\\:*?"<>|]|[ .]$/.test(part) || /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])([ .].*)?$/i.test(part));
const inside = (p) => p === from || p.startsWith(from + "/") ? to + p.slice(from.length) : null;
const outside = (p) => p === to || p.startsWith(to + "/") ? from + p.slice(to.length) : null;
// D-683: a folder that folds case is no danger where the system itself says how a name is stored: the canonical path
// then holds the stored name, whatever was written.
const told = (parent, name) => { try { return fs.realpathSync.native(parent + "/" + swap(name)).endsWith(other ? "\\" + name : "/" + name); } catch { return false; } };
const swap = (text) => { let out = ""; for (const ch of text) { const up = ch.toUpperCase(); out += up === ch ? ch.toLowerCase() : up; } return out === text ? null : out; };
const results = paths.map((path) => {
  if (!path.startsWith("/")) return { path, error: "not absolute" };
  const parts = path.split("/").slice(1);
  if (parts.some(reread)) return { path, error: "holds a name this system would read as another one" };
  // There, .. after a link leads one program back to where the link lies and another to where it leads: refused.
  if (other) for (let at = parts.indexOf(".."); at > 0; at = parts.indexOf("..", at + 1)) {
    for (let end = 1; end <= at; end += 1) {
      const step = inside("/" + parts.slice(0, end).join("/"));
      let link = false;
      try { link = step !== null && fs.lstatSync(step).isSymbolicLink(); } catch { link = false; }
      if (link) return { path, error: "holds .. after a link, which programs here read in two ways" };
    }
  }
  for (let keep = parts.length; keep >= 0; keep -= 1) {
    const ancestor = "/" + parts.slice(0, keep).join("/");
    const mapped = inside(ancestor);
    if (mapped === null) {
      if (keep === 0) return { path, error: "no part of the path lies in the resolver's view" };
      continue;
    }
    let real;
    // .native is libc realpath(3): physical resolution, as the kernel does it (the JS one collapses .. before symlinks).
    try { real = plain(fs.realpathSync.native(mapped)); } catch (error) {
      if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) continue;
      return { path, error: "cannot be resolved: " + (error && error.code ? error.code : "error") };
    }
    const canonicalAncestor = outside(real);
    if (canonicalAncestor === null) return { path, error: "resolves outside the resolver's view" };
    // D-182: every name the kernel matched below the view's root must be listed, byte for byte, in its folder. On a
    // folder that folds case (or Unicode form), realpath keeps the name as written while the kernel opens another entry.
    // D-238: each folder listed on the way is also asked whether it folds case, by the kernel's own answer (D-178 check
    // 3): a listed name with its letter case swapped, not itself listed, must not open the same entry. A folder that
    // folds is reported in "folding"; one holding no name to ask with (no letter whose case can be swapped) in "unjudged".
    const folding = [];
    const unjudged = [];
    {
      let parent = to;
      for (const name of real.slice(to.length).split("/").filter((part) => part !== "")) {
        let listed;
        try { listed = fs.readdirSync(parent); } catch (error) { return { path, error: "cannot be resolved: " + (error && error.code ? error.code : "error") }; }
        if (!listed.includes(name)) return { path, error: "the kernel matched " + JSON.stringify(name) + " to an entry listed under another name: the folder folds case (D-182)" };
        const names = new Set(listed);
        const probe = [name, ...listed].find((entry) => { const other = swap(entry); return other !== null && !names.has(other); });
        if (probe === undefined) unjudged.push(outside(parent));
        else {
          let same = false;
          try { const a = fs.lstatSync(parent + "/" + probe); const b = fs.lstatSync(parent + "/" + swap(probe)); same = a.dev === b.dev && a.ino === b.ino && !told(parent, probe); } catch { same = false; }
          if (same) folding.push(outside(parent));
        }
        parent = parent + "/" + name;
      }
      // D-239 (review round 13): the deepest existing folder is asked too, so the folder holding a part that does not
      // exist yet (a session's folder moved away, say) is never left unasked. An empty one cannot be asked: unjudged.
      let deepest = null;
      try { deepest = fs.lstatSync(parent); } catch { deepest = null; }
      if (deepest !== null && deepest.isDirectory()) {
        let listed = null;
        try { listed = fs.readdirSync(parent); } catch { listed = null; }
        const names = new Set(listed ?? []);
        const probe = (listed ?? []).find((entry) => { const other = swap(entry); return other !== null && !names.has(other); });
        if (probe === undefined) unjudged.push(outside(parent));
        else {
          let same = false;
          try { const a = fs.lstatSync(parent + "/" + probe); const b = fs.lstatSync(parent + "/" + swap(probe)); same = a.dev === b.dev && a.ino === b.ino && !told(parent, probe); } catch { same = false; }
          if (same) folding.push(outside(parent));
        }
      }
    }
    const rest = parts.slice(keep);
    if (rest.some((part) => part === ".." || part === "")) return { path, error: "the missing remainder holds .. or an empty component" };
    if (rest.length > 0) {
      try { fs.lstatSync(mapped + "/" + rest[0]); return { path, error: "a dangling symlink, or an entry that cannot be resolved" }; } catch (error) {
        if (!(error && (error.code === "ENOENT" || error.code === "ENOTDIR"))) return { path, error: "cannot be resolved: " + (error && error.code ? error.code : "error") };
      }
    }
    const tail = rest.filter((part) => part !== ".");
    const canonical = tail.length === 0 ? canonicalAncestor : (canonicalAncestor === "/" ? "" : canonicalAncestor) + "/" + tail.join("/");
    // D-221: the existing folders on the way, from the view's root down to the one the path would be written in, that
    // this process (the user a restore runs as) could not read, change and enter. A restore must do all three to undo a write.
    const unwritable = [];
    const mounts = [];
    {
      const names = real.slice(to.length).split("/").filter((part) => part !== "");
      let folder = to;
      // The restore's own test (kernelMayChange, D-221, D-223): read, change and enter.
      // A folder with a set-user-ID, set-group-ID or sticky bit counts too: in a sticky folder the restore may remove only
      // its own files (D-225).
      const judge = (host, mode) => { try { if ((mode & 0o7000) !== 0) throw new Error("special bit"); fs.accessSync(host, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK); } catch { unwritable.push(outside(host)); } };
      // D-234: a folder on the way on another file system than the view's root (a mount) is reported too: the undo
      // moves a session's folder aside with one rename, which a mount on the way or at the folder itself would stop.
      let rootDev = null;
      for (let index = 0; index <= names.length; index += 1) {
        if (index > 0) folder = folder + "/" + names[index - 1];
        let kind; try { kind = fs.lstatSync(folder); } catch { break; }
        if (!kind.isDirectory()) break;
        if (rootDev === null) rootDev = kind.dev;
        else if (kind.dev !== rootDev) mounts.push(outside(folder));
        judge(folder, kind.mode);
      }
    }
    const extra = { ...(unwritable.length > 0 ? { unwritable } : {}), ...(mounts.length > 0 ? { mounts } : {}), ...(folding.length > 0 ? { folding } : {}), ...(unjudged.length > 0 ? { unjudged } : {}) };
    if (rest.length > 0) return { path, canonical, ...extra };
    // D-157: a regular file with more than one link is the same file under another name, so its class is not its path's.
    let stat; try { stat = fs.statSync(real); } catch (error) { return { path, error: "cannot be resolved: " + (error && error.code ? error.code : "error") }; }
    return stat.isFile() && stat.nlink > 1 ? { path, canonical, hard_linked: true, ...extra } : { path, canonical, ...extra };
  }
  return { path, error: "no ancestor exists" };
});
process.stdout.write(JSON.stringify(results));
`;

const ResolverOutput = z.array(z.union([z.strictObject({ path: z.string(), canonical: z.string(), hard_linked: z.literal(true).optional(), unwritable: z.array(z.string()).optional(), mounts: z.array(z.string()).optional(), folding: z.array(z.string()).optional(), unjudged: z.array(z.string()).optional() }), z.strictObject({ path: z.string(), error: z.string() })]));

/** Reads the resolver's output for `paths`. Anything unreadable, or a path it did not answer, is unresolved (fail-closed). */
export function readResolverOutput(paths: readonly string[], stdout: string): CanonicalPaths {
  const answered = new Map<string, CanonicalPath>();
  let parsed: z.infer<typeof ResolverOutput>;
  try {
    parsed = ResolverOutput.parse(JSON.parse(stdout));
  } catch {
    parsed = [];
  }
  for (const item of parsed) {
    if (!("canonical" in item)) {
      answered.set(item.path, { ok: false, reason: item.error });
      continue;
    }
    // D-168: whether the kernel's answer differs from the path as written, normalized as text.
    const redirected = item.canonical !== lexicalNormal(item.path);
    answered.set(item.path, { ok: true, canonical: item.canonical, ...(item.hard_linked === true ? { hardLinked: true as const } : {}), ...(redirected ? { redirected: true as const } : {}), ...(item.unwritable === undefined ? {} : { unwritable: item.unwritable }), ...(item.mounts === undefined ? {} : { mounts: item.mounts }), ...(item.folding === undefined ? {} : { folding: item.folding }), ...(item.unjudged === undefined ? {} : { unjudged: item.unjudged }) });
  }
  return new Map(paths.map((path) => [path, answered.get(path) ?? { ok: false, reason: "the resolver did not answer" }]));
}

/** The workload image's node: the resolver's program (D-113). Not in any capability's enum. */
export const WORKLOAD_NODE = "/nodejs/bin/node";

/**
 * The resolver's arguments after its program: the script, then `--`, then the view roots and the paths. Every path
 * follows the `--`, so no name can be read as an option of node (D-112 hardening, operator ruling D-120).
 */
export function resolverArgs(from: string, to: string, paths: readonly string[]): string[] {
  return ["-e", RESOLVER_SCRIPT, "--", from, to, ...paths];
}

/** Resolves in a fresh workload container, with the same isolation as every capability call (D-113). */
export class WorkloadPathResolver implements PathResolver {
  readonly #target: WorkloadTarget;

  constructor(target: WorkloadTarget) {
    this.#target = parseAtBoundary("workload target", WorkloadTargetSchema, target);
  }

  /** The workload's paths name its container volume, never a host folder (D-065, D-194). */
  get hostRoot(): null {
    return null;
  }

  async resolve(paths: readonly string[]): Promise<CanonicalPaths> {
    if (paths.length === 0) return new Map();
    const { composeFile, project, service } = this.#target;
    try {
      const result = await executeOutbound({
        file: platform().programs.containers,
        args: ["compose", "-f", composeFile, "-p", project, "run", "--rm", "--no-deps", "-T", "--entrypoint", WORKLOAD_NODE, service, ...resolverArgs("/work", "/work", paths)],
      });
      return readResolverOutput(paths, result.exitCode === 0 ? result.stdout.toString("utf8") : "");
    } catch (error: unknown) {
      const reason = `the resolver did not run: ${error instanceof Error ? error.message : String(error)}`;
      return new Map(paths.map((path) => [path, { ok: false, reason }]));
    }
  }
}

/**
 * Resolves on this host, by the same operator-fixed script, with the workspace's host directory standing for `/work`
 * (D-141). Hook and gateway modes use it: there the harness performs the effect on the host's files, so the paths are
 * resolved where it acts. (Unit tests of mode A use it too, over a directory standing for the work volume.)
 */
export class HostPathResolver implements PathResolver {
  readonly #folders: WorkFolders;
  readonly #node: string;

  constructor(root: string | WorkFolders, node: string = process.execPath) {
    this.#folders = WorkFolders.of(root);
    this.#node = node;
  }

  get hostRoot(): string {
    return this.#folders.base;
  }

  async resolve(paths: readonly string[]): Promise<CanonicalPaths> {
    // Each folder with a place in the namespace is a view of its own (P3A-R3): a link from one into another leads nowhere.
    const views = new Map<WorkRoot["work"], { readonly root: WorkRoot; readonly paths: string[] }>();
    for (const path of paths) {
      const root = this.#folders.rootOf(path);
      const view = views.get(root.work) ?? { root, paths: [] };
      view.paths.push(path);
      views.set(root.work, view);
    }
    const answers = await Promise.all([...views.values()].map(({ root, paths: asked }) => this.#resolve(root, asked)));
    return new Map(answers.flatMap((answer) => [...answer]));
  }

  async #resolve(root: WorkRoot, paths: readonly string[]): Promise<CanonicalPaths> {
    try {
      const result = await executeOutbound({ file: this.#node, args: resolverArgs(root.work, root.host, paths) });
      return readResolverOutput(paths, result.exitCode === 0 ? result.stdout.toString("utf8") : "");
    } catch (error: unknown) {
      const reason = `the resolver did not run: ${error instanceof Error ? error.message : String(error)}`;
      return new Map(paths.map((path) => [path, { ok: false, reason }]));
    }
  }
}
