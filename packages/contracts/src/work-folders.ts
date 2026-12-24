import { join } from "node:path";
import { platform } from "../../platform/src/index.js";
import { WORK_NAMESPACE } from "./grant.js";
import { hostPathsOverlap, isHostPath } from "./host-path.js";

/** A folder of this machine, and the path in the capability namespace it stands for. */
export type WorkRoot = { readonly work: string; readonly host: string };

/** What JUNO's service says of a folder outside its own: why no project may be there (its state lies there), and that one is now. */
export type Elsewhere = { readonly refusals: (host: string) => readonly string[]; readonly taken: (host: string) => void };

/**
 * THE map between this machine's folders and the capability namespace `/work` (D-413; §3.4.1; P3A-R3): JUNO's own
 * folder of projects stands for `/work`, and a project that stays where the person keeps it for `/work/~<its name>`. Each
 * is a view of its own: nothing leads from one into another, and since no project of JUNO's own folder begins with `~`
 * there, no grant for one is ever a grant for another.
 */
export class WorkFolders {
  readonly #placed = new Map<string, WorkRoot>();
  readonly #elsewhere: Elsewhere | undefined;

  /** `elsewhere`: whether a project may stay outside `base`. Without it none does, as where JUNO has an account of its own. */
  constructor(readonly base: string, elsewhere?: Elsewhere) {
    this.#elsewhere = elsewhere;
  }

  static of(given: string | WorkFolders): WorkFolders {
    return typeof given === "string" ? new WorkFolders(given) : given;
  }

  /** Every folder with a place in the namespace, JUNO's own first. */
  get roots(): readonly WorkRoot[] {
    return [{ work: WORK_NAMESPACE, host: this.base }, ...this.#placed.values()];
  }

  /** Why the project `name` cannot have its place at `host`; empty when it can, or has it. */
  refusals(name: string, host: string): readonly string[] {
    if (within(host, this.base) !== null) {
      if (this.#elsewhere === undefined) return [];
      if (within(host, this.base) === "") return [`${host} is JUNO's own folder of projects; a project is a folder in it, or one elsewhere`];
      return this.toWork(host) === null ? [`a project in ${this.base} has no name that begins with ${OUTSIDE}`] : [];
    }
    if (this.#elsewhere === undefined) return [`${host} is outside the service's workspace (${this.base}); a project lives inside it`];
    const work = placeName(name);
    if (this.#placed.get(work)?.host === host) return [];
    if (this.#placed.has(work)) return [`another project is named ${name}`];
    const met = [...this.#placed.values()].find((root) => hostPathsOverlap(root.host, host));
    if (met !== undefined) return [`${host} and the project folder ${met.host} are one inside the other; JUNO works on each project in a folder of its own`];
    if (hostPathsOverlap(this.base, host)) return [`${host} holds JUNO's own folder of projects, ${this.base}`];
    return this.#elsewhere.refusals(host);
  }

  /** Gives the project `name` its place. */
  place(name: string, host: string): void {
    const refusals = this.refusals(name, host);
    if (refusals.length > 0) throw new Error(refusals.join("; "));
    const work = placeName(name);
    if (within(host, this.base) !== null || this.#placed.has(work)) return;
    this.#elsewhere?.taken(host);
    this.#placed.set(work, { work, host });
  }

  /** The path the folder of project `name` stands for, also before it has its place. */
  placeOf(name: string, host: string): string {
    return this.toWork(host) ?? placeName(name);
  }

  /** The path under `/work` of a path of this machine; null when no folder here holds it. */
  toWork(host: string): string | null {
    if (!isHostPath(host)) return null;
    for (const root of [...this.#placed.values(), { work: WORK_NAMESPACE, host: this.base }]) {
      const rest = within(host, root.host);
      if (rest === null) continue;
      const work = rest === "" ? root.work : `${root.work}/${rest}`;
      return root.work === WORK_NAMESPACE && rest.startsWith(OUTSIDE) && this.#elsewhere !== undefined ? null : work;
    }
    return null;
  }

  /** The folder that a path under `/work` is in. */
  rootOf(work: string): WorkRoot {
    return this.#placed.get(work.split("/").slice(0, 3).join("/")) ?? { work: WORK_NAMESPACE, host: this.base };
  }

  /** The path of this machine that `work` stands for; null for one outside `/work`. */
  toHost(work: string): string | null {
    if (work !== WORK_NAMESPACE && !work.startsWith(`${WORK_NAMESPACE}/`)) return null;
    const root = this.rootOf(work);
    const rest = work.slice(root.work.length).split("/").filter((part) => part !== "");
    return rest.length === 0 ? root.host : join(root.host, ...rest);
  }

  /** `work` as a program sees it that is given its one folder as `/work`. */
  within(work: string): { readonly host: string; readonly path: string } {
    const root = this.rootOf(work);
    return { host: root.host, path: `${WORK_NAMESPACE}${work.slice(root.work.length)}` };
  }
}

/** What the place of a project outside JUNO's own folder begins with. */
const OUTSIDE = "~";
const placeName = (name: string): string => `${WORK_NAMESPACE}/${OUTSIDE}${name}`;

const within = (path: string, folder: string): string | null => (isHostPath(path) && isHostPath(folder) ? platform().files.within(path, folder) : null);
