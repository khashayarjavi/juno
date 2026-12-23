import { platform } from "../../platform/src/index.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runBoundedProgram } from "../../mediated/src/index.js";
import type { PackageLimits } from "./parameters.js";
import { PackageRefusal } from "./refusal.js";
import type { PackageTree, TreeEntry } from "./tree.js";

/**
 * A package from an https git address, pinned to one commit (plan item 2). Only that commit is fetched, into a bare
 * scratch copy: nothing is checked out, no hook, submodule or filter runs, no login is asked for or sent, and only https
 * is spoken. The download is bounded in time by JUNO and in size by the system (`prlimit`).
 */

export type GitPrograms = {
  readonly git: string;
  /** The program that bounds what git writes; null where the system has none, and nothing is fetched there. */
  readonly prlimit: string | null;
  /** Options put before every git command that reaches the address; a test maps an https address to a local folder here. */
  readonly options?: readonly string[];
};
export const SYSTEM_GIT: GitPrograms = Object.freeze({ git: platform().programs.git, prlimit: platform().programs.limit });

export type Address = { readonly url: string; readonly ref: string | null; readonly folder: string };

const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const REF = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/;

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new PackageRefusal("the address has a % part that means nothing; copy it again from the project's page");
  }
}

/** THE reading of an address (D-413): https, no login in it; `#<commit, branch or tag>`, or GitHub's own page of a folder. */
export function readAddress(text: string): Address {
  const typed = text.trim();
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    throw new PackageRefusal("that is not an address JUNO can read; it starts with https://");
  }
  if (url.protocol !== "https:") throw new PackageRefusal("JUNO takes packages only from an https:// address");
  // Never repeats the address: it may hold a password.
  if (url.username !== "" || url.password !== "") throw new PackageRefusal("the address has a login in it; JUNO never keeps one. Give the address without it");
  if (url.search !== "") throw new PackageRefusal("the address has a ? part JUNO does not use; give the project's own address");
  if (/[^\x21-\x7E]/.test(typed)) throw new PackageRefusal("the address holds a space or a letter that is not plain; copy it again from the project's page");
  let path = url.pathname.replace(/\/+$/, "");
  let ref = decoded(url.hash.slice(1));
  let folder = "";
  const page = url.hostname === "github.com" ? /^(\/[^/]+\/[^/]+)\/(?:tree|commit|blob)\/([^/]+)(?:\/(.+))?$/.exec(path) : null;
  if (page !== null) {
    path = page[1] ?? "";
    ref = ref === "" ? (page[2] ?? "") : ref;
    folder = decoded(page[3] ?? "").replace(/(^|\/)SKILL\.md$/, "");
  }
  if (path === "") throw new PackageRefusal("the address names no project, only a site");
  if (ref !== "" && (!REF.test(ref) || ref.includes(".."))) throw new PackageRefusal("what stands after the # is not a commit, a branch or a tag");
  return { url: `https://${url.host}${path}`, ref: ref === "" ? null : ref, folder };
}

export type Fetched = { readonly tree: PackageTree; readonly commit: string; readonly url: string; readonly folder: string };

export async function fetchPackage(address: string, scratchIn: string, limits: PackageLimits, programs: GitPrograms, stop: AbortSignal): Promise<Fetched> {
  const { url, ref, folder } = readAddress(address);
  const { prlimit } = programs;
  if (prlimit === null) throw new PackageRefusal("JUNO cannot yet bound what fetching an address writes to this computer's disk, so it fetches none here. Give it the package's folder");
  const scratch = mkdtempSync(join(scratchIn, "git-"));
  const close = (): void => {
    rmSync(scratch, { recursive: true, force: true });
  };
  const git = async (args: readonly string[], reading: { readonly input?: string; readonly encoding?: "latin1"; readonly maxOutput?: number } = {}): Promise<string> => {
    const argv = [`--fsize=${String(limits.sourceBytes)}`, programs.git, "-C", scratch, "-c", `core.hooksPath=${platform().programs.gitNothing}`, "-c", "core.fsmonitor=false", "-c", "credential.helper=", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "submodule.recurse=false", "-c", "gc.auto=0", ...(programs.options ?? []), ...args];
    const result = await runBoundedProgram(prlimit, argv, { timeoutMs: limits.fetchMs, signal: stop, env: { PATH: platform().programs.searchPath, HOME: "/nonexistent", LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: platform().programs.refuse, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: platform().programs.gitNothing }, ...reading });
    if (stop.aborted) throw new PackageRefusal("JUNO stopped while it was fetching it");
    if (result.code === null) throw new PackageRefusal(`fetching it took longer than ${String(limits.fetchMs / 1000)} s (the parameter extensions.fetch_seconds) or was larger than ${String(limits.sourceBytes)} bytes (extensions.max_source_bytes), so JUNO stopped`);
    if (result.code !== 0) throw new PackageRefusal(`JUNO could not fetch it from ${url}. git says: ${result.stderr.trim().split("\n").slice(-2).join(" / ").replace(/[^\x20-\x7E]/g, "?").slice(0, 500) || "nothing"}`);
    return result.stdout;
  };
  try {
    let commit = ref !== null && COMMIT.test(ref) ? ref : "";
    if (commit === "") {
      const wanted = ref === null ? ["HEAD"] : [`refs/heads/${ref}`, `refs/tags/${ref}^{}`, `refs/tags/${ref}`];
      const listed = new Map((await git(["ls-remote", "--quiet", url, ...wanted])).split("\n").map((line) => line.split("\t")).map(([oid = "", name = ""]) => [name, oid] as const));
      commit = wanted.map((name) => listed.get(name)).find((oid) => oid !== undefined) ?? "";
      if (!COMMIT.test(commit)) throw new PackageRefusal(ref === null ? `${url} has nothing in it yet` : `${url} has no commit, branch or tag named ${ref}; a commit is named by all its 40 characters`);
    }
    await git(["init", "--quiet", "--bare", ...(commit.length === 64 ? ["--object-format=sha256"] : []), "."]);
    await git(["fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules", url, commit]);
    // The very commit asked for, never what the other side chose to send.
    await git(["cat-file", "-e", `${commit}^{commit}`]);
    const entries: (TreeEntry & { readonly oid: string })[] = [];
    for (const line of (await git(["ls-tree", "-r", "-z", "-l", "--full-tree", commit])).split("\0")) {
      if (line === "") continue;
      const read = /^(\d{6}) (\w+) ([0-9a-f]+) +(\d+|-)\t([^]*)$/.exec(line);
      if (read === null) throw new PackageRefusal("JUNO could not read the project's list of files as git wrote it");
      const [, mode = "", , oid = "", size = "", path = ""] = read;
      entries.push({ path, kind: mode === "120000" ? "link" : mode.startsWith("100") ? "file" : "other", executable: mode === "100755", size: size === "-" ? 0 : Number(size), oid });
    }
    const oids = new Map<TreeEntry, string>(entries.map((entry) => [entry, entry.oid]));
    const read = async (asked: readonly TreeEntry[]): Promise<readonly Buffer[]> => {
      if (asked.length === 0) return [];
      const total = asked.reduce((sum, entry) => sum + entry.size, 0);
      // Each file comes with a header line and a line break: far under 256 bytes.
      const raw = Buffer.from(await git(["cat-file", "--batch"], { input: `${asked.map((entry) => oids.get(entry) ?? "").join("\n")}\n`, encoding: "latin1", maxOutput: total + asked.length * 256 }), "latin1");
      let at = 0;
      return asked.map((entry) => {
        const end = raw.indexOf(0x0a, at);
        const header = raw.toString("latin1", at, end === -1 ? at : end);
        if (header !== `${oids.get(entry) ?? ""} blob ${String(entry.size)}`) throw new PackageRefusal("JUNO could not read the project's files as git wrote them");
        const bytes = raw.subarray(end + 1, end + 1 + entry.size);
        at = end + 1 + entry.size + 1;
        return bytes;
      });
    };
    return { tree: { entries, read, close }, commit, url, folder };
  } catch (error: unknown) {
    close();
    throw error;
  }
}
