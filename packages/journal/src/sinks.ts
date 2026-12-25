import { platform } from "../../platform/src/index.js";
import { type KeyObject, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { delimiter, basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { HostPath, WORK_NAMESPACE, parseAtBoundary, hostPathsOverlap, inWorkNamespace } from "../../contracts/src/index.js";
import { type Anchor, TaskDigest, anchorPath, encodeAnchor } from "./anchor.js";
import { SSH_ENVIRONMENT } from "./anchor-ssh.js";
import { executeOutbound } from "../../registry/src/index.js";

/**
 * Where anchors go, and the key that signs them (spec §3.4.1, v0.6 C1, v0.6.1 V6-4; DECISIONS.md D-122).
 *
 * A destination offers two operations: append an anchor, and list a task's anchors. It never replaces or deletes one:
 * an anchor at a task and seq already stored is refused. Every destination uses the same layout,
 * `<task digest>/<seq, 12 digits>.json` (`anchorPath`), so `juno journal check` reads any of them the same way.
 */

export interface AnchorSink {
  /** Appends one anchor. Throws `AnchorSinkError` when the destination refuses it or cannot be reached. */
  append(anchor: Anchor): Promise<void>;
  /** The stored anchors of a task (by its digest), as raw JSON values: the checker parses and verifies them. */
  list(task: string): Promise<unknown[]>;
  /**
   * The stored anchors of several tasks, read from the destination once (a service's start-up check of its whole
   * journal, D-202). A destination that cannot be reached fails the whole listing.
   */
  listMany(tasks: readonly string[]): Promise<Map<string, unknown[]>>;
}

/**
 * The operator's public repository, as the background copier uses it (P3A-R7; D-699): what it holds, and a copy of
 * several anchors at once. Both reach the network, so nothing a call waits for ever uses them.
 */
export interface AnchorPublisher {
  /** The anchors it holds of the tasks, as raw JSON values. */
  held(tasks: readonly string[]): Promise<Map<string, unknown[]>>;
  /** Looks at its history, which may only ever add anchors, then copies these; one it holds, byte for byte, is left as it is. */
  publish(anchors: readonly Anchor[]): Promise<void>;
  /** Ends what is running and refuses what comes after: the service stops. */
  end(): void;
}

export class AnchorSinkError extends Error {
  override readonly name: string = "AnchorSinkError";
}

/** What an anchor destination holds contradicts what this machine holds, or it removed or changed an anchor. */
export class AnchorDisagreesError extends AnchorSinkError {
  override readonly name: string = "AnchorDisagreesError";
}

/**
 * The pinned repository could not be shown to hold what was just written, or the destination's own files were changed
 * under the running service (operator ruling D-211 item 1; D-213). Nothing this run anchors can then be taken as off
 * the host, so the session layer stops every session, not only the one whose anchor failed.
 */
export class AnchorReadBackError extends AnchorDisagreesError {
  override readonly name = "AnchorReadBackError";
}

/**
 * The pinned anchor repository could not be reached, or did not answer in time (D-272): the one failure a start reads
 * the anchors again for. A repository that answers and disagrees, or a clone changed under the service, is never this.
 */
export class AnchorUnreachableError extends AnchorSinkError {
  override readonly name = "AnchorUnreachableError";
}

/** The destination already holds an anchor at this task and seq; it is never replaced. */
export class AnchorExistsError extends AnchorSinkError {
  override readonly name = "AnchorExistsError";
}

export class JournalKeyError extends Error {
  override readonly name = "JournalKeyError";
}

/** The runner's journal key: it signs anchors only, and is never the operator's grant-signing key (§3.4.1 V6-4). */
export type JournalKey = { readonly privateKey: KeyObject; readonly publicKey: KeyObject };

const PRIVATE_FILE = "journal-key.pem";
/** The journal key's public half, in the journal key folder: what `juno journal check --key` reads (§3.4.1). */
export const JOURNAL_KEY_PUBLIC_FILE = "journal-key.pub.pem";
const PUBLIC_FILE = JOURNAL_KEY_PUBLIC_FILE;

/**
 * Loads the runner's journal key from `dir`, creating it on first start (an Ed25519 pair; the private half mode 0600,
 * the directory 0700). The directory must lie outside the capability namespace and outside the journal, so no
 * selector can name it and nothing reading the journal finds it. The public half is written beside it for
 * `juno journal check`.
 */
export function loadOrCreateJournalKey(dir: string, options: { readonly journalRoot: string }): JournalKey {
  const path = parseAtBoundary("journal key directory", HostPath, dir);
  if (inWorkNamespace(path)) throw new JournalKeyError(`the journal key directory ${path} lies in the capability namespace ${WORK_NAMESPACE} (§3.2, §3.4.1)`);
  if (hostPathsOverlap(path, options.journalRoot)) throw new JournalKeyError(`the journal key directory ${path} overlaps the journal ${options.journalRoot} (§3.4.1)`);
  const privatePath = join(path, PRIVATE_FILE);
  if (!existsSync(privatePath)) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const pair = generateKeyPairSync("ed25519");
    platform().secrets.keep(privatePath, pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString());
    writeExclusive(join(path, PUBLIC_FILE), pair.publicKey.export({ type: "spki", format: "pem" }).toString(), 0o644);
  }
  const privateKey = createPrivateKey(readFileSync(privatePath, "utf8"));
  if (privateKey.asymmetricKeyType !== "ed25519") throw new JournalKeyError("the journal key must be an Ed25519 key");
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

function writeExclusive(path: string, text: string, mode: number): void {
  const fd = openSync(path, "wx", mode);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Whether two keys are the same public key. */
export function sameKey(a: KeyObject, b: KeyObject): boolean {
  const der = (key: KeyObject): Buffer => (key.type === "private" ? createPublicKey(key) : key).export({ type: "spki", format: "der" });
  return der(a).equals(der(b));
}

const ContainerTarget = z.strictObject({ composeFile: HostPath, project: z.string().min(1), service: z.string().min(1) });

/**
 * The test stand-in for the off-host destination (§3.4.1: "a separate container exposing an append-only interface and
 * holding its own volume"): the `anchors` service, whose fixed entrypoint offers append and list only
 * (containers/anchor-store.mjs). Reached by `docker compose run` with an argv array; no shell.
 */
export class ContainerAnchorSink implements AnchorSink {
  readonly #target: z.infer<typeof ContainerTarget>;

  constructor(target: { readonly composeFile: string; readonly project: string; readonly service: string }) {
    this.#target = parseAtBoundary("anchor container", ContainerTarget, target);
  }

  #args(operation: readonly string[]): string[] {
    const { composeFile, project, service } = this.#target;
    return ["compose", "-f", composeFile, "-p", project, "run", "--rm", "--no-deps", "-T", service, ...operation];
  }

  async append(anchor: Anchor): Promise<void> {
    const [task, file] = anchorPath(anchor.task, anchor.seq).split("/") as [string, string];
    const result = await outbound(this.#args(["append", task, file.slice(0, -".json".length), encodeAnchor(anchor).trimEnd()]));
    if (result.exitCode === 3) throw new AnchorExistsError(`the anchor store refused the anchor: ${result.stderr.toString("utf8").trim()}`);
    if (result.exitCode !== 0) throw new AnchorSinkError(`the anchor store refused the anchor: ${result.stderr.toString("utf8").trim()}`);
  }

  async list(task: string): Promise<unknown[]> {
    const result = await outbound(this.#args(["list", TaskDigest.parse(task)]));
    if (result.exitCode !== 0) throw new AnchorSinkError(`the anchor store did not list: ${result.stderr.toString("utf8").trim()}`);
    return parseList(result.stdout.toString("utf8"));
  }

  async listMany(tasks: readonly string[]): Promise<Map<string, unknown[]>> {
    const listed = new Map<string, unknown[]>();
    for (const task of tasks) listed.set(task, await this.list(task));
    return listed;
  }
}

async function outbound(args: readonly string[], file = platform().programs.containers, env?: Readonly<Record<string, string>>, timeoutMs?: number, cwd?: string, signal?: AbortSignal): Promise<{ exitCode: number | null; stdout: Buffer; stderr: Buffer }> {
  try {
    return await executeOutbound({ file, args }, { ...(env === undefined ? {} : { env }), ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(cwd === undefined ? {} : { cwd }), ...(signal === undefined ? {} : { signal }) });
  } catch (error: unknown) {
    // It did answer, with more than is ever read: nothing of it can be relied on.
    if (error instanceof Error && "code" in error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new AnchorDisagreesError(`the anchor destination's answer to ${args.find((arg) => /^[a-z]+(-[a-z]+)*$/.test(arg)) ?? file} is longer than JUNO reads`);
    throw new AnchorSinkError(`the anchor destination could not be reached: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseList(text: string): unknown[] {
  const raw = z.array(z.string()).parse(JSON.parse(text));
  return raw.map((item) => JSON.parse(item) as unknown);
}

/** Reads anchors stored in the common layout under a directory (a clone of `juno-anchors`, or a copy of the store). */
export function readAnchorDirectory(dir: string, task: string): unknown[] {
  const taskDir = join(dir, TaskDigest.parse(task));
  if (!existsSync(taskDir)) return [];
  return readdirSync(taskDir)
    .filter((name) => /^[0-9]{12}\.json$/.test(name))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(taskDir, name), "utf8")) as unknown);
}

/** The anchor repository as the verified anchor pin names it (D-208); enforcement's `VerifiedPin` has these fields. */
export type PinnedRepository = {
  readonly url: string;
  readonly branch: string;
  readonly transport: "ssh" | "local";
  readonly knownHosts: string | null;
  readonly pushKey: string | null;
  /** The git program, by its absolute path. The pin is the only place that names it (operator ruling D-211 item 1; D-213). */
  readonly git: string;
};

/**
 * What a stored file at an anchor's path holds. One that is no JSON is given as its text: it is no anchor, and the check
 * says so (`anchor_invalid`), as of any other value that is none. The repository did answer, so this is no outage.
 */
function anchorValue(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * The only files git writes out of the repository (its sparse checkout): what is at an anchor's path. Anything else the
 * repository holds, whatever its name or depth, can then never keep JUNO from reading the anchors.
 */
const WRITTEN_OUT = `/${"[0-9a-f]".repeat(64)}/${"[0-9]".repeat(12)}.json\n!/*/*/*\n`;

/** The anchors' paths, as git's own pattern for `git log`. */
const ANCHOR_PATHS = `:(glob)${"[0-9a-f]".repeat(64)}/${"[0-9]".repeat(12)}.json`;

/** What this machine's own disk or memory says when reading fails, in the words of the C locale git runs in. */
const THIS_MACHINE = /Permission denied|Input\/output error|Cannot allocate memory|out of memory|Too many open files/i;

/** What git says when it cannot write, a full disk most of all: copying the old clone's objects is the one comparison that writes. */
const NO_ROOM = /No space left on device|Disk quota exceeded|Read-only file system|Out of diskspace|write error|(unable to|couldn't|cannot|failed to) (write|create)/i;

/** An anchor is under 1 KB. A longer file at an anchor's path is none, and is not read. */
const LONGEST_ANCHOR = 65_536;

const ANCHOR_FILE = /^[0-9a-f]{64}\/[0-9]{12}\.json$/;

/**
 * How long one git command may run (review round 6 on PR #51, note 3; D-209): a server that never answers refuses the
 * start, as an unreachable one does, instead of holding it for ever. Two minutes covers a slow fetch of a large history.
 */
export const GIT_TIMEOUT_MS = 120_000;

/** How many paths one `git add` names: each is 81 characters, so this stays far below any system's limit on a command line. */
const PATHS_AT_ONCE = 200;

/** The executable git is given as `GIT_SSH` (anchor-ssh.ts): beside this module in the built code. */
export function defaultSshWrapper(): string {
  return fileURLToPath(new URL("./juno-anchor-ssh.js", import.meta.url));
}

/**
 * A `GIT_DIR` that is no repository. A git command that needs none (`ls-remote`) then runs with no repository at
 * all, wherever they are started: no repository's configuration is read, not even one in the folder they start in
 * (shown with the real git in git-sink.test.ts; D-213).
 */
const NO_REPOSITORY = "/nonexistent/juno-no-repository";

/** The only settings a repository JUNO has just made may hold: what `git init` itself writes, and nothing that names a place or a program. */
const OWN_CONFIG_KEYS: ReadonlySet<string> = new Set(["repositoryformatversion", "filemode", "bare", "logallrefupdates", "ignorecase", "precomposeunicode", "symlinks"]);

/** Why a repository's configuration is not one `git init` alone wrote (null: it is). */
function foreignConfig(text: string): string | null {
  let section: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (line.startsWith("[")) {
      if (line !== "[core]") return `it has a section ${line}`;
      section = line;
      continue;
    }
    const match = /^([A-Za-z]+) = (true|false|[0-9]+)$/.exec(line);
    if (section === null || match === null || !OWN_CONFIG_KEYS.has((match[1] ?? "").toLowerCase())) return `it has the line ${JSON.stringify(line)}`;
  }
  return null;
}

/** The object id git gives a file's bytes, in the repository's hash (40 hex digits: SHA-1; 64: SHA-256). */
function blobId(bytes: Buffer, length: number): string {
  return createHash(length === 64 ? "sha256" : "sha1").update(`blob ${String(bytes.length)}\0`, "utf8").update(bytes).digest("hex");
}

/**
 * The real destination (§3.4.1 v0.6.1, D-094, D-098): the operator's public `juno-anchors` repository. Each anchor is
 * one new file, one commit, one push; the repository's protection refuses any push that rewrites or deletes history, so
 * nothing the host holds can replace an anchor already pushed. A file that already exists is refused here, before
 * anything is committed.
 *
 * Which repository that is, and which git program reaches it, is not the host's to say (operator rulings D-206 item 2
 * and D-211 item 1; D-208, D-213). The program is the one the root-owned pin names. Every command names the pinned URL
 * and branch itself, never a remote the local clone configures; git runs with an environment of its own, in which no
 * user or system git configuration is read, only the pinned transport is allowed, and SSH goes through `juno-anchor-ssh`
 * with the pinned host key and push key. The local clone is a cache and is never trusted:
 *   1. at the first use in a process (a service's start), a new, empty repository is made beside the clone and the
 *      pinned branch is fetched into it from the pinned URL;
 *   2. the clone the host holds is compared with what was fetched. A clone that is behind, or equal, agrees. A clone
 *      with commits the repository lacks agrees only if they do nothing but add anchor files on top of a commit the
 *      repository has (a push that failed before a restart); those anchors are then pushed. Anything else (another
 *      repository's history, a commit that changes or removes a file, an anchor that differs from the repository's)
 *      is a clone that disagrees with the repository, and the start is refused;
 *   3. the new repository then replaces the clone, so everything read afterwards is what the pinned repository holds,
 *      and nothing of the old clone's configuration, hooks or files remains.
 *
 * The repository JUNO works in has no say either (round 7 finding F2; D-213). Its settings are not relied on; that is
 * not the same as never read (review round 8; operator ruling D-214 item 5; D-216):
 *   4. its own configuration must stay exactly what JUNO's `git init` wrote (a `[core]` section of git's own
 *      housekeeping values). It is compared before every command that runs in it; any other content, a `url.*.insteadOf`
 *      or `core.sshCommand` for instance, ends the command with `AnchorReadBackError` before git runs. The comparison
 *      does not stop every way git can be made to read other settings: a `.git/commondir` file naming another
 *      repository's settings passes it (round 8, R1), and at a start git reads the old clone's own settings when the
 *      clone is read (round 8, R2, in `#compareCache`). Both need control of the runner account (D-211 item 2), and
 *      neither is relied on: whatever such settings make git do, point 5 accepts only what the pinned repository holds;
 *   5. every anchor is read back from the pinned repository after it is pushed, and every listing is confirmed the same
 *      way: `git ls-remote` for the pinned URL, run with no repository at all (so no repository's configuration can
 *      redirect it), must name the very commit the clone is at. A commit id fixes every file in it, so the anchors then
 *      read are the ones the pinned repository holds; each file read is also checked against that commit's own record of
 *      it. If the pinned repository cannot be shown to hold the anchor, the append fails with `AnchorReadBackError`.
 */
export class GitAnchorSink implements AnchorSink, AnchorPublisher {
  readonly #clone: string;
  readonly #git: string;
  readonly #pin: PinnedRepository;
  readonly #env: Readonly<Record<string, string>>;
  /** The start's fetch and comparison, run once per process; a failed one is run again at the next use. */
  #started: Promise<void> | null = null;
  /** Whether the pinned branch exists in the repository. */
  #born = false;
  /**
   * The repository JUNO works in: the one just fetched, beside the clone, until its anchors are written out as files, and
   * then the clone it became (`#writeOut`). So the clone's folder never holds less than its commit, for `juno doctor`.
   */
  #at: string;
  /** How long one git command may run before it is ended and counted as a failure (review round 6, note 3). */
  readonly #timeoutMs: number;
  /** Aborted when the service stops (`end`): no git command of its background copies outlives it. */
  readonly #ending = new AbortController();
  /** Per repository JUNO made: the configuration its own `git init` wrote, which must not change (D-213). */
  readonly #configs = new Map<string, string>();

  constructor(options: { readonly clone: string; readonly pin: PinnedRepository; readonly ssh?: { readonly wrapper?: string; readonly program?: string }; readonly timeoutMs?: number }) {
    this.#clone = parseAtBoundary("anchor repository clone", HostPath, options.clone);
    if (inWorkNamespace(this.#clone)) throw new AnchorSinkError(`the anchor clone ${this.#clone} lies in the capability namespace ${WORK_NAMESPACE}`);
    this.#at = this.#clone;
    const pin = options.pin as PinnedRepository | undefined;
    if (pin === undefined || pin === null || typeof pin.url !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(pin.branch) || pin.url.startsWith("-")) throw new AnchorSinkError("the anchor destination needs the pinned repository address and branch (D-208)");
    if (pin.transport === "ssh" && (pin.knownHosts === null || pin.pushKey === null)) throw new AnchorSinkError("an SSH anchor repository needs the pinned host key file and push key (D-208)");
    // D-211 item 1: the git program comes from the pin and from nowhere else; it is never looked up on PATH.
    if (typeof pin.git !== "string" || !HostPath.safeParse(pin.git).success) throw new AnchorSinkError("the anchor destination needs the git program the anchor pin names, as an absolute path (D-211, D-213)");
    this.#git = pin.git;
    this.#pin = pin;
    this.#timeoutMs = options.timeoutMs ?? GIT_TIMEOUT_MS;
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs < 1) throw new AnchorSinkError("the git time limit must be a positive whole number of milliseconds");
    // Git's whole environment (D-208): nothing of the runner's own (no GIT_* variable, no HOME configuration) reaches it.
    this.#env = {
      PATH: `${dirname(process.execPath)}${delimiter}${platform().programs.searchPath}`,
      HOME: "/nonexistent",
      LC_ALL: "C",
      GIT_CONFIG_GLOBAL: platform().programs.gitNothing,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ALLOW_PROTOCOL: pin.transport === "ssh" ? "ssh:file" : "file",
      ...(pin.transport === "ssh"
        ? {
            GIT_SSH: options.ssh?.wrapper ?? defaultSshWrapper(),
            GIT_SSH_VARIANT: "ssh",
            [SSH_ENVIRONMENT.program]: options.ssh?.program ?? platform().programs.ssh,
            [SSH_ENVIRONMENT.knownHosts]: pin.knownHosts ?? "",
            [SSH_ENVIRONMENT.pushKey]: pin.pushKey ?? "",
          }
        : {}),
    };
  }

  #refspec(): string {
    return `HEAD:refs/heads/${this.#pin.branch}`;
  }

  /**
   * Before any command runs in a repository JUNO made: its configuration is still what JUNO's `git init` wrote (D-213).
   * A repository this process did not make (the clone before the start replaced it) is never run in.
   */
  #unchanged(repo: string): void {
    const expected = this.#configs.get(repo);
    if (expected === undefined) throw new AnchorReadBackError(`no git command runs in ${repo}: it is not a repository this service made (D-213)`);
    let now: string | null;
    try {
      now = readFileSync(join(repo, ".git", "config"), "utf8");
    } catch {
      now = null;
    }
    if (now !== expected) throw new AnchorReadBackError(`the git settings of the anchor clone ${repo} were changed while the service ran; anchoring reads no settings but its own, so nothing more is anchored through it (D-211, D-213)`);
  }

  async #try(repo: string, args: readonly string[], as: "utf8" | "latin1" = "utf8"): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
    this.#unchanged(repo);
    const result = await outbound(["-C", repo, "-c", `user.name=${platform().places.runner}`, "-c", `user.email=${platform().places.runner}@localhost`, "-c", "commit.gpgsign=false", "-c", `core.hooksPath=${platform().programs.gitNothing}`, "-c", "core.sparseCheckout=true", "-c", "core.sparseCheckoutCone=false", "-c", "core.symlinks=false", ...args], this.#git, this.#env, this.#timeoutMs, undefined, this.#ending.signal);
    // A git command ended by the time limit has no exit code: it is a failure, and says why.
    const stderr = result.exitCode === null ? `git did not finish within ${String(this.#timeoutMs / 1000)} s (the pinned anchor repository did not answer)` : result.stderr.toString("utf8");
    return { exitCode: result.exitCode, stdout: result.stdout.toString(as), stderr };
  }

  async #in(repo: string, args: readonly string[]): Promise<string> {
    const result = await this.#try(repo, args);
    // A command ended by the time limit: the repository did not answer (D-272).
    if (result.exitCode === null) throw new AnchorUnreachableError(`git ${args[0] ?? ""} failed: ${result.stderr.trim()}`);
    if (result.exitCode !== 0) throw new AnchorSinkError(`git ${args[0] ?? ""} failed: ${result.stderr.trim()}`);
    return result.stdout;
  }

  /**
   * Reads what the repository answered, once it is on this machine (D-699). It cannot be an outage any more: when git
   * cannot read it, and neither its time limit nor this machine's disk or memory is why, what the repository holds is at
   * fault, and it vouches for no journal. Only commands that write nothing run here: a full disk never looks like that. A path git prints is left out before its words are looked at.
   */
  async #answered(repo: string, args: readonly string[], as: "utf8" | "latin1" = "utf8"): Promise<string> {
    const result = await this.#try(repo, args, as);
    if (result.exitCode === 0) return result.stdout;
    const why = `git ${args[0] ?? ""} failed: ${result.stderr.trim()}`;
    if (result.exitCode === null) throw new AnchorUnreachableError(why);
    if (!result.stderr.includes("invalid path") && THIS_MACHINE.test(result.stderr.replace(/'[^']*'/g, ""))) throw new AnchorSinkError(why);
    throw new AnchorDisagreesError(`what the anchor repository holds cannot be read: ${why}`);
  }

  #run(args: readonly string[]): Promise<string> {
    return this.#in(this.#at, args);
  }

  /** A git command that needs no repository, run with none: no repository's configuration is read (D-213). */
  #bare(args: readonly string[]): Promise<{ exitCode: number | null; stdout: Buffer; stderr: Buffer }> {
    return outbound(args, this.#git, { ...this.#env, GIT_DIR: NO_REPOSITORY }, this.#timeoutMs, "/", this.#ending.signal);
  }

  /**
   * The commit the pinned repository's branch is at, asked of the pinned URL with no repository at all, so nothing the
   * host's clone holds can answer in its place (D-211 item 1; D-213). Null when the branch does not exist yet.
   */
  async #pinnedHead(): Promise<string | null> {
    const ref = `refs/heads/${this.#pin.branch}`;
    const result = await this.#bare(["ls-remote", "--", this.#pin.url, ref]);
    if (result.exitCode !== 0) {
      const why = result.exitCode === null ? `git did not finish within ${String(this.#timeoutMs / 1000)} s` : result.stderr.toString("utf8").trim();
      throw new AnchorUnreachableError(`the pinned anchor repository could not be reached: ${why}`);
    }
    // `ls-remote` also names every other ref that ends the same way (`refs/heads/a/refs/heads/main`): those are not it.
    for (const line of result.stdout.toString("utf8").split("\n")) {
      const match = /^([0-9a-f]{40}|[0-9a-f]{64})\t(.+)$/.exec(line);
      if (match !== null && match[2] === ref) return match[1] ?? null;
    }
    return null;
  }

  /** Makes a new, empty repository and keeps what its configuration is, which must be git's own housekeeping only. */
  async #init(repo: string): Promise<void> {
    // `git init <folder>` makes the repository in the new, empty folder it is given and reads no repository's
    // configuration; it is started outside every folder (`/`). (`GIT_DIR` cannot be set here: init would make the repository there.)
    const init = await outbound(["init", "--quiet", "--template=", repo], this.#git, this.#env, this.#timeoutMs, "/");
    if (init.exitCode !== 0) throw new AnchorSinkError(`git init failed: ${init.stderr.toString("utf8").trim()}`);
    mkdirSync(join(repo, ".git", "info"), { recursive: true });
    writeFileSync(join(repo, ".git", "info", "sparse-checkout"), WRITTEN_OUT);
    const config = readFileSync(join(repo, ".git", "config"), "utf8");
    const foreign = foreignConfig(config);
    if (foreign !== null) throw new AnchorReadBackError(`the repository git just made at ${repo} does not hold git's own settings only: ${foreign} (D-213)`);
    this.#configs.set(repo, config);
  }

  /** The start's fetch and comparison (see the class comment), once per process. */
  #start(): Promise<void> {
    this.#started ??= this.#fetchAndCompare().catch((error: unknown) => {
      this.#started = null;
      throw error;
    });
    return this.#started;
  }

  async #fetchAndCompare(): Promise<void> {
    const parent = dirname(this.#clone);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    // A start that was cut off may have left its new repository behind; it was never used.
    for (const name of readdirSync(parent)) if (name.startsWith(`${basename(this.#clone)}.fetch-`)) rmSync(join(parent, name), { recursive: true, force: true });
    const fresh = `${this.#clone}.fetch-${randomBytes(8).toString("hex")}`;
    mkdirSync(fresh, { mode: 0o700 });
    try {
      await this.#init(fresh);
      // 1. What the pinned repository holds, asked with no repository's configuration in play.
      let remote = await this.#pinnedHead();
      if (remote !== null) {
        // The branch the pinned repository just listed is fetched from it: a failure here is the repository not reached.
        try {
          await this.#in(fresh, ["fetch", "--quiet", "--no-tags", "--", this.#pin.url, `+refs/heads/${this.#pin.branch}:refs/juno/remote`]);
        } catch (error: unknown) {
          if (error instanceof AnchorSinkError && !(error instanceof AnchorReadBackError) && !(error instanceof AnchorUnreachableError)) throw new AnchorUnreachableError(error.message, { cause: error });
          throw error;
        }
        const fetched = (await this.#answered(fresh, ["rev-parse", "--verify", "refs/juno/remote^{commit}"])).trim();
        // The branch may have moved between the two (another service anchoring): then what was fetched is what counts,
        // and it is confirmed against the pinned repository once more below.
        remote = fetched;
        // The commit is where the branch is; its files are read as git's own objects (`#read`) and written out only later.
        await this.#in(fresh, ["update-ref", "--no-deref", "HEAD", remote]);
      }
      // 2. The clone the host holds, compared with it.
      const replayed = await this.#compareCache(fresh, remote);
      if (replayed > 0) {
        await this.#in(fresh, ["commit", "--quiet", "-m", `anchors the local clone held and the repository lacked (${String(replayed)})`]);
        await this.#in(fresh, ["push", "--quiet", "--", this.#pin.url, this.#refspec()]);
        remote = (await this.#in(fresh, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
      }
      // 3. What is read from now on is the fetched repository; it becomes the clone once it is written out (`#writeOut`).
      this.#at = fresh;
      this.#born = remote !== null;
    } catch (error: unknown) {
      this.#configs.delete(fresh);
      rmSync(fresh, { recursive: true, force: true });
      throw error;
    }
    await this.#confirmed();
  }

  /** Writes the anchors of the commit `repo` is at out as files, when it has one. */
  async #files(repo: string): Promise<void> {
    if ((await this.#commitOf(repo)) !== null) await this.#in(repo, ["reset", "--hard", "--quiet", "HEAD"]);
  }

  /**
   * The fetched repository becomes the clone: its anchors are written out as files, which adding to them, `juno doctor`
   * and `juno journal check` need, and it then takes the clone's place. Reading what the repository holds never depends
   * on it, so a full disk only keeps copies from being made, and leaves the clone there was as it was.
   */
  async #writeOut(): Promise<void> {
    const fresh = this.#at;
    if (fresh === this.#clone) return;
    await this.#files(fresh);
    // In renames: a power cut leaves no half-deleted clone, which would read as one that disagrees. The next start clears
    // the old one away if this one does not.
    const old = `${this.#clone}.fetch-old`;
    rmSync(old, { recursive: true, force: true });
    if (existsSync(this.#clone)) platform().files.replace(this.#clone, old);
    platform().files.replace(fresh, this.#clone);
    this.#configs.set(this.#clone, this.#configs.get(fresh) ?? "");
    this.#configs.delete(fresh);
    this.#at = this.#clone;
    rmSync(old, { recursive: true, force: true });
  }

  /** What was fetched is given up: the next use starts from what the repository holds then. */
  #giveUp(): void {
    this.#started = null;
    if (this.#at === this.#clone) return;
    this.#configs.delete(this.#at);
    rmSync(this.#at, { recursive: true, force: true });
    this.#at = this.#clone;
  }

  /**
   * Compares the clone the host holds with the repository as fetched into `fresh` (at `remote`, or null when the
   * pinned branch does not exist yet). Stages, in `fresh`, every anchor the clone holds in commits the repository
   * lacks, and answers how many; throws when the clone disagrees with the repository. The clone is only ever read as
   * data, from inside `fresh`: no command runs in it. Reading it does let git read the clone's own settings (review
   * round 8, R2; D-216); they are not relied on, because whatever the clone offers must agree with what was fetched from
   * the pinned repository, or the start is refused.
   */
  async #compareCache(fresh: string, remote: string | null): Promise<number> {
    let entries: string[];
    try {
      entries = readdirSync(this.#clone);
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return 0;
      throw new AnchorSinkError(`the local anchor clone ${this.#clone} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (entries.length === 0) return 0;
    const disagrees = (why: string): AnchorDisagreesError => new AnchorDisagreesError(`the local anchor clone ${this.#clone} disagrees with the pinned repository: ${why}. Nothing was changed; keep the clone as evidence and tell the operator (D-206, D-208)`);
    const head = await this.#try(fresh, ["ls-remote", "--", this.#clone, "HEAD"]);
    // A command ended by its time limit has compared nothing: that is a failure to look again after, not a contradiction.
    const unread = (stderr: string): AnchorUnreachableError => new AnchorUnreachableError(`the local anchor clone ${this.#clone} could not be compared: ${stderr}`);
    if (head.exitCode === null) throw unread(head.stderr);
    if (head.exitCode !== 0) throw disagrees("it is not a git repository that can be read");
    if (head.stdout.trim() === "") return 0;
    const fetched = await this.#try(fresh, ["fetch", "--quiet", "--no-tags", "--", this.#clone, "+HEAD:refs/juno/cache"]);
    if (fetched.exitCode === null || NO_ROOM.test(fetched.stderr)) throw unread(fetched.stderr);
    if (fetched.exitCode !== 0) throw disagrees("its history cannot be read");
    const local = (await this.#in(fresh, ["rev-parse", "--verify", "refs/juno/cache^{commit}"])).trim();
    if (local === remote) return 0;
    let base: string | null = null;
    if (remote !== null) {
      if ((await this.#try(fresh, ["merge-base", "--is-ancestor", local, remote])).exitCode === 0) return 0;
      const merge = await this.#try(fresh, ["merge-base", local, remote]);
      if (merge.exitCode === null) throw unread(merge.stderr);
      if (merge.exitCode !== 0 || merge.stdout.trim() === "") throw disagrees("it shares no history with the pinned repository, so it is a clone of something else");
      base = merge.stdout.trim();
    }
    // Commits the repository lacks may only add anchor files.
    const range = base === null ? [local] : [`${base}..${local}`];
    const changes = (await this.#in(fresh, ["log", "-m", "--no-renames", "--format=", "--name-status", ...range])).split("\n").map((line) => line.trim()).filter((line) => line !== "");
    const added = new Set<string>();
    for (const line of changes) {
      const [status, path, ...rest] = line.split("\t");
      if (status !== "A" || path === undefined || rest.length > 0 || !ANCHOR_FILE.test(path)) throw disagrees(`it holds a commit the repository lacks that does more than add an anchor (${line.replace(/\s+/g, " ")})`);
      added.add(path);
    }
    if (added.size > 0) await this.#files(fresh);
    let staged = 0;
    for (const path of [...added].sort()) {
      const content = await this.#in(fresh, ["cat-file", "blob", `${local}:${path}`]);
      const target = join(fresh, path);
      if (existsSync(target)) {
        if (readFileSync(target, "utf8") !== content) throw disagrees(`it holds an anchor at ${path} that differs from the repository's`);
        continue;
      }
      mkdirSync(dirname(target), { recursive: true });
      writeExclusive(target, content, 0o644);
      await this.#in(fresh, ["add", "--", path]);
      staged += 1;
    }
    return staged;
  }

  /** The commit `repo` is at, or null while it has none. */
  async #commitOf(repo: string): Promise<string | null> {
    const local = await this.#try(repo, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    if (local.exitCode === null) throw new AnchorUnreachableError(`git rev-parse failed: ${local.stderr.trim()}`);
    return local.exitCode === 0 ? local.stdout.trim() : null;
  }

  #here(): Promise<string | null> {
    return this.#commitOf(this.#at);
  }

  /** Brings the clone up to the pinned repository's branch, replaying its own unpushed anchors on top. */
  async #sync(): Promise<void> {
    if (!this.#born) {
      if ((await this.#pinnedHead()) === null) return;
      this.#born = true;
    }
    await this.#writeOut();
    await this.#run(["pull", "--rebase", "--quiet", "--no-tags", "--", this.#pin.url, `refs/heads/${this.#pin.branch}`]);
  }

  async append(anchor: Anchor): Promise<void> {
    await this.#start();
    await this.#writeOut();
    await this.#sync();
    if (existsSync(join(this.#clone, anchorPath(anchor.task, anchor.seq)))) throw new AnchorExistsError("an anchor at this seq already exists; anchors are never replaced");
    await this.#copy([anchor]);
  }

  /** Copies several anchors in one commit and one push, each read back (P3A-R7; D-699). */
  async publish(anchors: readonly Anchor[]): Promise<void> {
    let before: string | null = null;
    try {
      await this.#start();
      await this.#writeOut();
      await this.#sync();
      await this.#appendOnly();
      before = await this.#here();
      if (anchors.length > 0) await this.#copy(anchors);
    } catch (error: unknown) {
      // The clone holds only what the repository is known to hold (`juno doctor` counts by it): this batch, which was
      // not confirmed there, is taken out again. The anchors themselves are kept on this machine.
      if (before !== null) await this.#try(this.#clone, ["reset", "--hard", "--quiet", before]).catch(() => undefined);
      // A git command cut short may have left the clone half way (a lock file, a commit not pushed): the next copy starts
      // from what the repository holds, as a service's start does.
      this.#giveUp();
      throw error;
    }
  }

  end(): void {
    this.#ending.abort();
  }

  async #copy(anchors: readonly Anchor[]): Promise<void> {
    const files = anchors.map((anchor) => ({ relative: anchorPath(anchor.task, anchor.seq), text: encodeAnchor(anchor) }));
    for (const { relative, text } of files) {
      const path = join(this.#clone, relative);
      mkdirSync(dirname(path), { recursive: true });
      // Not followed: a link, or a folder, where an anchor belongs is something else than the anchor.
      const there = lstatSync(path, { throwIfNoEntry: false });
      if (there === undefined) writeExclusive(path, text, 0o644);
      else if (!there.isFile() || readFileSync(path, "utf8") !== text) throw new AnchorDisagreesError(`the pinned repository holds another anchor at ${relative} than this machine (§3.4.1)`);
    }
    for (let at = 0; at < files.length; at += PATHS_AT_ONCE) await this.#run(["add", "--force", "--", ...files.slice(at, at + PATHS_AT_ONCE).map(({ relative }) => relative)]);
    if ((await this.#try(this.#clone, ["diff", "--cached", "--quiet"])).exitCode !== 0) await this.#run(["commit", "--quiet", "-m", files.length === 1 ? `anchor ${files[0]?.relative ?? ""}` : `${String(files.length)} anchors`]);
    await this.#push();
    // D-211 item 1: each anchor is read back from the pinned repository; until it is, it is not off the host.
    const head = await this.#confirmed();
    const held = new Map<string, string>();
    if (head !== null) for (const { path, id } of await this.#listed(head, files.map(({ relative }) => relative))) held.set(path, id);
    for (const { relative, text } of files) {
      const id = held.get(relative);
      if (id === undefined || id !== blobId(Buffer.from(text, "utf8"), id.length)) throw new AnchorReadBackError(`the anchor ${relative} was pushed, but the pinned repository does not hold it as written (D-211, D-213)`);
    }
  }

  /**
   * Pushes to the pinned URL, never forcing. Another service of the same runner (the hook and the gateway each anchor,
   * D-198) may have pushed since this clone fetched; the destination then refuses the push as not a fast-forward. The
   * clone's own unpushed commits each add a new file, so they are replayed onto what the destination holds and pushed
   * again, up to three times (D-199). Nothing already pushed is rewritten: the destination refuses that whatever the
   * host holds.
   */
  async #push(): Promise<void> {
    // Nothing committed yet (an empty repository on its first start): nothing to push.
    if ((await this.#here()) === null) return;
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.#run(["push", "--quiet", "--", this.#pin.url, this.#refspec()]);
        this.#born = true;
        return;
      } catch (error: unknown) {
        if (attempt >= 3 || error instanceof AnchorReadBackError) throw error;
        await this.#sync();
      }
    }
  }

  /**
   * The read-back (operator ruling D-211 item 1; D-213). Answers the commit the clone is at once the pinned repository,
   * asked with no repository's configuration in play (`#pinnedHead`), names that very commit for the pinned branch;
   * null when neither holds anything yet. Another service of the same runner may have pushed in between, so the clone
   * is brought up to the repository and asked again, up to three times. A clone that still is not where the pinned
   * repository is has not been shown to be off the host: `AnchorReadBackError`.
   */
  async #confirmed(): Promise<string | null> {
    for (let attempt = 1; ; attempt += 1) {
      const pinned = await this.#pinnedHead();
      const here = await this.#here();
      if (pinned === here) return here;
      if (attempt >= 3) throw new AnchorReadBackError(`the pinned anchor repository's branch is at ${pinned ?? "nothing"}, and the local clone at ${here ?? "nothing"}, after pushing: what was pushed did not reach the pinned repository (D-211, D-213)`);
      if (pinned !== null) this.#born = true;
      await this.#sync();
      await this.#push();
    }
  }

  /** What every listing does first: the start's comparison (once), then fetch, push what is pending, read back, and read the history. */
  async #current(): Promise<string | null> {
    await this.#start();
    // D-198: an anchor committed in the clone but never pushed is not off the host. The read-back pushes it first, so
    // what is listed is what the destination holds; a push that fails fails the listing. With nothing to push there is
    // no push, so one that the repository refuses cannot keep its anchors from being read.
    return this.#confirmed();
  }

  /**
   * What the commit `head` records at `paths` (an anchor), or right inside them (a task's folder, named with a `/` at its
   * end): git opens no other folder it holds, however deep.
   */
  async #listed(head: string, paths: readonly string[]): Promise<{ readonly id: string; readonly bytes: number; readonly path: string }[]> {
    const files: { readonly id: string; readonly bytes: number; readonly path: string }[] = [];
    for (let at = 0; at < paths.length; at += PATHS_AT_ONCE) {
      for (const line of (await this.#answered(this.#at, ["ls-tree", "-l", "--full-tree", head, "--", ...paths.slice(at, at + PATHS_AT_ONCE)])).split("\n")) {
        const match = /^100644 blob ([0-9a-f]{40}|[0-9a-f]{64}) +([0-9]+)\t(.+)$/.exec(line);
        if (match !== null && ANCHOR_FILE.test(match[3] ?? "")) files.push({ id: match[1] ?? "", bytes: Number(match[2]), path: match[3] ?? "" });
      }
    }
    return files;
  }

  /** The bytes of files the repository holds, by their ids: git writes them one after the other, and each is checked by its id. */
  async #blobs(files: readonly { readonly id: string; readonly bytes: number }[]): Promise<Map<string, Buffer>> {
    const wanted = [...new Map(files.map((file) => [file.id, file.bytes]))];
    const read = new Map<string, Buffer>();
    for (let at = 0; at < wanted.length; at += PATHS_AT_ONCE) {
      const batch = wanted.slice(at, at + PATHS_AT_ONCE);
      const all = Buffer.from(await this.#answered(this.#at, ["show", ...batch.map(([id]) => id)], "latin1"), "latin1");
      let from = 0;
      for (const [id, bytes] of batch) {
        const one = all.subarray(from, (from += bytes));
        if (blobId(one, id.length) !== id) throw new AnchorDisagreesError(`git gave other bytes for ${id} than the anchor repository holds`);
        read.set(id, one);
      }
    }
    return read;
  }

  /**
   * The anchors of `tasks` as the confirmed commit `head` records them. The commit's own list of files is read
   * (`git ls-tree`), and the anchors are read as the objects it names, never from the clone's folder. Where they are
   * written out there, each file must be the very bytes that list names; a file changed, added or
   * removed in the clone's folder is therefore never read as an anchor (D-213).
   */
  async #read(head: string | null, tasks: readonly string[]): Promise<Map<string, unknown[]>> {
    const listed = new Map<string, unknown[]>(tasks.map((task) => [TaskDigest.parse(task), []]));
    if (head === null) return listed;
    const files = (await this.#listed(head, [...listed.keys()].map((task) => `${task}/`))).sort((a, b) => (a.path < b.path ? -1 : 1));
    const blobs = await this.#blobs(files.filter((file) => file.bytes <= LONGEST_ANCHOR));
    for (const { id, path, bytes } of files) {
      if (this.#at === this.#clone) {
        let there: Buffer;
        try {
          there = readFileSync(join(this.#clone, path));
        } catch {
          throw new AnchorReadBackError(`the anchor ${path} is in the pinned repository but not in the local clone's folder: the clone was changed under the service (D-213)`);
        }
        if (blobId(there, id.length) !== id) throw new AnchorReadBackError(`the anchor ${path} in the local clone's folder is not the one the pinned repository holds: the clone was changed under the service (D-213)`);
      }
      listed.get(path.slice(0, path.indexOf("/")))?.push(anchorValue(blobs.get(id)?.toString("utf8") ?? `a file of ${String(bytes)} bytes`));
    }
    return listed;
  }

  async list(task: string): Promise<unknown[]> {
    const digest = TaskDigest.parse(task);
    return (await this.listMany([digest])).get(digest) ?? [];
  }

  /** One fetch, one push and one read-back; then every task is read from the commit the pinned repository confirmed. */
  async listMany(tasks: readonly string[]): Promise<Map<string, unknown[]>> {
    const listed = await this.held(tasks);
    await this.#appendOnly();
    await this.#writeOut();
    return listed;
  }

  /**
   * `listMany` before it looks at the history and writes the files out: only what the anchors' own folders hold is read,
   * so nothing else in the repository can keep a contradiction from being seen. `publish` does the rest.
   */
  async held(tasks: readonly string[]): Promise<Map<string, unknown[]>> {
    try {
      return await this.#read(await this.#current(), tasks);
    } catch (error: unknown) {
      // The next look starts from what the repository holds then, fetched afresh, not from this clone.
      this.#giveUp();
      throw error;
    }
  }

  /**
   * The destination's protection keeps every commit, but an ordinary commit can still remove or change an anchor file,
   * and the files are what is read (D-204). So the whole history is read too: anchors are only ever added, and a
   * history in which any commit (a merge included) deletes, changes or renames an anchor file is not a destination the
   * journal can be checked against. Rename detection is turned off (`--no-renames`), so a renamed anchor is listed as
   * what it is here, a file deleted under its own name (D-205); with it on, git lists only the new name.
   * Such a commit can never be taken back out of a protected history, so the refusal
   * stays until the operator acts. A history that cannot be read is refused the same way.
   */
  async #appendOnly(): Promise<void> {
    if ((await this.#here()) === null) return;
    // `--full-history`: with paths named, git else leaves out a side of a merge that ends alike.
    const history = await this.#answered(this.#at, ["log", "-m", "--full-history", "--no-renames", "--diff-filter=DMT", "--format=", "--name-only", "--", ANCHOR_PATHS]);
    const touched = [...new Set(history.split("\n").map((line) => line.trim()).filter((line) => ANCHOR_FILE.test(line)))];
    if (touched.length > 0) {
      throw new AnchorDisagreesError(`the anchor repository's history removes or changes ${String(touched.length)} anchor file(s) (${touched[0] ?? ""}); anchors are only ever added, so this repository can no longer vouch for the journal (§3.4.1, D-204)`);
    }
  }
}
