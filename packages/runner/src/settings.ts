import { existsSync } from "node:fs";
import { checkpointRunsIn, undoRunsIn } from "../../enforcement/src/index.js";
import { type EffectiveParameters, type Parameter, readConfigFile, refusalText, resolveParameters } from "../../config/src/index.js";
import { serviceRegistry } from "../../mediated/src/index.js";
import { DOCTOR_PARAMETERS } from "./doctor.js";
import { engineHosting } from "./engines.js";
import { extensionsHosting } from "./extensions.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { DOWNLOAD_PARAMETERS } from "./own-download.js";
import { UPDATE_PARAMETERS } from "./own-update.js";

export class SettingsRefused extends Error {
  override readonly name = "SettingsRefused";
}

/**
 * THE parameters the operator's settings file may set beyond the service's own (D-413, D-670): those of the engines he
 * installed and of the packages, and those of `juno doctor` and `juno update`, which read the same file. The service and every command
 * beside it take them from here, so none of them refuses a setting that another reads.
 */
export function settableParameters(hosted: { readonly engines: readonly Parameter[]; readonly extensions: readonly Parameter[] }): readonly Parameter[] {
  return [...hosted.engines, ...hosted.extensions, ...DOCTOR_PARAMETERS, ...UPDATE_PARAMETERS, ...DOWNLOAD_PARAMETERS];
}

/**
 * THE operator's settings as a command beside the service reads them (D-413): his settings file, against the parameters
 * of the service and `settableParameters`, exactly as the service itself reads that file.
 */
export async function operatorSettings(paths: { readonly config: string; readonly engines: string }): Promise<EffectiveParameters> {
  const engines: readonly Parameter[] = existsSync(paths.engines) ? (await engineHosting(paths.engines)).parameters : [];
  const registry = serviceRegistry(settableParameters({ engines, extensions: (await extensionsHosting()).parameters }));
  const parsed = existsSync(paths.config) ? readConfigFile(paths.config, "operator", registry) : null;
  const resolved = parsed === null ? resolveParameters(registry, []) : parsed.ok ? resolveParameters(registry, [parsed.input]) : parsed;
  if (!resolved.ok) throw new SettingsRefused(resolved.refusals.map(refusalText).join("; "));
  return resolved.parameters;
}

/**
 * How a command beside the service keeps and puts back the files of `workspace` (D-684): as the operator's settings say,
 * exactly as the service decides it. Settings JUNO refuses are said, never passed over: the choice would be lost.
 */
export async function installedUndoRunsIn(workspace: string, paths = { config: INSTALL_LAYOUT.operatorConfig, engines: INSTALL_LAYOUT.engines }): Promise<"container" | "program"> {
  return undoRunsIn(workspace, checkpointRunsIn(await operatorSettings(paths)));
}
