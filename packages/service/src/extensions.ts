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
  /** What changed of what a system brings (Phase 2 Increment 2.6): `from` null for a new one, `to` null for one that is gone. */
  readonly parts: readonly { readonly name: string; readonly title: string; readonly kind: PackageKind | "document"; readonly from: string | null; readonly to: string | null }[];
  /** Set when the new version came from another place than the one before. */
  readonly moved_from: string | null;
};

/** One part of a system, as a surface shows it. `off_in`: the projects JUNO turned this one part off in, after repeated failures. */
export type PartView = { readonly name: string; readonly title: string; readonly description: string; readonly kind: PackageKind; readonly version: string; readonly order: PackageView["order"]; readonly off_in: readonly string[] };
/** A reference document of a system; `bytes`: its size. */
export type DocumentView = { readonly name: string; readonly title: string; readonly description: string; readonly version: string; readonly bytes: number };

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
  /** The same in few lines: what several parts ask for is one line, and what reaches furthest comes first. */
  readonly asks_grouped: readonly string[];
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
  /** What a system brings (Phase 2 Increment 2.6), and what of it waits for something JUNO does not have yet, with why. */
  readonly parts: readonly PartView[];
  readonly documents: readonly DocumentView[];
  readonly later: readonly { readonly title: string; readonly description: string; readonly why: string }[];
  /**
   * An upgrade that asks for more than he turned on; the version in use keeps working until he decides. It has its own
   * `holds`: he accepts a program it adds without another switch.
   */
  readonly waiting: { readonly version: string; readonly hash: string; readonly source: PackageSource; readonly changes: PackageChanges; readonly holds: readonly string[] } | null;
  /** The version before, which `extensions.back` returns to, or null. */
  readonly before: string | null;
  /**
   * Whether that version was on (null with none): in every place the package is on now, or, where it is off, in any. When
   * not, going back leaves the package off, wherever that version was not, until he turns it on (B-396, P3A-R6).
   */
  readonly before_was_on: boolean | null;
  /** Whether the package stays on somewhere when he goes back. */
  readonly before_stays: boolean;
  /** What holds the programs it brings on this machine now, in plain words; none when it brings none. */
  readonly holds: readonly string[];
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

/** A package an engine may be given in a project: on there, and its content just checked against its hash. A part of a system has the system's hash, and `system` names it. */
export type LoadedPackage = { readonly name: string; readonly title: string; readonly description: string; readonly kind: PackageKind; readonly version: string; readonly hash: string; readonly folder: string; readonly system?: string };

/** A reference document a session may be given whole (Phase 2 Increment 2.6): `file` is its absolute path, `system` the package that brings it. */
export type LoadedDocument = { readonly system: string; readonly name: string; readonly title: string; readonly description: string; readonly version: string; readonly hash: string; readonly file: string; readonly bytes: number };

/** Every refusal is thrown as an error whose message is the reason, in plain words. */
export interface ExtensionControl {
  /** `project`: the one `on.here` is about, or null. */
  list(project: string | null): readonly PackageView[];
  show(name: string, project: string | null): PackageView;
  install(from: InstallFrom): Promise<InstallResult>;
  /** Turns the version `hash` on, in one project or (null) in every project. */
  enable(name: string, hash: string, project: string | null): Promise<PackageView>;
  /** A part of a system is not turned off alone. */
  disable(name: string, project: string | null): Promise<PackageView>;
  /**
   * Turns off, in a project, the version that keeps failing (Phase 2 Increment 2.5 item 4); false when another version is
   * on by now. `name` may be one part of a system: only that part is turned off, and `hash` is the system's.
   */
  disableFailing(name: string, hash: string, project: string, why: string): Promise<boolean>;
  /** Decides the waiting upgrade `hash`. */
  decide(name: string, hash: string, accept: boolean): Promise<PackageView>;
  /** Goes back to the version before. One that was never on is left off everywhere (B-396). */
  back(name: string): Promise<PackageView>;
  remove(name: string): Promise<void>;
  /** THE names whose approvals and keys end with a package: its own, and every part it ever brought that no other package is now. */
  names(name: string): readonly string[];
  /** THE packages on in a project (D-413), each checked now; a damaged one is left out. */
  loaded(project: string): readonly LoadedPackage[];
  /** THE reference documents of the systems on in a project, and one's whole text, checked now; null when it is not on there as `hash` any more. */
  documents(project: string): readonly LoadedDocument[];
  documentText(project: string, document: Pick<LoadedDocument, "system" | "name" | "hash">): string | null;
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
  skillAt(project: string, path: string): { readonly ok: true; readonly skill: string; readonly version: string; readonly hash: string; readonly file: string; /** The reference document it is, by name; `skill` is then its system. */ readonly document?: string } | { readonly ok: false; readonly reason: string } | null;
  /** The skills in a project's own folder that he has not turned on as they are now. Finding one loads nothing. */
  found(project: ProjectFolder): Promise<Found>;
  close(): Promise<void>;
}
