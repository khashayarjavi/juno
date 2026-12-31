import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";
import type { Sensitivity } from "../../contracts/src/index.js";
import { MODELS_SCHEMA_VERSION, choiceOf, keyOf, readModelCatalogue } from "../../router/src/index.js";
import { addressRefusal } from "./address.js";
import { formNamed } from "./forms/forms.js";
import { type OpenProvidersFile, readOpenProviders } from "./providers-file.js";
import { platform } from "../../platform/src/index.js";

/**
 * THE keeping of the operator's providers and their keys (D-413; D-551, D-594), used by `/keys` in JUNO (`live.ts`,
 * through the Service API) and by `juno provider` (`provider-cli.ts`): each key in a file of its own that the service's
 * account alone reads, named in the providers file only as `{env:JUNO_PROVIDER_<NAME>_KEY}`, and each model in the
 * operator's model catalogue with its ceiling. The providers JUNO knows are data: packages/open/providers/presets.jsonc.
 */

/** The shipped provider presets (data, beside the package's code: copied into the build, D-197). */
export const SHIPPED_PRESETS = fileURLToPath(new URL("../providers/presets.jsonc", import.meta.url));

/** An address a key may go to (`addressRefusal`); `{account}` stands for the account ID he gives. */
const Address = z.string().refine((text) => {
  const url = URL.parse(text.replaceAll("{account}", "account"));
  return url !== null && addressRefusal(new URL(url.href.split("?")[0] ?? url.href)) === null;
}, "not an https address (or one of this computer)");
const Preset = z.strictObject({
  name: z.string().min(1),
  /** What its use costs; "free" only where its own terms say so (D-780). */
  cost: z.enum(["free", "paid", "own"]),
  /** What he is told beside it. */
  note: z.string().min(1).optional(),
  /** Its addresses hold his account ID, where they say `{account}`. */
  account: z.boolean().optional(),
  /** It needs no key (a server on this computer). */
  keyless: z.boolean().optional(),
  /** Its model list answers anyone: a key is checked by asking a model. */
  public_list: z.boolean().optional(),
  /** How it is asked: one of `FORM_NAMES`. */
  form: z.string().refine((name) => formNamed(name) !== null, "no such form"),
  /** The form its key is checked and its models are listed in, where that is another. */
  listed_as: z.string().refine((name) => formNamed(name) !== null, "no such form").optional(),
  baseURL: Address,
  keys: z.url(),
  models: z.url(),
  check: Address,
  refused: z.array(z.int().min(400).max(499)).min(1),
  list: z.strictObject({ url: Address, strip: z.string(), free_only: z.boolean(), skip: z.array(z.string().min(1)), paid: z.array(z.string().min(1)) }),
});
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

/** A provider as it is asked: one JUNO knows with his account ID in its addresses. */
export function presetFor(preset: ProviderPreset, account: string): ProviderPreset {
  const put = (address: string): string => address.replaceAll("{account}", account);
  return preset.account === true ? { ...preset, baseURL: put(preset.baseURL), check: put(preset.check), list: { ...preset.list, url: put(preset.list.url) } } : preset;
}

/** His account ID, read back from the address JUNO kept; "" where none stands in it. */
export function accountIn(preset: ProviderPreset, baseURL: string): string {
  const [before = "", after] = preset.baseURL.split("{account}");
  return after !== undefined && baseURL.startsWith(before) && baseURL.endsWith(after) ? baseURL.slice(before.length, baseURL.length - after.length) : "";
}

/** What is kept of a provider beside its key and models. `custom`: one he added himself (D-777). */
export type KeptProvider = { readonly name: string; readonly form: string; readonly baseURL: string; readonly custom?: boolean };

/**
 * The ceilings a free provider's models may be given here. A free tier may keep or learn from what it is sent, so JUNO
 * never lists one above `internal`: confidential and secret data need a provider that keeps no conversation, which the
 * operator checks and writes into his model catalogue himself (spec §10.3).
 */
const FREE_CEILINGS: readonly Sensitivity[] = ["public", "internal"];

/** THE name of a provider's key (D-551): `JUNO_PROVIDER_<NAME>_KEY`, what the providers file names as `{env:...}`. */
export function providerKeyName(provider: string): string {
  return `JUNO_PROVIDER_${provider.toUpperCase().replaceAll("-", "_")}_KEY`;
}

/** Where the providers are kept: the service's providers file and keys folder, and the operator's model catalogue. */
export type ProviderPaths = { readonly providers: string; readonly keys: string; readonly models: string };

/** Writes `text` to `path` whole or not at all (a new file beside it, then renamed over it), with `mode`. */
function writeWhole(path: string, text: string, mode: number): void {
  const next = `${path}.new`;
  rmSync(next, { force: true });
  writeFileSync(next, text, { mode, flag: "wx" });
  chmodSync(next, mode);
  platform().files.replace(next, path);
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

const CATALOGUE_HEADER = "// Your model catalogue (Phase 1 Increment 1.6, D-540; /keys in JUNO keeps its providers' entries). Each entry: what\n// JUNO shows beside the model (`says`), the most sensitive data that may reach it (`ceiling`), and where it may fall back to.\n";

function writeCatalogue(path: string, file: CatalogueFile): void {
  const text = `${CATALOGUE_HEADER}${JSON.stringify(file, null, 2)}\n`;
  // The service reads it: refuse here what it would refuse there.
  readModelCatalogue([{ source: path, text }]);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeWhole(path, text, 0o600);
}

function writeProviders(path: string, file: OpenProvidersFile): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  chmodSync(dirname(path), 0o700);
  writeWhole(path, `// The providers engine open uses (/keys in JUNO writes this file; D-551). Keys are not here: each is in its own file.\n${JSON.stringify(file, null, 2)}\n`, 0o600);
}

/** THE judgement of a pasted key's form, or why it is not one: one word of printable characters (it goes into a header). */
export function keyRefusal(key: string): string | null {
  if (key.length === 0) return "no key was given";
  return /^[\u0021-\u007e]{1,4096}$/.test(key) ? null : "that does not look like a key: it has spaces or other characters in it, or is too long";
}

/** Whether `model` can be listed as this provider's, in the catalogue's terms. */
export function modelNamed(provider: string, model: string): boolean {
  return choiceOf(keyOf({ engine: "open", model: `${provider}/${model}` })) !== null;
}

export type StoredModel = { readonly model: string; readonly ceiling: string | null };

export class ProviderStore {
  readonly #paths: ProviderPaths;

  constructor(paths: ProviderPaths) {
    this.#paths = paths;
  }

  providers(): OpenProvidersFile {
    return existsSync(this.#paths.providers) ? readOpenProviders(this.#paths.providers) : { schema: 1, providers: {}, keys: {} };
  }

  /** The kept providers' models, with their ceilings, by provider. */
  models(): Readonly<Record<string, readonly StoredModel[]>> {
    const catalogue = readCatalogueFile(this.#paths.models);
    return Object.fromEntries(
      Object.entries(this.providers().providers).map(([name, provider]) => [
        name,
        Object.keys(provider.models)
          .sort()
          .map((model) => ({ model, ceiling: (catalogue.models[keyOf({ engine: "open", model: `${name}/${model}` })] as { ceiling?: string } | undefined)?.ceiling ?? null })),
      ]),
    );
  }

  /** How many tokens a kept model takes, where that is known. */
  context(name: string, model: string): number | null {
    const tokens = (readCatalogueFile(this.#paths.models).models[keyOf({ engine: "open", model: `${name}/${model}` })] as { context?: unknown } | undefined)?.context;
    return typeof tokens === "number" && tokens > 0 ? tokens : null;
  }

  /** THE judgement of what may be kept for a provider: its ceiling (D-551) and its models' names; null when it may. */
  refusal(name: string, models: readonly string[], ceiling: string): string | null {
    if (!(FREE_CEILINGS as readonly string[]).includes(ceiling)) return "the ceiling is public or internal: a free provider may keep what it is sent, so JUNO does not let it see confidential or secret data (spec §10.3)";
    const strange = models.find((model) => !modelNamed(name, model));
    return strange === undefined ? null : `${JSON.stringify(strange)} is not a model name (letters, digits and . _ : / @ + - only)`;
  }

  /**
   * Keeps a provider's key (null: it needs none) and these models of it (replacing what was kept of it); answers where the key's file is. `ceiling` is
   * each model's, or, with `keep`, only a new model's: one that stays keeps the entry the operator has for it, so a
   * stricter ceiling he set is never raised without his say (D-594). `contexts`: how many tokens a model takes, where the
   * provider says so; an entry that has a figure keeps it. Throws, before anything is written, on a refusal.
   */
  save(name: string, preset: KeptProvider, key: string | null, models: readonly string[], ceiling: string, keep = false, contexts: Readonly<Record<string, number>> = {}, sight: Readonly<Record<string, boolean>> = {}): string {
    const refused = this.refusal(name, models, ceiling) ?? (key === null ? null : keyRefusal(key));
    if (refused !== null) throw new Error(refused);
    const keyName = providerKeyName(name);
    const keyFile = join(this.#paths.keys, `${name}.key`);
    const providers = this.providers();
    const catalogue = readCatalogueFile(this.#paths.models);
    if (key !== null) {
      mkdirSync(this.#paths.keys, { recursive: true, mode: 0o700 });
      chmodSync(this.#paths.keys, 0o700);
      writeWhole(keyFile, `${key}\n`, 0o600);
    }
    const entry = { name: preset.name, form: preset.form, ...(preset.custom === true ? { custom: true } : {}), settings: { baseURL: preset.baseURL, ...(key === null ? {} : { apiKey: `{env:${keyName}}` }) }, models: Object.fromEntries(models.map((model) => [model, { name: model, ...(Object.hasOwn(sight, model) ? { sees: sight[model] } : {}) }])) };
    const others = Object.fromEntries(Object.entries(providers.keys).filter(([existing]) => existing !== keyName));
    writeProviders(this.#paths.providers, { ...providers, providers: { ...providers.providers, [name]: entry }, keys: { ...others, ...(key === null ? {} : { [keyName]: keyFile }) } });
    // A server changed to need no key keeps none of the one before.
    if (key === null) rmSync(keyFile, { force: true });
    const kept = Object.fromEntries(Object.entries(catalogue.models).filter(([existing]) => !existing.startsWith(`open/${name}/`)));
    for (const model of models) {
      const entry = keyOf({ engine: "open", model: `${name}/${model}` });
      const had = keep ? catalogue.models[entry] : undefined;
      const context = Object.hasOwn(contexts, model) ? { context: contexts[model] } : {};
      kept[entry] = typeof had === "object" ? { ...context, ...had } : { ...context, says: `${model}, from ${preset.name}. A provider may set limits and keep what it is sent.`, ceiling, fallback: [] };
    }
    writeCatalogue(this.#paths.models, { ...catalogue, models: kept });
    return keyFile;
  }

  /** Deletes a provider's key and its entries. */
  remove(name: string): void {
    const providers = this.providers();
    if (!Object.hasOwn(providers.providers, name)) throw new Error(`there is no provider ${JSON.stringify(name)}`);
    const rest = Object.fromEntries(Object.entries(providers.providers).filter(([existing]) => existing !== name));
    const { [providerKeyName(name)]: keyFile, ...keys } = providers.keys;
    writeProviders(this.#paths.providers, { ...providers, providers: rest, keys });
    if (keyFile !== undefined) rmSync(keyFile, { force: true });
    const catalogue = readCatalogueFile(this.#paths.models);
    writeCatalogue(this.#paths.models, { ...catalogue, models: Object.fromEntries(Object.entries(catalogue.models).filter(([key]) => !key.startsWith(`open/${name}/`))) });
  }
}
