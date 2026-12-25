import { platform } from "../../platform/src/index.js";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { type Stats, fstatSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { type ManifestEntry, type Snapshot, Workspace, defaultCheckpointLimits, sameManifest } from "./checkpoint.js";
import { WorkFolders } from "../../contracts/src/index.js";
import type { CheckpointLimits } from "./parameters.js";
import { WORKLOAD_NODE } from "./canonical.js";
import { DIR_MODE, FILE_MODE } from "./workspace-copy.mjs";
import { commandText, guidePointer, junoCommand, operatorPath, operatorText, shownName } from "../../journal/src/index.js";

export { DIR_MODE, FILE_MODE, asideName, ignoreRules, isIgnored, kernelMayChange, listTree, openRoot, openRootAt, remove as removeEntry, restoreTree, undoRefusals, undoTo } from "./workspace-copy.mjs";
export type { IgnoreRule } from "./workspace-copy.mjs";

/**
 * Hook workspaces: their checkpoints and their restores (spec §2.2.2, "restoring that checkpoint is an operator action
 * recorded in the journal"; DECISIONS.md D-221, D-228).
 *
 * The workspace is a folder the Claude Code user controls. Rounds 1, 3, 4 and 5 of PR #60's review (D-223, D-225,
 * D-226, D-227) were one class: JUNO, with the runner's privileges, operating on that folder. The operator's ruling of
 * 2026-11-20 closes the class (D-228): every checkpoint copy, every judgement of whether a checkpoint could be restored,
 * and every restore runs in a context that can reach nothing the Claude Code user cannot reach:
 *
 *   - a fresh container (`dockerSealedLauncher`), on the runner's own rootless runtime: as the runner's host identity
 *     (container root, which rootless Docker maps to the runner) with every capability dropped and no new privileges;
 *     no network; a read-only image (the workload image, whose files are JUNO's public code); no IPC; no logs kept;
 *     the D-025 limits; and exactly one mount, the workspace: read-only for the copy, writable for the restore and for
 *     the judgement of whether the runner could restore (the kernel's write test needs a writable mount; that run
 *     reads no file and changes nothing);
 *   - the checkpoint's bytes cross on standard input and output, so neither the checkpoint store nor the journal, the
 *     journal key, the runner's home or anything else of the runner's is in the container at all;
 *   - the program it runs is `workspace-copy.mjs`, which takes only files and folders, fixed modes, and steps through
 *     folder handles that never follow a link (item 2).
 * A link planted in the workspace resolves inside that container, where the runner's state does not exist.
 *
 * On the host, JUNO only opens the workspace folder itself (never following a link) to learn its identity, which the
 * sealed program compares with the folder it was given before reading or changing anything, and refuses a workspace
 * whose path someone other than root and the runner could replace (`workspaceRefusals`). The read view (`HostReadView`)
 * lists names and kinds without ever opening a file. No root, no sudo, no new privilege for the runner.
 */

/** The image the sealed context runs: the workload image `make containers` builds (distroless node; D-013). */
export const SEALED_IMAGE = "juno-workload:local";

/** One run of the sealed program: the operation, the service's host folder, the workspace root, and its identity. */
export type SealedRequest = {
  readonly op: "checkpoint" | "check" | "restore" | "files" | "put" | "scan";
  /** The service's `--workspace`, a real path, standing for /work. */
  readonly workspace: string;
  readonly root: string;
  /** What JUNO's own handle on `workspace` reads (decimal strings). */
  readonly dev: string;
  readonly ino: string;
  readonly input: string | null;
};
/** Runs the sealed program for a request; the production launcher is `dockerSealedLauncher`. */
export type SealedLauncher = ((request: SealedRequest) => Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }>) & {
  /** Why this launcher cannot take `workspace`; without it, `workspaceRefusals` judges (what a container's mount needs). */
  readonly refusals?: (workspace: string) => string[];
};

const PROGRAM_URL = new URL("./workspace-copy.mjs", import.meta.url);

/** The sealed program's text, as `node --input-type=module -e` runs it. */
export function sealedProgram(): string {
  return `${readFileSync(PROGRAM_URL, "utf8")}\nawait main(process.argv.slice(1), readStdin);\n`;
}

/** The workspace path in the one form a mount option may carry: absolute, with no character the option syntax would read. */
const SAFE_PATH = /^\/[A-Za-z0-9._@+/-]+$/;

/**
 * The `docker run` arguments of the sealed context for `request` (D-228). `rootless`: the runtime maps container root
 * to the runner (Docker's rootless mode), so the program runs as 0:0 there; on a root-run daemon it runs as the
 * runner's own uid and gid. `program`: the text node evaluates (the sealed program; tests probe with their own).
 */
export function sealedDockerArgs(request: SealedRequest, options: { readonly rootless: boolean; readonly image?: string; readonly uid?: number; readonly gid?: number; readonly name?: string }, program: string = sealedProgram()): string[] {
  if (!SAFE_PATH.test(request.workspace)) throw new Error(`the workspace ${request.workspace} holds a character a mount cannot carry`);
  const user = options.rootless ? "0:0" : `${String(options.uid ?? platform().accounts.self.started)}:${String(options.gid ?? platform().accounts.self.group)}`;
  return [
    "run", "--rm", "-i", "--pull", "never",
    ...(options.name === undefined ? [] : ["--name", options.name]),
    "--network", "none", "--ipc", "none", "--log-driver", "none",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true", "--read-only",
    "--user", user,
    "--cpus", "1", "--memory", "512m", "--memory-swap", "512m", "--pids-limit", "64",
    "--mount", ["type=bind", `source=${request.workspace}`, "target=/work", ...(request.op === "checkpoint" || request.op === "files" || request.op === "scan" ? ["readonly"] : [])].join(","),
    "--entrypoint", WORKLOAD_NODE,
    options.image ?? SEALED_IMAGE,
    "--input-type=module", "-e", program, "--",
    request.op, "/work", request.root, request.dev, request.ino,
  ];
}

/** Runs `file` with `args` by execFile (no shell), `input` on standard input. */
export function runProgram(file: string, args: readonly string[], input: string | null, timeoutMs = 180_000, own: { readonly env?: NodeJS.ProcessEnv; readonly killSignal?: "SIGKILL"; readonly maxBuffer?: number } = {}): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, [...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...own, timeout: timeoutMs, shell: false }, (error, stdout, stderr) => {
      if (error === null) resolve({ exitCode: 0, stdout, stderr });
      else if (typeof error.code === "number") resolve({ exitCode: error.code, stdout, stderr });
      else if (error.killed === true) resolve({ exitCode: null, stdout, stderr: `${stderr}\n(timed out)` });
      else reject(error);
    });
    child.stdin?.end(input ?? undefined);
  });
}

/** How long one sealed run may take before its container is killed (D-231). */
export const SEALED_TIMEOUT_MS = 180_000;

/** How long JUNO waits for the container runtime to confirm a killed sealed container no longer exists (D-383). */
export const SEALED_KILL_CONFIRM_MS = 30_000;

/**
 * D-383, D-386: the name a sealed container JUNO gave up on (its run passed its limit) is given before it is killed. The
 * container runtime itself then holds the record that it may still exist: every launcher, in every process, before every
 * run, refuses while any container of this prefix exists. No memory of a process is needed, so a restart forgets nothing.
 */
export const SEALED_KILLED_PREFIX = "juno-sealed-killed-";

/**
 * The sealed context on the runner's own container runtime (D-228). Each run's container has its own random name; one
 * still running after `timeoutMs` is killed by that name (`docker kill`: node, as the container's first process, ignores
 * the stop signal `docker run` passes on), and the run is answered as one with no answer, so a restore cut off is
 * `failed` and a checkpoint is refused (D-230, D-231). `program`: tests only, to run a probe in the same context.
 *
 * D-383 (operator ruling), D-386: a container that passes its limit is first renamed `juno-sealed-killed-…`, then
 * killed, and reported killed only once the container runtime confirms no container of either name exists, within a
 * bounded wait (`confirmMs`). `limit`: tests only, fires the limit when the test says so (a test clock, D-466). If it cannot confirm, the run is answered as a kill that is unconfirmed, and no sealed run
 * starts, in this process or any other, while a container of that prefix exists (or while this launcher could not
 * rename one it gave up on): JUNO never goes on as if it were gone.
 */
export function dockerSealedLauncher(options: { readonly rootless: boolean; readonly image?: string; readonly docker?: string; readonly timeoutMs?: number; readonly confirmMs?: number; readonly program?: string; readonly limit?: (fire: () => void, container: string) => () => void }): SealedLauncher {
  const docker = options.docker ?? platform().programs.containers;
  const confirmMs = options.confirmMs ?? SEALED_KILL_CONFIRM_MS;
  /** Containers this launcher gave up on and could not rename, whose end the runtime has not yet confirmed. */
  const unrenamed = new Set<string>();
  return async (request) => {
    for (const name of [...unrenamed]) if (await sealedContainerGone(docker, name)) unrenamed.delete(name);
    const left = await sealedContainersNamed(docker, SEALED_KILLED_PREFIX);
    if (left === null || left.length > 0 || unrenamed.size > 0) {
      const which = left === null ? "the container runtime could not be asked whether one exists" : [...left, ...unrenamed].join(", ");
      throw new Error(`a sealed container JUNO killed is not confirmed gone by the container runtime (${which}), so no sealed run starts until it is (D-383)`);
    }
    const id = randomBytes(8).toString("hex");
    const name = `juno-sealed-${id}`;
    const killedName = `${SEALED_KILLED_PREFIX}${id}`;
    // D-383, D-387: once the limit passes, the container is renamed and killed, and JUNO waits for the run to end for
    // at most `confirmMs` after that: never unbounded, whatever the runtime does with the kill.
    let gaveUp: Promise<{ readonly renamed: boolean; readonly killed: boolean }> | null = null;
    let giveUp: (value: null) => void = () => undefined;
    const waited = new Promise<null>((resolve) => {
      giveUp = resolve;
    });
    const onLimit = (): void => {
      const attempt = (async (): Promise<{ readonly renamed: boolean; readonly killed: boolean }> => {
        const renamed = await runProgram(docker, ["rename", name, killedName], null, confirmMs).catch(() => null);
        const killed = await runProgram(docker, ["kill", renamed?.exitCode === 0 ? killedName : name], null, confirmMs).catch(() => null);
        return { renamed: renamed?.exitCode === 0, killed: killed?.exitCode === 0 };
      })();
      gaveUp = attempt;
      void attempt.then(() => new Promise((resolve) => setTimeout(resolve, confirmMs))).then(() => giveUp(null));
    };
    // `limit`: tests only (D-466's test clocks, D-468): when the limit fires, instead of after `timeoutMs` of real time.
    const cancelLimit = options.limit !== undefined ? options.limit(onLimit, name) : ((timer) => () => clearTimeout(timer))(setTimeout(onLimit, options.timeoutMs ?? SEALED_TIMEOUT_MS));
    try {
      const running = runProgram(docker, sealedDockerArgs(request, { ...options, name }, options.program ?? sealedProgram()), request.input, 0);
      // A run given up on may end later or never; what it says then is not waited for.
      running.catch(() => undefined);
      const ended = await Promise.race([running, waited]);
      const attempt: Promise<{ readonly renamed: boolean; readonly killed: boolean }> | null = gaveUp;
      if (attempt === null && ended !== null) return ended;
      const { renamed, killed } = await (attempt ?? Promise.resolve({ renamed: false, killed: false }));
      const limit = `the sealed container ran longer than ${String((options.timeoutMs ?? SEALED_TIMEOUT_MS) / 1000)} s`;
      if (await sealedContainerGoneWithin(docker, [name, killedName], ended === null ? 0 : confirmMs)) {
        // A kill the runtime refused is never reported as a kill, even when the container is gone after it.
        return { exitCode: null, stdout: "", stderr: killed ? `${limit} and was killed; the container runtime confirmed it no longer exists` : `${limit}; the container runtime refused the kill, then confirmed the container no longer exists` };
      }
      if (!renamed) unrenamed.add(name);
      return { exitCode: null, stdout: "", stderr: `${limit}; ${killed ? "a kill was sent" : "the container runtime refused the kill"}, and it did not confirm within ${String(confirmMs / 1000)} s that the container no longer exists, so the kill is unconfirmed and no sealed run starts until it is (D-383)` };
    } finally {
      cancelLimit();
    }
  };
}

/** The program of `programSealedLauncher`, beside this file: compiled in an installed JUNO, as written in a test. */
const RUN_URL = new URL(import.meta.url.endsWith(".ts") ? "./workspace-run.ts" : "./workspace-run.js", import.meta.url);

/**
 * The workspace copy without a container (Phase 3A Increment 3A.3; P3A-R3; D-684): the same program, as a process of
 * JUNO's own account, for a project in the folder of the person JUNO runs for. What the container kept out, Node's own
 * permission rules keep out: the program may read JUNO's code and read and change the project's folder, open nothing
 * else, start no program, and is told nothing of JUNO's settings. A copy that only reads may write nowhere. It never
 * follows a link (its own steps), and the folder is the one JUNO holds open, by its identity. A process past the limit
 * is ended by the system, and its end is known before this answers. `node`: tests only, what Node needs to run the
 * program as it is written.
 */
export function programSealedLauncher(options: { readonly timeoutMs?: number; readonly node?: readonly string[] } = {}): SealedLauncher {
  const { files, processes } = platform();
  const code = fileURLToPath(new URL("../../", import.meta.url));
  const launch = async (request: SealedRequest): ReturnType<SealedLauncher> => {
    const reached = [request.workspace, ...files.heldPaths];
    const reads = request.op === "checkpoint" || request.op === "files" || request.op === "scan" || request.op === "check";
    const limitMs = options.timeoutMs ?? SEALED_TIMEOUT_MS;
    const args = [
      "--permission", "--no-warnings",
      ...[code, ...reached].map((path) => ["--allow-fs-read", path].join("=")),
      ...(reads ? [] : reached.map((path) => ["--allow-fs-write", path].join("="))),
      ...(options.node ?? []),
      fileURLToPath(RUN_URL),
      request.op, request.workspace, request.root, request.dev, request.ino,
    ];
    return runProgram(process.execPath, args, request.input, limitMs, { env: processes.bareEnvironment(), killSignal: "SIGKILL", maxBuffer: 256 * 1024 * 1024 });
  };
  return Object.assign(launch, { refusals: ownWorkspaceRefusals });
}

/** Why JUNO's own program cannot take `workspace`: it must be named in the system's plain form, with no link on the way. */
function ownWorkspaceRefusals(workspace: string): string[] {
  const form = platform().files.refusal(workspace);
  if (form !== null) return [`the workspace is not a path JUNO takes: ${form}`];
  try {
    const real = realpathSync.native(workspace);
    return real === workspace ? [] : [`the workspace ${workspace} is reached through a link, or written another way than it is stored (it is ${real}); give its real path`];
  } catch (error: unknown) {
    return [`the workspace ${workspace} cannot be resolved (${error instanceof Error && "code" in error ? String(error.code) : "error"})`];
  }
}

/**
 * THE choice of how checkpoints and undos of `workspace` run (D-413, D-684). `auto`: a project whose folder belongs to
 * the account JUNO runs as is handled by JUNO's own program; one that belongs to another account, as in an install with
 * separate accounts, by the container, whose files that account can change. `container` and `program` decide by themselves.
 */
export function undoRunsIn(workspace: string, chosen: "auto" | "container" | "program" = "auto"): "container" | "program" {
  if (chosen !== "auto") return chosen;
  const { separate, self } = platform().accounts;
  return !separate || lstatSync(workspace, { throwIfNoEntry: false })?.uid === self.acting ? "program" : "container";
}

/** The names of the containers (running or not) whose name contains `fragment`, or null when the runtime cannot be asked. */
async function sealedContainersNamed(docker: string, fragment: string): Promise<string[] | null> {
  try {
    const listed = await runProgram(docker, ["ps", "-a", "--filter", `name=${fragment}`, "--format", "{{.Names}}"], null, 10_000);
    if (listed.exitCode !== 0) return null;
    return listed.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  } catch {
    return null;
  }
}

/** D-383: whether the container runtime confirms, now, that no container of this name exists (running or not). */
async function sealedContainerGone(docker: string, name: string): Promise<boolean> {
  const listed = await sealedContainersNamed(docker, name);
  return listed !== null && listed.length === 0;
}

/** D-383: whether the runtime confirms every one of `names` gone within `ms`, asking again every quarter second. */
async function sealedContainerGoneWithin(docker: string, names: readonly string[], ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    let all = true;
    for (const name of names) if (!(await sealedContainerGone(docker, name))) all = false;
    if (all) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * Why `workspace` cannot be handed to the sealed context: it must be an absolute real path (no link on the way) that
 * only root and the runner could replace: every folder above it owned by one of them, and writable by no one else
 * unless sticky (where no one may replace another's entry). Reads only.
 */
export function workspaceRefusals(workspace: string, uid: number = platform().accounts.self.acting): string[] {
  if (!SAFE_PATH.test(workspace)) return [`the workspace ${workspace} must be an absolute path of letters, digits and . _ @ + - only`];
  let real: string;
  try {
    real = realpathSync.native(workspace);
  } catch (error: unknown) {
    return [`the workspace ${workspace} cannot be resolved (${error instanceof Error && "code" in error ? String(error.code) : "error"})`];
  }
  if (real !== workspace) return [`the workspace ${workspace} is reached through a symbolic link (it resolves to ${real}); give its real path`];
  const refusals: string[] = [];
  for (let folder = dirname(workspace); ; folder = dirname(folder)) {
    const stats = platform().files.holder(folder, lstatSync(folder));
    if (stats.uid !== 0 && stats.uid !== uid) refusals.push(`${folder}, above the workspace, belongs to uid ${String(stats.uid)}, who could put another folder in the workspace's place (D-228)`);
    else if ((stats.mode & 0o022) !== 0 && (stats.mode & 0o1000) === 0) refusals.push(`${folder}, above the workspace, is writable by group or others without the sticky bit, so they could put another folder in the workspace's place (D-228)`);
    if (dirname(folder) === folder) break;
  }
  return refusals;
}

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const SealedEntrySchema = z.discriminatedUnion("type", [
  z.strictObject({ path: z.string(), type: z.literal("directory"), mode: z.literal(DIR_MODE) }),
  z.strictObject({ path: z.string(), type: z.literal("file"), mode: z.literal(FILE_MODE), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
]);
/** The entries the sealed program refused for a set-user-ID, set-group-ID or sticky bit, by path from the workspace root (D-248). */
// Never more than the entries the run listed, which its bounds limit (D-559).
const Bits = z.array(z.string()).optional();
const SealedAnswer = z.union([
  // `held`: the file another program has open, or the user may not change (D-767).
  z.strictObject({ error: z.string(), held: z.array(z.string()).optional(), bits: Bits }),
  z.strictObject({ manifest: z.array(SealedEntrySchema), contents: z.record(z.string(), z.string()), bits: Bits }),
  z.strictObject({ refusals: z.array(z.string()), bits: Bits }),
  // `touched`: the files somebody changed since JUNO did (D-685).
  z.strictObject({ refused: z.array(z.string()), touched: z.array(z.string()).optional(), held: z.array(z.string()).optional(), bits: Bits }),
  z.strictObject({ failed: z.string(), kept: z.string().nullable(), bits: Bits }),
  z.strictObject({ restored: z.array(SealedEntrySchema), kept: z.string().nullable(), bits: Bits }),
  // D-546: one change's files (a null hash: the file did not exist), and an undo's files put back with what each replaced.
  z.strictObject({ files: z.array(z.strictObject({ path: z.string(), sha256: Hash.nullable() })), contents: z.record(z.string(), z.string()), bits: Bits }),
  z.strictObject({ put: z.array(z.strictObject({ path: z.string(), replaced: Hash.nullable() })), contents: z.record(z.string(), z.string()), bits: Bits }),
  // An undo that stopped part way: the files put back so far, and the bytes of every file it moved out of the way (D-547).
  z.strictObject({ stopped: z.string(), put: z.array(z.strictObject({ path: z.string(), replaced: Hash.nullable() })), contents: z.record(z.string(), z.string()), held: z.array(z.string()).optional(), bits: Bits }),
  // D-558: what a project holds outside its ignored paths, with the bytes asked for, and what JUNO could not keep.
  z.strictObject({ scanned: z.strictObject({ rules: z.array(z.string()), files: z.array(z.strictObject({ path: z.string(), fp: z.string(), sha256: Hash.optional() })), uncaptured: z.array(z.strictObject({ path: z.string(), why: z.string() })) }), contents: z.record(z.string(), z.string()), bits: Bits }),
]);
type SealedAnswer = z.infer<typeof SealedAnswer>;

/**
 * A hook workspace's restore outcome: `changed` says whether the folder may differ from what it was before; `kept`,
 * where the folder as it stood was moved aside, whole (a path under /work; null when there was none), D-234.
 */
export type SealedRestore = { readonly ok: true; readonly kept: string | null } | { readonly ok: false; readonly changed: boolean; readonly reason: string; readonly kept?: string | null };

/**
 * A hook session's host workspace, reached only through the sealed context (D-228). `workspace` is the service's
 * `--workspace`; every root is a path under /work.
 */
export class SealedWorkspace {
  readonly folders: WorkFolders;
  readonly #launch: SealedLauncher;
  readonly #limits: () => CheckpointLimits;

  /** `limits`: the checkpoint's bounds as each run starts, sent with its request (the service's effective parameters, D-559). */
  constructor(workspace: string | WorkFolders, launch: SealedLauncher, limits: () => CheckpointLimits = defaultCheckpointLimits) {
    this.folders = WorkFolders.of(workspace);
    this.#launch = launch;
    this.#limits = limits;
  }

  get workspace(): string {
    return this.folders.base;
  }

  /** The sealed program's answer to `op` (D-546's change operations use it through `SealedChanges`). */
  run(op: SealedRequest["op"], root: string, request: Readonly<Record<string, unknown>>): Promise<SealedAnswer | { notLaunched: string }> {
    return this.#run(op, root, request);
  }

  /** The program's answer; `{ notLaunched }` when JUNO refused before starting the sealed context, so nothing could change. */
  async #run(op: SealedRequest["op"], root: string, request: Readonly<Record<string, unknown>>): Promise<SealedAnswer | { notLaunched: string }> {
    // D-559: every request carries the bounds the program judges by; it holds none of its own.
    const input = JSON.stringify({ ...request, limits: this.#limits() });
    // The program is given the one folder that holds `root`, and nothing of any other project (P3A-R3).
    const { host: workspace, path } = this.folders.within(root);
    const refusals = (this.#launch.refusals ?? workspaceRefusals)(workspace);
    if (refusals.length > 0) return { notLaunched: `${refusals.join("; ")}; nothing was read or changed` };
    let fd: number;
    try {
      fd = platform().files.openFolder(workspace);
    } catch (error: unknown) {
      return { notLaunched: `the workspace ${workspace} cannot be opened as a folder (${error instanceof Error && "code" in error ? String(error.code) : "error"}); nothing was read or changed` };
    }
    // The handle stays open while the sealed program runs, so the identity it compares names this very folder.
    try {
      const identity = fstatSync(fd, { bigint: true });
      const result = await this.#launch({ op, workspace, root: path, dev: String(identity.dev), ino: String(identity.ino), input });
      const parsed = SealedAnswer.safeParse((() => {
        try {
          return JSON.parse(result.stdout) as unknown;
        } catch {
          return null;
        }
      })());
      // D-250: what the sealed program printed is its text too, shown as a name (D-249).
      if (!parsed.success) return { error: `the sealed copy context did not answer (exit ${String(result.exitCode)}${result.stderr.trim() === "" ? "" : `: ${shownName(result.stderr.trim().slice(0, 500))}`})` };
      return this.#named(parsed.data, root);
    } catch (error: unknown) {
      return { error: `the sealed copy context did not run: ${operatorText(error instanceof Error ? error.message : String(error))}` };
    } finally {
      platform().files.closeFolder(fd);
    }
  }

  /**
   * The sealed program's answer, with the remedy for an entry it refused for a set-user-ID, set-group-ID or sticky bit
   * (D-247, D-248, D-251). The entries come only from the answer's own `bits` field, never from any text (a name in the
   * workspace is the agent's to choose). The remedy is given only when at least one entry is plain, lies inside this
   * session's folder on this host with no symbolic link on the way, and this host itself sees with such a bit. It is
   * never a command (operator ruling D-251: no command a refusal prints holds anything a workspace or the Claude Code
   * user can name, its entries' names, paths or owners): it says what to do in words and points to the guide's section
   * that holds the fixed command. The entry itself is named by the sealed program's own text, an escaped quotation.
   */
  #named(answer: SealedAnswer, root: string): SealedAnswer {
    const { bits, ...raw } = answer as SealedAnswer & { readonly bits?: readonly string[] };
    // D-249: every text of the sealed program's can hold names the agent chose (its own words name entries only through
    // JSON, which escapes line breaks but not backticks or every character a terminal acts on): each is escaped whole, as
    // a name is, before JUNO adds a word of its own.
    const rest = ("error" in raw ? { error: shownName(raw.error) } : "scanned" in raw ? { ...raw, scanned: { ...raw.scanned, uncaptured: raw.scanned.uncaptured.map((item) => ({ path: item.path, why: shownName(item.why) })) } } : "refusals" in raw ? { refusals: raw.refusals.map(shownName) } : "refused" in raw ? { ...raw, refused: raw.refused.map(shownName) } : "failed" in raw ? { failed: shownName(raw.failed), kept: raw.kept } : "stopped" in raw ? { ...raw, stopped: shownName(raw.stopped) } : raw) as SealedAnswer;
    if (bits === undefined || bits.length === 0) return rest;
    const base = operatorPath(this.folders.toHost(root) ?? this.workspace);
    const seen = [...new Set(bits)].some((rel) => {
      if (rel.length > 4096 || (rel !== "" && !rel.split("/").every((part) => part !== "" && part !== "." && part !== ".." && !part.includes("\0")))) return false;
      const host = rel === "" ? base : join(base, rel);
      if (host !== base && !host.startsWith(`${base}/`)) return false;
      try {
        const stats = lstatSync(host);
        return realpathSync(host) === host && !stats.isSymbolicLink() && (stats.mode & 0o7000) !== 0;
      } catch {
        return false;
      }
    });
    const remedies = seen ? [`to remove such a bit, as the Claude Code user that owns the workspace, never as root, ${guidePointer("specialBits")}`] : [];
    if (remedies.length === 0) return rest;
    const line = remedies.join("; ");
    if ("error" in rest) return { error: `${rest.error}; ${line}` };
    if ("refusals" in rest) return { refusals: [...rest.refusals, line] };
    if ("refused" in rest) return { ...rest, refused: [...rest.refused, line] };
    if ("failed" in rest) return { failed: `${rest.failed}; ${line}`, kept: rest.kept };
    if ("stopped" in rest) return { ...rest, stopped: `${rest.stopped}; ${line}` };
    return rest;
  }

  /**
   * Takes the checkpoint of `root` (on a read-only mount), then judges that the runner could undo it as the folder
   * stands (on a writable mount, reading no file and changing nothing): refused unless it holds only files and folders
   * and the runner could move it aside and make it again (D-221, D-228, D-234).
   */
  async checkpoint(root: string): Promise<{ ok: true; snapshot: Snapshot } | { ok: false; reason: string; restorable?: false }> {
    const taken = await this.#copy(root);
    if (!taken.ok) return taken;
    const refusals = await this.check(root, taken.snapshot.manifest);
    return refusals.length === 0 ? taken : { ok: false, reason: refusals.join("; "), restorable: false };
  }

  async #copy(root: string): Promise<{ ok: true; snapshot: Snapshot } | { ok: false; reason: string }> {
    const answer = await this.#run("checkpoint", root, {});
    if ("notLaunched" in answer) return { ok: false, reason: answer.notLaunched };
    if ("error" in answer) return { ok: false, reason: answer.error };
    if (!("manifest" in answer)) return { ok: false, reason: "the sealed copy context gave no checkpoint" };
    const contents = new Map<string, Buffer>();
    for (const [hash, encoded] of Object.entries(answer.contents)) {
      const bytes = Buffer.from(encoded, "base64");
      if (createHash("sha256").update(bytes).digest("hex") !== hash) return { ok: false, reason: "a file's content does not match its hash" };
      contents.set(hash, bytes);
    }
    for (const entry of answer.manifest) if (entry.type === "file" && !contents.has(entry.sha256)) return { ok: false, reason: `no content for ${shownName(JSON.stringify(entry.path))}` };
    return { ok: true, snapshot: { manifest: answer.manifest, contents, hardLinks: [] } };
  }

  /**
   * Why `manifest` could not be restored to `root` as the folder now stands; empty when it could. Changes nothing and
   * reads no file: the undo moves the folder aside whole (D-234), so only the way to it is judged.
   */
  async check(root: string, manifest: readonly ManifestEntry[]): Promise<readonly string[]> {
    const answer = await this.#run("check", root, { manifest });
    if ("refusals" in answer) return answer.refusals;
    return ["notLaunched" in answer ? answer.notLaunched : "error" in answer ? answer.error : "the sealed copy context gave no answer"];
  }

  /** Writes `manifest` back to `root`, with each file's bytes from `content`, then compares the folder with it. */
  async restore(root: string, manifest: readonly ManifestEntry[], content: (hash: string) => Buffer): Promise<SealedRestore> {
    const contents: Record<string, string> = {};
    try {
      for (const entry of manifest) if (entry.type === "file") contents[entry.sha256] = content(entry.sha256).toString("base64");
    } catch (error: unknown) {
      // D-247: a Node error names the descriptor path it opened; the operator is given the folder it holds.
      return { ok: false, changed: false, reason: `${operatorText(error instanceof Error ? error.message : String(error))}; nothing was changed` };
    }
    const answer = await this.#run("restore", root, { manifest, contents });
    const unchanged = (reason: string): string => (/nothing was (read or )?changed$/.test(reason) ? reason : `${reason}; nothing was changed`);
    // D-230 (review round 6 on PR #61): only a refusal before the sealed context started, or the program's own
    // `refused` (said before its first change), means nothing was changed. Any other end of a restore run (the program's
    // later error, a run killed part way with no answer, an answer JUNO cannot read) may have changed the folder: failed.
    if ("notLaunched" in answer) return { ok: false, changed: false, reason: unchanged(answer.notLaunched) };
    if ("refused" in answer) return { ok: false, changed: false, reason: unchanged(answer.refused.join("; ")) };
    if ("error" in answer) return { ok: false, changed: true, reason: `${answer.error} (the folder may be part restored)` };
    if ("failed" in answer) return { ok: false, changed: true, reason: answer.failed, kept: answer.kept };
    if (!("restored" in answer)) return { ok: false, changed: true, reason: "the sealed copy context gave no answer" };
    return sameManifest(answer.restored, manifest) ? { ok: true, kept: answer.kept } : { ok: false, changed: true, reason: "the folder after the restore differs from the checkpoint", kept: answer.kept };
  }
}

/** One file a capture lists (D-558): its path below the project's folder, its fingerprint, and its hash when it was read. */
export type ScannedFile = { readonly path: string; readonly fp: string; readonly sha256?: string | undefined };

/** One file of a change (D-546): its path below the session's folder, and its content hash, or null when it did not exist. */
export type KeptFile = { readonly path: string; readonly sha256: string | null };

/** The bytes of every content hash in a sealed answer, each checked against its hash; null when one does not match. */
function decoded(contents: Readonly<Record<string, string>>): Map<string, Buffer> | null {
  const map = new Map<string, Buffer>();
  for (const [hash, encoded] of Object.entries(contents)) {
    const bytes = Buffer.from(encoded, "base64");
    if (createHash("sha256").update(bytes).digest("hex") !== hash) return null;
    map.set(hash, bytes);
  }
  return map;
}

/**
 * Phase 1 Increment 1.7 (D-546): a change's files, kept before the change runs, and put back by an undo, in the sealed
 * context, as a folder's checkpoint and restore are (D-228), by the very program and launcher of that workspace.
 */
export class SealedChanges {
  readonly #sealed: SealedWorkspace;

  constructor(sealed: SealedWorkspace) {
    this.#sealed = sealed;
  }

  /** The files `paths` (relative to `root`) as they are now, with their bytes; on a read-only mount. */
  async files(root: string, paths: readonly string[]): Promise<{ readonly ok: true; readonly files: readonly KeptFile[]; readonly contents: ReadonlyMap<string, Buffer> } | { readonly ok: false; readonly reason: string; readonly held?: readonly string[] | undefined }> {
    const answer = await this.#sealed.run("files", root, { paths });
    if ("notLaunched" in answer) return { ok: false, reason: answer.notLaunched };
    if ("error" in answer) return { ok: false, reason: answer.error, held: answer.held };
    if (!("files" in answer)) return { ok: false, reason: "the sealed copy context kept no file" };
    const contents = decoded(answer.contents);
    if (contents === null) return { ok: false, reason: "a file's content does not match its hash" };
    const wanted = new Set(paths);
    if (answer.files.length !== paths.length || !answer.files.every((file) => wanted.has(file.path) && (file.sha256 === null || contents.has(file.sha256)))) return { ok: false, reason: "the sealed copy context kept other files than it was asked for" };
    return { ok: true, files: answer.files, contents };
  }

  /**
   * Increment 1.10 (D-558): what `root` holds outside its ignored paths (`ignore`, and the project's .gitignore when
   * `gitignore`), each file with its fingerprint; with `content`, the bytes of every file whose fingerprint differs from
   * `known` (path → fingerprint). On a read-only mount. `uncaptured`: the files JUNO could not keep, each with why.
   */
  async scan(root: string, request: { readonly ignore: readonly string[]; readonly gitignore: boolean; readonly known: Readonly<Record<string, string>>; readonly content: boolean }): Promise<{ readonly ok: true; readonly rules: readonly string[]; readonly files: readonly ScannedFile[]; readonly uncaptured: readonly { readonly path: string; readonly why: string }[]; readonly contents: ReadonlyMap<string, Buffer> } | { readonly ok: false; readonly reason: string }> {
    const answer = await this.#sealed.run("scan", root, request);
    if ("notLaunched" in answer) return { ok: false, reason: answer.notLaunched };
    if ("error" in answer) return { ok: false, reason: answer.error };
    if (!("scanned" in answer)) return { ok: false, reason: "the sealed copy context listed nothing" };
    const contents = decoded(answer.contents);
    if (contents === null || !answer.scanned.files.every((file) => file.sha256 === undefined || contents.has(file.sha256))) return { ok: false, reason: "a file's content does not match its hash" };
    if (!request.content && answer.scanned.files.some((file) => file.sha256 !== undefined)) return { ok: false, reason: "the sealed copy context read files it was not asked to" };
    return { ok: true, rules: answer.scanned.rules, files: answer.scanned.files, uncaptured: answer.scanned.uncaptured, contents };
  }

  /** The programs that have one of `held` (relative to `root`) open, where the system names them (D-767). */
  async whoHolds(root: string, held: readonly string[]): Promise<readonly string[]> {
    const paths = held.flatMap((path) => this.#sealed.folders.toHost(`${root}/${path}`) ?? []);
    return [...new Set((await Promise.all(paths.map((path) => platform().files.whoHolds(path)))).flat())];
  }

  /**
   * Puts `files` back under `root`, each file's bytes from `content` (a null hash removes the file), and answers what each
   * replaced, with its bytes. A file given with `now` must still hold exactly that (D-685): otherwise nothing is changed,
   * and `touched` names it. `held`: the file another program has open, or the user may not change (D-767). Its bytes are not answered: who names them holds them already (B-594). `changed` on a failure: whether the folder may differ from before (D-230's reading).
   */
  async put(root: string, files: readonly (KeptFile & { readonly now?: string | null })[], content: (hash: string) => Buffer): Promise<{ readonly ok: true; readonly put: readonly { readonly path: string; readonly replaced: string | null }[]; readonly contents: ReadonlyMap<string, Buffer> } | { readonly ok: false; readonly changed: boolean; readonly reason: string; readonly touched?: readonly string[]; readonly held?: readonly string[] | undefined; readonly put?: readonly { readonly path: string; readonly replaced: string | null }[]; readonly contents?: ReadonlyMap<string, Buffer> }> {
    const contents: Record<string, string> = {};
    try {
      for (const file of files) if (file.sha256 !== null) contents[file.sha256] = content(file.sha256).toString("base64");
    } catch (error: unknown) {
      return { ok: false, changed: false, reason: `${operatorText(error instanceof Error ? error.message : String(error))}; nothing was changed` };
    }
    const answer = await this.#sealed.run("put", root, { files, contents });
    const held = (entry: { readonly path: string; readonly replaced: string | null }, answered: ReadonlyMap<string, Buffer>): boolean => entry.replaced === null || answered.has(entry.replaced) || files.some((file) => file.path === entry.path && file.now === entry.replaced);
    if ("notLaunched" in answer) return { ok: false, changed: false, reason: answer.notLaunched };
    if ("refused" in answer) return { ok: false, changed: false, reason: answer.refused.join("; "), touched: answer.touched ?? [], held: answer.held };
    if ("error" in answer) return { ok: false, changed: true, reason: `${answer.error} (the files may be part put back)` };
    if ("stopped" in answer) {
      const moved = decoded(answer.contents);
      if (moved === null) return { ok: false, changed: true, reason: `${answer.stopped}; the content it answered does not match its hash` };
      return { ok: false, changed: true, reason: answer.stopped, held: answer.held, put: answer.put.filter((entry) => held(entry, moved)), contents: moved };
    }
    if ("failed" in answer) return { ok: false, changed: true, reason: answer.failed };
    if (!("put" in answer)) return { ok: false, changed: true, reason: "the sealed copy context gave no answer" };
    const replaced = decoded(answer.contents);
    if (replaced === null || !answer.put.every((entry) => held(entry, replaced))) return { ok: false, changed: true, reason: "the sealed copy context answered content that does not match its hash" };
    return { ok: true, put: answer.put, contents: replaced };
  }
}

/**
 * The hook and gateway services' read view of the host folder (D-136, D-156, D-228): what a tree holds, for classifying
 * a read, listed through folder handles that never follow a link. It never opens a file: a file's bytes are never read,
 * so a file entry's `sha256` is the placeholder `NOT_READ` and a listing with content is refused.
 */
export const NOT_READ = "0".repeat(64);

export class HostReadView extends Workspace {
  readonly #folders: WorkFolders;

  /** `workspace`: the service's host folder, standing for `/work`; `limits`: the bounds of a tree it lists (D-231, D-559). */
  constructor(workspace: string | WorkFolders, limits: () => CheckpointLimits = defaultCheckpointLimits) {
    super(() => Promise.reject(new Error("the read view runs no script")), "/work", WorkFolders.of(workspace).base as never, limits);
    this.#folders = WorkFolders.of(workspace);
  }

  override list(root: string, content: boolean): Promise<{ ok: true; snapshot: Snapshot } | { ok: false; reason: string }> {
    if (content) return Promise.resolve({ ok: false, reason: "the read view never reads a file's bytes (D-228)" });
    const { host, path } = this.#folders.within(root);
    return Promise.resolve(listNames(host, path, this.limits));
  }

  override restore(): Promise<{ ok: false; reason: string }> {
    return Promise.resolve({ ok: false, reason: `a host workspace is restored by ${commandText(junoCommand(["checkpoint", "restore"]))} with --workspace, in the sealed context (D-228)` });
  }
}

const at = (fd: number, name: string): string => platform().files.held(fd, name);
const errorCode = (error: unknown): string => (error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "error");

/** Names, kinds, modes and link targets under `root`, never opening a file and never following a link; reasons as SNAPSHOT_SCRIPT's. */
function listNames(workspace: string, root: string, limits: CheckpointLimits): { ok: true; snapshot: Snapshot } | { ok: false; reason: string } {
  if (root !== "/work" && !root.startsWith("/work/")) return { ok: false, reason: "the workspace root is outside the view" };
  const parts = root === "/work" ? [] : root.slice("/work/".length).split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return { ok: false, reason: "the workspace root is not a plain path" };
  let fd: number;
  try {
    fd = platform().files.openFolder(workspace);
  } catch (error: unknown) {
    return { ok: false, reason: `cannot read the workspace root: ${errorCode(error)}` };
  }
  try {
    for (const [index, part] of parts.entries()) {
      let kind: Stats;
      try {
        kind = lstatSync(at(fd, part));
      } catch (error: unknown) {
        return { ok: false, reason: `cannot read the workspace root: ${errorCode(error)}` };
      }
      if (!kind.isDirectory()) return { ok: false, reason: index === parts.length - 1 ? "the workspace root is not a directory (a symlink is refused)" : `cannot read the workspace root: ${kind.isSymbolicLink() ? "ELOOP" : "ENOTDIR"}` };
      let next: number;
      try {
        next = platform().files.openFolder(at(fd, part));
      } catch (error: unknown) {
        return { ok: false, reason: `cannot read the workspace root: ${errorCode(error)}` };
      }
      platform().files.closeFolder(fd);
      fd = next;
    }
    const top = fstatSync(fd);
    const manifest: ManifestEntry[] = [{ path: "", type: "directory", mode: top.mode & 0o7777 }];
    const hardLinks: string[] = [];
    // The bound a checkpoint has, counted from the files' sizes (never by reading them): a larger tree is not listed, so
    // a read of it counts at the highest class, as before D-228 (review round 7 on PR #61, D-231).
    let bytes = 0;
    const walk = (dirFd: number, rel: string): string | null => {
      const names = readdirSync(platform().files.held(dirFd)).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
      for (const name of names) {
        const path = rel === "" ? name : `${rel}/${name}`;
        if (manifest.length >= limits.entries) return `the workspace has more than ${String(limits.entries)} entries`;
        const seen = lstatSync(at(dirFd, name));
        const mode = seen.mode & 0o7777;
        if (seen.isSymbolicLink()) manifest.push({ path, type: "symlink", mode, target: readlinkSync(at(dirFd, name)) });
        else if (seen.isFile()) {
          bytes += seen.size;
          if (bytes > limits.bytes) return `the workspace holds more than ${String(limits.bytes)} bytes`;
          if (seen.nlink > 1) hardLinks.push(path);
          manifest.push({ path, type: "file", mode, sha256: NOT_READ });
        } else if (seen.isDirectory()) {
          manifest.push({ path, type: "directory", mode });
          let child: number;
          try {
            child = platform().files.openFolder(at(dirFd, name));
          } catch (error: unknown) {
            return `cannot list the workspace: ${errorCode(error)}`;
          }
          try {
            const inner = walk(child, path);
            if (inner !== null) return inner;
          } finally {
            platform().files.closeFolder(child);
          }
        } else return `the workspace holds an entry that is not a file, directory or symlink: ${shownName(JSON.stringify(path))}`;
      }
      return null;
    };
    let failed: string | null;
    try {
      failed = walk(fd, "");
    } catch (error: unknown) {
      failed = `cannot list the workspace: ${errorCode(error)}`;
    }
    return failed === null ? { ok: true, snapshot: { manifest, contents: new Map(), hardLinks } } : { ok: false, reason: failed };
  } finally {
    platform().files.closeFolder(fd);
  }
}
