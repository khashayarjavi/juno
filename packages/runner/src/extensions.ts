import { platform } from "../../platform/src/index.js";
import { statSync } from "node:fs";
import process from "node:process";
import type { EffectiveParameters, LayerInput, Parameter } from "../../config/src/index.js";
import { ContentScanner, holdsSecret, loadSecretPatterns } from "../../enforcement/src/index.js";
import type { HookServeIo } from "../../mediated/src/index.js";
import type { ExtensionControl, ServiceJournal } from "../../service/src/index.js";
import { type AgentLauncher, agentAccountLauncher } from "../../engine/src/index.js";
import { temporaryFolder } from "../../platform/src/index.js";
import { readEnginesFile } from "./engines.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { type LocalHost, inOneAccount, packagePrograms, unheldPackages } from "./package-programs.js";

/**
 * The extensions package, hosted (Phase 2 Increment 2.1): an optional package (architecture §5.3), so it is loaded here
 * by name at run time, never imported, and the core builds and runs with it removed. The rule for a secret in a
 * package's file is the project import's own (`holdsSecret`, D-596).
 */

/** The account the packages' programs run as at level Medium (P2-R4): its launcher, never the engines', and the programs it lists. */
type LocalServers = { readonly launcher: AgentLauncher; readonly programs: Readonly<Partial<Record<"node" | "python3", string>>> };
type RemoteCall = (url: string, init: { readonly method: "POST"; readonly headers: Readonly<Record<string, string>>; readonly body: string; readonly redirect: "manual"; readonly signal: AbortSignal }) => Promise<Response>;

const EXTENSIONS_MODULE = "../../extensions/src/index.js";

type ExtensionsModule = {
  readonly EXTENSIONS_PARAMETERS: readonly Parameter[];
  readonly hostExtensions: (host: { readonly root: string; readonly keys: string; readonly local: LocalHost; readonly remote?: RemoteCall; readonly journal: ServiceJournal; readonly parameters: () => EffectiveParameters; readonly base: () => readonly LayerInput[]; readonly secret: (content: Buffer) => Promise<boolean> }) => ExtensionControl;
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

/** `engines`: the operator's engines file, which names the tool servers' account; `remote`: the call to a remote server, node's `fetch` unless a test gives its own. */
export async function extensionsHosting(load: () => Promise<ExtensionsModule | null> = loadExtensions, options: { readonly engines?: string; readonly remote?: RemoteCall; /** Tests only: what starts local servers, in place of what this machine holds them with. */ readonly local?: LocalServers } = {}): Promise<ExtensionsHosting> {
  const module = await load();
  if (module === null) return { parameters: [], extensions: () => Promise.resolve(null) };
  const file = options.engines === undefined ? undefined : readEnginesFile(options.engines);
  if (file?.servers !== undefined && file.servers.account === file.launcher?.account) throw new Error("the engines file gives tool servers the engines' own account, so nothing is served (P2-R4)");
  const accounts = file?.servers === undefined ? null : inOneAccount(agentAccountLauncher({ socket: file.servers.socket, account: file.servers.account }), definedOnly(file.servers.programs));
  const scanner = new ContentScanner(loadSecretPatterns());
  return {
    parameters: module.EXTENSIONS_PARAMETERS,
    extensions: ({ by, ...host }) => Promise.resolve(module.hostExtensions({ ...host, local: options.local === undefined ? packagePrograms(by, file?.exchange ?? temporaryFolder(), accounts) : inOneAccount(options.local.launcher, options.local.programs), ...(by.level === "basic" ? { remote: () => Promise.reject(new Error(unheldPackages(by))) } : options.remote === undefined ? {} : { remote: options.remote }), secret: (content) => holdsSecret(scanner, content) })),
  };
}

function definedOnly(programs: { readonly node?: string | undefined; readonly python3?: string | undefined }): LocalServers["programs"] {
  return { ...(programs.node === undefined ? {} : { node: programs.node }), ...(programs.python3 === undefined ? {} : { python3: programs.python3 }) };
}

/** `juno extensions ...`: run as the service's account, whose store it is (the JUNO app on Windows runs it). */
export async function runExtensionsCommand(args: readonly string[], settings: () => Promise<EffectiveParameters>, said: { readonly out: (text: string) => unknown; readonly err: (text: string) => unknown } = { out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text) }): Promise<number> {
  const err = (text: string): void => void said.err(text);
  const module = await loadExtensions();
  if (module === null) {
    err("juno extensions: this copy of JUNO has no extensions part, so it installs no packages\n");
    return 1;
  }
  const owner = statSync(INSTALL_LAYOUT.extensions, { throwIfNoEntry: false })?.uid;
  if (owner === undefined || (platform().accounts.separate && owner !== platform().accounts.self.started)) {
    err(owner === undefined ? "juno extensions: the packages' store is not set up yet; run JUNO Setup again\n" : `juno extensions: refused: run it as ${INSTALL_LAYOUT.runner}, the account JUNO's service runs as\n`);
    return 1;
  }
  return module.runExtensionsCli(args, { root: INSTALL_LAYOUT.extensions, parameters: await settings(), stdin: process.stdin, out: (text) => void said.out(text), err });
}
