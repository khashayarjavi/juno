import type { ProviderOffer, ProviderView } from "../../service/src/index.js";
import { type Opened, dialog } from "./dialog.js";
import { type Child, fill, h } from "./dom.js";
import { Refused } from "./link.js";
import { MANY, costOf, search } from "./models.js";
import { button, problem, waiting } from "./parts.js";
import { openSignIn } from "./sign-in.js";
import type { State } from "./state.js";

/**
 * His keys (3B.3): which providers have one, and the way to give, check, change and remove it. A key goes one way: from
 * the field to the service, which keeps it. The field is emptied as it goes, and nothing here can show it again.
 */
export function openKeys(state: State): Opened {
  const { words, link } = state;
  const holder = h("div", { class: "keys" });

  /** Does one thing with the service, and shows what `then` makes of it, or `otherwise` with why not. */
  const attempt = async <T>(doing: () => Promise<T>, then: (answer: T) => void, otherwise: (why: HTMLElement) => void): Promise<void> => {
    fill(holder, waiting(words.text("loading"), ["line", "short", "line"]));
    try {
      then(await doing());
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      otherwise(problem(words, error));
    }
  };
  const good = (key: string, provider: ProviderView): HTMLElement => h("p", { class: "note good", role: "status" }, words.say(key, { provider: provider.title }));
  const back = (): HTMLButtonElement => button("quiet", words.say("back"), () => list());

  /** His Claude account, where this JUNO has Claude: it takes Claude Code a moment to say. */
  const claude = h("div", { class: "field" });
  const account = async (): Promise<void> => {
    const { signed_in } = await link.ask<{ signed_in: boolean | null }>("app.claude");
    if (signed_in !== null) fill(claude, h("ul", { class: "files" }, h("li", {}, h("span", { class: "strong" }, "Claude"), h("span", { class: "caption" }, words.say(signed_in ? "claude.in" : "claude.out")), !signed_in && button("plain", words.say("claude.sign_in"), () => {
      opened.close();
      openSignIn(state, () => void openKeys(state));
    }))));
  };

  const list = (said: Child = null): void =>
    void attempt(
      () => link.ask<{ providers: readonly ProviderView[] }>("providers.list"),
      ({ providers }) => {
        fill(
          holder,
          said,
          claude,
          h("p", { class: "soft" }, words.say("keys.says")),
          providers.length === 0 && h("p", { class: "soft" }, words.say("keys.none")),
          h("ul", { class: "files" }, providers.map((provider) => h("li", {}, h("span", { class: "strong" }, h("bdi", {}, provider.title)), h("span", { class: "caption" }, provider.added ? words.count("keys.models", provider.models.length) : null), provider.added ? button("plain", words.say("keys.open"), () => one(provider)) : button("plain", words.say("keys.add"), () => give(provider))))),
        );
        holder.querySelector<HTMLElement>("button")?.focus();
      },
      (why) => fill(holder, why),
    );

  /** A provider that has a key: what can be done with it. */
  const one = (provider: ProviderView, said: Child = null): void => {
    const again = (why: Child): void => one(provider, why);
    fill(
      holder,
      h("h3", {}, h("bdi", {}, provider.title)),
      said,
      h("p", { class: "soft" }, words.say("keys.kept")),
      h("div", { class: "actions" },
        button("main", words.say("keys.choose"), () => void attempt(() => link.ask<ProviderOffer>("providers.offer", { provider: provider.name }), (offer) => choose(provider, offer), again)),
        button("plain", words.say("keys.test"), () => void attempt(() => link.ask<{ ok: boolean; detail: string }>("providers.test", { provider: provider.name }), ({ ok, detail }) => again(ok ? good("keys.works", provider) : problem(words, new Refused({ code: "key", message: detail }))), again)),
        button("plain", words.say("keys.replace"), () => give(provider)),
      ),
      h("div", { class: "actions" }, back(), button("danger", words.say("keys.remove"), () => sure(provider))),
    );
    holder.querySelector<HTMLElement>("button")?.focus();
  };

  const sure = (provider: ProviderView): void => {
    const keep = button("main", words.say("keys.keep"), () => one(provider));
    fill(
      holder,
      h("p", { class: "strong" }, words.say("keys.remove.sure", { provider: provider.title })),
      h("p", { class: "soft" }, words.say("keys.remove.says")),
      h("div", { class: "actions" }, keep, button("danger", words.say("keys.remove"), () => void attempt(() => link.ask("providers.remove", { provider: provider.name }), () => list(good("keys.removed", provider)), (why) => one(provider, why)))),
    );
    keep.focus();
  };

  const give = (provider: ProviderView, said: Child = null): void => {
    const field = h("input", { type: "password", id: "key", autocomplete: "new-password", spellcheck: "false", dir: "ltr", on: { input: () => void (check.disabled = field.value.trim() === ""), keydown: (event) => void (event.key === "Enter" && check.click()) } });
    const check = button("main", words.say("keys.check"), () => {
      const key = field.value.trim();
      field.value = "";
      if (key !== "") void attempt(() => link.ask<ProviderOffer>("providers.offer", { provider: provider.name, key }), (offer) => choose(provider, offer), (why) => give(provider, why));
    }, { disabled: true });
    fill(
      holder,
      h("h3", {}, h("bdi", {}, provider.title)),
      said,
      h("ol", { class: "steps" }, h("li", {}, h("p", {}, words.say("keys.make", { provider: provider.title })), button("plain", words.say("keys.page"), () => void link.ask("app.open_link", { address: provider.key_page }).catch(() => undefined), { icon: "link" }), h("p", { class: "caption", dir: "ltr" }, provider.key_page)), h("li", {}, h("label", { for: "key" }, words.say("keys.paste")), field, h("p", { class: "caption" }, words.say("keys.unseen")))),
      h("div", { class: "actions" }, back(), check),
    );
    field.focus();
  };

  const choose = (provider: ProviderView, { offer, models }: ProviderOffer): void => {
    const boxes = models.map(({ model, chosen, paid }) => {
      const box = h("input", { type: "checkbox", checked: chosen, value: model, on: { change: () => count() } });
      return { box, row: h("li", { data: { find: model.toLowerCase() } }, h("label", {}, box, h("bdi", {}, model), costOf(words, true, paid))) };
    });
    const picked = (): string[] => boxes.filter(({ box }) => box.checked).map(({ box }) => box.value);
    const use = button("main", "", () => void attempt(() => link.ask<ProviderView>("providers.add", { offer, models: picked() }), () => list(good("keys.ready", provider)), (why) => give(provider, why)));
    const count = (): void => {
      use.disabled = picked().length === 0;
      fill(use, h("span", {}, picked().length === 0 ? words.say("keys.use.none") : words.count("keys.use", picked().length)));
    };
    count();
    fill(
      holder,
      h("p", { class: "strong" }, words.say("keys.which", { provider: provider.title })),
      models.length > MANY && search(words.text("models.search"), () => boxes.map(({ row }) => row)),
      h("ul", { class: "ticks" }, boxes.map(({ row }) => row)),
      h("p", { class: "note" }, words.say("cost.free.says")),
      h("div", { class: "actions" }, back(), use),
    );
    holder.querySelector<HTMLElement>("input")?.focus();
  };

  const opened = dialog(words, words.text("keys"), [holder], { class: "tall" });
  list();
  account().catch((error: unknown) => {
    if (!(error instanceof Refused)) throw error;
  });
  return opened;
}
