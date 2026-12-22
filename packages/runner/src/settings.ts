import { existsSync } from "node:fs";
import { type EffectiveParameters, type Parameter, readConfigFile, refusalText, resolveParameters } from "../../config/src/index.js";
import { serviceRegistry } from "../../mediated/src/index.js";
import { engineHosting } from "./engines.js";
import { extensionsHosting } from "./extensions.js";

export class SettingsRefused extends Error {
  override readonly name = "SettingsRefused";
}

/**
 * THE operator's settings as a command beside the service reads them (D-413): his settings file, against the parameters
 * of the service, of the engines he installed and of the packages, exactly as the service itself reads that file.
 */
export async function operatorSettings(paths: { readonly config: string; readonly engines: string }): Promise<EffectiveParameters> {
  const engines: readonly Parameter[] = existsSync(paths.engines) ? (await engineHosting(paths.engines)).parameters : [];
  const registry = serviceRegistry([...engines, ...(await extensionsHosting()).parameters]);
  const parsed = existsSync(paths.config) ? readConfigFile(paths.config, "operator", registry) : null;
  const resolved = parsed === null ? resolveParameters(registry, []) : parsed.ok ? resolveParameters(registry, [parsed.input]) : parsed;
  if (!resolved.ok) throw new SettingsRefused(resolved.refusals.map(refusalText).join("; "));
  return resolved.parameters;
}
