import type { NoteEntry, PackageKind, PackageSource } from "../../service/src/index.js";

/** One version of an installed package, as its journal note holds it. */
export type InstalledVersion = { readonly hash: string; readonly kind: PackageKind; readonly version: string; readonly source: PackageSource; readonly asks: readonly string[] };

export type Installed = {
  readonly name: string;
  readonly current: InstalledVersion;
  readonly before: InstalledVersion | null;
  readonly waiting: InstalledVersion | null;
  readonly everywhere: boolean;
  /** The projects set by name; one not here follows `everywhere`. */
  readonly projects: ReadonlyMap<string, boolean>;
  /** Everything he has turned this package on with, in the words he was shown. */
  readonly approved: ReadonlySet<string>;
};

/**
 * THE installed packages (D-413; plan item 5): the replay of the packages' record, which a start of the service and each
 * change use alike. A note that does not fit what came before it changes nothing.
 */
export function installedPackages(entries: readonly NoteEntry[]): ReadonlyMap<string, Installed> {
  const packages = new Map<string, Installed>();
  for (const { note } of entries) {
    if (note.type === "service_package_installed") {
      const { package: name, waits, hash, kind, version, source, asks } = note;
      const made: InstalledVersion = { hash, kind, version, source, asks };
      const had = packages.get(name);
      if (had === undefined) packages.set(name, { name, current: made, before: null, waiting: null, everywhere: false, projects: new Map(), approved: new Set() });
      else if (had.current.hash === hash) packages.set(name, { ...had, current: made });
      else packages.set(name, waits ? { ...had, waiting: made } : { ...had, before: had.current, current: made, waiting: null });
      continue;
    }
    if (!("package" in note)) continue;
    const had = packages.get(note.package);
    if (had === undefined) continue;
    switch (note.type) {
      case "service_package_decided":
        if (had.waiting?.hash !== note.hash) break;
        packages.set(had.name, note.accepted ? { ...had, before: had.current, current: had.waiting, waiting: null, approved: new Set([...had.approved, ...had.waiting.asks]) } : { ...had, waiting: null });
        break;
      case "service_package_back":
        if (had.before?.hash === note.hash) packages.set(had.name, { ...had, current: had.before, before: null, waiting: null });
        break;
      case "service_package_enabled":
        if (had.current.hash !== note.hash) break;
        packages.set(had.name, { ...had, ...(note.project === null ? { everywhere: true, projects: new Map() } : { projects: new Map([...had.projects, [note.project, true]]) }), approved: new Set([...had.approved, ...note.asks]) });
        break;
      case "service_package_disabled":
        packages.set(had.name, { ...had, ...(note.project === null ? { everywhere: false, projects: new Map() } : { projects: new Map([...had.projects, [note.project, false]]) }) });
        break;
      case "service_package_removed":
        packages.delete(had.name);
        break;
      case "service_package_damaged":
        break;
    }
  }
  return packages;
}

/** THE rule whether a package is on in a project (D-413). */
export function isOn(installed: Installed, project: string): boolean {
  return installed.projects.get(project) ?? installed.everywhere;
}

/** Whether it is on anywhere at all. */
export function isOnAnywhere(installed: Installed): boolean {
  return installed.everywhere || [...installed.projects.values()].includes(true);
}

/** What a version asks for beyond what the operator turned the package on with. */
export function asksBeyond(installed: Installed, version: InstalledVersion): string[] {
  return version.asks.filter((ask) => !installed.approved.has(ask));
}

/** The content hashes the installed packages name; nothing else stays in the store. */
export function namedHashes(packages: ReadonlyMap<string, Installed>): Set<string> {
  return new Set([...packages.values()].flatMap(({ current, before, waiting }) => [current, before, waiting]).flatMap((version) => (version === null ? [] : [version.hash])));
}
