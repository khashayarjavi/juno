import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { ProviderControl, ProviderOffer, ProviderView } from "../../service/src/index.js";
import { type OpenProvider, providerKeys } from "./providers-file.js";
import { type KeyCheck, type ProviderReach, type ReachFetch, checkKey } from "./reach.js";
import { type ProviderPreset, ProviderStore, keyRefusal, modelNamed, providerKeyName } from "./store.js";

/**
 * The operator's providers and keys while the service runs (the director's ruling of 2026-12-22 item 2; D-594, D-595):
 * what `/keys` in JUNO does. A key is checked with its provider, held in memory until he has picked from the provider's
 * live models, and only then kept (`ProviderStore`). What he adds, replaces or removes takes effect at once, in the
 * running service and its running sessions: the engine reads its providers here and their keys. No key is in
 * any answer or error of this class.
 */

const ModelList = z.object({ data: z.array(z.object({ id: z.string(), pricing: z.record(z.string(), z.unknown()).optional(), supported_parameters: z.array(z.string()).optional(), context_length: z.unknown().optional(), context_window: z.unknown().optional(), max_input_tokens: z.unknown().optional() }).loose()) });

function matches(id: string, pattern: string): boolean {
  return new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\/-]/g, "\\$&")).join(".*")}$`, "i").test(id);
}

/** THE reading of a provider's live list as the models JUNO offers (D-413): its preset's rules, applied. */
export function offeredModels(name: string, preset: ProviderPreset, body: string): readonly string[] | null {
  let parsed: z.ZodSafeParseResult<z.output<typeof ModelList>>;
  try {
    parsed = ModelList.safeParse(JSON.parse(body));
  } catch {
    return null;
  }
  if (!parsed.success) return null;
  const { strip, free_only: freeOnly, skip } = preset.list;
  const ids = parsed.data.data
    .filter((model) => !freeOnly || (model.pricing !== undefined && ["prompt", "completion"].every((price) => Number(model.pricing?.[price] ?? NaN) === 0)))
    // A provider that says what a model takes: JUNO's sessions need tools.
    .filter((model) => model.supported_parameters === undefined || model.supported_parameters.includes("tools"))
    .map((model) => (strip !== "" && model.id.startsWith(strip) ? model.id.slice(strip.length) : model.id))
    .filter((id) => modelNamed(name, id) && !skip.some((pattern) => matches(id, pattern)));
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

/** Whether a model of a provider is known to need payment (D-663): its preset's list says so. */
export function needsPayment(preset: ProviderPreset, model: string): boolean {
  return preset.list.paid.some((pattern) => matches(model, pattern));
}

/** How many tokens each model of a provider's live list takes in one request, where the list says so (Phase 2 Increment 2.6): OpenRouter as `context_length`, Groq as `context_window`, Anthropic as `max_input_tokens`. */
export function listedContexts(preset: ProviderPreset, body: string): Readonly<Record<string, number>> {
  const parsed = ModelList.parse(JSON.parse(body));
  const { strip } = preset.list;
  return Object.fromEntries(
    parsed.data.flatMap(({ id, context_length: length, context_window: window, max_input_tokens: input }) => {
      const tokens = [length, window, input].find((size): size is number => typeof size === "number" && Number.isInteger(size) && size > 0 && size <= 100_000_000);
      return tokens === undefined ? [] : [[strip !== "" && id.startsWith(strip) ? id.slice(strip.length) : id, tokens]];
    }),
  );
}

export type LiveProvidersOptions = {
  readonly store: ProviderStore;
  readonly presets: Readonly<Record<string, ProviderPreset>>;
  readonly call: ReachFetch;
  /** The ceiling a newly picked model is given (`engine.open.provider_ceiling`). */
  readonly ceiling: string;
  /** How long a checked key waits for its models to be picked (`engine.open.provider_offer_minutes`). */
  readonly offerMs: number;
  readonly now: () => number;
  /** The model catalogue was written: the service reads it again. */
  readonly changed: () => void;
};

export class LiveProviders implements ProviderControl {
  readonly #options: LiveProvidersOptions;
  readonly #offers = new Map<string, { readonly provider: string; readonly key: string; readonly models: readonly string[]; readonly contexts: Readonly<Record<string, number>>; readonly until: number }>();
  #providers: Readonly<Record<string, OpenProvider>> = {};
  #keys: Readonly<Record<string, string>> = {};
  #contexts: Record<string, { readonly tokens: number | null }> = {};

  constructor(options: LiveProvidersOptions) {
    this.#options = options;
    this.#read();
  }

  /** The kept files, read into the running service: at its start, and after each change made here. */
  #read(): void {
    const file = this.#options.store.providers();
    this.#keys = providerKeys(file);
    this.#providers = file.providers;
    this.#contexts = {};
  }

  /** The providers now, for the engine. */
  readonly providers = (): Readonly<Record<string, OpenProvider>> => this.#providers;
  /** A key now, by its name, for the engine alone. */
  readonly key = (name: string): string | undefined => (Object.hasOwn(this.#keys, name) ? this.#keys[name] : undefined);

  /** Whether a model of a provider is known to need payment, for the engine's description. */
  readonly paid = (name: string, model: string): boolean => Object.hasOwn(this.#options.presets, name) && needsPayment(this.#preset(name), model);

  /** How many tokens a model takes, where its provider or the operator's catalogue says so. */
  readonly context = (name: string, model: string): number | null => (this.#contexts[`${name}/${model}`] ??= { tokens: this.#options.store.context(name, model) }).tokens;

  #preset(name: string): ProviderPreset {
    const preset = Object.hasOwn(this.#options.presets, name) ? this.#options.presets[name] : undefined;
    if (preset === undefined) throw new Error(`JUNO does not know the provider ${JSON.stringify(name)}`);
    return preset;
  }

  #kept(name: string): string {
    const key = this.key(providerKeyName(name));
    if (key === undefined || !Object.hasOwn(this.#providers, name)) throw new Error(`there is no ${this.#preset(name).name} key in JUNO`);
    return key;
  }

  list(): readonly ProviderView[] {
    const kept = this.#options.store.models();
    return Object.entries(this.#options.presets).map(([name, preset]) => this.#view(name, preset, kept));
  }

  #view(name: string, preset: ProviderPreset, kept: ReturnType<ProviderStore["models"]>): ProviderView {
    const models = Object.hasOwn(kept, name) ? (kept[name] ?? []) : null;
    return { name, title: preset.name, key_page: preset.keys, added: models !== null, models: (models ?? []).map(({ model, ceiling }) => ({ engine: "open", model: `${name}/${model}`, ceiling: ceiling ?? "-" })) };
  }

  async offer(provider: string, given: string | null): Promise<ProviderOffer> {
    const preset = this.#preset(provider);
    const key = given ?? this.#kept(provider);
    const refused = keyRefusal(key);
    if (refused !== null) throw new Error(`nothing was saved: ${refused}`);
    const checked: KeyCheck = await checkKey(preset, key, this.#options.call);
    if (!checked.ok) throw new Error(`nothing was saved: ${preset.name}: ${checked.detail}`);
    const models = offeredModels(provider, preset, checked.models);
    if (models === null) throw new Error(`nothing was saved: ${preset.name} accepted the key, but its list of models could not be read`);
    if (models.length === 0) throw new Error(`nothing was saved: ${preset.name} accepted the key, but offers it no model JUNO can use`);
    const now = this.#options.now();
    for (const [id, held] of this.#offers) if (held.until <= now || held.provider === provider) this.#offers.delete(id);
    const offer = randomBytes(12).toString("hex");
    this.#offers.set(offer, { provider, key, models, contexts: listedContexts(preset, checked.models), until: now + this.#options.offerMs });
    const chosen = Object.hasOwn(this.#providers, provider) ? (this.#providers[provider]?.models ?? {}) : {};
    return { offer, provider, models: models.map((model) => ({ model, chosen: Object.hasOwn(chosen, model), paid: needsPayment(preset, model) })) };
  }

  add(offer: string, models: readonly string[]): ProviderView {
    const held = this.#offers.get(offer);
    if (held === undefined || held.until <= this.#options.now()) {
      this.#offers.delete(offer);
      throw new Error("nothing was saved: that check has run out; choose the provider and paste the key again");
    }
    const strange = models.find((model) => !held.models.includes(model));
    if (strange !== undefined) throw new Error(`nothing was saved: ${JSON.stringify(strange)} is not one of the models offered`);
    const preset = this.#preset(held.provider);
    this.#options.store.save(held.provider, preset, held.key, [...new Set(models)], this.#options.ceiling, true, held.contexts);
    this.#offers.delete(offer);
    this.#read();
    this.#options.changed();
    return this.#view(held.provider, preset, this.#options.store.models());
  }

  async test(provider: string): Promise<{ readonly ok: boolean; readonly detail: string }> {
    const { ok, detail }: Omit<ProviderReach, "name"> = await checkKey(this.#preset(provider), this.#kept(provider), this.#options.call);
    return { ok, detail };
  }

  remove(provider: string): void {
    this.#kept(provider);
    this.#options.store.remove(provider);
    for (const [id, held] of this.#offers) if (held.provider === provider) this.#offers.delete(id);
    this.#read();
    this.#options.changed();
  }
}
