import type { NoteEntry, PackageKind, PackageSource } from "../../service/src/index.js";

/** One version of an installed package, as its journal note holds it. */
export type InstalledVersion = { readonly hash: string; readonly kind: PackageKind; readonly version: string; readonly source: PackageSource; readonly asks: readonly string[]; readonly parts: readonly { readonly name: string; readonly kind: PackageKind }[] };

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
  /** Every version, by hash, that was in use while the package was on: the ones he turned on, or accepted while it was. */
  readonly turnedOn: ReadonlySet<string>;
  /** Every part any version of it brought, by name. */
  readonly brought: ReadonlySet<string>;
  /** The parts of the version in use that JUNO turned off alone, each with the projects it did so in. */
  readonly partsOff: ReadonlyMap<string, ReadonlySet<string>>;
};

/** THE change to another version (D-413). What JUNO turned off failed in the old one, so in the new one every part is on again (D-637). */
function moved(had: Installed, current: InstalledVersion, before: InstalledVersion | null): Installed {
  return { ...had, current, before, waiting: null, partsOff: new Map() };
}

/**
 * THE rule for going back (D-413; B-396, D-653): to a version that was on, the package stays on where it is. To one that
 * never was, it goes back off everywhere, a system with all of its parts, until he turns that version on.
 */
function wentBack(had: Installed, before: InstalledVersion): Installed {
  const back = moved(had, before, null);
  return wasOn(had, before) ? back : { ...back, everywhere: false, projects: new Map() };
}

/**
 * THE installed packages (D-413; plan item 5): the replay of the packages' record, which a start of the service and each
 * change use alike. A note that does not fit what came before it changes nothing.
 */
export function installedPackages(entries: readonly NoteEntry[]): ReadonlyMap<string, Installed> {
  const packages = new Map<string, Installed>();
  /** Each change goes through here, so no way of coming to be on is missed in `turnedOn`. */
  const keep = (next: Installed): void => void packages.set(next.name, isOnAnywhere(next) ? { ...next, turnedOn: new Set([...next.turnedOn, next.current.hash]) } : next);
  for (const { note } of entries) {
    if (note.type === "service_package_installed") {
      const { package: name, waits, hash, kind, version, source, asks, parts = [] } = note;
      const made: InstalledVersion = { hash, kind, version, source, asks, parts };
      const had = packages.get(name);
      const brought = new Set([...(had?.brought ?? []), ...parts.map((part) => part.name)]);
      if (had === undefined) keep({ name, current: made, before: null, waiting: null, everywhere: false, projects: new Map(), approved: new Set(), turnedOn: new Set(), brought, partsOff: new Map() });
      else if (had.current.hash === hash) keep({ ...had, current: made, brought });
      else keep(waits ? { ...had, waiting: made, brought } : { ...moved(had, made, had.current), brought });
      continue;
    }
    if (!("package" in note)) continue;
    const had = packages.get(note.package);
    if (had === undefined) continue;
    switch (note.type) {
      case "service_package_decided":
        if (had.waiting?.hash !== note.hash) break;
        keep(note.accepted ? { ...moved(had, had.waiting, had.current), approved: new Set([...had.approved, ...had.waiting.asks]) } : { ...had, waiting: null });
        break;
      case "service_package_back":
        if (had.before?.hash === note.hash) keep(wentBack(had, had.before));
        break;
      case "service_package_enabled":
        if (had.current.hash !== note.hash) break;
        keep({ ...had, ...(note.project === null ? { everywhere: true, projects: new Map() } : { projects: new Map([...had.projects, [note.project, true]]) }), approved: new Set([...had.approved, ...note.asks]), partsOff: new Map(note.project === null ? [] : [...had.partsOff].map(([part, projects]) => [part, new Set([...projects].filter((project) => project !== note.project))])) });
        break;
      case "service_package_disabled":
        if (note.part !== undefined) {
          if (note.project !== null) keep({ ...had, partsOff: new Map([...had.partsOff, [note.part, new Set([...(had.partsOff.get(note.part) ?? []), note.project])]]) });
          break;
        }
        keep({ ...had, ...(note.project === null ? { everywhere: false, projects: new Map() } : { projects: new Map([...had.projects, [note.project, false]]) }) });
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

/** THE rule whether one part of it is on in a project (D-413): the system is, and JUNO did not turn that part off there. */
export function isPartOn(installed: Installed, part: string, project: string): boolean {
  return isOn(installed, project) && installed.partsOff.get(part)?.has(project) !== true;
}

/** The names a package holds now: its own, and the parts of its versions JUNO keeps. */
export function namesOf({ name, current, before, waiting }: Installed): Set<string> {
  return new Set([name, ...[current, before, waiting].flatMap((version) => (version?.parts ?? []).map((part) => part.name))]);
}

/** Whether it is on anywhere at all. */
export function isOnAnywhere(installed: Installed): boolean {
  return installed.everywhere || [...installed.projects.values()].includes(true);
}

/** THE rule whether a version was ever on (D-413; B-396). */
export function wasOn(installed: Installed, version: InstalledVersion): boolean {
  return installed.turnedOn.has(version.hash);
}

/** What a version asks for beyond what the operator turned the package on with. */
export function asksBeyond(installed: Installed, version: InstalledVersion): string[] {
  return version.asks.filter((ask) => !installed.approved.has(ask));
}

/** The content hashes the installed packages name; nothing else stays in the store. */
export function namedHashes(packages: ReadonlyMap<string, Installed>): Set<string> {
  return new Set([...packages.values()].flatMap(({ current, before, waiting }) => [current, before, waiting]).flatMap((version) => (version === null ? [] : [version.hash])));
}
