import { createHash } from "node:crypto";
import { posix } from "node:path";
import { type Definition, readDefinition } from "./definition.js";
import { hiddenCharacter } from "./hidden.js";
import { MANIFEST_BYTES, MANIFEST_FILES, type Manifest, SKILL_FILE, readManifest } from "./manifest.js";
import type { PackageLimits } from "./parameters.js";
import { PackageRefusal } from "./refusal.js";
import { skillManifest } from "./skill.js";
import { type Member, SYSTEM_FILE, type SystemDefinition, misfit } from "./system.js";
import { readingTree } from "./project.js";
import { PATH_MAX, type PackageTree, type TreeEntry, judgeEntries } from "./tree.js";

/** A package judged and ready for the store: its manifest, what an agent or a profile defines, and its files, every link already a plain copy. */
export type PackageFile = { readonly path: string; readonly executable: boolean; readonly bytes: Buffer };
/** A part of a system: a package in a folder of it. */
export type JudgedPart = { readonly folder: string; readonly manifest: Manifest; readonly definition: Definition | null };
export type JudgedPackage = { readonly manifest: Manifest; readonly definition: Definition | null; readonly parts: readonly JudgedPart[]; readonly files: readonly PackageFile[] };

/** THE content rule for secrets, which the hosting program gives (the one its project import uses, D-596). */
export type SecretCheck = (content: Buffer) => Promise<boolean>;

/** What a package's index holds: the manifest JUNO reads it by, a system's parts with theirs, and every file with its own hash. Its SHA-256 is the package's hash. */
export type PackageIndex = { readonly manifest: Manifest; readonly files: readonly { readonly path: string; readonly executable: boolean; readonly sha256: string }[]; readonly parts?: readonly { readonly folder: string; readonly manifest: Manifest }[] };

export function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** THE index of a package, as bytes (D-413): the same content always gives the same bytes, and so the same hash. */
export function indexBytes(judged: JudgedPackage): Buffer {
  const files = judged.files.map(({ path, executable, bytes }) => ({ path, executable, sha256: sha256(bytes) })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return Buffer.from(`${JSON.stringify({ manifest: judged.manifest, files, ...(judged.parts.length === 0 ? {} : { parts: judged.parts.map(({ folder, manifest }) => ({ folder, manifest })) }) } satisfies PackageIndex)}\n`, "utf8");
}

/** The folders of a place that are packages: each holds a manifest or a SKILL.md, and lies inside no other such folder. */
export function packageFolders(tree: PackageTree, within = ""): string[] {
  const marks = new Set<string>([...MANIFEST_FILES, SKILL_FILE]);
  const inside = within === "" ? "" : `${within}/`;
  const found = [...new Set(tree.entries.filter(({ path }) => path.startsWith(inside) && marks.has(posix.basename(path))).map(({ path }) => (path.includes("/") ? posix.dirname(path) : "")))];
  const all = new Set(found);
  const insideAnother = (folder: string): boolean => {
    if (folder !== "" && all.has("")) return true;
    for (let at = folder.indexOf("/"); at !== -1; at = folder.indexOf("/", at + 1)) if (all.has(folder.slice(0, at))) return true;
    return false;
  };
  return found.filter((folder) => !insideAnother(folder)).sort();
}

const within = (folder: string, path: string): string => (folder === "" ? path : path.slice(folder.length + 1));

function filesIn(tree: PackageTree, folder: string): TreeEntry[] {
  // A git folder a zip carried along is not part of the package.
  return tree.entries.filter(({ path }) => (folder === "" || path.startsWith(`${folder}/`)) && !within(folder, path).split("/").includes(".git"));
}

/** Only what names a package, for a choice between several: its manifest, judged. */
export async function describePackage(tree: PackageTree, folder: string, limits: PackageLimits, fallback: string): Promise<Manifest> {
  const entries = filesIn(tree, folder);
  const manifests = entries.filter(({ path }) => (MANIFEST_FILES as readonly string[]).includes(within(folder, path)));
  if (manifests.length > 1) throw new PackageRefusal(`it has two manifests (${MANIFEST_FILES.join(" and ")})`);
  const skill = entries.find(({ path }) => within(folder, path) === SKILL_FILE);
  const source = manifests[0] ?? skill;
  if (source === undefined) throw new PackageRefusal(`it holds neither ${SKILL_FILE} nor ${MANIFEST_FILES[0]}`);
  if (source.kind !== "file") throw new PackageRefusal(`its ${posix.basename(source.path)} is not an ordinary file`);
  if (source.size > limits.fileBytes) throw new PackageRefusal(tooLarge(within(folder, source.path), limits));
  if (source !== skill && source.size > MANIFEST_BYTES) throw new PackageRefusal(`its manifest is larger than ${String(MANIFEST_BYTES)} bytes, the most the package format takes`);
  const text = textOf(posix.basename(source.path), (await tree.read([source]))[0] ?? Buffer.alloc(0));
  if (text === null) throw new PackageRefusal(`its ${posix.basename(source.path)} is not text`);
  const manifest = source === skill ? skillManifest(text, folder === "" ? fallback : posix.basename(folder)) : readManifest(text);
  if (manifest.kind === "skill" && skill === undefined) throw new PackageRefusal(`it says it is a skill, but holds no ${SKILL_FILE}`);
  return manifest;
}

function tooLarge(path: string, limits: PackageLimits): string {
  return `its file ${path} is larger than ${String(limits.fileBytes)} bytes (the parameter extensions.max_file_bytes)`;
}

/** Names a person or a model reads as text: a NUL in one hides what follows it from the check, so it is refused. */
const TEXT_NAMES = /\.(md|mdx|txt|rst|jsonc?|ya?ml|toml|ini|cfg|csv|tsv|xml|html?|css|svg|[cm]?[jt]sx?|py|rb|go|rs|java|kt|php|pl|lua|sql|sh|bash|zsh|fish|ps1|psm1|bat|cmd)$/i;

/** Pictures, sounds, fonts and packed files: by their nature random bytes, in which a "character" means nothing. */
const BINARY_NAMES = /\.(png|jpe?g|gif|webp|avif|bmp|ico|icns|tiff?|pdf|woff2?|ttf|otf|eot|zip|gz|tgz|bz2|xz|zst|7z|jar|wasm|mp[34]|m4a|ogg|wav|flac|webm|mov|docx|xlsx|pptx|odt|ods|odp|sqlite|db|npy|npz|so|dll|exe|dylib|bin|psd|heic|doc|xls|ppt|class|pyc|onnx)$/i;

/** What of a file a model could read as text, or null for one that is not text at all: it holds NULs and is named as such. */
function textOf(path: string, bytes: Buffer): string | null {
  if (!bytes.includes(0)) return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  if (BINARY_NAMES.test(path)) return null;
  if (!TEXT_NAMES.test(path)) return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  throw new PackageRefusal(`its file ${path} is named as text but is not plain UTF-8 text; save it as UTF-8`);
}

/** The file a link names, when it names an ordinary file of the same package; a refusal otherwise. */
function linked(files: ReadonlyMap<string, TreeEntry>, path: string, target: string): TreeEntry {
  const goes = posix.normalize(posix.join(posix.dirname(path), target));
  if (target === "" || target.includes("\0") || target.includes("\\") || posix.isAbsolute(target) || /^[A-Za-z]:/.test(target) || goes === ".." || goes.startsWith("../")) throw new PackageRefusal(`its link ${path} leaves the package`);
  const file = files.get(goes);
  if (file?.kind !== "file") throw new PackageRefusal(`its link ${path} does not name a file of the package; JUNO takes only links to one`);
  return file;
}

/**
 * THE judgement of a package (plan item 4; D-413): every refusal at install is decided here, on the bytes that go into
 * the store and before any of them does. Nothing of the package runs (P2-R4).
 */
export async function judgePackage(tree: PackageTree, folder: string, options: { readonly limits: PackageLimits; readonly secret: SecretCheck; readonly fallback: string }): Promise<JudgedPackage> {
  const { limits } = options;
  judgeEntries(tree.entries);
  const entries = filesIn(tree, folder).sort((a, b) => (a.path < b.path ? -1 : 1));
  if (entries.length > limits.files) throw new PackageRefusal(`it holds ${String(entries.length)} files, more than ${String(limits.files)} (the parameter extensions.max_files)`);
  const named = new Map(entries.map((entry) => [within(folder, entry.path), entry]));
  for (const [path, entry] of named) {
    const hidden = hiddenCharacter(path);
    if (hidden !== null) throw new PackageRefusal(`it holds a file name with a character that does not show (${hidden.character})`);
    if (entry.kind === "other") throw new PackageRefusal(`it holds ${path}, which is neither a file nor a link (another project's code, or a device)`);
    if (entry.kind === "link" && entry.size > 4 * PATH_MAX) throw new PackageRefusal(`its link ${path} is too long to name a file of the package`);
    if (entry.size > limits.fileBytes) throw new PackageRefusal(tooLarge(path, limits));
  }
  if (await options.secret(Buffer.from([...named.keys()].join("\n"), "utf8"))) throw new PackageRefusal("the name of one of its files holds a secret (a key, a token or a password)");
  const links = [...named].filter(([, entry]) => entry.kind === "link");
  const targets = await tree.read(links.map(([, entry]) => entry));
  const from = new Map(links.map(([path], index) => [path, linked(named, path, (targets[index] ?? Buffer.alloc(0)).toString("utf8"))]));
  const sources = [...named].map(([path, entry]) => ({ path, entry: from.get(path) ?? entry }));
  if (sources.reduce((sum, { entry }) => sum + entry.size, 0) > limits.bytes) throw new PackageRefusal(`it is larger than ${String(limits.bytes)} bytes (the parameter extensions.max_bytes)`);
  const manifest = await describePackage(tree, folder, limits, options.fallback);
  const contents = await tree.read(sources.map(({ entry }) => entry));
  const files = sources.map(({ path, entry }, index): PackageFile => ({ path, executable: entry.executable, bytes: contents[index] ?? Buffer.alloc(0) }));
  for (const { path, bytes } of files) {
    const text = textOf(path, bytes);
    const hidden = text === null ? null : hiddenCharacter(text);
    if (hidden !== null && bytes.includes(0)) throw new PackageRefusal(`its file ${path} is not plain text, nor of a kind JUNO knows by its name, and it holds a character that does not show (${hidden.character})`);
    if (hidden !== null) throw new PackageRefusal(`its file ${path} holds a character that does not show (${hidden.character}, line ${String(hidden.line)}); such a character can hide words from you that a model still reads`);
    if (await options.secret(bytes)) throw new PackageRefusal(`its file ${path} holds a secret (a key, a token or a password)`);
  }
  const definition = readDefinition(manifest.kind, (path) => files.find((file) => file.path === path)?.bytes ?? null);
  promptFits(definition, limits);
  const parts = definition?.kind === "system" ? await judgeParts(files, manifest, definition.system, limits) : [];
  return { manifest, definition, parts, files };
}

function promptFits(definition: Definition | null, limits: PackageLimits): void {
  if (definition?.kind === "agent" && Buffer.byteLength(definition.agent.prompt, "utf8") > limits.promptBytes) throw new PackageRefusal(`its agent's instructions are longer than ${String(limits.promptBytes)} bytes (the parameter extensions.max_agent_prompt_bytes)`);
}

/** THE members of a package (D-413): itself, a system's parts, and its documents, each with what it says it works with. */
export function membersOf(manifest: Manifest, parts: PackageIndex["parts"], system: SystemDefinition | null): { readonly packages: readonly Member[]; readonly documents: readonly Member[] } {
  const member = ({ name, title = name, version, works_with = {} }: Manifest, also: Readonly<Record<string, string>> = {}): Member => ({ name, title, version, works_with: [works_with, also] });
  const packages = [member(manifest), ...(parts ?? []).map((part) => member(part.manifest, system?.parts.find(({ folder }) => folder === part.folder)?.works_with))];
  return { packages, documents: (system?.documents ?? []).map(({ name, title, version, works_with }) => ({ name, title, version, works_with: [works_with] })) };
}

/** Judges each part of a system as the package it is, and the parts beside each other (Phase 2 Increment 2.6). Its files passed `judgePackage` with the system's. */
async function judgeParts(files: readonly PackageFile[], manifest: Manifest, system: SystemDefinition, limits: PackageLimits): Promise<readonly JudgedPart[]> {
  const tree = readingTree(files);
  const parts: JudgedPart[] = [];
  for (const { folder } of system.parts) {
    try {
      const part = await describePackage(tree, folder, limits, "");
      if (part.kind === "system") throw new PackageRefusal("it is a system itself, and a system brings no other system");
      const definition = readDefinition(part.kind, (path) => files.find((file) => file.path === `${folder}/${path}`)?.bytes ?? null);
      promptFits(definition, limits);
      parts.push({ folder, manifest: part, definition });
    } catch (error: unknown) {
      throw error instanceof PackageRefusal ? new PackageRefusal(`its part ${folder} cannot be used: ${error.message}`) : error;
    }
  }
  const unnamed = [...MANIFEST_FILES, SKILL_FILE].flatMap((mark) => files.filter(({ path }) => path.endsWith(`/${mark}`))).find(({ path }) => !system.parts.some(({ folder }) => path.startsWith(`${folder}/`)));
  if (unnamed !== undefined) throw new PackageRefusal(`it holds a package at ${posix.dirname(unnamed.path)} that its ${SYSTEM_FILE} does not name`);
  const { packages, documents } = membersOf(manifest, parts, system);
  const members = [...packages, ...documents];
  const twice = members.find(({ name }, at) => members.findIndex((other) => other.name === name) !== at);
  if (twice !== undefined) throw new PackageRefusal(`two things in it are named ${twice.name}`);
  const outside = misfit(members);
  if (outside !== null) throw new PackageRefusal(`its parts do not fit together: ${outside}`);
  return parts;
}
