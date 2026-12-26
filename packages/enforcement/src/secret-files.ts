import { type Dirent, closeSync, fstatSync, lstatSync, readSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { EffectiveParameters, ParameterRegistry, defineParameter } from "../../config/src/index.js";
import { platform } from "../../platform/src/index.js";
import type { ContentScanner } from "./content-scan.js";

/**
 * Which files of a project are secrets (D-574, D-596; P3A-R3): the name rule (`nameVerdict`) and the content rule
 * (`holdsSecret`), used when a project is brought in from Windows, when a package is read, when the kernel judges a call
 * that names a file, and for what a sandbox refuses (`secretFilesOf`).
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
  owner: "enforcement",
  doc: "File names that say a file holds a secret: no AI may open one, and JUNO leaves it out when it brings a project in; separated by spaces, * matches any characters, case is ignored.",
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
  owner: "enforcement",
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
  owner: "enforcement",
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
  owner: "enforcement",
  doc: "The largest file JUNO reads to see whether it holds a secret when it brings a project in; a larger one is left out.",
});

/** P3A-R3: folders whose files are other people's packages, never searched for the operator's secrets. */
export const SECRETS_SKIPPED_FOLDERS = defineParameter({
  id: "project.secrets.skipped_folders",
  type: "string",
  pattern: "^[^\\s]+( [^\\s]+)*$",
  max_length: 4096,
  default: "node_modules .git .venv venv .next .turbo __pycache__",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "enforcement",
  doc: "Folders JUNO does not search for files that hold secrets, because their files are packages or made by programs; separated by spaces, * matches any characters.",
});

export const SECRET_FILE_PARAMETERS = Object.freeze([IMPORT_SECRET_NAMES, IMPORT_TEMPLATE_NAMES, IMPORT_SOURCE_NAMES, IMPORT_SCAN_BYTES, SECRETS_SKIPPED_FOLDERS]);

const secretFileDefaults = (): EffectiveParameters => EffectiveParameters.defaults(new ParameterRegistry(SECRET_FILE_PARAMETERS));

/** The name rule's patterns: what is named like a secret, and what such a name does not make one (D-596). */
export type NameRules = { readonly secret: readonly RegExp[]; readonly ordinary: readonly RegExp[]; readonly names: readonly string[] };

export function nameRules(effective: EffectiveParameters = secretFileDefaults()): NameRules {
  const secret = effective.read(IMPORT_SECRET_NAMES);
  return { secret: namePatterns(secret), names: secret.split(" ").map((pattern) => pattern.replaceAll("*", "")), ordinary: namePatterns(`${effective.read(IMPORT_TEMPLATE_NAMES)} ${effective.read(IMPORT_SOURCE_NAMES)}`) };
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

/**
 * The first word of a command's text that names a file as a secret is named (D-764), or null: read as it stands, with the
 * quotes and escapes of a shell taken away, and, for a word with a shell's pattern in it, where that pattern may mean such a
 * name. A pattern that begins with `*` means the ordinary files too (`*.json`), so it is left to the box, which keeps the
 * secret ones from it.
 */
export function secretWord(text: string, rules: NameRules): string | null {
  const words = [text, text.replace(/[\\'"`^]/g, "")].flatMap((each) => each.split(/[\s|&;<>(){}`$'"=,:]+/)).filter((word) => word !== "");
  return words.find((word) => nameVerdict(word, rules) === "secret" || word.split(/[\\/]/).some((part) => mayMean(part, rules.names))) ?? null;
}

function mayMean(part: string, names: readonly string[]): boolean {
  return /[*?[]/.test(part) && !part.startsWith("*") && names.some((name) => shellMatches(part.toLowerCase(), name.toLowerCase()));
}

/**
 * Whether a shell's pattern may mean `name`; a `[...]` counts as any one character. No regular expression: the pattern is
 * a model's text, and many `*` in one would hold JUNO up for ever. It goes back only to the last `*`, so it takes at most
 * as many steps as the two are long, multiplied, and it cannot throw.
 */
function shellMatches(pattern: string, name: string): boolean {
  /** Where the piece of the pattern at `at` ends. */
  const next = (at: number): number => {
    const close = pattern[at] === "[" ? pattern.indexOf("]", at + 2) : -1;
    return close === -1 ? at + 1 : close + 1;
  };
  let [at, read, star, from] = [0, 0, -1, 0];
  while (read < name.length) {
    const end = next(at);
    if (pattern[at] === "*") {
      [star, from, at] = [at, read, at + 1];
    } else if (at < pattern.length && (pattern[at] === "?" || end > at + 1 || pattern[at] === name[read])) {
      [at, read] = [end, read + 1];
    } else if (star !== -1) {
      from += 1;
      [at, read] = [star + 1, from];
    } else return false;
  }
  while (pattern[at] === "*") at += 1;
  return at === pattern.length;
}

/** THE content rule (D-596): JUNO's own secret detection (spec §1.4, D-291) on a file's text; what it cannot read through holds one. A package's files are judged by it too (Phase 2 Increment 2.1). */
export async function holdsSecret(scanner: ContentScanner, content: Buffer): Promise<boolean> {
  const text = content.toString("utf8");
  // Without its NULs too: a file saved as UTF-16 has one beside every letter.
  const scanned = await scanner.scan({ sensitivity: "internal", integrity: "untrusted" }, text.includes("\0") ? [text, text.replaceAll("\0", "")] : text);
  return scanned.raised;
}

/** THE reading of whether one file is a secret (D-413): its name, and its content where its name is an ordinary file's. */
export async function isSecretFile(folder: string, path: string, effective: EffectiveParameters, scanner: ContentScanner, rules: NameRules = nameRules(effective)): Promise<boolean> {
  const verdict = nameVerdict(path, rules);
  if (verdict !== "read") return verdict === "secret";
  try {
    const most = effective.read(IMPORT_SCAN_BYTES);
    // One handle for the look and the reading, which waits for nobody: an AI's program may be changing the file meanwhile.
    const fd = platform().files.open(join(folder, path), "read-at-once");
    let content: Buffer | null = null;
    try {
      if (fstatSync(fd).isFile()) {
        const room = Buffer.alloc(Math.min(fstatSync(fd).size, most) + 1);
        const length = readSync(fd, room, 0, room.length, 0);
        if (length < room.length) content = room.subarray(0, length);
      }
    } finally {
      closeSync(fd);
    }
    // What is no ordinary file, is too large to read or grows meanwhile, is not known to be harmless.
    return content === null || (await holdsSecret(scanner, content));
  } catch (error: unknown) {
    // Not there: there is nothing in it to keep.
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** Whether `path` is a file of `folder` itself, under exactly this name, and no link leads to it or lies on the way (D-770). */
export function isOwnFile(folder: string, path: string): boolean {
  try {
    const at = join(realpathSync.native(folder), path);
    return lstatSync(at).isFile() && realpathSync.native(at) === at;
  } catch {
    return false;
  }
}

/**
 * What a sandbox at work in `folder` is told of it (P3A-R3, B-557): its secret files and the folders that hold a
 * repository, by their paths in it with `/`, in order. A link is never followed. A folder JUNO may not look into is
 * refused whole, as a secret file is: what it holds is not known.
 */
export async function lookedThrough(folder: string, scanner: ContentScanner, effective: EffectiveParameters = secretFileDefaults()): Promise<{ readonly secrets: readonly string[]; readonly repositories: readonly string[] }> {
  const rules = nameRules(effective);
  const skipped = namePatterns(effective.read(SECRETS_SKIPPED_FOLDERS));
  const secrets: string[] = [];
  const repositories = [""];
  const look = async (within: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(folder, within), { withFileTypes: true });
    } catch (error: unknown) {
      if (within === "") throw error;
      // Gone since it was listed: there is nothing in it to keep.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") secrets.push(within);
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = within === "" ? entry.name : `${within}/${entry.name}`;
      if (within !== "" && entry.name.toLowerCase() === ".git") repositories.push(within);
      if (entry.isDirectory()) {
        if (!skipped.some((pattern) => pattern.test(entry.name))) await look(path);
      } else if (await isSecretFile(folder, path, effective, scanner, rules)) secrets.push(path);
    }
  };
  await look("");
  return { secrets, repositories };
}
