import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";
import { type Sensitivity } from "../../contracts/src/index.js";
import { commandText, junoProgramText, serviceCommand } from "../../journal/src/index.js";
import { MODELS_SCHEMA_VERSION, choiceOf, keyOf, readModelCatalogue } from "../../router/src/index.js";
import { type OpenProvidersFile, readOpenProviders } from "./host.js";

/**
 * `juno provider` (Phase 1 Increment 1.8 item 4; D-551): the operator adds a free provider's key for engine open, run as
 * the service's account (juno-runner), never the agent account.
 *
 *   juno provider add <name> --model <id> [--model <id> ...] --ceiling public|internal
 *       reads the key (typed or pasted, not shown) and keeps it in a file of its own, readable by the service's account
 *       alone, in the providers folder (mode 0700); names it in the providers file as `{env:JUNO_PROVIDER_<NAME>_KEY}`,
 *       which the engine fills in its own gateway (D-511): the key reaches neither OpenCode nor the agent account; and
 *       lists each model in the operator's model catalogue with the ceiling he chose (D-540)
 *   juno provider list      the providers and their models (never a key)
 *   juno provider remove <name>
 *
 * The providers JUNO knows, and where each one's keys and free models are, are data: packages/open/providers/presets.jsonc.
 */

/** The shipped provider presets (data, beside the package's code: copied into the build, D-197). */
export const SHIPPED_PRESETS = fileURLToPath(new URL("../providers/presets.jsonc", import.meta.url));

const Preset = z.strictObject({ name: z.string().min(1), package: z.string().min(1), baseURL: z.url().startsWith("https://"), keys: z.url(), models: z.url() });
const PresetsFile = z.strictObject({ schema: z.literal(1), presets: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/), Preset) });
export type ProviderPreset = z.output<typeof Preset>;

/** Reads the provider presets (fail closed). */
export function readPresets(path = SHIPPED_PRESETS): Readonly<Record<string, ProviderPreset>> {
  const read = parseJsonc(readFileSync(path, "utf8"));
  if (!read.ok) throw new Error(`the provider presets ${path} do not read: ${read.reason}`);
  const parsed = PresetsFile.safeParse(read.value);
  if (!parsed.success) throw new Error(`the provider presets ${path} are refused: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(top)"}: ${issue.message}`).join("; ")}`);
  return parsed.data.presets;
}

/**
 * The ceilings a free provider's models may be given here. A free tier may keep or learn from what it is sent, so this
 * command never lists one above `internal`: confidential and secret data need a provider that keeps no conversation,
 * which the operator checks and writes into his model catalogue himself (spec §10.3).
 */
const FREE_CEILINGS: readonly Sensitivity[] = ["public", "internal"];

/** THE name of a provider's key (D-551): `JUNO_PROVIDER_<NAME>_KEY`, what the providers file names as `{env:...}`. */
export function providerKeyName(provider: string): string {
  return `JUNO_PROVIDER_${provider.toUpperCase().replaceAll("-", "_")}_KEY`;
}

/** Where `juno provider` keeps its files: the service's providers file and keys folder, and the operator's model catalogue. */
export type ProviderPaths = { readonly providers: string; readonly keys: string; readonly models: string };

export type ProviderCliIo = {
  readonly paths: ProviderPaths;
  /** Reads the key the operator types or pastes (not shown). */
  readonly readSecret: (prompt: string) => Promise<string>;
  readonly presets?: string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

const USAGE = `usage: ${junoProgramText()} provider add <name> --model <id> [--model <id> ...] --ceiling public|internal | ${junoProgramText()} provider list | ${junoProgramText()} provider remove <name>\n`;

/** Writes `text` to `path` whole or not at all (a new file beside it, then renamed over it), with `mode`. */
function writeWhole(path: string, text: string, mode: number): void {
  const next = `${path}.new`;
  rmSync(next, { force: true });
  writeFileSync(next, text, { mode, flag: "wx" });
  chmodSync(next, mode);
  renameSync(next, path);
}

const CatalogueFile = z.object({ schema: z.literal(MODELS_SCHEMA_VERSION), models: z.record(z.string(), z.unknown()) }).loose();
type CatalogueFile = z.output<typeof CatalogueFile>;

function readCatalogueFile(path: string): CatalogueFile {
  if (!existsSync(path)) return { schema: MODELS_SCHEMA_VERSION, models: {} };
  const read = parseJsonc(readFileSync(path, "utf8"));
  if (!read.ok) throw new Error(`your model catalogue ${path} does not read: ${read.reason}`);
  const parsed = CatalogueFile.safeParse(read.value);
  if (!parsed.success) throw new Error(`your model catalogue ${path} is refused: ${parsed.error.message}`);
  return parsed.data;
}

const CATALOGUE_HEADER = "// Your model catalogue (Phase 1 Increment 1.6, D-540; `juno provider` keeps its entries). Each entry: what JUNO shows\n// beside the model (`says`), the most sensitive data that may reach it (`ceiling`), and where it may fall back to.\n";

function writeCatalogue(path: string, file: CatalogueFile): void {
  const text = `${CATALOGUE_HEADER}${JSON.stringify(file, null, 2)}\n`;
  // The service reads it at its start: refuse here what it would refuse there.
  readModelCatalogue([{ source: path, text }]);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeWhole(path, text, 0o600);
}

function readProvidersOrNone(path: string): OpenProvidersFile {
  return existsSync(path) ? readOpenProviders(path) : { schema: 1, providers: {}, keys: {} };
}

function writeProviders(path: string, file: OpenProvidersFile): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  writeWhole(path, `// The providers engine open uses (\`juno provider\` writes this file; D-551). Keys are not here: each is in its own file.\n${JSON.stringify(file, null, 2)}\n`, 0o600);
}

const RESTART = `Restart JUNO for it to take effect: ${commandText(serviceCommand("restart"))} (docs/operator-install.md).\n`;

async function add(args: readonly string[], io: ProviderCliIo): Promise<number> {
  const name = args[0];
  const models: string[] = [];
  let ceiling: string | undefined;
  for (let at = 1; at < args.length; at += 2) {
    const [flag, value] = [args[at], args[at + 1]];
    if (value === undefined) return usage(io);
    if (flag === "--model") models.push(value);
    else if (flag === "--ceiling") ceiling = value;
    else return usage(io);
  }
  if (name === undefined || models.length === 0 || ceiling === undefined) return usage(io);
  const presets = readPresets(io.presets);
  const preset = Object.hasOwn(presets, name) ? presets[name] : undefined;
  if (preset === undefined) return refuse(io, `JUNO does not know the provider ${JSON.stringify(name)}; it knows ${Object.keys(presets).join(", ")}`);
  if (!(FREE_CEILINGS as readonly string[]).includes(ceiling)) return refuse(io, `the ceiling is public or internal: a free provider may keep what it is sent, so JUNO does not let it see confidential or secret data (spec §10.3)`);
  for (const model of models) if (choiceOf(keyOf({ engine: "open", model: `${name}/${model}` })) === null) return refuse(io, `${JSON.stringify(model)} is not a model name (letters, digits and . _ : / @ + - only)`);
  const key = (await io.readSecret(`Paste your ${preset.name} key (from ${preset.keys}), then press Enter. It is not shown: `)).trim();
  if (key.length === 0) return refuse(io, "no key was given");
  if (/\s/.test(key) || key.length > 4096) return refuse(io, "that does not look like a key: it has spaces in it, or is too long");

  const keyName = providerKeyName(name);
  const keyFile = join(io.paths.keys, `${name}.key`);
  const providers = readProvidersOrNone(io.paths.providers);
  const catalogue = readCatalogueFile(io.paths.models);
  mkdirSync(io.paths.keys, { recursive: true, mode: 0o700 });
  chmodSync(io.paths.keys, 0o700);
  writeWhole(keyFile, `${key}\n`, 0o600);
  const entry = { name: preset.name, package: preset.package, settings: { baseURL: preset.baseURL, apiKey: `{env:${keyName}}` }, models: Object.fromEntries(models.map((model) => [model, { name: model }])) };
  writeProviders(io.paths.providers, { ...providers, providers: { ...providers.providers, [name]: entry }, keys: { ...providers.keys, [keyName]: keyFile } });
  const kept = Object.fromEntries(Object.entries(catalogue.models).filter(([existing]) => !existing.startsWith(`open/${name}/`)));
  for (const model of models) kept[keyOf({ engine: "open", model: `${name}/${model}` })] = { says: `${model}, on your free ${preset.name} key. Free tiers have daily limits and may keep what they are sent.`, ceiling, fallback: [] };
  writeCatalogue(io.paths.models, { ...catalogue, models: kept });
  io.out(`juno provider: ${preset.name} added, with ${models.map((model) => `open/${name}/${model}`).join(", ")} (ceiling ${ceiling}). Your key is kept in ${keyFile}, which only JUNO's service account can read.\n${RESTART}`);
  return 0;
}

function list(io: ProviderCliIo): number {
  const providers = readProvidersOrNone(io.paths.providers);
  const catalogue = readCatalogueFile(io.paths.models);
  const names = Object.keys(providers.providers).sort();
  if (names.length === 0) io.out(`juno provider: no providers yet. Add one: ${junoProgramText()} provider add groq --model <id> --ceiling internal\n`);
  for (const name of names) {
    const models = Object.keys(providers.providers[name]?.models ?? {}).sort();
    io.out(`${name}: ${models.map((model) => { const key = keyOf({ engine: "open", model: `${name}/${model}` }); const ceiling = (catalogue.models[key] as { ceiling?: string } | undefined)?.ceiling; return `${key}${ceiling === undefined ? "" : ` (ceiling ${ceiling})`}`; }).join(", ")}\n`);
  }
  return 0;
}

function remove(args: readonly string[], io: ProviderCliIo): number {
  const name = args[0];
  if (name === undefined || args.length !== 1) return usage(io);
  const providers = readProvidersOrNone(io.paths.providers);
  if (providers.providers[name] === undefined) return refuse(io, `there is no provider ${JSON.stringify(name)}`);
  const keyName = providerKeyName(name);
  const rest = Object.fromEntries(Object.entries(providers.providers).filter(([existing]) => existing !== name));
  const { [keyName]: keyFile, ...keys } = providers.keys;
  writeProviders(io.paths.providers, { ...providers, providers: rest, keys });
  if (keyFile !== undefined) rmSync(keyFile, { force: true });
  const catalogue = readCatalogueFile(io.paths.models);
  writeCatalogue(io.paths.models, { ...catalogue, models: Object.fromEntries(Object.entries(catalogue.models).filter(([key]) => !key.startsWith(`open/${name}/`))) });
  io.out(`juno provider: ${name} removed, and its key deleted.\n${RESTART}`);
  return 0;
}

function usage(io: ProviderCliIo): number {
  io.err(USAGE);
  return 2;
}

function refuse(io: ProviderCliIo, why: string): number {
  io.err(`juno provider: refused: ${why}\n`);
  return 1;
}

export async function runProviderCli(args: readonly string[], io: ProviderCliIo): Promise<number> {
  try {
    if (args[0] === "add") return await add(args.slice(1), io);
    if (args[0] === "list" && args.length === 1) return list(io);
    if (args[0] === "remove") return remove(args.slice(1), io);
    return usage(io);
  } catch (error: unknown) {
    return refuse(io, error instanceof Error ? error.message : String(error));
  }
}
