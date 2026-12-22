/**
 * Extensions as the Service API offers them (architecture §5.4, §7; Phase 2 Increment 2.1; Service API 1.6). The
 * service knows no package format and no store: the optional package `packages/extensions` brings an `ExtensionControl`
 * when the service hosts it, and the service passes each request to it. Installing runs nothing of a package
 * (P2-R4, D-603), and what a package says it wants is shown, never granted (P2-R2, D-601).
 */

/** The kinds of package this phase knows (architecture §7). */
export const PACKAGE_KINDS = ["skill", "agent", "profile", "mcp-server", "plugin", "system"] as const;
export type PackageKind = (typeof PACKAGE_KINDS)[number];

/** Where a package came from: the operator's folder or zip file, or a git address at one commit. */
export type PackageSource = { readonly kind: "folder" | "zip" | "git"; readonly place: string; readonly commit: string | null };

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

/** Where an install takes its package from: an address, files the operator's own machine sent, or a choice from an offer. */
export type InstallFrom = { readonly address: string } | { readonly upload: string } | { readonly offer: string; readonly path: string };

/** A package an engine may be given in a project: on there, and its content just checked against its hash. */
export type LoadedPackage = { readonly name: string; readonly kind: PackageKind; readonly version: string; readonly hash: string; readonly folder: string };

/** Every refusal is thrown as an error whose message is the reason, in plain words. */
export interface ExtensionControl {
  /** `project`: the one `on.here` is about, or null. */
  list(project: string | null): readonly PackageView[];
  show(name: string, project: string | null): PackageView;
  install(from: InstallFrom): Promise<InstallResult>;
  /** Turns the version `hash` on, in one project or (null) in every project. */
  enable(name: string, hash: string, project: string | null): Promise<PackageView>;
  disable(name: string, project: string | null): Promise<PackageView>;
  /** Decides the waiting upgrade `hash`. */
  decide(name: string, hash: string, accept: boolean): Promise<PackageView>;
  back(name: string): Promise<PackageView>;
  remove(name: string): Promise<void>;
  /** THE packages on in a project (D-413), each checked now; a damaged one is left out. */
  loaded(project: string): readonly LoadedPackage[];
  close(): Promise<void>;
}
