import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { type EffectiveParameters, type LayerInput, resolveParameters } from "../../config/src/index.js";
import type { ExtensionControl, ServiceJournal } from "../../service/src/index.js";
import { Extensions } from "./control.js";
import type { GitCall } from "./git.js";
import type { RemoteCall } from "./mcp/http.js";
import { ServerKeys } from "./mcp/keys.js";
import { EXTENSIONS_MAX_SOURCE_BYTES, EXTENSIONS_PLUGIN_ORDER, EXTENSIONS_PROJECT_SKILLS, packageLimits, pluginBounds, serverLimits } from "./parameters.js";
import type { SecretCheck } from "./package.js";
import type { LocalHost } from "./programs.js";
import { PackageStore } from "./store.js";
import { packFolder } from "./zip-made.js";
import { receiveUpload } from "./upload.js";

/** The packages of the store at `root`, for the service that hosts them; its parameters are read on every use. */
export function hostExtensions(host: { readonly root: string; readonly journal: ServiceJournal; readonly parameters: () => EffectiveParameters; readonly base: () => readonly LayerInput[]; readonly secret: SecretCheck; readonly git?: GitCall; /** The tool servers' keys' folder, what starts a local one and the plugins (or why they do not run here), and the call to a remote one. */ readonly keys: string; readonly local: LocalHost; readonly remote?: RemoteCall }): ExtensionControl {
  const servers = { local: host.local, remote: host.remote ?? ((url, init) => fetch(url, init)), keys: new ServerKeys(host.keys), limits: () => serverLimits(host.parameters()) };
  return new Extensions({ root: host.root, journal: host.journal, limits: () => packageLimits(host.parameters()), projectSkills: () => host.parameters().read(EXTENSIONS_PROJECT_SKILLS).split(" ").filter((folder) => folder !== ""), values: (layer, source, values) => {
    // The registry's own rule, with the operator's bounds: an agent's values at the agent's layer, a profile's at the session's.
    const resolution = resolveParameters(host.parameters().registry, [...host.base(), { layer, source, values }]);
    return resolution.ok ? [] : resolution.refusals.filter((refusal) => refusal.source === source).map(({ field, reason }) => `${field.replace(/^parameters\./, "")}: ${reason}`);
  }, secret: host.secret, git: host.git ?? ((url, init) => fetch(url, init)), servers, plugins: { local: host.local, limits: () => pluginBounds(host.parameters()), order: () => host.parameters().read(EXTENSIONS_PLUGIN_ORDER).split(" ").filter((name) => name !== "") } });
}

export type ExtensionsCliIo = { readonly root: string; readonly parameters: EffectiveParameters; readonly stdin: AsyncIterable<Buffer>; readonly out: (text: string) => void; readonly err: (text: string) => void };

const USAGE = "usage: juno extensions bounds | juno extensions receive --kind folder|zip --place <where it was on Windows>  (a zip file on standard input; the JUNO app runs this) | juno extensions take --kind folder|zip --place <where it is on this machine>\n";

/**
 * `juno extensions bounds` prints the most bytes `receive` takes (JSON), for the Windows app to stop at before it copies.
 * `juno extensions receive`: takes the operator's picked folder or zip file into the store's inbox; prints its id (JSON).
 * `juno extensions take`: the same, for a folder or zip file JUNO reads itself, where it runs beside it (D-732).
 * None of them installs anything.
 */
export async function runExtensionsCli(args: readonly string[], io: ExtensionsCliIo): Promise<number> {
  const [command, kindFlag, kind, placeFlag, place] = args;
  if (args.length === 1 && command === "bounds") {
    io.out(`${JSON.stringify({ source_bytes: io.parameters.read(EXTENSIONS_MAX_SOURCE_BYTES) })}\n`);
    return 0;
  }
  if (args.length !== 5 || !["receive", "take"].includes(command ?? "") || kindFlag !== "--kind" || kind === undefined || placeFlag !== "--place" || place === undefined) {
    io.err(USAGE);
    return 2;
  }
  try {
    const most = io.parameters.read(EXTENSIONS_MAX_SOURCE_BYTES);
    const input = command === "receive" ? io.stdin : kind === "folder" ? Readable.from([packFolder(place, most)]) : (createReadStream(place) as AsyncIterable<Buffer>);
    const upload = await receiveUpload(input, new PackageStore(io.root).inbox, { kind, place }, most);
    io.out(`${JSON.stringify({ upload })}\n`);
    return 0;
  } catch (error: unknown) {
    io.err(`juno extensions ${String(command)}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
