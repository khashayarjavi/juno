import { readFileSync } from "node:fs";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";
import type { EngineHostContext, HostedEngine } from "../../mediated/src/index.js";
import { openSubject } from "./conformance.js";
import { OpenEngine, OpenProvider } from "./engine.js";
import { openCodeHost } from "./opencode.js";
import { OPEN_PARAMETERS } from "./parameters.js";

/**
 * Engine `open` as the service hosts it (Phase 1 Increment 1.8; D-549, D-551): OpenCode, the program the operator
 * installed (`program`, root-owned, started as the agent account through its launcher), and the operator's providers,
 * read from his providers file. The providers file is the service's own (readable by its account alone): each provider in
 * OpenCode's own terms, its key named `{env:NAME}`, and where each named key is kept (a file of the service's, written by
 * `juno provider add`). The keys are read here, into the engine's gateway, and reach neither OpenCode nor the agent
 * account (D-511).
 */

/** The engine's section of the operator's engines file. */
export const OpenHostSettings = z.strictObject({ program: z.string().startsWith("/"), providers: z.string().startsWith("/") });

const KEY_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
/** The operator's providers file (`juno provider add` writes it). */
export const OpenProvidersFile = z.strictObject({
  schema: z.literal(1),
  providers: z.record(z.string(), OpenProvider),
  keys: z.record(z.string().regex(KEY_NAME), z.string().startsWith("/")).default({}),
});
export type OpenProvidersFile = z.output<typeof OpenProvidersFile>;

/** Reads the operator's providers file (fail closed: a file that does not read names its field). */
export function readOpenProviders(path: string): OpenProvidersFile {
  const read = parseJsonc(readFileSync(path, "utf8"));
  if (!read.ok) throw new Error(`the providers file ${path} does not read: ${read.reason}`);
  const parsed = OpenProvidersFile.safeParse(read.value);
  if (!parsed.success) throw new Error(`the providers file ${path} is refused: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(top)"}: ${issue.message}`).join("; ")}`);
  return parsed.data;
}

/** Each named key, read from its file (its first line); a key file that cannot be read refuses the engine. */
export function providerKeys(file: OpenProvidersFile): Readonly<Record<string, string>> {
  const keys: Record<string, string> = {};
  for (const [name, path] of Object.entries(file.keys)) {
    const key = readFileSync(path, "utf8").split("\n")[0]?.trim() ?? "";
    if (key.length === 0) throw new Error(`the key ${name} (in ${path}) is empty`);
    keys[name] = key;
  }
  return keys;
}

export const ENGINE_PARAMETERS = OPEN_PARAMETERS;

export function hostEngine(context: EngineHostContext): Promise<HostedEngine> {
  const settings = OpenHostSettings.safeParse(context.settings);
  if (!settings.success) return Promise.reject(new Error(`engine open's settings take { program, providers }: ${settings.error.message}`));
  const file = readOpenProviders(settings.data.providers);
  const engine = new OpenEngine({
    host: openCodeHost(context.launcher),
    program: settings.data.program,
    kernel: context.kernel,
    journal: context.journal,
    parameters: context.parameters,
    providers: file.providers,
    exchangeFolder: context.exchange,
    environment: providerKeys(file),
  });
  return Promise.resolve({ engine, subject: openSubject({ layers: context.layers }) });
}
