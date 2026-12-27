import type { ProviderView, SessionView } from "../../service/src/index.js";
import { type Opened, dialog } from "./dialog.js";
import { type Child, fill, h } from "./dom.js";
import { icon } from "./icons.js";
import { openKeys } from "./keys.js";
import { type Link, Refused } from "./link.js";
import { button, problem, waiting } from "./parts.js";
import type { State } from "./state.js";
import type { Words } from "./words.js";

/** A model as `models.list` gives it (D-1009). */
type Listed = { readonly engine: string; readonly model: string; readonly files?: boolean; readonly sees?: boolean | null; readonly picks: { readonly parameter: string; readonly values: readonly string[]; readonly now: string } | null; readonly paid: boolean; readonly refusal: string | null };

/** One thing he can choose: a model, or one of those an engine offers behind a single name. */
export type Choice = {
  readonly engine: string;
  readonly model: string;
  readonly pick: { readonly parameter: string; readonly value: string } | null;
  /** Whether a new conversation on this model has this pick when he says nothing. */
  readonly usual: boolean;
  /** The provider that serves it with a key of his; null for one that needs none in JUNO. */
  readonly provider: ProviderView | null;
  readonly paid: boolean;
  /** Why the service would refuse it here, or null. */
  readonly refusal: string | null;
  /** Whether it takes files at all, and whether it sees pictures (null: nobody knows). */
  readonly files: boolean;
  readonly sees: boolean | null;
};

/** What to ask the service for, to begin a conversation on a choice or to go on with it. */
export const asked = ({ engine, model, pick }: Choice): Readonly<Record<string, unknown>> => ({ engine, model, ...(pick === null ? {} : { values: { [pick.parameter]: pick.value } }) });

/** Every choice there is, for a project: the service's list, each pick a choice of its own. */
export async function readChoices(link: Link, project: string): Promise<readonly Choice[]> {
  const [models, { providers }] = await Promise.all([link.ask<readonly Listed[]>("models.list", { project }), link.ask<{ providers: readonly ProviderView[] }>("providers.list")]);
  return models.flatMap(({ engine, model, picks, paid, refusal, files = false, sees = null }): readonly Choice[] => {
    const provider = providers.find((each) => each.models.some((one) => one.engine === engine && one.model === model)) ?? null;
    const choice = { engine, model, provider, paid, refusal, files, sees };
    return picks === null ? [{ ...choice, pick: null, usual: true }] : picks.values.map((value) => ({ ...choice, pick: { parameter: picks.parameter, value }, usual: value === picks.now }));
  });
}

/** The choice a conversation runs on, by the session's own values in force; null when it is not among these. */
export const inUse = (choices: readonly Choice[], { engine, model, effective }: Pick<SessionView, "engine" | "model" | "effective">): Choice | null =>
  choices.find((choice) => choice.engine === engine && choice.model === model && (choice.pick === null || (effective[choice.pick.parameter] as { readonly value?: unknown } | undefined)?.value === choice.pick.value)) ?? null;
/** The one of these that is what `chosen` was, or null. */
export const same = (choices: readonly Choice[], chosen: Choice): Choice | null => choices.find(({ engine, model, pick }) => engine === chosen.engine && model === chosen.model && pick?.value === chosen.pick?.value) ?? null;

/** THE name he sees for a choice: a pick by its own words, a provider's model without the provider's name before it. */
export function nameOf(words: Words, { model, pick, provider }: Choice): string {
  if (pick !== null) return words.has(`pick.${pick.value}`) ? words.text(`pick.${pick.value}`) : `${model} ${pick.value}`;
  return provider !== null && model.startsWith(`${provider.name}/`) ? model.slice(provider.name.length + 1) : model;
}

/** From how many choices on a list is searched. */
export const MANY = 8;

/** A field that narrows the list under it to what holds every word he writes. */
export function search(label: string, list: () => Iterable<HTMLElement>): HTMLElement {
  const field: HTMLInputElement = h("input", {
    type: "search",
    placeholder: label,
    aria: { label },
    autocomplete: "off",
    spellcheck: "false",
    on: {
      input: () => {
        const wanted = field.value.toLowerCase().split(/\s+/);
        for (const each of list()) each.hidden = !wanted.every((word) => (each.dataset["find"] ?? "").includes(word));
      },
    },
  });
  return field;
}

/** The window to choose a model in (B-574). `take` does what the choice is for; the window closes once it is done, and stays with the reason when it is refused. */
export function openModels(state: State, project: string, now: (choices: readonly Choice[]) => Choice | null, take: (choice: Choice) => Promise<void>, warning: Child = null): Opened {
  const { words, link } = state;
  const said = h("div", { aria: { live: "polite" } });
  const holder = h("div", { class: "models" });
  /** He chose one: he goes on writing where he was. */
  let chosen = false;
  const opened = dialog(words, words.text("models"), [warning !== null && h("p", { class: "soft" }, warning), said, holder], { class: "tall", closed: () => void (chosen && document.querySelector<HTMLElement>("main textarea")?.focus()) });
  const keys = (): void => {
    opened.close();
    openKeys(state);
  };

  const row = (choice: Choice, current: boolean): HTMLElement => {
    const name = nameOf(words, choice);
    const says = choice.pick === null ? null : `pick.${choice.pick.value}.says`;
    const press = async (): Promise<void> => {
      if (current) return opened.close();
      const buttons = holder.querySelectorAll("button");
      for (const each of buttons) each.disabled = true;
      fill(said);
      try {
        await take(choice);
        chosen = true;
        opened.close();
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        fill(said, problem(words, error));
        for (const each of buttons) each.disabled = each.dataset["refused"] === "yes";
      }
    };
    return h(
      "li",
      { data: { find: `${name} ${choice.provider?.title ?? ""} ${choice.model}`.toLowerCase() } },
      h(
        "button",
        { type: "button", class: "option", disabled: choice.refusal !== null, data: { refused: choice.refusal === null ? undefined : "yes" }, aria: { current: current ? "true" : undefined }, on: { click: () => void press() } },
        h("span", { class: "title" }, h("bdi", {}, name)),
        says !== null && words.has(says) && h("span", { class: "caption" }, words.say(says)),
        choice.refusal !== null && h("span", { class: "caption", dir: "auto" }, choice.refusal),
        costOf(words, choice.provider?.cost ?? null, choice.paid),
        current && [icon("check"), h("span", { class: "unseen" }, words.say("models.now"))],
      ),
    );
  };

  const show = async (): Promise<void> => {
    let choices: readonly Choice[];
    try {
      choices = await readChoices(link, project);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return fill(holder, problem(words, error));
    }
    const current = now(choices);
    // Those that need no key of his first, then each provider's; within each, the order the service gives.
    const groups = [null, ...new Set(choices.map(({ provider }) => provider).filter((provider) => provider !== null))].map((provider) => ({ provider, mine: choices.filter((choice) => choice.provider === provider) })).filter(({ mine }) => mine.length > 0);
    fill(
      holder,
      choices.length > MANY && search(words.text("models.search"), () => holder.querySelectorAll<HTMLElement>("li")),
      choices.length === 0 && h("p", { class: "soft" }, words.say("models.none")),
      groups.map(({ provider, mine }) => h("section", {}, provider !== null && h("h3", {}, h("bdi", {}, provider.title)), h("ul", {}, mine.map((choice) => row(choice, choice === current))))),
      choices.some(({ provider, paid }) => provider?.cost === "free" && !paid) && h("p", { class: "note" }, words.say("cost.free.says")),
      h("div", { class: "actions" }, button(choices.length === 0 ? "main" : "quiet", words.say("models.more"), keys, { icon: "plus" })),
    );
    (holder.querySelector<HTMLElement>('[aria-current="true"]') ?? holder.querySelector<HTMLElement>("input, button"))?.focus();
  };
  fill(holder, waiting(words.text("loading"), ["line", "short", "line", "short"]));
  void show();
  return opened;
}

/** What a model costs, as far as JUNO knows (D-780): free only where its provider's own terms say so, his own computer, or that it needs payment. Of the others the service says nothing, nor does the app. */
export function costOf(words: Words, cost: ProviderView["cost"] | null, paid: boolean): HTMLElement | null {
  if (paid || cost === "paid") return h("span", { class: "tag paid" }, words.say("cost.paid"));
  return cost === "free" || cost === "own" ? h("span", { class: "tag free" }, words.say(`cost.${cost}`)) : null;
}
