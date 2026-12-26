import type { ProviderOffer, ProviderView, ServiceClient } from "../../service/src/index.js";
import type { TuiConfig, Words } from "./config.js";
import type { Lines } from "./lines.js";
import type { Painter } from "./render.js";

/**
 * `/keys` (the director's ruling of 2026-12-22 item 2; D-594, D-595): the operator's AI providers and their keys, from
 * the project list and inside a project. Numbered lists only: no provider's or model's name is ever typed. Everything it
 * shows and does is the service's (`providers.*`); the key he pastes goes to the service in one request and nowhere
 * else: it is not echoed, not printed and not kept here.
 */

type Say = (role: Parameters<Painter["say"]>[0], word: keyof Words, values?: Readonly<Record<string, string | number>>) => void;

class Refused extends Error {}

const wordsOf = (text: string): string[] => text.trim().split(/[\s,]+/).filter((word) => word !== "");

export async function manageKeys(client: ServiceClient, config: TuiConfig, painter: Painter, write: (line: string) => void, lines: Lines): Promise<void> {
  const say: Say = (role, word, values = {}) => write(painter.say(role, word, values));
  const call = async <T>(op: string, args: Record<string, unknown> = {}): Promise<T> => {
    const answer = await client.request(op, args);
    if (answer["ok"] === true) return answer["result"] as T;
    const error = answer["error"] as { message?: unknown } | undefined;
    say("error", "refused", { why: typeof error?.message === "string" ? error.message : "no reason given" });
    throw new Refused();
  };
  /** One of `count` numbers, or null to go back. */
  const pick = async (count: number): Promise<number | null> => {
    for (;;) {
      const typed = ((await lines.answer(config.commands)) ?? "").trim();
      if (typed === "") return null;
      const number = /^[0-9]{1,6}$/.test(typed) ? Number(typed) : 0;
      if (number >= 1 && number <= count) return number - 1;
      say("error", "keys_number", { count });
    }
  };

  /** The models he picks from the provider's own list, a page at a time; null to go back. */
  const pickModels = async (offer: ProviderOffer): Promise<string[] | null> => {
    let shown = 0;
    const page = (): void => {
      const from = shown;
      shown = Math.min(offer.models.length, shown + config.page);
      offer.models.slice(from, shown).forEach((model, index) => {
        say("text", model.chosen ? "keys_model_chosen" : "keys_model", { number: from + index + 1, model: model.model });
        if (model.paid) say("park", "keys_model_paid");
      });
      if (shown < offer.models.length) say("dim", "keys_more", { left: offer.models.length - shown, more: config.keys.more });
      say("text", "keys_pick_models");
    };
    page();
    for (;;) {
      const typed = wordsOf((await lines.answer(config.commands)) ?? "");
      if (typed.length === 0) return null;
      if (typed.length === 1 && typed[0] === config.keys.more && shown < offer.models.length) {
        page();
        continue;
      }
      const numbers = typed.map((word) => (/^[0-9]{1,6}$/.test(word) ? Number(word) : 0));
      if (numbers.every((number) => number >= 1 && number <= shown)) return [...new Set(numbers)].map((number) => offer.models[number - 1]?.model ?? "");
      say("error", "keys_number", { count: shown });
    }
  };

  /** A key (pasted, or the one JUNO keeps) checked with the provider, then the models, then saved. */
  const setUp = async (provider: ProviderView, pasted: boolean): Promise<void> => {
    let key: string | null = null;
    let account: string | null = null;
    if (!provider.added && provider.needs.includes("account")) {
      say("text", "keys_account", { provider: provider.title, page: provider.key_page });
      account = ((await lines.answer(config.commands)) ?? "").trim();
      if (account === "") return;
    }
    // A server on this computer needs no key: it is only asked for its models.
    if (pasted && (provider.needs.includes("key") || provider.own?.keyed === true)) {
      say("text", "keys_paste", { provider: provider.title, page: provider.key_page });
      key = ((await lines.secret()) ?? "").trim();
      if (key === "") return;
    }
    say("dim", "keys_checking", { provider: provider.title });
    const offer = await call<ProviderOffer>("providers.offer", { provider: provider.name, ...(key === null ? {} : { key }), ...(account === null ? {} : { account }) });
    say("text", key === null ? "keys_models" : "keys_checked", { provider: provider.title, count: offer.models.length });
    const models = await pickModels(offer);
    if (models === null) {
      say("text", "keys_nothing_saved");
      return;
    }
    const saved = await call<ProviderView>("providers.add", { offer: offer.offer, models });
    say("allow", "keys_saved", { provider: saved.title, models: saved.models.map((held) => held.model).join(", ") });
  };

  const one = async (provider: ProviderView): Promise<void> => {
    if (!provider.added) return setUp(provider, true);
    const choices = ["keys_do_models", "keys_do_replace", "keys_do_test", "keys_do_remove"] as const;
    say("heading", "keys_provider", { provider: provider.title });
    choices.forEach((word, index) => say("text", word, { number: index + 1, provider: provider.title }));
    say("text", "keys_choose");
    const chosen = await pick(choices.length);
    if (chosen === 0) return setUp(provider, false);
    if (chosen === 1) return setUp(provider, true);
    if (chosen === 2) {
      say("dim", "keys_checking", { provider: provider.title });
      const tested = await call<{ ok: boolean; detail: string }>("providers.test", { provider: provider.name });
      say(tested.ok ? "allow" : "error", "keys_tested", { provider: provider.title, detail: tested.detail });
    }
    if (chosen === 3) {
      say("park", "keys_remove_sure", { provider: provider.title });
      if ((await pick(1)) === null) return say("text", "keys_kept", { provider: provider.title });
      await call("providers.remove", { provider: provider.name });
      say("allow", "keys_removed", { provider: provider.title });
    }
  };

  for (;;) {
    let listed: { providers: ProviderView[] };
    try {
      listed = await call<{ providers: ProviderView[] }>("providers.list");
    } catch (error: unknown) {
      if (error instanceof Refused) return;
      throw error;
    }
    say("heading", "keys_heading");
    listed.providers.forEach((provider, index) => {
      say("text", provider.added ? "keys_added" : "keys_not_added", { number: index + 1, provider: provider.title });
      for (const held of provider.models) say("dim", "keys_held_model", { model: held.model, ceiling: held.ceiling });
    });
    say("text", "keys_choose");
    const chosen = await pick(listed.providers.length);
    const provider = chosen === null ? undefined : listed.providers[chosen];
    if (provider === undefined) return;
    try {
      await one(provider);
    } catch (error: unknown) {
      if (!(error instanceof Refused)) throw error;
    }
  }
}
