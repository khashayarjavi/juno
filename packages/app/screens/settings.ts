import { type Opened, dialog } from "./dialog.js";
import { type Child, fill, h } from "./dom.js";
import { openKeys } from "./keys.js";
import { Refused } from "./link.js";
import { button, problem } from "./parts.js";
import type { State } from "./state.js";

/** The steps of the text's size offered here; the parameter takes any size in its range. */
const SIZES = [0.9, 1, 1.15, 1.3, 1.5] as const;

/** The app's own settings. Each choice is kept at once: there is nothing to save. */
export function openSettings(state: State): Opened {
  const holder = h("div", { class: "settings" });
  const said = h("div", { aria: { live: "polite" } });
  const set = async (id: string, value: unknown): Promise<void> => {
    try {
      await state.set(id, value);
      fill(said);
      show();
      holder.querySelector<HTMLElement>(`[name="${id}"]:checked, select[name="${id}"]`)?.focus();
    } catch (error) {
      if (error instanceof Refused) fill(said, problem(state.words, error));
    }
  };
  const choice = (id: string, label: string, options: readonly { readonly value: string | number; readonly words: Child }[], chosen: string | number, look = "choice"): HTMLElement =>
    h("fieldset", {}, h("legend", {}, label), h("div", { class: look }, options.map(({ value, words }) => h("label", {}, h("input", { type: "radio", name: id, value: String(value), checked: value === chosen, on: { change: () => void set(id, value) } }), h("span", {}, words)))));
  const show = (): void => {
    const { words, settings } = state;
    const language = h("select", { id: "language", name: "app.language", on: { change: () => void set("app.language", language.value) } }, h("option", { value: "system" }, words.text("settings.language.system")), state.languages.map(({ code, name }) => h("option", { value: code, lang: code }, name)));
    language.value = settings.language;
    fill(
      holder,
      h("div", { class: "field" }, h("label", { for: "language" }, words.text("settings.language")), language),
      choice("app.theme", words.text("settings.theme"), (["system", "light", "dark"] as const).map((value) => ({ value, words: words.text(`settings.theme.${value}`) })), settings.theme),
      choice("app.text_scale", words.text("settings.size"), SIZES.map((value) => ({ value, words: words.percent(value) })), settings.text_scale),
      choice("app.view", words.text("settings.view"), (["calm", "control"] as const).map((value) => ({ value, words: words.text(`settings.view.${value}`) })), settings.view),
      choice("app.opens_on", words.text("settings.opens_on"), (["last_conversation", "new_conversation"] as const).map((value) => ({ value, words: words.text(`settings.opens_on.${value}`) })), settings.opens_on),
    );
    if (levels.length > 0) holder.append(choice("app.project_trust", words.text("settings.project_trust"), levels.map((name) => ({ value: name, words: words.has(`trust.${name}`) ? words.text(`trust.${name}`) : name })), settings.project_trust, "choice stacked"));
    holder.append(h("div", { class: "field" }, h("p", { class: "caption" }, words.say("settings.models")), button("plain", words.say("keys"), keys, { icon: "key", id: "open-keys" })));
    const title = opened?.element.querySelector("#dialog-title");
    if (title !== null && title !== undefined) fill(title, words.text("settings"));
  };
  let opened: Opened | null = null;
  const keys = (): void => {
    opened?.close();
    openKeys(state);
  };
  /** What JUNO may do in a folder he adds: the service's own levels, once it says them. */
  let levels: readonly string[] = [];
  void state.link.ask<readonly { readonly name: string }[]>("grants.levels").then((all) => {
    levels = all.map(({ name }) => name);
    show();
  }, () => undefined);
  show();
  opened = dialog(state.words, state.words.text("settings"), [state.settingsRefused !== null && problem(state.words, new Refused({ code: "settings", message: state.settingsRefused })), holder, said]);
  return opened;
}
