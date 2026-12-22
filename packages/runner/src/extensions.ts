import { statSync } from "node:fs";
import process from "node:process";
import type { EffectiveParameters, LayerInput, Parameter } from "../../config/src/index.js";
import { ContentScanner, loadSecretPatterns } from "../../enforcement/src/index.js";
import type { HookServeIo } from "../../mediated/src/index.js";
import type { ExtensionControl, ServiceJournal } from "../../service/src/index.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { holdsSecret } from "./project-import.js";

/**
 * The extensions package, hosted (Phase 2 Increment 2.1): an optional package (architecture §5.3), so it is loaded here
 * by name at run time, never imported, and the core builds and runs with it removed. The rule for a secret in a
 * package's file is the project import's own (`holdsSecret`, D-596).
 */

const EXTENSIONS_MODULE = "../../extensions/src/index.js";

type ExtensionsModule = {
  readonly EXTENSIONS_PARAMETERS: readonly Parameter[];
  readonly hostExtensions: (host: { readonly root: string; readonly journal: ServiceJournal; readonly parameters: () => EffectiveParameters; readonly base: () => readonly LayerInput[]; readonly secret: (content: Buffer) => Promise<boolean> }) => ExtensionControl;
  readonly runExtensionsCli: (args: readonly string[], io: { readonly root: string; readonly parameters: EffectiveParameters; readonly stdin: AsyncIterable<Buffer>; readonly out: (text: string) => void; readonly err: (text: string) => void }) => Promise<number>;
};

async function loadExtensions(): Promise<ExtensionsModule | null> {
  try {
    return (await import(EXTENSIONS_MODULE)) as ExtensionsModule;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") return null;
    throw error;
  }
}

/** What the hosting program gives `juno hook serve` for its packages: their parameters, and the store at its start. */
export type ExtensionsHosting = { readonly parameters: readonly Parameter[]; readonly extensions: NonNullable<HookServeIo["extensions"]> };

export async function extensionsHosting(load: () => Promise<ExtensionsModule | null> = loadExtensions): Promise<ExtensionsHosting> {
  const module = await load();
  if (module === null) return { parameters: [], extensions: () => Promise.resolve(null) };
  const scanner = new ContentScanner(loadSecretPatterns());
  return {
    parameters: module.EXTENSIONS_PARAMETERS,
    extensions: (host) => Promise.resolve(module.hostExtensions({ ...host, secret: (content) => holdsSecret(scanner, content) })),
  };
}

/** `juno extensions ...`: run as the service's account, whose store it is (the JUNO app on Windows runs it). */
export async function runExtensionsCommand(args: readonly string[], settings: () => Promise<EffectiveParameters>): Promise<number> {
  const err = (text: string): void => void process.stderr.write(text);
  const module = await loadExtensions();
  if (module === null) {
    err("juno extensions: this copy of JUNO has no extensions part, so it installs no packages\n");
    return 1;
  }
  const owner = statSync(INSTALL_LAYOUT.extensions, { throwIfNoEntry: false })?.uid;
  if (owner === undefined || owner !== process.getuid?.()) {
    err(owner === undefined ? "juno extensions: the packages' store is not set up yet; run JUNO Setup again\n" : `juno extensions: refused: run it as ${INSTALL_LAYOUT.runner}, the account JUNO's service runs as\n`);
    return 1;
  }
  return module.runExtensionsCli(args, { root: INSTALL_LAYOUT.extensions, parameters: await settings(), stdin: process.stdin, out: (text) => void process.stdout.write(text), err });
}
