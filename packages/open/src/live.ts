import { randomBytes } from "node:crypto";
import type { CustomProvider, ProviderControl, ProviderOffer, ProviderView } from "../../service/src/index.js";
import type { To } from "./ask.js";
import { TRIED_FORMS, basesFor, costOfAddress, look, providerId, typedAddress } from "./custom.js";
import { listed } from "./listing.js";
import { providerWay } from "./loop.js";
import { type OpenProvider, providerKeys } from "./providers-file.js";
import { type KeyCheck, type ProviderReach, type ReachFetch, checkKey, unreached } from "./reach.js";
import { type KeptProvider, type ProviderPreset, type ProviderStore, accountIn, keyInUse, keyName, keyNameRefusal, keyRefusal, keysOf, modelNamed, presetFor } from "./store.js";
import type { Trial } from "./trial.js";

/**
 * The operator's providers and keys while the service runs (the director's ruling of 2026-12-22 item 2; D-594, D-595;
 * D-777 to D-782): what the key screen and `/keys` do. A key is checked with its provider, held in memory until he has
 * picked from the provider's live models, and only then kept (`ProviderStore`). What he adds, replaces or removes takes
 * effect at once, in the running service and its running sessions: the engine reads its providers here and their keys. No
 * key is in any answer or error of this class.
 */

function matches(id: string, pattern: string): boolean {
  return new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\/-]/g, "\\$&")).join(".*")}$`, "i").test(id);
}

const bare = (id: string, strip: string): string => (strip !== "" && id.startsWith(strip) ? id.slice(strip.length) : id);

/** THE reading of a provider's live list as the models JUNO offers (D-413): its preset's rules, applied. */
export function offeredModels(name: string, preset: ProviderPreset, body: string): readonly string[] | null {
  const models = listed(body);
  if (models === null) return null;
  const { strip, free_only: freeOnly, skip } = preset.list;
  const ids = models
    .filter((model) => (!freeOnly || model.free) && !model.unfit)
    .map((model) => bare(model.id, strip))
    .filter((id) => modelNamed(name, id) && !skip.some((pattern) => matches(id, pattern)));
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

/** Whether a model of a provider is known to need payment (D-663): its preset's list says so. */
export function needsPayment(preset: ProviderPreset, model: string): boolean {
  return preset.list.paid.some((pattern) => matches(model, pattern));
}

/** How many tokens each model of a provider's live list takes in one request, where the list says so (Phase 2 Increment 2.6). */
export function listedContexts(preset: ProviderPreset, body: string): Readonly<Record<string, number>> {
  return Object.fromEntries((listed(body) ?? []).flatMap(({ id, context }) => (context === null ? [] : [[bare(id, preset.list.strip), context]])));
}

/** Which models of a provider's live list take pictures, where the list says so (D-783). */
export function listedSight(preset: ProviderPreset, body: string): Readonly<Record<string, boolean>> {
  return Object.fromEntries((listed(body) ?? []).flatMap(({ id, sees }) => (sees === null ? [] : [[bare(id, preset.list.strip), sees]])));
}

export type LiveProvidersOptions = {
  readonly store: ProviderStore;
  readonly presets: Readonly<Record<string, ProviderPreset>>;
  readonly call: ReachFetch;
  /** One small real question with a tool call (D-779). */
  readonly trial: (to: To) => Promise<Trial>;
  /** The ceiling a newly picked model is given (`engine.open.provider_ceiling`). */
  readonly ceiling: string;
  /** How long a checked key waits for its models to be picked (`engine.open.provider_offer_minutes`). */
  readonly offerMs: number;
  readonly now: () => number;
  /** Names of models that see pictures, where a list does not say (`engine.open.picture_models`). */
  readonly pictureModels: string;
  /** The model catalogue was written: the service reads it again. */
  readonly changed: () => void;
};

/** A checked provider, waiting for its models to be picked. */
type Held = { readonly kept: KeptProvider; readonly key: string | null; /** The key is the one JUNO kept, not one he typed for this offer. */ readonly mine?: boolean; readonly models: readonly string[]; /** It has no list: he types the names. */ readonly typed: boolean; readonly contexts: Readonly<Record<string, number>>; readonly sight: Readonly<Record<string, boolean>>; readonly until: number };

const ACCOUNT = /^[0-9a-f]{32}$/i;

export class LiveProviders implements ProviderControl {
  readonly #options: LiveProvidersOptions;
  readonly #offers = new Map<string, Held & { readonly provider: string }>();
  #providers: Readonly<Record<string, OpenProvider>> = {};
  #keys: Readonly<Record<string, string>> = {};
  #contexts: Record<string, { readonly tokens: number | null }> = {};
  /** When each key (by its name) last reached its provider's limit, since it last answered. Of this run of the service alone. */
  readonly #limits = new Map<string, number>();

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
    // A key that is gone takes its mark with it: a later one of its number starts without.
    for (const name of this.#limits.keys()) if (!Object.hasOwn(this.#keys, name)) this.#limits.delete(name);
  }

  /** The providers now, for the engine. */
  readonly providers = (): Readonly<Record<string, OpenProvider>> => this.#providers;
  /** A key now, by its name, for the engine alone. */
  readonly key = (name: string): string | undefined => (Object.hasOwn(this.#keys, name) ? this.#keys[name] : undefined);

  /** What the engine hears of a key it asked with: its provider's limit reached, or an answer (D-799). */
  readonly limited = (name: string, reached: boolean): void => {
    if (!reached) this.#limits.delete(name);
    else this.#limits.set(name, this.#options.now());
  };

  /** Whether a model of a provider is known to need payment, for the engine's description. */
  readonly paid = (name: string, model: string): boolean => {
    const preset = this.#known(name);
    return preset !== null && needsPayment(preset, model);
  };

  /** Whether a model takes pictures: as its provider's list said when it was added, else by its name (D-783); null: nobody says. */
  readonly sees = (name: string, model: string): boolean | null => {
    const entry = this.#kept(name)?.models[model];
    const listedSays = typeof entry === "object" && entry !== null ? (entry as { sees?: unknown }).sees : null;
    if (typeof listedSays === "boolean") return listedSays;
    const named = model.slice(model.lastIndexOf("/") + 1);
    return this.#options.pictureModels.split(" ").some((pattern) => pattern !== "" && matches(named, pattern)) ? true : null;
  };

  /** How many tokens a model takes, where its provider or the operator's catalogue says so. */
  readonly context = (name: string, model: string): number | null => (this.#contexts[`${name}/${model}`] ??= { tokens: this.#options.store.context(name, model) }).tokens;

  /**
   * The preset of a provider JUNO knows; null for one of his. THE judgement of which it is (D-781): an entry kept under a
   * known name is that provider only where its address is that provider's own, since its key was given for its address.
   */
  #known(name: string): ProviderPreset | null {
    const preset = Object.hasOwn(this.#options.presets, name) ? (this.#options.presets[name] ?? null) : null;
    const entry = this.#kept(name);
    if (preset === null || entry === null) return preset;
    if (entry.custom === true) return null;
    const stored = URL.parse(String(entry.settings?.["baseURL"] ?? ""));
    const own = URL.parse(presetFor(preset, accountIn(preset, String(entry.settings?.["baseURL"] ?? ""))).baseURL);
    return stored !== null && own !== null && stored.origin === own.origin ? preset : null;
  }

  #kept(name: string): OpenProvider | null {
    return Object.hasOwn(this.#providers, name) ? (this.#providers[name] ?? null) : null;
  }

  #entry(name: string): OpenProvider {
    const entry = this.#kept(name);
    if (entry === null) throw new Error(`there is no ${this.#known(name)?.name ?? JSON.stringify(name)} key in JUNO`);
    return entry;
  }

  /** The key in use of a provider (D-799). */
  #keptKey(name: string): string | null {
    const entry = this.#kept(name);
    const used = entry === null ? null : keyInUse(name, entry);
    return used === null ? null : (this.key(keyName(name, used)) ?? null);
  }

  /** His keys as they are shown: never more of one than its last four characters, and nothing of a short one. */
  #keyViews(name: string): ProviderView["keys"] {
    const entry = this.#kept(name);
    if (entry === null) return [];
    const used = keyInUse(name, entry);
    return keysOf(name, entry).map(({ id, name: label }) => {
      const ref = keyName(name, id);
      const key = this.key(ref) ?? "";
      const at = this.#limits.get(ref);
      return { id, name: label, end: key.length >= 12 ? key.slice(-4) : "", using: id === used, limit: at === undefined ? null : new Date(at).toISOString() };
    });
  }

  list(): readonly ProviderView[] {
    const models = this.#options.store.models();
    const own = Object.keys(this.#providers).filter((name) => this.#known(name) === null).sort();
    return [...Object.keys(this.#options.presets).filter((name) => !own.includes(name)), ...own].map((name) => this.#view(name, models));
  }

  #view(name: string, stored: ReturnType<ProviderStore["models"]> = this.#options.store.models()): ProviderView {
    const preset = this.#known(name);
    const entry = this.#kept(name);
    const models = Object.hasOwn(stored, name) ? (stored[name] ?? []) : null;
    const address = typeof entry?.settings?.["baseURL"] === "string" ? entry.settings["baseURL"] : "";
    return {
      name,
      title: preset?.name ?? entry?.name ?? name,
      key_page: preset?.keys ?? "",
      added: models !== null,
      models: (models ?? []).map(({ model, ceiling }) => ({ engine: "open", model: `${name}/${model}`, ceiling: ceiling ?? "-" })),
      cost: preset?.cost ?? costOfAddress(address),
      note: preset?.note ?? "",
      needs: preset === null ? [] : [...(preset.account === true ? ["account" as const] : []), ...(preset.keyless === true ? [] : ["key" as const])],
      keys: this.#keyViews(name),
      own: preset === null ? { address, form: entry?.form ?? "openai", keyed: this.#keptKey(name) !== null } : null,
    };
  }

  #hold(provider: string, held: Omit<Held, "until">): ProviderOffer {
    const now = this.#options.now();
    for (const [id, other] of this.#offers) if (other.until <= now || other.provider === provider) this.#offers.delete(id);
    const offer = randomBytes(12).toString("hex");
    this.#offers.set(offer, { ...held, provider, until: now + this.#options.offerMs });
    const chosen = this.#kept(provider)?.models ?? {};
    const preset = this.#known(provider);
    const models = [...new Set([...held.models, ...(held.typed ? Object.keys(chosen) : [])])];
    return { offer, provider, title: held.kept.name, typed: held.typed, models: models.map((model) => ({ model, chosen: Object.hasOwn(chosen, model), paid: preset !== null && needsPayment(preset, model) })) };
  }

  /** The way to a model of a provider not yet kept. */
  #way(form: string, base: string, key: string | null, model: string): To {
    const entry = { form, settings: { baseURL: base, ...(key === null ? {} : { apiKey: "{env:KEY}" }) }, models: {} };
    return { ...providerWay("new", entry, () => key ?? undefined), model };
  }

  async offer(provider: string, given: string | null, account: string | null = null): Promise<ProviderOffer> {
    const known = this.#known(provider);
    if (known === null) {
      // One he added: its models are read again where it is.
      const entry = this.#entry(provider);
      // One he wrote into the providers file himself is his to change there: nothing here writes over it.
      if (entry.custom !== true) throw new Error(`nothing was saved: ${entry.name ?? provider} was written by hand in your providers file; change it there, or remove it and add it again`);
      const address = String(entry.settings?.["baseURL"] ?? "");
      return this.custom({ provider, title: entry.name ?? provider, address, ...(given === null ? {} : { key: given }), form: entry.form ?? "openai" });
    }
    const stored = String(this.#kept(provider)?.settings?.["baseURL"] ?? "");
    const id = account?.trim() ?? accountIn(known, stored);
    if (known.account === true && !ACCOUNT.test(id)) throw new Error(`nothing was saved: ${known.name} needs your account ID: 32 letters and digits, shown on its website`);
    const preset = presetFor(known, id);
    const key = preset.keyless === true ? null : (given ?? this.#keptKey(provider));
    if (preset.keyless !== true && key === null) this.#entry(provider);
    const refused = key === null ? null : keyRefusal(key);
    if (refused !== null) throw new Error(`nothing was saved: ${refused}`);
    const checked: KeyCheck = await checkKey(preset, key ?? "", this.#options.call);
    if (!checked.ok) throw new Error(`nothing was saved: ${preset.name}: ${checked.detail}${preset.keyless === true ? ". Is it running on this computer?" : ""}`);
    const models = offeredModels(provider, preset, checked.models);
    if (models === null) throw new Error(`nothing was saved: ${preset.name} accepted the key, but its list of models could not be read`);
    if (models.length === 0) throw new Error(`nothing was saved: ${preset.name} ${preset.keyless === true ? "has no model loaded that JUNO can use" : "accepted the key, but offers it no model JUNO can use"}`);
    if (preset.public_list === true && given !== null) {
      const tried = await this.#options.trial(this.#way(preset.form, preset.baseURL, key, models[0] ?? ""));
      if (tried.status !== null && preset.refused.includes(tried.status)) throw new Error(`nothing was saved: ${preset.name}: it refused your key (HTTP ${String(tried.status)})`);
    }
    return this.#hold(provider, { kept: { name: preset.name, form: preset.form, baseURL: preset.baseURL }, mine: given === null, key, models, typed: false, contexts: listedContexts(preset, checked.models), sight: listedSight(preset, checked.models) });
  }

  async custom(input: CustomProvider): Promise<ProviderOffer> {
    const title = input.title.trim();
    if (title === "" || title.length > 60) throw new Error("nothing was saved: give it a name (up to 60 characters)");
    const typed = typedAddress(input.address);
    if ("refused" in typed) throw new Error(`nothing was saved: ${typed.refused}`);
    const before = input.provider === undefined ? null : this.#entry(input.provider);
    if (before !== null && before.custom !== true && this.#known(input.provider ?? "") === null) throw new Error(`nothing was saved: ${before.name ?? title} was written by hand in your providers file; change it there, or remove it and add it again`);
    if (input.provider !== undefined && this.#known(input.provider) !== null) throw new Error("nothing was saved: that provider is one JUNO knows; change its key instead");
    const id = input.provider ?? providerId(title, (each) => Object.hasOwn(this.#options.presets, each) || Object.hasOwn(this.#providers, each));
    let key = input.key ?? null;
    if (key === null && before !== null && input.provider !== undefined) {
      const kept = this.#keptKey(input.provider);
      // A kept key goes to the address it was given for alone: for another one he types it again.
      if (kept !== null && URL.parse(String(before.settings?.["baseURL"] ?? ""))?.origin !== new URL(typed.address).origin) throw new Error("nothing was saved: the address changed, so type the key again: JUNO sends a key only to the address it was given for");
      key = kept;
    }
    const refused = key === null ? null : keyRefusal(key);
    if (refused !== null) throw new Error(`nothing was saved: ${refused}`);
    if (input.form !== undefined && !TRIED_FORMS.includes(input.form)) throw new Error(`nothing was saved: JUNO does not know the form ${JSON.stringify(input.form)}`);
    const forms = input.form === undefined ? TRIED_FORMS : [input.form];
    const looked = await look(typed.address, forms, key ?? "", this.#options.call, unreached);
    const hold = (form: string, baseURL: string, models: readonly string[], isTyped: boolean, contexts: Readonly<Record<string, number>> = {}, sight: Readonly<Record<string, boolean>> = {}): ProviderOffer => this.#hold(id, { kept: { name: title, form, baseURL, custom: true }, mine: input.key === undefined, key, models, typed: isTyped, contexts, sight });
    if (looked.found !== null) {
      const { form, base, models } = looked.found;
      const usable = models.filter((model) => modelNamed(id, model.id));
      return hold(form, base, [...new Set(usable.map((model) => model.id))].sort((a, b) => a.localeCompare(b)), false, Object.fromEntries(usable.flatMap((model) => (model.context === null ? [] : [[model.id, model.context]]))), Object.fromEntries(usable.flatMap((model) => (model.sees === null ? [] : [[model.id, model.sees]]))));
    }
    if (looked.unreached !== null) throw new Error(`nothing was saved: ${title}: ${looked.unreached}`);
    if (looked.refused !== null) throw new Error(`nothing was saved: ${title}: ${looked.refused}`);
    // No list there. With a model he names, each form is asked for it, and the one that answers is kept.
    const model = input.model?.trim() ?? "";
    // Where it is kept already at this address, it stays there; a new one stands below its version's folder.
    if (model === "") return hold(forms[0] ?? "openai", before?.settings?.["baseURL"] === typed.address ? typed.address : (basesFor(forms[0] ?? "openai", typed.address).at(-1) ?? typed.address), [], true);
    if (!modelNamed(id, model)) throw new Error(`nothing was saved: ${JSON.stringify(model)} is not a model name (letters, digits and . _ : / @ + - only)`);
    let first: Trial | null = null;
    for (const form of forms) {
      for (const base of before?.settings?.["baseURL"] === typed.address ? [typed.address] : basesFor(form, typed.address)) {
        const tried = await this.#options.trial(this.#way(form, base, key, model));
        // It answered in this form, whatever it said of tools, of payment or of its limits.
        if (tried.ok || ["no_tool", "quota", "payment", "busy"].includes(tried.kind ?? "")) return hold(form, base, [model], true);
        first ??= tried;
      }
    }
    throw new Error(`nothing was saved: ${title}: ${first?.detail ?? "it did not answer"}`);
  }

  add(offer: string, models: readonly string[]): ProviderView {
    const held = this.#offers.get(offer);
    if (held === undefined || held.until <= this.#options.now()) {
      this.#offers.delete(offer);
      throw new Error("nothing was saved: that check has run out; choose the provider and paste the key again");
    }
    const strange = models.find((model) => !held.typed && !held.models.includes(model));
    if (strange !== undefined) throw new Error(`nothing was saved: ${JSON.stringify(strange)} is not one of the models offered`);
    // Another key in the place of the one in use: what was known of its limit was the other's.
    const before = this.#keptKey(held.provider);
    // A kept key goes to the address it was given for alone (D-781): if the address moved, or the provider went, since
    // this offer was made, what it holds is of another time, and nothing of it is saved.
    const origin = (address: unknown): string | null => URL.parse(String(address ?? ""))?.origin ?? null;
    if (held.mine === true && held.key !== null && origin(this.#kept(held.provider)?.settings?.["baseURL"]) !== origin(held.kept.baseURL)) throw new Error("nothing was saved: this provider was changed meanwhile; check it again");
    // With no key typed for this offer, the one in use NOW is kept: he may have chosen another since (D-799).
    const key = held.mine === true && held.key !== null ? (before ?? held.key) : held.key;
    this.#options.store.save(held.provider, held.kept, key, [...new Set(models.map((model) => model.trim()))], this.#options.ceiling, true, held.contexts, held.sight);
    const used = this.#options.store.providers().providers[held.provider];
    const id = used === undefined ? null : keyInUse(held.provider, used);
    if (id !== null && before !== key) this.#limits.delete(keyName(held.provider, id));
    this.#offers.delete(offer);
    this.#read();
    this.#options.changed();
    return this.#view(held.provider);
  }

  async test(provider: string, model: string | null = null): Promise<{ readonly ok: boolean; readonly detail: string }> {
    const entry = this.#entry(provider);
    const known = this.#known(provider);
    if (known !== null && known.keyless !== true) {
      const preset = presetFor(known, accountIn(known, String(entry.settings?.["baseURL"] ?? "")));
      const { ok, detail }: Omit<ProviderReach, "name"> = await checkKey(preset, this.#keptKey(provider) ?? "", this.#options.call);
      if (!ok) return { ok, detail };
    }
    const names = Object.keys(entry.models);
    const asked = model ?? names.find((name) => !this.paid(provider, name)) ?? names[0] ?? "";
    if (!Object.hasOwn(entry.models, asked)) throw new Error(`there is no model ${JSON.stringify(asked)} of this provider in JUNO`);
    const { ok, detail } = await this.#options.trial({ ...providerWay(provider, entry, this.key), model: asked });
    return { ok, detail };
  }

  /** A key put where its name belongs would be shown whole: refused. */
  #nameHoldsKey(name: string, typed = ""): boolean {
    return [typed, ...Object.values(this.#keys)].some((key) => key !== "" && (name === key || (key.length >= 12 && name.includes(key))));
  }

  async addKey(provider: string, name: string, key: string): Promise<ProviderView> {
    const entry = this.#entry(provider);
    const known = this.#known(provider);
    if (known?.keyless === true || keysOf(provider, entry).length === 0) throw new Error("nothing was saved: it is asked without a key JUNO keeps");
    const label = name.trim();
    const typed = key.trim();
    if (this.#nameHoldsKey(label, typed)) throw new Error("nothing was saved: that name holds a key; give it a name of your own");
    const refused = keyNameRefusal(label, keysOf(provider, entry)) ?? keyRefusal(typed) ?? (keysOf(provider, entry).some(({ id }) => this.key(keyName(provider, id)) === typed) ? "you have that key already" : null);
    if (refused !== null) throw new Error(`nothing was saved: ${refused}`);
    const title = known?.name ?? entry.name ?? provider;
    if (known !== null) {
      const checked = await checkKey(presetFor(known, accountIn(known, String(entry.settings?.["baseURL"] ?? ""))), typed, this.#options.call);
      if (!checked.ok) throw new Error(`nothing was saved: ${title}: ${checked.detail.replaceAll(typed, "(the key)")}`);
    }
    // Where a list answers anyone, or he described it himself, only a question shows whether it takes the key.
    if (known === null || known.public_list === true) {
      const model = Object.keys(entry.models).find((each) => !this.paid(provider, each)) ?? Object.keys(entry.models)[0] ?? "";
      const way = providerWay(provider, { ...entry, settings: { ...entry.settings, apiKey: "{env:KEY}" } }, () => typed);
      const tried = await this.#options.trial({ ...way, model });
      if (tried.kind === "sign_in" || (tried.status !== null && (known?.refused ?? [401, 403]).includes(tried.status))) throw new Error(`nothing was saved: ${title}: it refused your key (HTTP ${String(tried.status)})`);
      if (!tried.ok && tried.status === null) throw new Error(`nothing was saved: ${title}: ${tried.detail.replaceAll(typed, "(the key)")}`);
    }
    this.#options.store.addKey(provider, label, typed);
    this.#read();
    return this.#view(provider);
  }

  useKey(provider: string, key: number): ProviderView {
    this.#entry(provider);
    this.#options.store.useKey(provider, key);
    this.#read();
    return this.#view(provider);
  }

  renameKey(provider: string, key: number, name: string): ProviderView {
    this.#entry(provider);
    if (this.#nameHoldsKey(name)) throw new Error("nothing was saved: that name holds a key; give it a name of your own");
    this.#options.store.renameKey(provider, key, name.trim());
    this.#read();
    return this.#view(provider);
  }

  removeKey(provider: string, key: number): ProviderView {
    this.#entry(provider);
    this.#options.store.removeKey(provider, key);
    this.#limits.delete(keyName(provider, key));
    this.#read();
    return this.#view(provider);
  }

  remove(provider: string): void {
    for (const { id } of keysOf(provider, this.#entry(provider))) this.#limits.delete(keyName(provider, id));
    this.#options.store.remove(provider);
    for (const [id, held] of this.#offers) if (held.provider === provider) this.#offers.delete(id);
    this.#read();
    this.#options.changed();
  }
}
