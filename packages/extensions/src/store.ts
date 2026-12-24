import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { platform } from "../../platform/src/index.js";
import { PACKAGE_HASH } from "../../service/src/index.js";
import { type JudgedPackage, type PackageIndex, indexBytes, sha256 } from "./package.js";

/**
 * The store (plan item 3): the service's account owns it, every other account may only read it, and each package lies
 * under its content hash:
 *
 *   <store>/kept/<hash>/index.json   its manifest and every file's own hash; the SHA-256 of these bytes is <hash>
 *   <store>/kept/<hash>/files/...    its files
 *   <store>/inbox/                   what the operator's machine sent and git fetched, until it is judged (the service's alone)
 */

const FOLDER_MODE = 0o755;
const SEALED_FOLDER = 0o555;
const NEW = ".new-";

export type Checked = { readonly ok: true; readonly index: PackageIndex } | { readonly ok: false; readonly reason: string };

export class PackageStore {
  readonly #root: string;
  readonly #packages: string;
  readonly inbox: string;

  constructor(root: string) {
    this.#root = resolve(root);
    this.#packages = join(root, "kept");
    this.inbox = join(root, "inbox");
    // The service's umask (0077) would keep every other account from reading the store: its modes are set by name.
    for (const [folder, mode] of [[root, FOLDER_MODE], [this.#packages, FOLDER_MODE], [this.inbox, 0o700]] as const) {
      mkdirSync(folder, { recursive: true });
      chmodSync(folder, mode);
    }
  }

  folder(hash: string): string {
    if (!PACKAGE_HASH.test(hash)) throw new Error("not a package's hash");
    return join(this.#packages, hash);
  }

  files(hash: string): string {
    return join(this.folder(hash), "files");
  }

  /** Whose file a path is: the package's hash and the path in it, null for any other path of the store; undefined outside it. */
  locate(path: string): { readonly hash: string; readonly file: string } | null | undefined {
    const at = resolve(path);
    const way = platform().files.within(at, this.#root);
    if (way === null) return undefined;
    const [folder = "", hash = "", files = "", ...rest] = way.split("/");
    return at === path && folder === "kept" && PACKAGE_HASH.test(hash) && files === "files" && rest.length > 0 ? { hash, file: rest.join("/") } : null;
  }

  /** Puts a judged package in, whole or not at all, and answers its hash. A damaged copy already there is replaced. */
  put(judged: JudgedPackage): string {
    const index = indexBytes(judged);
    const hash = sha256(index);
    if (this.check(hash).ok) return hash;
    const making = join(this.#packages, `${NEW}${randomBytes(8).toString("hex")}`);
    try {
      const folders = new Set([making, join(making, "files")]);
      for (const { path, executable, bytes } of judged.files) {
        const target = join(making, "files", path);
        mkdirSync(dirname(target), { recursive: true });
        for (let folder = dirname(target); folder.length > making.length; folder = dirname(folder)) folders.add(folder);
        writeFileSync(target, bytes, { flag: "wx" });
        chmodSync(target, executable ? 0o555 : 0o444);
      }
      mkdirSync(join(making, "files"), { recursive: true });
      writeFileSync(join(making, "index.json"), index, { flag: "wx" });
      chmodSync(join(making, "index.json"), 0o444);
      folders.delete(making);
      for (const folder of folders) chmodSync(folder, SEALED_FOLDER);
      this.drop(hash);
      platform().files.replace(making, this.folder(hash));
      // Last: macOS moves no folder that is sealed itself. Nothing names the package before `put` answers.
      chmodSync(this.folder(hash), SEALED_FOLDER);
    } catch (error: unknown) {
      remove(making);
      throw error;
    }
    return hash;
  }

  /**
   * THE check of a stored package against its hash (D-413; plan item 3): its index is the one that hash names, and its
   * files are exactly the index's, each with its own content; nothing more, nothing less, no link among them.
   */
  check(hash: string): Checked {
    try {
      const index = readFileSync(join(this.folder(hash), "index.json"));
      if (sha256(index) !== hash) return { ok: false, reason: "its list of files was changed" };
      const parsed = JSON.parse(index.toString("utf8")) as PackageIndex;
      const expected = new Map(parsed.files.map((file) => [file.path, file]));
      const walk = (folder: string, prefix: string): string | null => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
          const path = `${prefix}${entry.name}`;
          const at = join(folder, entry.name);
          if (entry.isDirectory()) {
            const found = walk(at, `${path}/`);
            if (found !== null) return found;
            continue;
          }
          const file = expected.get(path);
          if (file === undefined || !entry.isFile()) return `${path} was put there`;
          const { mode } = lstatSync(at);
          if (sha256(readFileSync(at)) !== file.sha256 || (platform().files.programMark && ((mode & 0o111) !== 0) !== file.executable)) return `its file ${path} was changed`;
          expected.delete(path);
        }
        return null;
      };
      const changed = walk(this.files(hash), "");
      if (changed !== null) return { ok: false, reason: changed };
      const missing = [...expected.keys()][0];
      return missing === undefined ? { ok: true, index: parsed } : { ok: false, reason: `its file ${missing} is gone` };
    } catch {
      return { ok: false, reason: "it could not be read" };
    }
  }

  /** Deletes a package's content. */
  drop(hash: string): void {
    remove(this.folder(hash));
  }

  /** Deletes everything in the store no package names, and with `inbox` everything left there (at the service's start). */
  sweep(kept: ReadonlySet<string>, inbox: boolean): void {
    for (const name of readdirSync(this.#packages)) if (!kept.has(name)) remove(join(this.#packages, name));
    if (inbox) for (const name of readdirSync(this.inbox)) remove(join(this.inbox, name));
  }
}

/**
 * Removes a folder of the store: it is sealed, so each folder and file of it is opened first. A link in it is never
 * followed. One a program still has in use, which Windows refuses to delete, stays: nothing names it, so the next start
 * clears it.
 */
function remove(path: string): void {
  if (!existsSync(path)) return;
  const open = (at: string): void => {
    const facts = lstatSync(at);
    if (facts.isFile()) chmodSync(at, 0o600);
    if (!facts.isDirectory()) return;
    chmodSync(at, 0o700);
    for (const name of readdirSync(at)) open(join(at, name));
  };
  open(path);
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error: unknown) {
    if (!(error instanceof Error && "code" in error && error.code === "EBUSY")) throw error;
  }
}
