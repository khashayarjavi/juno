import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { EXTENSIONS_RECORD, type ExtensionControl, type Found, type FoundSkill, type InstallFrom, type InstallResult, type LoadedAgent, type LoadedDocument, type LoadedPackage, type LoadedPlugin, type LoadedProfile, type LoadedServer, type PluginConnection, RESTRICT_POINT, type ToolConnection, type PackageChanges, type PackageSource, type PackageView, type ProjectFolder, type ServiceJournal, type ServiceNote } from "../../service/src/index.js";
import { type Definition, documentText, readDefinition } from "./definition.js";
import { type GitPrograms, fetchPackage } from "./git.js";
import { type PluginHost, connectPlugin } from "./plugin.js";
import { type Manifest, asksOf, groupedAsks, notYet, pluginPoints } from "./manifest.js";
import { type JudgedPackage, type SecretCheck, describePackage, indexBytes, judgePackage, membersOf, packageFolders, sha256 } from "./package.js";
import type { PackageLimits } from "./parameters.js";
import { inProject, projectPlace, readingTree } from "./project.js";
import { type ServerHost, connectServer } from "./mcp/servers.js";
import { heldWords } from "./programs.js";
import { PackageRefusal } from "./refusal.js";
import { type Installed, type InstalledVersion, asksBeyond, installedPackages, isOn, isOnAnywhere, isPartOn, namedHashes, namesOf, placesBack, wasOn } from "./replay.js";
import { PackageStore } from "./store.js";
import { type SystemDefinition, laterWords, misfit } from "./system.js";
import { type PackageTree, judgeEntries, pathRefusal } from "./tree.js";
import { dropUpload, readUpload } from "./upload.js";
import { openZip } from "./zip.js";

/** A place opened to install from: what it lists, where it is, and what to call a skill in it that names itself nothing. */
type Opened = { readonly tree: PackageTree; readonly source: PackageSource; readonly within: string; readonly fallback: string; readonly named?: (manifest: Manifest) => Manifest; readonly done: () => void };

/** A project's skill folder, opened, with what JUNO could not read in it. */
type FoundPlace = { readonly opened: Opened; readonly unread: readonly { readonly path: string; readonly why: string }[] };

/**
 * One package as JUNO uses it: an installed one, or a part a system brings (Phase 2 Increment 2.6). `within`: its folder in
 * the stored content, "" for the whole; `manifest` and `paths` are null when that content is damaged.
 */
type Used = { readonly installed: Installed; readonly name: string; readonly kind: PackageView["kind"]; readonly within: string; readonly part: boolean; readonly manifest: Manifest | null; readonly paths: ReadonlySet<string> | null };

/** The kinds that run as programs: a new version of one is other code that would run (P2-R3). */
const RUNS: readonly PackageView["kind"][] = ["mcp-server", "plugin"];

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
    options.servers.keys.sweep(new Set([...this.#packages.values()].flatMap((installed) => [...namesOf(installed)])));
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
      const system = this.#packages.has(name) ? undefined : this.#used(name)?.installed.name;
      if (system !== undefined) throw new PackageRefusal(`${name} is a part of ${system}; turn ${system} off`);
      this.#installed(name);
      this.#record({ type: "service_package_disabled", package: name, project });
      return this.show(name);
    });
  }

  disableFailing(name: string, hash: string, project: string, why: string): Promise<boolean> {
    return this.#change(() => {
      const used = this.#used(name);
      if (used?.installed.current.hash !== hash) return false;
      this.#record({ type: "service_package_disabled", package: used.installed.name, project, ...(used.part ? { part: name } : {}), why });
      return true;
    });
  }

  decide(name: string, hash: string, accept: boolean): Promise<PackageView> {
    return this.#change(() => {
      const installed = this.#installed(name);
      const { waiting } = installed;
      if (waiting?.hash !== hash) throw new PackageRefusal(`${name} has no such version waiting for you`);
      const checked = this.#store.check(hash);
      if (accept && !checked.ok) throw new PackageRefusal(`the new version's stored content is not what was installed (${checked.reason}); install it again`);
      if (accept) this.#fits(installed.name, waiting);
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
      this.#fits(name, before);
      this.#record({ type: "service_package_back", package: name, hash: before.hash });
      return this.show(name);
    });
  }

  remove(name: string): Promise<void> {
    return this.#change(() => {
      const names = this.names(name);
      this.#record({ type: "service_package_removed", package: name });
      for (const gone of names) this.#options.servers.keys.forget(gone);
    });
  }

  /** A name another package holds now stays that one's. */
  names(name: string): readonly string[] {
    const installed = this.#installed(name);
    const others = new Set([...this.#packages.values()].filter((other) => other.name !== name).flatMap((other) => [...namesOf(other)]));
    return [name, ...[...installed.brought].filter((part) => part !== name && !others.has(part))];
  }

  loaded(project: string): readonly LoadedPackage[] {
    return this.#inUse(project).map((used) => this.#asLoaded(used));
  }

  agents(project: string): readonly LoadedAgent[] {
    return this.#inUse(project).flatMap((used) => {
      const definition = this.#defined(used);
      return definition?.kind === "agent" ? [{ ...this.#asLoaded(used), agent: definition.agent }] : [];
    });
  }

  profiles(project: string): readonly LoadedProfile[] {
    return this.#inUse(project).flatMap((used) => {
      const definition = this.#defined(used);
      return definition?.kind === "profile" ? [{ ...this.#asLoaded(used), values: definition.values }] : [];
    });
  }

  servers(project: string): readonly LoadedServer[] {
    return this.#inUse(project).flatMap((used) => {
      const definition = this.#defined(used);
      return definition?.kind === "mcp-server" ? [{ ...this.#asLoaded(used), server: definition.server, holds: "url" in definition.server ? [] : heldWords(this.#options.servers.local, definition.server.network ?? []), source: used.installed.current.source }] : [];
    });
  }

  documents(project: string): readonly LoadedDocument[] {
    return this.#inUse(project).flatMap((used) => (used.kind === "system" && !used.part ? this.#documents(used) : []));
  }

  documentText(project: string, { system, name, hash }: Pick<LoadedDocument, "system" | "name" | "hash">): string | null {
    const document = this.documents(project).find((loaded) => loaded.system === system && loaded.name === name && loaded.hash === hash);
    return document === undefined ? null : documentText(readFileSync(document.file));
  }

  connect(loaded: LoadedServer): ToolConnection {
    return connectServer(loaded, this.#options.servers);
  }

  /**
   * THE plugins on in a project, in THE order (item 5): the names the operator put in order, then the others by name. One
   * that cannot run stays, with why; when its own word of where it plugs in is lost, it counts as one that checks calls.
   */
  plugins(project: string): readonly LoadedPlugin[] {
    return this.#pluginsWhere(({ installed, name, part }) => (part ? isPartOn(installed, name, project) : isOn(installed, project))).map((used) => {
      const definition = this.#defined(used);
      const plugin = definition?.kind === "plugin" ? definition.plugin : null;
      const broken = this.#damage(used.installed) ?? (plugin === null ? "it holds no program this version of JUNO can run; install it again" : null);
      return { ...this.#asLoaded(used), plugin, points: broken === null && used.manifest !== null ? pluginPoints(used.manifest) : [RESTRICT_POINT], broken };
    });
  }

  connectPlugin(loaded: LoadedPlugin, to: { readonly project: string; readonly broke: (why: string) => void }): PluginConnection {
    return connectPlugin(loaded, this.#options.plugins, to);
  }

  /** The plugins that are `on`, in THE order. */
  #pluginsWhere(on: (used: Used) => boolean): Used[] {
    const named = this.#options.plugins.order();
    const place = ({ name }: Used): number => (named.includes(name) ? named.indexOf(name) : named.length);
    return this.#sorted().flatMap((installed) => this.#uses(installed)).filter((used) => used.kind === "plugin" && on(used)).sort((a, b) => place(a) - place(b) || (a.name < b.name ? -1 : 1));
  }

  keys(name: string): ReturnType<ExtensionControl["keys"]> {
    const asked = this.#keyed(name);
    return asked === null ? [] : asked.server.keys.map(({ name: key, says = "" }) => ({ name: key, says, set: this.#options.servers.keys.has(asked, key) }));
  }

  setKey(name: string, key: string, value: string | null): void {
    const asked = this.#keyed(name);
    if (asked?.server.keys.some((wanted) => wanted.name === key) !== true) throw new PackageRefusal(`${name} asks for no key named ${key}`);
    if (value === null) this.#options.servers.keys.drop(name, key);
    else this.#options.servers.keys.keep(asked, key, value);
  }

  /** The tool server of that name, as its keys are kept; null when it is none. */
  #keyed(name: string): Pick<LoadedServer, "name" | "server" | "source"> | null {
    const used = this.#used(name);
    if (used === undefined) throw new PackageRefusal(`no package named ${name} is installed`);
    const definition = this.#defined(used);
    return definition?.kind === "mcp-server" ? { name, server: definition.server, source: used.installed.current.source } : null;
  }

  /** An installed package and, for a system, its parts. Of a damaged one only what its journal note names. */
  #uses(installed: Installed): Used[] {
    const { name, current } = installed;
    const checked = this.#store.check(current.hash);
    if (!checked.ok) return [{ name, kind: current.kind, part: false }, ...current.parts.map((part) => ({ ...part, part: true }))].map((used) => ({ ...used, installed, within: "", manifest: null, paths: null }));
    const paths = new Set(checked.index.files.map(({ path }) => path));
    return [
      { installed, name, kind: current.kind, within: "", part: false, manifest: checked.index.manifest, paths },
      ...(checked.index.parts ?? []).map(({ folder, manifest }): Used => ({ installed, name: manifest.name, kind: manifest.kind, within: `${folder}/`, part: true, manifest, paths })),
    ];
  }

  /** The package or part of that name; no two have one (`#keep`). */
  #used(name: string): Used | undefined {
    return this.#sorted().flatMap((installed) => this.#uses(installed)).find((used) => used.name === name);
  }

  /** THE packages and parts in use in a project, each system before its parts; a damaged package's are left out. */
  #inUse(project: string): Used[] {
    return this.#sorted()
      .filter((installed) => isOn(installed, project) && this.#damage(installed) === null)
      .flatMap((installed) => this.#uses(installed))
      .filter(({ installed, name, part }) => !part || isPartOn(installed, name, project));
  }

  #asLoaded({ installed, name, kind, within, part, manifest }: Used): LoadedPackage {
    const { hash, version } = installed.current;
    return { name, title: manifest?.title ?? name, description: manifest?.description ?? "", kind, version: manifest?.version ?? version, hash, folder: join(this.#store.files(hash), within).replace(/[\\/]$/, ""), ...(part ? { system: installed.name } : {}) };
  }

  #documents(used: Used): LoadedDocument[] {
    const definition = this.#defined(used);
    const { name: system, current: { hash } } = used.installed;
    return definition?.kind !== "system" ? [] : definition.system.documents.map(({ name, title, description, version, file }) => {
      const at = join(this.#store.files(hash), file);
      return { system, name, title, description, version, hash, file: at, bytes: statSync(at).size };
    });
  }

  /** What a stored package or part defines, or null for a kind that defines nothing and a version from before JUNO read them. */
  #defined({ installed, kind, within, paths }: Pick<Used, "installed" | "kind" | "within" | "paths">): Definition | null {
    if (paths === null) return null;
    return this.#definition(kind, installed.current.hash, within, paths);
  }

  #definition(kind: PackageView["kind"], hash: string, within: string, paths: ReadonlySet<string>): Definition | null {
    try {
      return readDefinition(kind, (path) => (paths.has(`${within}${path}`) ? readFileSync(join(this.#store.files(hash), `${within}${path}`)) : null));
    } catch (error: unknown) {
      if (error instanceof PackageRefusal) return null;
      throw error;
    }
  }

  /** The members of a stored version, as another package may name them; none when it is damaged. */
  #members(hash: string): ReturnType<typeof membersOf> & { readonly parts: readonly Manifest[]; readonly system: SystemDefinition | null } {
    const checked = this.#store.check(hash);
    if (!checked.ok) return { packages: [], documents: [], parts: [], system: null };
    const { manifest, parts, files } = checked.index;
    const definition = manifest.kind === "system" ? this.#definition("system", hash, "", new Set(files.map(({ path }) => path))) : null;
    const system = definition?.kind === "system" ? definition.system : null;
    return { ...membersOf(manifest, parts, system), parts: (parts ?? []).map((part) => part.manifest), system };
  }

  /** Refuses a version that cannot be used beside the other packages: a name one of them holds, or a version outside a declared range. */
  #fits(name: string, version: InstalledVersion): void {
    const mine = this.#members(version.hash);
    for (const other of this.#sorted().filter((installed) => installed.name !== name)) {
      const theirs = this.#members(other.current.hash);
      const outside = misfit([...mine.packages, ...mine.documents], theirs.packages) ?? misfit([...theirs.packages, ...theirs.documents], mine.packages);
      if (outside !== null) throw new PackageRefusal(`it cannot be used beside ${other.name}: ${outside}`);
    }
  }

  /** THE judgement whether a path is a skill's file a session of `project` may open now (D-413; Increment 2.2 item 4). */
  skillAt(project: string, path: string): ReturnType<ExtensionControl["skillAt"]> {
    const place = this.#store.locate(path);
    if (place === undefined) return null;
    const installed = [...this.#packages.values()].find(({ current }) => current.hash === place?.hash);
    if (place === null || installed === undefined || !isOn(installed, project)) return { ok: false, reason: "that is no file of a skill that is on in this project now" };
    const { hash, file } = place;
    const damaged = this.#damage(installed);
    if (damaged !== null) return { ok: false, reason: `the ${installed.current.kind} ${installed.name} cannot be used: ${damaged}` };
    const uses = this.#uses(installed);
    const document = uses.flatMap((used) => (used.kind === "system" ? this.#documents(used) : [])).find((loaded) => loaded.file === path);
    if (document !== undefined) return { ok: true, skill: installed.name, version: document.version, hash, file, document: document.name };
    const skill = uses.find(({ kind, within }) => kind === "skill" && file.startsWith(within));
    if (skill === undefined) return { ok: false, reason: "that is no file of a skill that is on in this project now" };
    if (skill.paths?.has(file) !== true) return { ok: false, reason: `the skill ${skill.name} has no file ${file.slice(skill.within.length)}` };
    return { ok: true, skill: skill.name, version: skill.manifest?.version ?? installed.current.version, hash, file };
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
    for (const definition of [judged.definition, ...judged.parts.map((part) => part.definition)]) {
      if (definition?.kind !== "agent" && definition?.kind !== "profile") continue;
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
    const taken = this.#sorted().filter((other) => other.name !== name).flatMap((other) => [name, ...judged.parts.map((part) => part.manifest.name)].filter((mine) => namesOf(other).has(mine)).map((mine) => ({ mine, other: other.name })))[0];
    if (taken !== undefined) throw new PackageRefusal(`${taken.mine === name ? "it is" : "it brings a part"} named ${taken.mine}, and ${taken.mine === taken.other ? "a package of that name is installed" : `the installed ${taken.other} brings one of that name`}; remove ${taken.other} first`);
    const wasDamaged = had !== undefined && !this.#store.check(had.current.hash).ok;
    const hash = this.#store.put(judged);
    const made: InstalledVersion = { hash, kind, version, source, asks: asksOf(judged.manifest, judged.definition, judged.parts), parts: judged.parts.map((part) => ({ name: part.manifest.name, kind: part.manifest.kind })) };
    if (had?.current.hash === hash && !wasDamaged) throw new PackageRefusal(`${name} ${version} is installed already, with this very content`);
    const same = had?.current.hash === hash;
    // A new version of a tool server or a plugin is other code that would run: it waits, whatever it asks for (P2-R3). So
    // does one that no longer brings one: what a plugin denied or held would be allowed without his word (§5.4).
    const waits = had !== undefined && !same && isOnAnywhere(had) && (source.kind === "project" || [kind, ...[...had.current.parts, ...made.parts].map((part) => part.kind)].some((one) => RUNS.includes(one)) || asksBeyond(had, made).length > 0);
    const changes = had === undefined || same ? null : this.#changes(had.current, made);
    const { parts, ...facts } = made;
    try {
      this.#fits(name, made);
      this.#record({ type: "service_package_installed", package: name, ...facts, asks: [...made.asks], waits, ...(parts.length === 0 ? {} : { parts: [...parts] }) });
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
      parts: this.#partChanges(from.hash, to.hash),
      moved_from: from.source.kind === to.source.kind && from.source.place === to.source.place ? null : from.source.place,
    };
  }

  /** What of a system is another version, new or gone (plan item 4). */
  #partChanges(from: string, to: string): PackageChanges["parts"] {
    const brought = (hash: string): Map<string, { readonly name: string; readonly title: string; readonly kind: PackageChanges["parts"][number]["kind"]; readonly version: string }> => {
      const { parts, system } = this.#members(hash);
      return new Map([...parts.map(({ name, title = name, kind, version }) => ({ name, title, kind, version })), ...(system?.documents ?? []).map(({ name, title, version }) => ({ name, title, kind: "document" as const, version }))].map((one) => [one.name, one]));
    };
    const [old, now] = [brought(from), brought(to)];
    return [...new Map([...old, ...now]).values()].map(({ name, title, kind }) => ({ name, title, kind, from: old.get(name)?.version ?? null, to: now.get(name)?.version ?? null })).filter((change) => change.from !== change.to);
  }

  /** Where a plugin stands among the plugins on in the project asked about, or (with none) among those on anywhere. */
  #place(name: string, project: string | null): PackageView["order"] {
    const plugins = this.#pluginsWhere(({ installed, name: other, part }) => (project === null ? isOnAnywhere(installed) : part ? isPartOn(installed, other, project) : isOn(installed, project)));
    const at = plugins.findIndex((other) => other.name === name);
    return at === -1 ? null : { at: at + 1, of: plugins.length };
  }

  /** What holds the programs a package brings here; the hosts of all of its own together. */
  #holds(installed: Installed): string[] {
    const programs = this.#uses(installed).flatMap((used) => {
      const definition = this.#defined(used);
      return definition?.kind === "plugin" ? [definition.plugin] : definition?.kind === "mcp-server" && !("url" in definition.server) ? [definition.server] : [];
    });
    return programs.length === 0 ? [] : heldWords(this.#options.servers.local, [...new Set(programs.flatMap(({ network = [] }) => network))]);
  }

  /** What a system brings, for a surface; nothing for any other package. */
  #brings(installed: Installed, project: string | null): Pick<PackageView, "parts" | "documents" | "later"> {
    const uses = this.#uses(installed);
    const { system } = this.#members(installed.current.hash);
    return {
      parts: uses.filter(({ part }) => part).map((used) => {
        const { name, title, description, kind, version } = this.#asLoaded(used);
        return { name, title, description, kind, version, order: this.#place(name, project), off_in: [...(installed.partsOff.get(name) ?? [])].sort() };
      }),
      documents: uses.flatMap((used) => (used.kind === "system" ? this.#documents(used) : [])).map(({ name, title, description, version, bytes }) => ({ name, title, description, version, bytes })),
      later: (system?.later ?? []).map((one) => ({ title: one.title, description: one.description ?? "", why: laterWords(one) })),
    };
  }

  #view(installed: Installed, project: string | null): PackageView {
    const { name, current, waiting, before } = installed;
    const damaged = this.#damage(installed);
    const checked = this.#store.check(current.hash);
    const brings = this.#brings(installed, project);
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
      asks_grouped: groupedAsks(current.asks, brings.parts),
      on: { here: project === null ? null : isOn(installed, project), anywhere: isOnAnywhere(installed), everywhere: installed.everywhere, projects: named(true), except: installed.everywhere ? named(false) : [] },
      damaged,
      not_yet: notYet(current.kind),
      order: this.#place(name, project),
      ...brings,
      waiting: waiting === null ? null : { version: waiting.version, hash: waiting.hash, source: waiting.source, changes: this.#changes(current, waiting), holds: this.#holds({ ...installed, current: waiting }) },
      before: before?.version ?? null,
      before_was_on: before === null ? null : wasOn(installed, before),
      before_stays: before !== null && isOnAnywhere(placesBack(installed, before)),
      holds: this.#holds(installed),
      files: checked.ok ? checked.index.files.map(({ path }) => path) : [],
    };
  }
}
