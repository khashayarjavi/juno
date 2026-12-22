import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EXTENSIONS_RECORD, type ExtensionControl, type Found, type FoundSkill, type InstallFrom, type InstallResult, type LoadedAgent, type LoadedPackage, type LoadedPlugin, type LoadedProfile, type LoadedServer, type PluginConnection, RESTRICT_POINT, type ToolConnection, type PackageChanges, type PackageSource, type PackageView, type ProjectFolder, type ServiceJournal, type ServiceNote } from "../../service/src/index.js";
import { type Definition, readDefinition } from "./definition.js";
import { type GitPrograms, fetchPackage } from "./git.js";
import { type PluginHost, connectPlugin } from "./plugin.js";
import { type Manifest, asksOf, notYet, pluginPoints } from "./manifest.js";
import { type JudgedPackage, type SecretCheck, describePackage, indexBytes, judgePackage, packageFolders, sha256 } from "./package.js";
import type { PackageLimits } from "./parameters.js";
import { inProject, projectPlace, readingTree } from "./project.js";
import { type ServerHost, connectServer } from "./mcp/servers.js";
import { PackageRefusal } from "./refusal.js";
import { type Installed, type InstalledVersion, asksBeyond, installedPackages, isOn, isOnAnywhere, namedHashes } from "./replay.js";
import { PackageStore } from "./store.js";
import { type PackageTree, judgeEntries, pathRefusal } from "./tree.js";
import { dropUpload, readUpload } from "./upload.js";
import { openZip } from "./zip.js";

/** A place opened to install from: what it lists, where it is, and what to call a skill in it that names itself nothing. */
type Opened = { readonly tree: PackageTree; readonly source: PackageSource; readonly within: string; readonly fallback: string; readonly named?: (manifest: Manifest) => Manifest; readonly done: () => void };

/** A project's skill folder, opened, with what JUNO could not read in it. */
type FoundPlace = { readonly opened: Opened; readonly unread: readonly { readonly path: string; readonly why: string }[] };

export type ExtensionsOptions = {
  readonly root: string;
  readonly journal: ServiceJournal;
  readonly limits: () => PackageLimits;
  /** The folders of a project where its own skills are looked for; none when not given. */
  readonly projectSkills?: () => readonly string[];
  /** Why the values a package brings may not be set at that layer, each in plain words; empty when they may. */
  readonly values: (layer: "agent" | "session", source: string, values: Readonly<Record<string, unknown>>) => readonly string[];
  readonly secret: SecretCheck;
  readonly git: GitPrograms;
  /** What starts and reaches tool servers, and keeps their keys (Phase 2 Increment 2.4). */
  readonly servers: ServerHost;
  /** What starts plugins, their bounds and their order (Phase 2 Increment 2.5). */
  readonly plugins: PluginHost;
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
    options.servers.keys.sweep(new Set(this.#packages.keys()));
  }

  list(project: string | null = null): readonly PackageView[] {
    return this.#sorted().map((installed) => this.#view(installed, project));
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
      if ("project" in from) return this.#takeFound(from);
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

  disableFailing(name: string, hash: string, project: string, why: string): Promise<boolean> {
    return this.#change(() => {
      if (this.#installed(name).current.hash !== hash) return false;
      this.#record({ type: "service_package_disabled", package: name, project, why });
      return true;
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
      this.#options.servers.keys.forget(name);
    });
  }

  loaded(project: string): readonly LoadedPackage[] {
    return this.#sorted()
      .filter((installed) => isOn(installed, project) && this.#damage(installed) === null)
      .map((installed) => {
        const { name, current } = installed;
        const { title, description } = this.#view(installed, project);
        return { name, title, description, kind: current.kind, version: current.version, hash: current.hash, folder: this.#store.files(current.hash) };
      });
  }

  agents(project: string): readonly LoadedAgent[] {
    return this.loaded(project).flatMap((loaded) => {
      const definition = this.#defined(loaded);
      return definition?.kind === "agent" ? [{ ...loaded, agent: definition.agent }] : [];
    });
  }

  profiles(project: string): readonly LoadedProfile[] {
    return this.loaded(project).flatMap((loaded) => {
      const definition = this.#defined(loaded);
      return definition?.kind === "profile" ? [{ ...loaded, values: definition.values }] : [];
    });
  }

  servers(project: string): readonly LoadedServer[] {
    return this.loaded(project).flatMap((loaded) => {
      const definition = this.#defined(loaded);
      return definition?.kind === "mcp-server" ? [{ ...loaded, server: definition.server, source: this.#installed(loaded.name).current.source }] : [];
    });
  }

  connect(loaded: LoadedServer): ToolConnection {
    return connectServer(loaded, this.#options.servers);
  }

  /**
   * THE plugins on in a project, in THE order (item 5): the names the operator put in order, then the others by name. One
   * that cannot run stays, with why; when its own word of where it plugs in is lost, it counts as one that checks calls.
   */
  plugins(project: string): readonly LoadedPlugin[] {
    return this.#pluginsWhere((installed) => isOn(installed, project)).map((installed) => {
      const { name, current } = installed;
      const checked = this.#store.check(current.hash);
      const definition = checked.ok ? this.#defined(current) : null;
      const plugin = definition?.kind === "plugin" ? definition.plugin : null;
      const broken = this.#damage(installed) ?? (plugin === null ? "it holds no program this version of JUNO can run; install it again" : null);
      const { title, description } = checked.ok ? checked.index.manifest : { title: name, description: "" };
      return { name, title: title ?? name, description, kind: current.kind, version: current.version, hash: current.hash, folder: this.#store.files(current.hash), plugin, points: broken === null && checked.ok ? pluginPoints(checked.index.manifest) : [RESTRICT_POINT], broken };
    });
  }

  connectPlugin(loaded: LoadedPlugin, to: { readonly project: string; readonly broke: (why: string) => void }): PluginConnection {
    return connectPlugin(loaded, this.#options.plugins, to);
  }

  /** The plugins of the packages that are `on`, in THE order. */
  #pluginsWhere(on: (installed: Installed) => boolean): Installed[] {
    const named = this.#options.plugins.order();
    const place = ({ name }: Installed): number => (named.includes(name) ? named.indexOf(name) : named.length);
    return this.#sorted().filter((installed) => installed.current.kind === "plugin" && on(installed)).sort((a, b) => place(a) - place(b));
  }

  keys(name: string): ReturnType<ExtensionControl["keys"]> {
    const { current } = this.#installed(name);
    const definition = this.#defined(current);
    return definition?.kind === "mcp-server" ? definition.server.keys.map(({ name: key, says = "" }) => ({ name: key, says, set: this.#options.servers.keys.has({ name, server: definition.server, source: current.source }, key) })) : [];
  }

  setKey(name: string, key: string, value: string | null): void {
    const { current } = this.#installed(name);
    const definition = this.#defined(current);
    if (definition?.kind !== "mcp-server" || !definition.server.keys.some((asked) => asked.name === key)) throw new PackageRefusal(`${name} asks for no key named ${key}`);
    if (value === null) this.#options.servers.keys.drop(name, key);
    else this.#options.servers.keys.keep({ name, server: definition.server, source: current.source }, key, value);
  }

  /** What a stored version defines, or null for a kind that defines nothing and a version from before JUNO read them. */
  #defined({ kind, hash }: Pick<InstalledVersion, "kind" | "hash">): Definition | null {
    const checked = this.#store.check(hash);
    if (!checked.ok) return null;
    try {
      return readDefinition(kind, (path) => (checked.index.files.some((file) => file.path === path) ? readFileSync(join(this.#store.files(hash), path)) : null));
    } catch (error: unknown) {
      if (error instanceof PackageRefusal) return null;
      throw error;
    }
  }

  /** THE judgement whether a path is a skill's file a session of `project` may open now (D-413; Increment 2.2 item 4). */
  skillAt(project: string, path: string): ReturnType<ExtensionControl["skillAt"]> {
    const place = this.#store.locate(path);
    if (place === undefined) return null;
    const installed = [...this.#packages.values()].find(({ current }) => current.kind === "skill" && current.hash === place?.hash);
    if (place === null || installed === undefined || !isOn(installed, project)) return { ok: false, reason: "that is no file of a skill that is on in this project now" };
    const damaged = this.#damage(installed);
    if (damaged !== null) return { ok: false, reason: `the skill ${installed.name} cannot be used: ${damaged}` };
    const checked = this.#store.check(place.hash);
    if (!checked.ok || !checked.index.files.some((file) => file.path === place.file)) return { ok: false, reason: `the skill ${installed.name} has no file ${place.file}` };
    return { ok: true, skill: installed.name, version: installed.current.version, hash: place.hash, file: place.file };
  }

  /** The skills in a project's own folder, judged as an install judges them; none is stored, turned on or loaded here. */
  async found(project: ProjectFolder): Promise<Found> {
    const skills: FoundSkill[] = [];
    const refused: { path: string; reason: string }[] = [];
    const seen = new Map<string, string>();
    for (const folder of this.#options.projectSkills?.() ?? []) {
      const place = await this.#readProject(project, folder);
      if (place === null) continue;
      if ("reason" in place) {
        refused.push({ path: folder, reason: place.reason });
        continue;
      }
      const paths = packageFolders(place.opened.tree, "");
      for (const { path, why } of place.unread) if (!paths.some((skill) => skill === "" || path.startsWith(`${skill}/`))) refused.push({ path: `${folder}/${path}`, reason: why });
      for (const path of paths) {
        const at = path === "" ? folder : `${folder}/${path}`;
        try {
          const judged = await this.#judgeFound(place, path);
          const { name, title, description } = judged.manifest;
          const hash = sha256(indexBytes(judged));
          if (seen.get(name) === hash) continue;
          if (seen.has(name)) throw new PackageRefusal("another skill in this project has the same name");
          seen.set(name, hash);
          const had = this.#packages.get(name);
          if (had?.current.hash === hash || had?.waiting?.hash === hash) continue;
          skills.push({ package: name, title: title ?? name, description, path: at, hash, changed: had !== undefined });
        } catch (error: unknown) {
          if (!(error instanceof PackageRefusal)) throw error;
          refused.push({ path: at, reason: error.message });
        }
      }
    }
    return { skills, refused };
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

  /** The packages in their one order, by name. */
  #sorted(): Installed[] {
    return [...this.#packages.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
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

  /** One of a project's skill folders as it is now; null when the project has none there. */
  async #readProject(project: ProjectFolder, folder: string): Promise<FoundPlace | { readonly reason: string } | null> {
    if (pathRefusal(folder) !== null) return { reason: "it is not a folder inside the project (the parameter extensions.project_skills)" };
    const reading = await project.read(folder);
    if (reading === null) return null;
    if (!reading.ok) return { reason: reading.reason };
    const tree = readingTree(reading.files);
    return { unread: reading.unread, opened: { tree, source: { kind: "project", place: "", commit: null }, within: "", fallback: folder.split("/").at(-1) ?? "", named: (manifest) => inProject(manifest, project.id), done: () => undefined } };
  }

  /** A skill found in a project, judged; a file JUNO could not read refuses it, so nothing of it is left out unsaid. */
  #judgeFound({ opened, unread }: FoundPlace, path: string): Promise<JudgedPackage> {
    const missing = unread.find((file) => path === "" || file.path.startsWith(`${path}/`));
    if (missing !== undefined) throw new PackageRefusal(`JUNO cannot read its ${missing.path}: ${missing.why}`);
    return this.#judge(opened, path);
  }

  /** Installs a skill found in a project, only as he was shown it. */
  async #takeFound(from: Extract<InstallFrom, { readonly project: ProjectFolder }>): Promise<InstallResult> {
    const { project, path, hash } = from;
    const folder = this.#options.projectSkills?.().find((candidate) => path === candidate || path.startsWith(`${candidate}/`));
    const place = folder === undefined ? null : await this.#readProject(project, folder);
    if (folder === undefined || place === null || "reason" in place) throw new PackageRefusal(`the project has no skill at ${path} now`);
    const inside = path === folder ? "" : path.slice(folder.length + 1);
    if (!packageFolders(place.opened.tree, "").includes(inside)) throw new PackageRefusal(`the project has no skill at ${path} now`);
    const judged = await this.#judgeFound(place, inside);
    if (sha256(indexBytes(judged)) !== hash) throw new PackageRefusal(`the skill at ${path} changed since you were shown it; look at it again`);
    const had = this.#packages.get(judged.manifest.name);
    const source = { kind: "project", place: projectPlace(project.id, path), commit: null } as const;
    if (had !== undefined && had.current.source.kind !== "project") throw new PackageRefusal(`a package named ${had.name} from another place is installed; remove it first`);
    return this.#keep(judged, source);
  }

  async #judge(opened: Opened, folder: string): Promise<JudgedPackage> {
    const judged = await judgePackage(opened.tree, folder, { limits: this.#options.limits(), secret: this.#options.secret, fallback: opened.fallback });
    if (opened.source.kind === "project" && judged.manifest.kind !== "skill") throw new PackageRefusal(`it is a ${judged.manifest.kind}, and only skills are taken from a project's own folder`);
    const { definition } = judged;
    if (definition?.kind === "agent" || definition?.kind === "profile") {
      const refusals = definition.kind === "agent" ? this.#options.values("agent", "the agent", definition.agent.parameters) : this.#options.values("session", "the profile", definition.values);
      if (refusals.length > 0) throw new PackageRefusal(`it sets parameters it may not set: ${refusals.join("; ")}`);
    }
    return opened.named === undefined ? judged : { ...judged, manifest: opened.named(judged.manifest) };
  }

  /** Judges one package of an opened place, and keeps it. */
  async #take(opened: Opened, folder: string): Promise<InstallResult> {
    return this.#keep(await this.#judge(opened, folder), opened.source);
  }

  /** Stores a judged package and journals it: installed, upgraded, or waiting for the operator. */
  #keep(judged: JudgedPackage, source: PackageSource): InstallResult {
    const { name, kind, version } = judged.manifest;
    const had = this.#packages.get(name);
    if (had !== undefined && had.current.kind !== kind) throw new PackageRefusal(`${name} is installed as a ${had.current.kind}, and this one is a ${kind}; remove the installed one first`);
    const wasDamaged = had !== undefined && !this.#store.check(had.current.hash).ok;
    const hash = this.#store.put(judged);
    const made: InstalledVersion = { hash, kind, version, source, asks: asksOf(judged.manifest, judged.definition) };
    if (had?.current.hash === hash && !wasDamaged) throw new PackageRefusal(`${name} ${version} is installed already, with this very content`);
    const same = had?.current.hash === hash;
    // A new version of a tool server or a plugin is other code that would run: it waits, whatever it asks for (P2-R3).
    const waits = had !== undefined && !same && isOnAnywhere(had) && (source.kind === "project" || kind === "mcp-server" || kind === "plugin" || asksBeyond(had, made).length > 0);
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

  /** Where a plugin stands among the plugins on in the project asked about, or (with none) among those on anywhere. */
  #place({ name }: Installed, project: string | null): PackageView["order"] {
    const plugins = this.#pluginsWhere((other) => (project === null ? isOnAnywhere(other) : isOn(other, project)));
    const at = plugins.findIndex((other) => other.name === name);
    return at === -1 ? null : { at: at + 1, of: plugins.length };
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
      order: this.#place(installed, project),
      waiting: waiting === null ? null : { version: waiting.version, hash: waiting.hash, source: waiting.source, changes: this.#changes(current, waiting) },
      before: before?.version ?? null,
      files: checked.ok ? checked.index.files.map(({ path }) => path) : [],
    };
  }
}
