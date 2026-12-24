import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { HostPath, WORK_NAMESPACE, inWorkNamespace, parseAtBoundary } from "../../contracts/src/index.js";
import { type Anchor, Anchor as AnchorSchema, anchorPath, encodeAnchor } from "./anchor.js";
import { ensureDir, fsyncDir, replaceDurably } from "./files.js";
import { AnchorDisagreesError, AnchorExistsError, type AnchorSink, AnchorSinkError, readAnchorDirectory } from "./sinks.js";
import { platform } from "../../platform/src/index.js";

const TASK = /^[0-9a-f]{64}$/;
const FILE = /^[0-9]{12}\.json$/;

/** The anchor in the file `path`: JUNO wrote it whole, so a file that holds none was changed since. */
function anchorAt(dir: string, path: string): Anchor {
  const text = readFileSync(join(dir, path), "utf8");
  try {
    return AnchorSchema.parse(JSON.parse(text));
  } catch {
    throw new AnchorDisagreesError(`the file ${path} in the anchor folder ${dir} is not an anchor: it was changed after JUNO wrote it (§3.4.1)`);
  }
}

/** Every anchor file under `dir`, in the common layout (`<task digest>/<seq>.json`), sorted. */
export function anchorFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((task) => TASK.test(task)).sort().flatMap((task) => readdirSync(join(dir, task)).filter((name) => FILE.test(name)).sort().map((name) => `${task}/${name}`));
}

/**
 * The anchors kept on this machine (P3A-R7; D-699): the destination every anchor goes to first, and the only one a call
 * ever waits for. A plain folder in the layout every destination uses, one file for each anchor, each written whole and
 * flushed to the disk before `append` answers. It needs no account, no key of anybody else's and no network. An anchor
 * is never replaced. The operator's public repository, when he has one, gets a copy of each from here, in the background.
 *
 * What it proves is less than a copy off the machine: whoever controls the runner's account could rewrite the journal and
 * this folder together. That needs the account JUNO itself runs as (D-211); the public repository shows even that.
 */
export class LocalAnchorStore implements AnchorSink {
  readonly #dir: string;

  /**
   * Opens the folder `dir`. When it is not there yet, it is made whole in one step, holding every anchor of `from`: the
   * clone of the public repository an older installation has (its anchors move over with no step of the operator's).
   */
  constructor(dir: string, options: { readonly from?: string } = {}) {
    this.#dir = parseAtBoundary("anchor folder", HostPath, dir);
    if (inWorkNamespace(this.#dir)) throw new AnchorSinkError(`the anchor folder ${this.#dir} lies in the capability namespace ${WORK_NAMESPACE}`);
    if (existsSync(this.#dir)) return;
    const parent = dirname(this.#dir);
    ensureDir(parent);
    const fresh = `${this.#dir}.new`;
    // A start cut off while it was making the folder left this one: it was never used.
    rmSync(fresh, { recursive: true, force: true });
    ensureDir(fresh);
    const from = options.from;
    if (from !== undefined) {
      for (const path of anchorFiles(from)) {
        ensureDir(join(fresh, dirname(path)));
        replaceDurably(join(fresh, path), readFileSync(join(from, path)));
      }
    }
    fsyncDir(fresh);
    platform().files.replace(fresh, this.#dir);
    fsyncDir(parent);
  }

  // Not async: what it does is done when it returns, so nothing of the service runs between the look and the write.
  append(anchor: Anchor): Promise<void> {
    try {
      const path = join(this.#dir, anchorPath(anchor.task, anchor.seq));
      if (existsSync(path)) throw new AnchorExistsError("an anchor at this seq already exists; anchors are never replaced");
      const folder = dirname(path);
      if (!existsSync(folder)) {
        mkdirSync(folder, { mode: 0o700 });
        fsyncDir(this.#dir);
      }
      replaceDurably(path, encodeAnchor(anchor));
      return Promise.resolve();
    } catch (error: unknown) {
      return Promise.reject(error instanceof AnchorSinkError ? error : new AnchorSinkError(`the anchor could not be kept on this machine: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  async list(task: string): Promise<unknown[]> {
    return Promise.resolve(readAnchorDirectory(this.#dir, task));
  }

  listMany(tasks: readonly string[]): Promise<Map<string, unknown[]>> {
    return Promise.resolve(new Map(tasks.map((task) => [task, readAnchorDirectory(this.#dir, task)])));
  }

  /** The anchors held here that `held` (the paths another destination holds) lacks, oldest seq first in each record. */
  missingFrom(held: ReadonlySet<string>): Anchor[] {
    return anchorFiles(this.#dir).filter((path) => !held.has(path)).map((path) => anchorAt(this.#dir, path));
  }

  /** The records anchored here, by their digests. */
  tasks(): string[] {
    return [...new Set(anchorFiles(this.#dir).map((path) => basename(dirname(path))))];
  }
}

/** What an installation holds of its anchors: `uncopied` of them, the oldest made at `since`, are not in its clone yet. */
export type InstalledAnchors = { readonly read: (task: string) => unknown[]; readonly clone: boolean; readonly local: boolean; readonly uncopied: number; readonly since: string | null };

/**
 * THE anchors of an installation (P3A-R7; D-699; D-413), from the clone it names: those kept on this machine joined with
 * the clone's, when it has one. An anchor both hold alike is one anchor; one they hold differently is given twice, so
 * that the check refuses it. A clone with nothing beside it (a fresh one made to check with) is read alone.
 */
export function installedAnchors(clone: string, read: (dir: string, task: string) => unknown[] = readAnchorDirectory): InstalledAnchors {
  const folder = localAnchorsOf(clone);
  const local = existsSync(folder);
  const cloned = new Set(anchorFiles(clone));
  const missing = anchorFiles(folder).filter((path) => !cloned.has(path)).map((path) => anchorAt(folder, path));
  return {
    clone: existsSync(clone),
    local,
    read: (task) => {
      if (!local) return read(clone, task);
      const here = read(folder, task);
      const same = new Set(here.map((anchor) => JSON.stringify(anchor)));
      return [...here, ...(existsSync(clone) ? read(clone, task) : []).filter((anchor) => !same.has(JSON.stringify(anchor)))];
    },
    uncopied: missing.length,
    since: missing.map((anchor) => anchor.at).sort()[0] ?? null,
  };
}

/** Where the anchors kept on this machine are, beside the clone of the public repository an installation names. */
export function localAnchorsOf(clone: string): string {
  return `${clone}.local`;
}
