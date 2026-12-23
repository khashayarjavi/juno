import { platform } from "../../platform/src/index.js";
import { createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { runBoundedProgram } from "../../mediated/src/index.js";
import { ContentScanner, loadSecretPatterns } from "../../enforcement/src/index.js";
import { EffectiveParameters, ParameterRegistry, defineParameter } from "../../config/src/index.js";
import { INSTALL_LAYOUT } from "./layout.js";

/**
 * Projects brought in from Windows and sent back (Phase 1 Increment 1.12 items 3 and 4; D-574, D-575). The Windows app
 * (scripts/windows/juno-app.ps1) holds the operator's folders; WSL never mounts a Windows drive (D-178). Everything
 * crosses through `wsl.exe` as JUNO's service account, as bytes on standard input or output:
 *
 *   juno project secrets                       file names on standard input, one per line; prints, as one JSON line,
 *                                              those named like a secret (the parameter project.import.secret_names)
 *   juno project check                         a git log's changes on standard input (`git log --all -m -z --raw`); prints,
 *                                              as one JSON line, {"named": [paths named like a secret], "scan": [{"oid",
 *                                              "path"}]}: files whose name is only a template's or a source file's, to
 *                                              be read before they are taken in (D-596)
 *   juno project scan                          those files' contents on standard input (`git cat-file --batch`); prints
 *                                              the oids of the ones that hold a secret, as JUNO's own detection finds them
 *   juno project prepare <folder name>         makes the project's empty folder in /srv/juno-work, for the grant
 *                                              to name before any file arrives; prints its name and path (JSON)
 *   juno project discard <name>                removes that folder again, only while it is empty (the approval cancelled)
 *   juno project receive <name> --kind git|folder [--origin <url>]
 *                                              a git bundle on standard input becomes the project: every branch, the
 *                                              origin address kept (never one holding a login); for a plain folder,
 *                                              its files only. Refused, and nothing kept, when any file in it, in
 *                                              any commit, is a secret by the two checks above; refused before the project's
 *                                              grant is signed (the service says whether it is)
 *   juno project export <name>                 a git bundle of the project's current branch on standard output, for
 *                                              the Windows app to fetch into the operator's own clone as a new branch
 *
 * Every program runs with `execFile` and an argument list (CLAUDE.md rule 8). The secret rule is THE function
 * `nameVerdict` and the content rule `holdsSecret` (D-413): the Windows app asks these commands which files to leave
 * out, and `receive` checks again.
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

/**
 * D-596: template files, whose names say they hold no value: taken in when their content holds no secret (every version
 * of them in the history is read).
 */
export const IMPORT_TEMPLATE_NAMES = defineParameter({
  id: "project.import.template_names",
  type: "string",
  pattern: "^[^\\s]+( [^\\s]+)*$",
  max_length: 4096,
  default: ".env.example .env.sample .env.template .env.*.example .env.*.sample .env.*.template",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "Template file names JUNO takes in although they look like a secret's, once it has read them and found none; separated by spaces, * matches any characters.",
});

/** D-596: ordinary project files, which a word such as "password" in their name does not make a secret. */
export const IMPORT_SOURCE_NAMES = defineParameter({
  id: "project.import.source_names",
  type: "string",
  pattern: "^[^\\s]+( [^\\s]+)*$",
  max_length: 4096,
  default:
    "*.ts *.tsx *.mts *.cts *.js *.jsx *.mjs *.cjs *.vue *.svelte *.astro *.html *.htm *.css *.scss *.sass *.less *.md *.mdx *.py *.go *.rs *.java *.kt *.swift *.dart *.rb *.php *.cs *.c *.h *.cc *.cpp *.hpp *.sql *.prisma *.graphql *.gql *.snap *.svg *.png *.jpg *.jpeg *.gif *.webp *.avif *.ico *.woff *.woff2 *.ttf *.otf",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "Ordinary source, page, image and font file names JUNO takes in although their name or folder looks like a secret's (forgot-password.tsx), once it has read them and found none; separated by spaces, * matches any characters.",
});

/** D-596: the largest such file JUNO reads for a secret; a larger one is left out, never taken in unread. */
export const IMPORT_SCAN_BYTES = defineParameter({
  id: "project.import.scan_bytes",
  type: "integer",
  range: { min: 1_024, max: 268_435_456 },
  default: 5_242_880,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "The largest file JUNO reads to see whether it holds a secret when it brings a project in; a larger one is left out.",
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

export const IMPORT_PARAMETERS = Object.freeze([IMPORT_SECRET_NAMES, IMPORT_TEMPLATE_NAMES, IMPORT_SOURCE_NAMES, IMPORT_SCAN_BYTES, IMPORT_MAX_BYTES, IMPORT_GIT_SECONDS]);

const NAME = /^[a-z][a-z0-9-]{0,59}$/;

/** THE name of a project from its folder's name: lower-case letters, digits and -, starting with a letter (D-413). */
export function projectNameOf(folder: string): string {
  const name = basename(folder.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return /^[a-z]/.test(name) ? name : `p-${name || "project"}`.slice(0, 60);
}

/** The name rule's patterns: what is named like a secret, and what such a name does not make one (D-596). */
export type NameRules = { readonly secret: readonly RegExp[]; readonly ordinary: readonly RegExp[] };

export function nameRules(effective: EffectiveParameters = EffectiveParameters.defaults(new ParameterRegistry(IMPORT_PARAMETERS))): NameRules {
  return { secret: namePatterns(effective.read(IMPORT_SECRET_NAMES)), ordinary: namePatterns(`${effective.read(IMPORT_TEMPLATE_NAMES)} ${effective.read(IMPORT_SOURCE_NAMES)}`) };
}

function settings(): { readonly rules: NameRules; readonly scanBytes: number; readonly maxBytes: number; readonly gitMs: number } {
  const effective = EffectiveParameters.defaults(new ParameterRegistry(IMPORT_PARAMETERS));
  return { rules: nameRules(effective), scanBytes: effective.read(IMPORT_SCAN_BYTES), maxBytes: effective.read(IMPORT_MAX_BYTES), gitMs: effective.read(IMPORT_GIT_SECONDS) * 1000 };
}

/**
 * A parameter's file names as regular expressions over a file's own name; `*` matches any characters, line breaks
 * included (flag s: PR #121 review round 3).
 */
export function namePatterns(value: string): readonly RegExp[] {
  return value
    .split(" ")
    .filter((pattern) => pattern !== "")
    .map((pattern) => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\/-]/g, "\\$&")).join(".*")}$`, "is"));
}

/**
 * THE name rule (D-574, D-596): `secret` when a path's file name, or any folder on its way, is named like a secret;
 * `read` when it is, but the file's own name is a template's or an ordinary source file's, so its content decides
 * (`holdsSecret`); `clear` otherwise.
 */
export function nameVerdict(path: string, rules: NameRules): "secret" | "read" | "clear" {
  const parts = path.split(/[\\/]/).filter((part) => part !== "");
  const named = (part: string, patterns: readonly RegExp[]): boolean => patterns.some((pattern) => pattern.test(part));
  if (!parts.some((part) => named(part, rules.secret))) return "clear";
  return named(parts.at(-1) ?? "", rules.ordinary) ? "read" : "secret";
}

type Named = { readonly named: string[]; readonly scan: { readonly oid: string; readonly path: string }[] };

/** THE reading of `git log --all -m -z --raw --no-abbrev --no-renames --format=`: every file of every commit, judged by its name. */
export function checkHistory(log: string, rules: NameRules): Named {
  const named = new Set<string>();
  const scan = new Map<string, { readonly oid: string; readonly path: string }>();
  const tokens = log.split("\0");
  for (let at = 0; at < tokens.length; at += 1) {
    const token = (tokens[at] ?? "").replace(/^\n+/, "");
    if (token === "") continue;
    const change = /^:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*$/.exec(token);
    const path = tokens[(at += 1)];
    if (change === null || path === undefined || path === "") throw new ImportRefusal("JUNO could not read the project's history as git wrote it");
    const [, mode = "", oid = ""] = change;
    // A deletion brings nothing in; the change that made the file was judged where it was made.
    if (/^0+$/.test(oid)) continue;
    const verdict = nameVerdict(path, rules);
    // A symbolic link or another repository's commit has no content of an ordinary file to read.
    if (verdict === "secret" || (verdict === "read" && !mode.startsWith("100"))) named.add(path);
    else if (verdict === "read") scan.set(`${oid} ${path}`, { oid, path });
  }
  return { named: [...named], scan: [...scan.values()] };
}

/** THE content rule (D-596): JUNO's own secret detection (spec §1.4, D-291) on a file's text; what it cannot read through holds one. A package's files are judged by it too (Phase 2 Increment 2.1). */
export async function holdsSecret(scanner: ContentScanner, content: Buffer): Promise<boolean> {
  const text = content.toString("utf8");
  // Without its NULs too: a file saved as UTF-16 has one beside every letter.
  const scanned = await scanner.scan({ sensitivity: "internal", integrity: "untrusted" }, text.includes("\0") ? [text, text.replaceAll("\0", "")] : text);
  return scanned.raised;
}

/** Reads `git cat-file --batch` output and answers the oids of the files that hold a secret, or are too large to read. */
export async function scanFiles(source: AsyncIterable<Buffer>, scanBytes: number): Promise<string[]> {
  const scanner = new ContentScanner(loadSecretPatterns());
  const found: string[] = [];
  let held: Buffer[] = [];
  let holding = 0;
  /** The file being read: its oid, the bytes left of it (and its closing line break), and its content while it is small enough. */
  let file: { readonly oid: string; left: number; readonly small: boolean } | null = null;
  const settle = async (content: Buffer): Promise<void> => {
    if (file !== null && (!file.small || (await holdsSecret(scanner, content)))) found.push(file.oid);
    file = null;
  };
  for await (const chunk of source) {
    let rest = chunk;
    while (rest.length > 0) {
      if (file === null) {
        const end = rest.indexOf(0x0a);
        held.push(end === -1 ? rest : rest.subarray(0, end));
        rest = end === -1 ? rest.subarray(rest.length) : rest.subarray(end + 1);
        if (end === -1) continue;
        const header = Buffer.concat(held).toString("latin1");
        held = [];
        const read = /^([0-9a-f]{40,64}) blob (\d{1,15})$/.exec(header);
        if (read === null) throw new ImportRefusal("JUNO could not read the project's files as git wrote them");
        const size = Number(read[2]);
        file = { oid: read[1] ?? "", left: size + 1, small: size <= scanBytes };
        holding = 0;
        continue;
      }
      const part = rest.subarray(0, file.left);
      rest = rest.subarray(part.length);
      file.left -= part.length;
      if (file.small) {
        held.push(part);
        holding += part.length;
      }
      if (file.left > 0) continue;
      const content = file.small ? Buffer.concat(held, holding).subarray(0, -1) : Buffer.alloc(0);
      held = [];
      await settle(content);
    }
  }
  if (file !== null || held.length > 0) throw new ImportRefusal("JUNO could not read the project's files: git stopped part way");
  return found;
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
async function git(io: ImportIo, args: readonly string[], timeoutMs: number, reading: { readonly input?: string; readonly encoding?: "latin1"; readonly maxOutput?: number } = {}): Promise<string> {
  const result = await runBoundedProgram(io.git, ["-C", io.workspace, "-c", `core.hooksPath=${platform().programs.gitNothing}`, "-c", "core.fsmonitor=false", "-c", "protocol.allow=never", "-c", "protocol.file.allow=always", ...args], { timeoutMs, env: { PATH: platform().programs.searchPath, HOME: "/nonexistent", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: platform().programs.gitNothing }, ...reading });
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

/** The oids among `oids` whose content holds a secret (`scanFiles`), read from a repository a bounded part at a time. */
async function secretBlobs(io: ImportIo, bare: readonly string[], oids: readonly string[], scanBytes: number, gitMs: number): Promise<string[]> {
  if (oids.length === 0) return [];
  const sizes = (await git(io, [...bare, "cat-file", "--batch-check=%(objectname) %(objectsize)"], gitMs, { input: `${oids.join("\n")}\n` })).trim().split("\n");
  const found: string[] = [];
  let part: string[] = [];
  let bytes = 0;
  const readPart = async (): Promise<void> => {
    if (part.length === 0) return;
    // Each file comes with a header line and a line break: far under 256 bytes.
    const contents = await git(io, [...bare, "cat-file", "--batch"], gitMs, { input: `${part.join("\n")}\n`, encoding: "latin1", maxOutput: bytes + part.length * 256 });
    found.push(...(await scanFiles(Readable.from([Buffer.from(contents, "latin1")]), scanBytes)));
    part = [];
    bytes = 0;
  };
  for (const line of sizes) {
    const [oid = "", size = ""] = line.split(" ");
    if (!/^\d+$/.test(size)) throw new ImportRefusal("git could not read a file of the project");
    if (Number(size) > scanBytes) {
      found.push(oid);
      continue;
    }
    if (bytes + Number(size) > scanBytes) await readPart();
    part.push(oid);
    bytes += Number(size);
  }
  await readPart();
  return found;
}

/** Runs `juno project secrets|check|scan|prepare|discard|receive|export`; returns the exit code. */
export async function runProjectImport(command: string, words: readonly string[], flags: ReadonlyMap<string, string>, io: ImportIo): Promise<number> {
  const { rules, scanBytes, maxBytes, gitMs } = settings();
  const name = words[0] ?? "";
  try {
    if (command === "secrets") {
      let text = "";
      for await (const chunk of io.stdin as AsyncIterable<Buffer>) text += chunk.toString("utf8");
      // Names NUL-separated (one name, one check, whatever it holds); a list without NUL is one name per line.
      const named = text.split(text.includes("\0") ? "\0" : /\r?\n/).filter((line) => line !== "" && nameVerdict(line, rules) === "secret");
      io.out(`${JSON.stringify(named)}\n`);
      return 0;
    }
    if (command === "check") {
      const chunks: Buffer[] = [];
      for await (const chunk of io.stdin as AsyncIterable<Buffer>) chunks.push(chunk);
      io.out(`${JSON.stringify(checkHistory(Buffer.concat(chunks).toString("utf8"), rules))}\n`);
      return 0;
    }
    if (command === "scan") {
      io.out(`${JSON.stringify(await scanFiles(io.stdin as AsyncIterable<Buffer>, scanBytes))}\n`);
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
        const judged = checkHistory(await git(io, ["-c", "log.showRoot=true", ...bare, "log", "--all", "-m", "-z", "--format=", "--raw", "--no-abbrev", "--no-renames"], gitMs), rules);
        // Only named like a secret by a word in a source file's or a template's name: its content decides (D-596).
        const found = new Set(await secretBlobs(io, bare, [...new Set(judged.scan.map((file) => file.oid))], scanBytes, gitMs));
        const secrets = [...new Set([...judged.named, ...judged.scan.filter((file) => found.has(file.oid)).map((file) => file.path)])];
        if (secrets.length > 0) throw new ImportRefusal(`it holds files that are, or look like, secrets (${secrets.slice(0, 10).join(", ")}${secrets.length > 10 ? ", ..." : ""}), so nothing of it was kept`);
        try {
          // Not a local copy (git's default for a path), which would carry in objects no ref reaches, so none of the checks saw.
          await git(io, ["clone", "--quiet", "--no-local", check, folder], gitMs);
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
    git: platform().programs.git,
  };
}
