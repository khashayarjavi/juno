import { performance } from "node:perf_hooks";
import { URL } from "node:url";
import { type GitObject, GitPack, STEPS, breathe } from "./git-pack.js";
import type { PackageLimits } from "./parameters.js";
import { PackageRefusal } from "./refusal.js";
import { PATH_MAX, type PackageTree, type TreeEntry, pathRefusal } from "./tree.js";

/**
 * A package from an https git address, pinned to one commit (plan item 2). JUNO asks the server itself, in git's own
 * protocol (version 2: https://git-scm.com/docs/protocol-v2), so nobody needs a git on his computer (Phase 3A Increment
 * 3A.10; D-759). Only that commit is fetched, into memory: nothing is written, no hook, submodule or filter runs, no
 * login is asked for or sent, and only https is spoken. The download is bounded in time and in size.
 */

/** The request to the server: the system's own `fetch`, or a test's. */
export type GitCall = (url: string, init: { readonly method: "GET" | "POST"; readonly headers: Readonly<Record<string, string>>; readonly body?: string; readonly redirect: "manual"; readonly signal: AbortSignal }) => Promise<Response>;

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

/** The three signs that stand between lines: the end, a new part, the end of the answer. */
const END = "0000";
const PART = "0001";
const line = (text: string): string => `${(Buffer.byteLength(text) + 5).toString(16).padStart(4, "0")}${text}\n`;

/** How often a project's server may send JUNO on to another address: git's own bound (`http.followRedirects`), which its servers know. */
const REDIRECTS = 20;

/** Gives `take` each line of an answer in its own bytes, null where a part of it ends. None is kept: a small answer may unpack to millions of lines. */
async function eachLine(answer: Buffer, signal: AbortSignal, take: (line: Buffer | null) => void): Promise<void> {
  // Reading a line's words costs by its length, so both are counted: how many lines, and how many bytes in them.
  for (let at = 0, steps = 0; at < answer.length; ) {
    if (steps >= STEPS) {
      steps = 0;
      await breathe(signal);
    }
    const size = /^[0-9a-f]{4}$/.test(answer.toString("latin1", at, at + 4)) ? Number.parseInt(answer.toString("latin1", at, at + 4), 16) : -1;
    if (size < 0 || size === 3 || at + size > answer.length) throw new PackageRefusal("the server did not answer as a git server does");
    take(size < 4 ? null : answer.subarray(at + 4, at + size));
    at += Math.max(4, size);
    steps += Math.max(1, size);
  }
}
const words = (each: Buffer): string => each.toString("utf8").replace(/\n$/, "");
/** What the server says of itself, as plain letters. */
const said = (text: string): string => text.trim().replace(/[^\x20-\x7E]/g, "?").slice(0, 500);

class GitServer {
  readonly #call: GitCall;
  readonly #limits: PackageLimits;
  readonly #signal: AbortSignal;
  #url: string;
  /** The words that name the kind of sums the project uses, sent back with each request. */
  algorithm: "sha1" | "sha256" = "sha1";

  constructor(url: string, call: GitCall, limits: PackageLimits, signal: AbortSignal) {
    this.#url = url;
    this.#call = call;
    this.#limits = limits;
    this.#signal = signal;
  }

  async #answer(response: Response): Promise<Buffer> {
    if (!response.ok) throw new PackageRefusal([401, 403, 404].includes(response.status) ? `there is no project that anyone may read there (the server answered ${String(response.status)})` : `the server answered ${String(response.status)}`);
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of (response.body ?? []) as AsyncIterable<Uint8Array>) {
      size += part.byteLength;
      if (size > this.#limits.sourceBytes) throw new PackageRefusal(`it is larger than ${String(this.#limits.sourceBytes)} bytes (the parameter extensions.max_source_bytes), so JUNO stopped`);
      parts.push(part);
    }
    return Buffer.concat(parts);
  }

  /** Asks the server what it is; a project that has moved is followed to its new https address. */
  async greet(): Promise<void> {
    const ASKED = "/info/refs?service=git-upload-pack";
    const seen = new Set<string>();
    for (;;) {
      seen.add(this.#url);
      if (seen.size > REDIRECTS + 1) throw new PackageRefusal(`the server sends JUNO on more than ${String(REDIRECTS)} times`);
      const response = await this.#call(`${this.#url}${ASKED}`, { method: "GET", headers: { "user-agent": "git/juno", "git-protocol": "version=2" }, redirect: "manual", signal: this.#signal });
      const to = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (to !== null) {
        await response.body?.cancel();
        const next = new URL(to, `${this.#url}${ASKED}`);
        if (next.protocol !== "https:" || next.username !== "" || next.password !== "" || !next.href.endsWith(ASKED)) throw new PackageRefusal("the server sends JUNO to an address that is not a git project's");
        this.#url = next.href.slice(0, -ASKED.length);
        if (seen.has(this.#url)) throw new PackageRefusal("the server sends JUNO round in a circle");
        continue;
      }
      let [speaks, shallow, algorithm] = [false, false, "sha1"];
      await eachLine(await this.#answer(response), this.#signal, (each) => {
        const word = each === null ? "" : words(each);
        speaks ||= word === "version 2";
        shallow ||= word.startsWith("fetch=") && word.slice("fetch=".length).split(" ").includes("shallow");
        if (word.startsWith("object-format=")) algorithm = word.slice("object-format=".length);
      });
      if (!speaks || !shallow) throw new PackageRefusal("the server speaks an older git than JUNO does");
      if (algorithm !== "sha1" && algorithm !== "sha256") throw new PackageRefusal("the project uses sums JUNO does not know");
      this.algorithm = algorithm;
      return;
    }
  }

  async #ask(command: string, words: readonly string[]): Promise<Buffer> {
    const body = [line(`command=${command}`), line("agent=git/juno"), line(`object-format=${this.algorithm}`), PART, ...words.map(line), END].join("");
    return this.#answer(await this.#call(`${this.#url}/git-upload-pack`, { method: "POST", headers: { "user-agent": "git/juno", "git-protocol": "version=2", "content-type": "application/x-git-upload-pack-request", accept: "application/x-git-upload-pack-result" }, body, redirect: "manual", signal: this.#signal }));
  }

  /** The commit each of these names stands for, a tag's own commit among them. */
  async named(names: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const found = new Map<string, string>();
    await eachLine(await this.#ask("ls-refs", ["peel", ...names.map((name) => `ref-prefix ${name}`)]), this.#signal, (each) => {
      const [oid = "", name = "", ...more] = each === null ? [] : words(each).split(" ");
      if (names.includes(name)) found.set(name, more.find((word) => word.startsWith("peeled:"))?.slice("peeled:".length) ?? oid);
    });
    return found;
  }

  /** This one commit with all its files, without what came before it. */
  async commit(oid: string): Promise<GitPack> {
    const answer = await this.#ask("fetch", ["no-progress", "ofs-delta", "deepen 1", `want ${oid}`, "done"]);
    // The files' own bytes are moved together where they lie: they are never more than the lines that carry them.
    let [files, length] = [false, 0];
    await eachLine(answer, this.#signal, (each) => {
      if (each === null) return;
      if (!files) {
        if (each.toString("latin1", 0, 4) === "ERR ") throw new PackageRefusal(`the server says: ${said(words(each).slice(4))}`);
        files = each.length < 16 && words(each) === "packfile";
        return;
      }
      // Each line's first byte says what it carries: 1 the files, 2 words on how far it is, 3 why it stops.
      if (each[0] === 3) throw new PackageRefusal(`the server says: ${said(each.toString("utf8", 1))}`);
      if (each[0] === 1) length += each.copy(answer, length, 1);
    });
    if (!files) throw new PackageRefusal("the server sent no files");
    return GitPack.read(answer.subarray(0, length), { algorithm: this.algorithm, bytes: this.#limits.sourceBytes, objects: objectsIn(this.#limits) }, this.#signal);
  }
}

/** A file lies in a folder of its own at worst, and the commit itself is one more. */
const objectsIn = (limits: PackageLimits): number => limits.sourceFiles * 2 + 1;

type Listed = TreeEntry & { readonly oid: string };

/** Every file of a commit, folder by folder. */
async function filesOf(pack: GitPack, commit: string, limits: PackageLimits, signal: AbortSignal): Promise<Listed[]> {
  const of = async (oid: string, kind: GitObject["kind"]): Promise<Buffer> => {
    const object = await pack.object(oid, signal);
    // The very commit asked for, never what the other side chose to send.
    if (object?.kind !== kind) throw new PackageRefusal(kind === "commit" ? `there is no commit ${commit}` : "the project's files did not arrive whole");
    return object.bytes;
  };
  const top = /^tree ([0-9a-f]+)\n/.exec((await of(commit, "commit")).toString("latin1", 0, 128))?.[1] ?? "";
  const files: Listed[] = [];
  const folders: { readonly oid: string; readonly path: string }[] = [{ oid: top, path: "" }];
  const more = (): void => {
    looked += 1;
    if (looked > objectsIn(limits)) throw new PackageRefusal(`it holds more than ${String(limits.sourceFiles)} files (the parameter extensions.max_source_files)`);
  };
  let looked = 0;
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    const tree = await of(folder.oid, "tree");
    const length = commit.length / 2;
    for (let at = 0; at < tree.length; ) {
      more();
      const [space, end] = [tree.indexOf(0x20, at), tree.indexOf(0, at)];
      if (space === -1 || end < space || end + length >= tree.length + 1) throw new PackageRefusal("JUNO could not read the project's list of files as git wrote it");
      if (space - at > 6) throw new PackageRefusal("JUNO could not read the project's list of files as git wrote it");
      // Some old programs wrote a folder's number with a zero before it.
      const mode = tree.toString("latin1", at, space).replace(/^0+/, "");
      // No more of a name is made into letters than shows that it is too long.
      const name = tree.toString("utf8", space + 1, Math.min(end, space + 1 + 4 * PATH_MAX));
      // A name is one folder's own: with a `/` in it, two lists could show one path.
      if (name === "" || name.includes("/")) throw new PackageRefusal("it holds a file whose name git does not allow");
      const [path, oid] = [`${folder.path}${name}`, tree.toString("hex", end + 1, end + 1 + length)];
      at = end + 1 + length;
      // Judged as it is listed: folders in folders by the thousand would make paths of millions of letters each.
      const refusal = pathRefusal(path);
      if (refusal !== null) throw new PackageRefusal(refusal);
      if (mode === "40000") folders.push({ oid, path: `${path}/` });
      // Another project inside this one is named only, never fetched.
      else if (mode === "160000") files.push({ path, kind: "other", executable: false, size: 0, oid });
      else {
        const file = pack.about(oid);
        if (file?.kind !== "blob") throw new PackageRefusal("the project's files did not arrive whole");
        files.push({ path, kind: mode === "120000" ? "link" : mode.startsWith("100") ? "file" : "other", executable: mode === "100755", size: file.size, oid });
      }
    }
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

export async function fetchPackage(address: string, limits: PackageLimits, call: GitCall, stop: AbortSignal): Promise<Fetched> {
  const { url, ref, folder } = readAddress(address);
  const late = AbortSignal.timeout(limits.fetchMs);
  const signal = AbortSignal.any([stop, late]);
  const why = (error: unknown): string => {
    if (stop.aborted) return "JUNO stopped while it was fetching it";
    if (late.aborted) return `fetching it took longer than ${String(limits.fetchMs / 1000)} s (the parameter extensions.fetch_seconds), so JUNO stopped`;
    const [own, cause] = error instanceof Error ? [error.message, error.cause instanceof Error ? error.cause.message : ""] : [String(error), ""];
    return `JUNO could not fetch it from ${url}: ${said(cause === "" ? own : cause)}`;
  };
  try {
    const server = new GitServer(url, call, limits, signal);
    await server.greet();
    let commit = ref !== null && COMMIT.test(ref) ? ref : "";
    if (commit === "") {
      const wanted = ref === null ? ["HEAD"] : [`refs/heads/${ref}`, `refs/tags/${ref}`];
      const listed = await server.named(wanted);
      commit = wanted.map((name) => listed.get(name)).find((oid) => oid !== undefined) ?? "";
      if (!COMMIT.test(commit)) throw new Missing(ref === null ? `${url} has nothing in it yet` : `${url} has no commit, branch or tag named ${ref}; a commit is named by all its 40 characters`);
    }
    const pack = await server.commit(commit);
    const entries = await filesOf(pack, commit, limits, signal);
    const oids = new Map<TreeEntry, string>(entries.map((entry) => [entry, entry.oid]));
    // The files are read when he has chosen among them, which takes what time he likes. All the reading together has the time
    // of a fetch once more: a server can send a few bytes that unpack to days of work, and other changes of packages wait.
    let left = limits.fetchMs;
    const read = async (asked: readonly TreeEntry[]): Promise<readonly Buffer[]> => {
      const files: Buffer[] = [];
      const began = performance.now();
      const over = left >= 1 ? AbortSignal.timeout(Math.floor(left)) : AbortSignal.abort();
      const ends = AbortSignal.any([stop, over]);
      try {
        for (const entry of asked) {
          const object = await pack.object(oids.get(entry) ?? "", ends);
          if (object?.kind !== "blob") throw new PackageRefusal("the project's files did not arrive whole");
          files.push(object.bytes);
        }
      } catch (error: unknown) {
        throw over.aborted && !stop.aborted ? new PackageRefusal(`reading its files took longer than ${String(limits.fetchMs / 1000)} s (the parameter extensions.fetch_seconds), so JUNO stopped`) : error;
      } finally {
        left -= performance.now() - began;
      }
      return files;
    };
    return { tree: { entries, read, close: () => undefined }, commit, url, folder };
  } catch (error: unknown) {
    throw error instanceof Missing ? new PackageRefusal(error.message) : new PackageRefusal(why(error));
  }
}

/** What the server answered well, and is not there. */
class Missing extends Error {}
