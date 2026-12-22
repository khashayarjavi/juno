/**
 * Extensions as the Service API offers them (architecture §5.4, §7; Phase 2 Increment 2.1; Service API 1.6). The
 * service knows no package format and no store: the optional package `packages/extensions` brings an `ExtensionControl`
 * when the service hosts it, and the service passes each request to it. Installing runs nothing of a package
 * (P2-R4, D-603), and what a package says it wants is shown, never granted (P2-R2, D-601).
 */

import type { LoadedAgent, LoadedProfile } from "./agents.js";
import type { LoadedPlugin, PluginConnection } from "./plugins.js";
import type { LoadedServer, ToolConnection } from "./tools.js";

/** The kinds of package this phase knows (architecture §7). */
export const PACKAGE_KINDS = ["skill", "agent", "profile", "mcp-server", "plugin", "system"] as const;
export type PackageKind = (typeof PACKAGE_KINDS)[number];

/** Where a package can come from: the operator's folder or zip file, a git address, or a project's own folder. */
export const PACKAGE_SOURCES = ["folder", "zip", "git", "project"] as const;

/** Where a package came from; `commit` for a git address only. */
export type PackageSource = { readonly kind: (typeof PACKAGE_SOURCES)[number]; readonly place: string; readonly commit: string | null };

/** What an upgrade changes, file by file and ask by ask. */
export type PackageChanges = {
  readonly from: string;
  readonly to: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  /** What it asks for now and did not before, in plain words. */
  readonly asks_more: readonly string[];
  readonly asks_less: readonly string[];
  /** Set when the new version came from another place than the one before. */
  readonly moved_from: string | null;
};

/** One installed package, as every surface shows it. */
export type PackageView = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly kind: PackageKind;
  readonly version: string;
  /** The content hash of the version in use: what `extensions.enable` must name, so he turns on what he saw. */
  readonly hash: string;
  readonly source: PackageSource;
  /** What it asks for, in plain words. Shown, never granted. */
  readonly asks: readonly string[];
  /**
   * Where it is on: in every project, and the projects set otherwise; `here`, in the project asked about (null with
   * none); `anywhere`, in at least one place.
   */
  readonly on: { readonly here: boolean | null; readonly anywhere: boolean; readonly everywhere: boolean; readonly projects: readonly string[]; readonly except: readonly string[] };
  /** Why it is not loaded although it may be on (its stored content is not what was installed), or null. */
  readonly damaged: string | null;
  /** What JUNO does not do with this kind yet, or null once it does. */
  readonly not_yet: string | null;
  /** A plugin's place among the plugins on where it is (Phase 2 Increment 2.5 item 5), or null when it is off or no plugin. */
  readonly order: { readonly at: number; readonly of: number } | null;
  /** An upgrade that asks for more than he turned on; the version in use keeps working until he decides. */
  readonly waiting: { readonly version: string; readonly hash: string; readonly source: PackageSource; readonly changes: PackageChanges } | null;
  /** The version before, which `extensions.back` returns to, or null. */
  readonly before: string | null;
  /** Its files, by path. */
  readonly files: readonly string[];
};

/** What an install did, or the choice it needs first because the source holds several packages. */
export type InstallResult =
  | { readonly outcome: "installed" | "upgraded" | "waiting" | "repaired"; readonly package: PackageView; readonly changes: PackageChanges | null }
  | { readonly outcome: "choose"; readonly offer: string; readonly packages: readonly { readonly path: string; readonly name: string; readonly kind: PackageKind; readonly description: string }[]; readonly refused: readonly { readonly path: string; readonly reason: string }[] };

/** One folder of a project as it is now, read where the agent cannot interfere: its files, and what could not be read. */
export type FolderReading =
  | { readonly ok: true; readonly files: readonly { readonly path: string; readonly bytes: Buffer }[]; readonly unread: readonly { readonly path: string; readonly why: string }[] }
  | { readonly ok: false; readonly reason: string };

/** A project, and the reading of a folder in it (relative to its own); null when it has no such folder. */
export type ProjectFolder = { readonly id: string; readonly read: (folder: string) => Promise<FolderReading | null> };

/** A skill in a project's own folder that is not the one installed: a new one, or one that changed since. */
export type FoundSkill = { readonly package: string; readonly title: string; readonly description: string; readonly path: string; readonly hash: string; readonly changed: boolean };

/** What a project's own folder offers, and what is there that JUNO cannot take, with why. */
export type Found = { readonly skills: readonly FoundSkill[]; readonly refused: readonly { readonly path: string; readonly reason: string }[] };

/**
 * Where an install takes its package from: an address, files the operator's own machine sent, a choice from an offer, or
 * a skill found in a project, at the content he was shown.
 */
export type InstallFrom = { readonly address: string } | { readonly upload: string } | { readonly offer: string; readonly path: string } | { readonly project: ProjectFolder; readonly path: string; readonly hash: string };

/** A package an engine may be given in a project: on there, and its content just checked against its hash. */
export type LoadedPackage = { readonly name: string; readonly title: string; readonly description: string; readonly kind: PackageKind; readonly version: string; readonly hash: string; readonly folder: string };

/** Every refusal is thrown as an error whose message is the reason, in plain words. */
export interface ExtensionControl {
  /** `project`: the one `on.here` is about, or null. */
  list(project: string | null): readonly PackageView[];
  show(name: string, project: string | null): PackageView;
  install(from: InstallFrom): Promise<InstallResult>;
  /** Turns the version `hash` on, in one project or (null) in every project. */
  enable(name: string, hash: string, project: string | null): Promise<PackageView>;
  /** `why`: set when JUNO turned it off itself. */
  disable(name: string, project: string | null): Promise<PackageView>;
  /** Turns off, in a project, the version that keeps failing (Phase 2 Increment 2.5 item 4); false when another version is on by now. */
  disableFailing(name: string, hash: string, project: string, why: string): Promise<boolean>;
  /** Decides the waiting upgrade `hash`. */
  decide(name: string, hash: string, accept: boolean): Promise<PackageView>;
  back(name: string): Promise<PackageView>;
  remove(name: string): Promise<void>;
  /** THE packages on in a project (D-413), each checked now; a damaged one is left out. */
  loaded(project: string): readonly LoadedPackage[];
  /** THE agents, and the profiles, of the packages on in a project, each read from its checked content. */
  agents(project: string): readonly LoadedAgent[];
  profiles(project: string): readonly LoadedProfile[];
  /** THE tool servers of the packages on in a project (Phase 2 Increment 2.4), read as `agents` are. */
  servers(project: string): readonly LoadedServer[];
  /** A connection to the server of `loaded`, which starts it on its first use. Throws when its program cannot be started here. */
  connect(loaded: LoadedServer): ToolConnection;
  /** THE plugins on in a project now, in their order (Phase 2 Increment 2.5), the ones that cannot run included, with why. */
  plugins(project: string): readonly LoadedPlugin[];
  /** A connection to a plugin, which starts it on its first question. `broke`: told once when it breaks the contract unasked. */
  connectPlugin(loaded: LoadedPlugin, to: { readonly project: string; readonly broke: (why: string) => void }): PluginConnection;
  /** The keys a server asks for, each with whether he gave it; never a key itself. */
  keys(name: string): readonly { readonly name: string; readonly says: string; readonly set: boolean }[];
  /** Keeps a server's key, or (null) deletes it. */
  setKey(name: string, key: string, value: string | null): void;
  /** What a path is to the skills on in a project now; null for one outside the store. */
  skillAt(project: string, path: string): { readonly ok: true; readonly skill: string; readonly version: string; readonly hash: string; readonly file: string } | { readonly ok: false; readonly reason: string } | null;
  /** The skills in a project's own folder that he has not turned on as they are now. Finding one loads nothing. */
  found(project: ProjectFolder): Promise<Found>;
  close(): Promise<void>;
}
