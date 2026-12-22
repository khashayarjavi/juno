import { randomBytes } from "node:crypto";
import { EXTENSIONS_RECORD, type ExtensionControl, type InstallFrom, type InstallResult, type LoadedPackage, type PackageChanges, type PackageSource, type PackageView, type ServiceJournal, type ServiceNote } from "../../service/src/index.js";
import { type GitPrograms, fetchPackage } from "./git.js";
import { asksOf, notYet } from "./manifest.js";
import { type SecretCheck, describePackage, judgePackage, packageFolders } from "./package.js";
import type { PackageLimits } from "./parameters.js";
import { PackageRefusal } from "./refusal.js";
import { type Installed, type InstalledVersion, asksBeyond, installedPackages, isOn, isOnAnywhere, namedHashes } from "./replay.js";
import { PackageStore } from "./store.js";
import { type PackageTree, judgeEntries } from "./tree.js";
import { dropUpload, readUpload } from "./upload.js";
import { openZip } from "./zip.js";

/** A place opened to install from: what it lists, where it is, and what to call a skill in it that names itself nothing. */
type Opened = { readonly tree: PackageTree; readonly source: PackageSource; readonly within: string; readonly fallback: string; readonly done: () => void };

export type ExtensionsOptions = {
  readonly root: string;
  readonly journal: ServiceJournal;
  readonly limits: () => PackageLimits;
  readonly secret: SecretCheck;
  readonly git: GitPrograms;
};

/**
 * The packages' life cycle (plan item 5). Every fact is the replay of the packages' record (`installedPackages`), and
 * the content is the store's. Content is put in the store before the journal names it and deleted after the journal
 * stops naming it, so a stop in between leaves only content nothing names, which the next start clears.
 */
export class Extensions implements ExtensionControl {
  readonly #options: ExtensionsOptions;
  readonly #store: PackageStore;
  #packages: ReadonlyMap<string, Installed>;
  /** One change at a time: each starts when the one before has ended. */
  #turn: Promise<unknown> = Promise.resolve();
  readonly #stop = new AbortController();
  #offer: { readonly id: string; readonly opened: Opened } | null = null;
  /** The damage already journalled since this start, by hash. */
  readonly #told = new Set<string>();

  constructor(options: ExtensionsOptions) {
    this.#options = options;
    this.#store = new PackageStore(options.root);
    this.#packages = installedPackages(options.journal.read(EXTENSIONS_RECORD));
    this.#store.sweep(namedHashes(this.#packages), true);
  }

  list(project: string | null = null): readonly PackageView[] {
    return [...this.#packages.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).map((installed) => this.#view(installed, project));
  }

  show(name: string, project: string | null = null): PackageView {
    return this.#view(this.#installed(name), project);
  }

  install(from: InstallFrom): Promise<InstallResult> {
    return this.#change(async () => {
      if ("offer" in from) {
        const offer = this.#offer;
        if (offer?.id !== from.offer) throw new PackageRefusal("that choice is no longer open; start the install again");
        if (!packageFolders(offer.opened.tree, offer.opened.within).includes(from.path)) throw new PackageRefusal("that is not one of the packages found");
        const result = await this.#take(offer.opened, from.path);
        this.#dropOffer();
        return result;
      }
      this.#dropOffer();
      const opened = "address" in from ? await this.#download(from.address) : this.#opened(from.upload);
      let keep = false;
      try {
        const { sourceFiles, choices } = this.#options.limits();
        const held = opened.tree.entries.length;
        if (held > sourceFiles) throw new PackageRefusal(`there are ${String(held)} files there, more than ${String(sourceFiles)} (the parameter extensions.max_source_files)`);
        judgeEntries(opened.tree.entries);
        const folders = packageFolders(opened.tree, opened.within);
        const [only] = folders;
        if (only === undefined) throw new PackageRefusal("JUNO found no package there: a package has a SKILL.md or a juno-package.jsonc in its folder");
        if (folders.length === 1) return await this.#take(opened, only);
        if (folders.length > choices) throw new PackageRefusal(`there are ${String(folders.length)} packages there, more than ${String(choices)} (the parameter extensions.max_choices); choose the folder of one of them`);
        const packages: { path: string; name: string; kind: PackageView["kind"]; description: string }[] = [];
        const refused: { path: string; reason: string }[] = [];
        for (const path of folders) {
          // The service answers others between two packages.
          await new Promise((resolve) => setImmediate(resolve));
          try {
            const { name, kind, description } = await describePackage(opened.tree, path, this.#options.limits(), opened.fallback);
            packages.push({ path, name, kind, description });
          } catch (error: unknown) {
            if (!(error instanceof PackageRefusal)) throw error;
            refused.push({ path, reason: error.message });
          }
        }
        if (packages.length === 0) throw new PackageRefusal(`none of the packages there can be installed; the first, ${refused[0]?.path ?? ""}: ${refused[0]?.reason ?? ""}`);
        keep = true;
        this.#offer = { id: `o${randomBytes(12).toString("hex")}`, opened };
        return { outcome: "choose", offer: this.#offer.id, packages, refused };
      } finally {
        if (!keep) opened.done();
      }
    });
  }

  enable(name: string, hash: string, project: string | null): Promise<PackageView> {
    return this.#change(() => {
      const installed = this.#installed(name);
      if (installed.current.hash !== hash) throw new PackageRefusal(`${name} is not the version you were shown any more; look at it again`);
      const damaged = this.#damage(installed);
      if (damaged !== null) throw new PackageRefusal(`${name} cannot be turned on: ${damaged}`);
      this.#record({ type: "service_package_enabled", package: name, hash, project, asks: [...installed.current.asks] });
      return this.show(name);
    });
  }

  disable(name: string, project: string | null): Promise<PackageView> {
    return this.#change(() => {
      this.#installed(name);
      this.#record({ type: "service_package_disabled", package: name, project });
      return this.show(name);
    });
  }

  decide(name: string, hash: string, accept: boolean): Promise<PackageView> {
    return this.#change(() => {
      const { waiting } = this.#installed(name);
      if (waiting?.hash !== hash) throw new PackageRefusal(`${name} has no such version waiting for you`);
      const checked = this.#store.check(hash);
      if (accept && !checked.ok) throw new PackageRefusal(`the new version's stored content is not what was installed (${checked.reason}); install it again`);
      this.#record({ type: "service_package_decided", package: name, hash, accepted: accept });
      return this.show(name);
    });
  }

  back(name: string): Promise<PackageView> {
    return this.#change(() => {
      const installed = this.#installed(name);
      const { before } = installed;
      if (before === null) throw new PackageRefusal(`JUNO has no version of ${name} from before this one`);
      const checked = this.#store.check(before.hash);
      if (!checked.ok) throw new PackageRefusal(`the version before's stored content is not what was installed (${checked.reason}); install it again`);
      const more = asksBeyond(installed, before);
      if (isOnAnywhere(installed) && more.length > 0) throw new PackageRefusal(`the version before asks for more than you turned on: ${more.join("; ")}. Turn ${name} off, go back, then turn it on`);
      this.#record({ type: "service_package_back", package: name, hash: before.hash });
      return this.show(name);
    });
  }

  remove(name: string): Promise<void> {
    return this.#change(() => {
      this.#installed(name);
      this.#record({ type: "service_package_removed", package: name });
    });
  }

  loaded(project: string): readonly LoadedPackage[] {
    return [...this.#packages.values()]
      .filter((installed) => isOn(installed, project) && this.#damage(installed) === null)
      .map(({ name, current }) => ({ name, kind: current.kind, version: current.version, hash: current.hash, folder: this.#store.files(current.hash) }));
  }

  /** Stops a fetch that is running, so the service's own stop never waits for the network. */
  close(): Promise<void> {
    this.#stop.abort();
    return this.#turn.then(() => {
      this.#dropOffer();
    });
  }

  #change<T>(work: () => T | Promise<T>): Promise<T> {
    const done = this.#turn.then(() => {
      if (this.#stop.signal.aborted) throw new PackageRefusal("JUNO is stopping; try again when it runs");
      return work();
    });
    this.#turn = done.catch(() => undefined);
    return done;
  }

  #installed(name: string): Installed {
    const installed = this.#packages.get(name);
    if (installed === undefined) throw new PackageRefusal(`no package named ${name} is installed`);
    return installed;
  }

  /** Journals one change and takes up what the record then says; content it no longer names is deleted. */
  #record(note: ServiceNote): void {
    this.#options.journal.record(EXTENSIONS_RECORD, note);
    this.#packages = installedPackages(this.#options.journal.read(EXTENSIONS_RECORD));
    this.#store.sweep(namedHashes(this.#packages), false);
  }

  /** Why a package is not loaded: its stored content is not what was installed. Journalled once each start. */
  #damage({ name, current }: Installed): string | null {
    const checked = this.#store.check(current.hash);
    if (checked.ok) return null;
    const reason = `its stored content is not what you installed: ${checked.reason}. JUNO does not use it; install it again, or remove it`;
    if (!this.#told.has(current.hash)) {
      this.#told.add(current.hash);
      this.#options.journal.record(EXTENSIONS_RECORD, { type: "service_package_damaged", package: name, hash: current.hash, reason: checked.reason });
    }
    return reason;
  }

  #dropOffer(): void {
    this.#offer?.opened.done();
    this.#offer = null;
  }

  async #download(address: string): Promise<Opened> {
    const { tree, commit, url, folder } = await fetchPackage(address, this.#store.inbox, this.#options.limits(), this.#options.git, this.#stop.signal);
    return { tree, source: { kind: "git", place: folder === "" ? url : `${url} (${folder})`, commit }, within: folder, fallback: url.split("/").at(-1)?.replace(/\.git$/, "") ?? "", done: () => tree.close() };
  }

  #opened(upload: string): Opened {
    const { file, kind, place } = readUpload(this.#store.inbox, upload);
    const drop = (): void => dropUpload(this.#store.inbox, upload);
    try {
      const tree = openZip(file, this.#options.limits().sourceBytes);
      const fallback = place.split(/[\\/]/).filter((part) => part !== "").at(-1)?.replace(/\.zip$/i, "") ?? "";
      const done = (): void => {
        tree.close();
        drop();
      };
      return { tree, source: { kind, place, commit: null }, within: "", fallback, done };
    } catch (error: unknown) {
      drop();
      throw error;
    }
  }

  /** Judges one package of an opened place, stores it, and journals it: installed, upgraded, or waiting for the operator. */
  async #take(opened: Opened, folder: string): Promise<InstallResult> {
    const judged = await judgePackage(opened.tree, folder, { limits: this.#options.limits(), secret: this.#options.secret, fallback: opened.fallback });
    const { name, kind, version } = judged.manifest;
    const had = this.#packages.get(name);
    if (had !== undefined && had.current.kind !== kind) throw new PackageRefusal(`${name} is installed as a ${had.current.kind}, and this one is a ${kind}; remove the installed one first`);
    const wasDamaged = had !== undefined && !this.#store.check(had.current.hash).ok;
    const hash = this.#store.put(judged);
    const made: InstalledVersion = { hash, kind, version, source: opened.source, asks: asksOf(judged.manifest) };
    if (had?.current.hash === hash && !wasDamaged) throw new PackageRefusal(`${name} ${version} is installed already, with this very content`);
    const same = had?.current.hash === hash;
    const waits = had !== undefined && !same && isOnAnywhere(had) && asksBeyond(had, made).length > 0;
    const changes = had === undefined || same ? null : this.#changes(had.current, made);
    try {
      this.#record({ type: "service_package_installed", package: name, ...made, asks: [...made.asks], waits });
    } catch (error: unknown) {
      this.#store.sweep(namedHashes(this.#packages), false);
      throw error;
    }
    this.#told.delete(hash);
    return { outcome: had === undefined ? "installed" : same ? "repaired" : waits ? "waiting" : "upgraded", package: this.show(name), changes };
  }

  /** What going from one version to another changes; files by their content hashes. */
  #changes(from: InstalledVersion, to: InstalledVersion): PackageChanges {
    const files = (hash: string): Map<string, string> => {
      const checked = this.#store.check(hash);
      return new Map(checked.ok ? checked.index.files.map((file) => [file.path, `${file.sha256} ${String(file.executable)}`]) : []);
    };
    const [old, now] = [files(from.hash), files(to.hash)];
    return {
      from: from.version,
      to: to.version,
      added: [...now.keys()].filter((path) => !old.has(path)),
      removed: [...old.keys()].filter((path) => !now.has(path)),
      changed: [...now].filter(([path, content]) => old.has(path) && old.get(path) !== content).map(([path]) => path),
      asks_more: to.asks.filter((ask) => !from.asks.includes(ask)),
      asks_less: from.asks.filter((ask) => !to.asks.includes(ask)),
      moved_from: from.source.kind === to.source.kind && from.source.place === to.source.place ? null : from.source.place,
    };
  }

  #view(installed: Installed, project: string | null): PackageView {
    const { name, current, waiting, before } = installed;
    const damaged = this.#damage(installed);
    const checked = this.#store.check(current.hash);
    const named = (on: boolean): string[] => [...installed.projects].filter(([, set]) => set === on).map(([project]) => project).sort();
    return {
      name,
      title: checked.ok ? (checked.index.manifest.title ?? name) : name,
      description: checked.ok ? checked.index.manifest.description : "",
      kind: current.kind,
      version: current.version,
      hash: current.hash,
      source: current.source,
      asks: current.asks,
      on: { here: project === null ? null : isOn(installed, project), anywhere: isOnAnywhere(installed), everywhere: installed.everywhere, projects: named(true), except: installed.everywhere ? named(false) : [] },
      damaged,
      not_yet: notYet(current.kind),
      waiting: waiting === null ? null : { version: waiting.version, hash: waiting.hash, source: waiting.source, changes: this.#changes(current, waiting) },
      before: before?.version ?? null,
      files: checked.ok ? checked.index.files.map(({ path }) => path) : [],
    };
  }
}
