import { createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import { pipeline } from "node:stream/promises";
import { runBoundedProgram } from "../../mediated/src/index.js";
import { EffectiveParameters, ParameterRegistry, defineParameter } from "../../config/src/index.js";
import { INSTALL_LAYOUT } from "./layout.js";

/**
 * Projects brought in from Windows and sent back (Phase 1 Increment 1.12 items 3 and 4; D-574, D-575). The Windows app
 * (scripts/windows/juno-app.ps1) holds the operator's folders; WSL never mounts a Windows drive (D-178). Everything
 * crosses through `wsl.exe` as JUNO's service account, as bytes on standard input or output:
 *
 *   juno project secrets                       file names on standard input, one per line; prints, as one JSON line,
 *                                              those named like a secret (the parameter project.import.secret_names)
 *   juno project prepare <folder name>         makes the project's empty folder in /srv/juno-work, for the grant
 *                                              to name before any file arrives; prints its name and path (JSON)
 *   juno project discard <name>                removes that folder again, only while it is empty (the approval cancelled)
 *   juno project receive <name> --kind git|folder [--origin <url>]
 *                                              a git bundle on standard input becomes the project: every branch, the
 *                                              origin address kept (never one holding a login); for a plain folder,
 *                                              its files only. Refused, and nothing kept, when any file in it, in
 *                                              any commit, is named like a secret; refused before the project's
 *                                              grant is signed (the service says whether it is)
 *   juno project export <name>                 a git bundle of the project's current branch on standard output, for
 *                                              the Windows app to fetch into the operator's own clone as a new branch
 *
 * Every program runs with `execFile` and an argument list (CLAUDE.md rule 8). The secret rule is THE function
 * `secretNamed` (D-413): the Windows app asks this command which names to leave out, and `receive` checks again.
 */

/** D-574: the file names JUNO never brings into WSL, as patterns (`*` any run of characters), case ignored. */
export const IMPORT_SECRET_NAMES = defineParameter({
  id: "project.import.secret_names",
  type: "string",
  pattern: "^[^\\s]+( [^\\s]+)*$",
  max_length: 4096,
  default: ".env .env.* *.env .envrc *.pem *.key *.p12 *.pfx *.jks *.keystore *.kdbx *.ppk id_rsa* id_dsa* id_ecdsa* id_ed25519* .npmrc .pypirc .netrc _netrc .git-credentials .htpasswd *secret* *credential* *password* *.tfvars *.tfstate service-account*.json",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "File names JUNO leaves out when it brings a project in from Windows, separated by spaces; * matches any characters, case is ignored.",
});

/** D-574: the largest bundle `juno project receive` takes, sized from a real repository with its history. */
export const IMPORT_MAX_BYTES = defineParameter({
  id: "project.import.max_bytes",
  type: "integer",
  range: { min: 1_048_576, max: 68_719_476_736 },
  default: 8_589_934_592,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "The largest project, as a git bundle, that JUNO brings in from Windows.",
});

/** D-574: how long one git step of an import or a send-back may run before it is stopped. */
export const IMPORT_GIT_SECONDS = defineParameter({
  id: "project.import.git_seconds",
  type: "integer",
  range: { min: 10, max: 86_400 },
  default: 1_800,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How long one git step of bringing a project in, or sending it back, may run.",
});

export const IMPORT_PARAMETERS = Object.freeze([IMPORT_SECRET_NAMES, IMPORT_MAX_BYTES, IMPORT_GIT_SECONDS]);

const NAME = /^[a-z][a-z0-9-]{0,59}$/;

/** THE name of a project from its folder's name: lower-case letters, digits and -, starting with a letter (D-413). */
export function projectNameOf(folder: string): string {
  const name = basename(folder.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return /^[a-z]/.test(name) ? name : `p-${name || "project"}`.slice(0, 60);
}

function settings(): { readonly patterns: readonly RegExp[]; readonly maxBytes: number; readonly gitMs: number } {
  const effective = EffectiveParameters.defaults(new ParameterRegistry(IMPORT_PARAMETERS));
  return { patterns: secretPatterns(effective.read(IMPORT_SECRET_NAMES)), maxBytes: effective.read(IMPORT_MAX_BYTES), gitMs: effective.read(IMPORT_GIT_SECONDS) * 1000 };
}

/**
 * The patterns of `project.import.secret_names` as regular expressions over a file's own name; `*` matches any
 * characters, line breaks included (flag s: PR #121 review round 3).
 */
export function secretPatterns(value: string): readonly RegExp[] {
  return value
    .split(" ")
    .filter((pattern) => pattern !== "")
    .map((pattern) => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\/-]/g, "\\$&")).join(".*")}$`, "is"));
}

/** THE secret rule (D-574): whether a path's file name, or any folder on its way, is named like a secret. */
export function secretNamed(path: string, patterns: readonly RegExp[]): boolean {
  return path
    .split(/[\\/]/)
    .filter((part) => part !== "")
    .some((part) => patterns.some((pattern) => pattern.test(part)));
}

/** An origin address the operator's clone has, with no login in it: https or ssh (scp form), never user:password@. */
export function cleanOrigin(url: string): boolean {
  if (url.length > 2048 || [...url].some((char) => char.charCodeAt(0) < 0x20 || /\s/.test(char))) return false;
  const https = /^https:\/\/([^/@]+@)?[A-Za-z0-9.-]+(:[0-9]+)?\/[^\s?#]*$/.exec(url);
  if (https !== null) return https[1] === undefined;
  return /^(ssh:\/\/)?git@[A-Za-z0-9.-]+[:/][A-Za-z0-9._/-]+$/.test(url);
}

export type ImportIo = {
  readonly workspace: string;
  readonly stdin: NodeJS.ReadableStream;
  readonly stdout: NodeJS.WritableStream;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** The project's path and whether its grant is signed and current, from the service; null when it has no such project. */
  project(name: string): Promise<{ readonly path: string; readonly granted: boolean } | null>;
  readonly git: string;
};

class ImportRefusal extends Error {
  override readonly name = "ImportRefusal";
}

/** git, always started in the workspace, which is no repository: what it does never hangs on the caller's folder (D-588). */
async function git(io: ImportIo, args: readonly string[], timeoutMs: number): Promise<string> {
  const result = await runBoundedProgram(io.git, ["-C", io.workspace, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never", "-c", "protocol.file.allow=always", ...args], { timeoutMs, env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  if (result.code !== 0) throw new ImportRefusal(`git ${args.find((arg) => !arg.startsWith("-")) ?? ""} failed${result.code === null ? ` (stopped after ${String(timeoutMs / 1000)} s, the parameter project.import.git_seconds)` : ""}: ${result.stderr.trim().split("\n").slice(-2).join(" / ")}`);
  return result.stdout;
}

function emptyFolder(path: string): boolean {
  try {
    const facts = lstatSync(path);
    return facts.isDirectory() && !facts.isSymbolicLink() && readdirSync(path).length === 0;
  } catch {
    return false;
  }
}

function clear(path: string): void {
  for (const entry of readdirSync(path)) rmSync(join(path, entry), { recursive: true, force: true });
}

/** Reads standard input into a file, refusing past `max` bytes. */
async function receiveBytes(io: ImportIo, file: string, max: number): Promise<number> {
  let total = 0;
  const counted = async function* (source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    for await (const chunk of source) {
      total += chunk.length;
      if (total > max) throw new ImportRefusal(`the project is larger than ${String(max)} bytes (the parameter project.import.max_bytes)`);
      yield chunk;
    }
  };
  await pipeline(io.stdin as AsyncIterable<Buffer>, counted, createWriteStream(file, { mode: 0o600 }));
  return total;
}

/** Runs `juno project secrets|prepare|discard|receive|export`; returns the exit code. */
export async function runProjectImport(command: string, words: readonly string[], flags: ReadonlyMap<string, string>, io: ImportIo): Promise<number> {
  const { patterns, maxBytes, gitMs } = settings();
  const name = words[0] ?? "";
  try {
    if (command === "secrets") {
      let text = "";
      for await (const chunk of io.stdin as AsyncIterable<Buffer>) text += chunk.toString("utf8");
      // Names NUL-separated (one name, one check, whatever it holds); a list without NUL is one name per line.
      const named = text.split(text.includes("\0") ? "\0" : /\r?\n/).filter((line) => line !== "" && secretNamed(line, patterns));
      io.out(`${JSON.stringify(named)}\n`);
      return 0;
    }
    if (command === "prepare") {
      const named = projectNameOf(name);
      const target = join(io.workspace, named);
      if (existsSync(target)) throw new ImportRefusal(`JUNO already has a folder named ${named}; rename your folder on Windows, or remove the project first`);
      mkdirSync(target, { recursive: false, mode: 0o770 });
      io.out(`${JSON.stringify({ name: named, path: target })}\n`);
      return 0;
    }
    if (!NAME.test(name)) throw new ImportRefusal("a project's name is lower-case letters, digits and -, starting with a letter");
    const folder = join(io.workspace, name);
    if (command === "discard") {
      if (!emptyFolder(folder)) throw new ImportRefusal(`${folder} is not an empty folder, so JUNO leaves it as it is`);
      rmdirSync(folder);
      return 0;
    }
    const project = await io.project(name);
    if (project === null || project.path !== folder) throw new ImportRefusal(`JUNO has no project ${name} in ${folder}`);
    if (command === "receive") {
      const kind = flags.get("--kind");
      const origin = flags.get("--origin");
      if (kind !== "git" && kind !== "folder") throw new ImportRefusal("--kind is git or folder");
      if (origin !== undefined && (kind !== "git" || !cleanOrigin(origin))) throw new ImportRefusal("the origin address must be https:// or git@ with no login in it; JUNO never takes a credential into WSL");
      // Item 3: the operator's approval comes first; nothing arrives for a project whose grant is not signed.
      if (!project.granted) throw new ImportRefusal(`project ${name}'s grant is not signed yet, so no file of it comes in`);
      if (!emptyFolder(folder)) throw new ImportRefusal(`${folder} already holds files; JUNO brings a project in only once`);
      const scratch = mkdtempSync(join(tmpdir(), "juno-import-"));
      try {
        const bundle = join(scratch, "project.bundle");
        await receiveBytes(io, bundle, maxBytes);
        // git verifies a bundle only from inside a repository, so an empty one is made for it (D-588).
        const empty = join(scratch, "verify.git");
        await git(io, ["init", "--quiet", "--bare", empty], gitMs);
        await git(io, ["-c", `safe.directory=${empty}`, "--git-dir", empty, "bundle", "verify", bundle], gitMs);
        // Checked before anything reaches the workspace (D-574): a bare copy in scratch, never checked out.
        const check = join(scratch, "check.git");
        await git(io, ["clone", "--quiet", "--bare", bundle, check], gitMs);
        const bare = ["-c", `safe.directory=${check}`, "--git-dir", check];
        // Every ref names a commit (a tag pointing straight at a tree or a file would carry files no log shows).
        const refs = (await git(io, [...bare, "for-each-ref", "--format=%(objecttype) %(*objecttype) %(refname)"], gitMs)).split("\n").filter((line) => line !== "");
        const odd = refs.filter((line) => !/^(commit {2}|tag commit )\S+$/.test(line));
        if (odd.length > 0) throw new ImportRefusal(`it has refs that are not commits (${odd.slice(0, 5).map((line) => line.split(" ").at(-1) ?? "").join(", ")}), so nothing of it was kept`);
        const branches = refs.map((line) => line.split(" ").at(-1) ?? "").filter((ref) => ref.startsWith("refs/heads/")).map((ref) => ref.slice("refs/heads/".length));
        const badBranch = branches.find((branch) => !/^[A-Za-z0-9._/][A-Za-z0-9._/-]{0,199}$/.test(branch));
        if (badBranch !== undefined) throw new ImportRefusal(`a branch name JUNO does not take as it is (${JSON.stringify(badBranch)}), so nothing of it was kept`);
        // Every path in every commit, merges included (-m: a file added only in a merge is named too): one named like a
        // secret means the whole project stays out (D-574).
        // -z: raw names, NUL-separated (git otherwise quotes a name with non-ASCII letters, a quote or a backslash, and
        // the quoted text would not match the patterns; PR #121 review round 2).
        const paths = (await git(io, ["-c", "log.showRoot=true", ...bare, "log", "--all", "-m", "-z", "--format=", "--name-only", "--no-renames"], gitMs)).split("\0").filter((path) => path !== "");
        const secrets = [...new Set(paths.filter((path) => secretNamed(path, patterns)))];
        if (secrets.length > 0) throw new ImportRefusal(`it holds files named like a secret (${secrets.slice(0, 10).join(", ")}${secrets.length > 10 ? ", ..." : ""}), so nothing of it was kept`);
        try {
          await git(io, ["clone", "--quiet", check, folder], gitMs);
          const safe = ["-c", `safe.directory=${folder}`, "-C", folder];
          if (kind === "folder") {
            rmSync(join(folder, ".git"), { recursive: true, force: true });
          } else {
            const current = (await git(io, [...safe, "branch", "--show-current"], gitMs)).trim();
            for (const branch of branches) if (branch !== current) await git(io, [...safe, "branch", "--quiet", "--track", branch, `refs/remotes/origin/${branch}`], gitMs);
            if (origin === undefined) await git(io, [...safe, "remote", "remove", "origin"], gitMs);
            else await git(io, [...safe, "remote", "set-url", "origin", origin], gitMs);
          }
        } catch (error: unknown) {
          // A step that failed or ran out of time leaves nothing half-imported behind.
          clear(folder);
          throw error;
        }
        io.out(`Project ${name} is in ${folder}.\n`);
        return 0;
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
    if (command === "export") {
      if (!existsSync(join(folder, ".git"))) throw new ImportRefusal(`project ${name} is a plain folder, not a git repository: there are no commits to send back`);
      const scratch = mkdtempSync(join(tmpdir(), "juno-export-"));
      try {
        const bundle = join(scratch, `${basename(folder)}.bundle`);
        await git(io, ["-c", `safe.directory=${folder}`, "-C", folder, "bundle", "create", "--quiet", bundle, "HEAD"], gitMs);
        io.stdout.write(readFileSync(bundle));
        return 0;
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
    throw new ImportRefusal(`unknown command ${command}`);
  } catch (error: unknown) {
    io.err(`juno project ${command}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/** The machine's import io: the service's own socket, the workspace, /usr/bin/git. */
export function systemImportIo(project: ImportIo["project"]): ImportIo {
  return {
    workspace: INSTALL_LAYOUT.workspace,
    stdin: process.stdin,
    stdout: process.stdout,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    project,
    git: "/usr/bin/git",
  };
}
