import type { ProviderOffer, ProviderView } from "../../service/src/index.js";
import { type Opened, dialog } from "./dialog.js";
import { type Child, fill, h } from "./dom.js";
import { icon } from "./icons.js";
import { Refused } from "./link.js";
import { MANY, costOf, search } from "./models.js";
import { button, problem, waiting } from "./parts.js";
import { openSignIn } from "./sign-in.js";
import type { State } from "./state.js";
import type { Words } from "./words.js";

type Kept = ProviderView["keys"][number];

/** What is said of one of his keys (D-799): its last four characters and no more, and when it reached its limit. */
function ofKey(words: Words, { end, limit }: Kept): HTMLElement[] {
  return [
    ...(end === "" ? [] : [h("span", { class: "caption", dir: "ltr" }, `…${end}`)]),
    ...(limit === null ? [] : [h("span", { class: "tag paid" }, words.say("keys.limit", { time: words.clock(limit) }))]),
  ];
}

/** A key's name: his, or its number where he gave none. */
export const calledKey = (words: Words, { id, name }: Kept): string => (name === String(id) ? words.text("keys.numbered", { number: id }) : name);

/**
 * The second click of two (D-799): which key of a provider is asked with from now on. `taken` hears of the change. The key
 * is his choice alone: nothing here or in the service chooses one for him.
 */
export function openKeyChoice(state: State, provider: ProviderView, taken: () => void): Opened {
  const { words, link } = state;
  const said = h("div", { aria: { live: "polite" } });
  const row = (key: Kept): HTMLElement =>
    h("li", {}, h(
      "button",
      {
        type: "button",
        class: "option",
        aria: { current: key.using ? "true" : undefined },
        on: {
          click: () => {
            if (key.using) return opened.close();
            for (const each of list.querySelectorAll("button")) each.disabled = true;
            fill(said);
            void link.ask("providers.key_use", { provider: provider.name, id: key.id }).then(
              () => {
                opened.close();
                taken();
              },
              (error: unknown) => {
                if (!(error instanceof Refused)) throw error;
                fill(said, problem(words, error));
                for (const each of list.querySelectorAll("button")) each.disabled = false;
              },
            );
          },
        },
      },
      h("span", { class: "title" }, h("bdi", {}, calledKey(words, key))),
      ofKey(words, key),
      key.using && [icon("check"), h("span", { class: "unseen" }, words.say("keys.in_use"))],
    ));
  const list = h("ul", {}, provider.keys.map(row));
  const opened = dialog(words, words.say("keys.switch", { provider: provider.title }), [
    h("p", { class: "soft" }, words.say("keys.switch.says")),
    said,
    h("div", { class: "models" }, list),
    h("div", { class: "actions" }, button("quiet", words.say("keys.manage"), () => {
      opened.close();
      openKeys(state);
    })),
  ]);
  list.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
  return opened;
}

/** What stands for a provider of his that JUNO does not keep yet. */
const BLANK: ProviderView = { name: "", title: "", key_page: "", added: false, models: [], cost: "unknown", note: "", needs: [], keys: [], own: null };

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
          h("ul", { class: "files" }, providers.map((provider) => h("li", {}, h("span", { class: "strong" }, h("bdi", {}, provider.title)), costOf(words, provider.cost, false), h("span", { class: "caption" }, provider.added ? words.count("keys.models", provider.models.length) : null), provider.added ? button("plain", words.say("keys.open"), () => one(provider), { label: words.text("keys.open.named", { provider: provider.title }) }) : button("plain", words.say(provider.needs.includes("key") ? "keys.add" : "keys.connect"), () => give(provider), { label: words.text(provider.needs.includes("key") ? "keys.add.named" : "keys.connect.named", { provider: provider.title }) })))),
          h("div", { class: "actions" }, button("plain", words.say("keys.another"), () => another(), { icon: "plus" })),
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
      noted(provider),
      (provider.needs.includes("key") || provider.own?.keyed === true) && h("p", { class: "soft" }, words.say("keys.kept")),
      provider.keys.length > 0 && kept(provider),
      h("div", { class: "actions" },
        button("main", words.say("keys.choose"), () => void attempt(() => link.ask<ProviderOffer>("providers.offer", { provider: provider.name }), (offer) => choose(provider, offer), again)),
        button("plain", words.say("keys.test"), () => tried(provider, null, again)),
        provider.own !== null ? button("plain", words.say("keys.change"), () => another(provider)) : provider.needs.includes("key") && button("plain", words.say(provider.keys.length > 1 ? "keys.replace.used" : "keys.replace"), () => give(provider)),
      ),
      h("div", { class: "actions" }, back(), button("danger", words.say(provider.keys.length > 1 ? "keys.remove.all" : "keys.remove"), () => sure(provider))),
    );
    holder.querySelector<HTMLElement>("button")?.focus();
  };

  /** His keys of a provider (D-799): which is in use, and another to add, name or delete. */
  const kept = (provider: ProviderView): HTMLElement => {
    const does = (op: "providers.key_use" | "providers.key_remove", args: Record<string, unknown>): void => void attempt(() => link.ask<ProviderView>(op, { provider: provider.name, ...args }), (now) => one(now), (why) => one(provider, why));
    return h(
      "div",
      { class: "field" },
      h("h4", {}, words.say("keys.mine")),
      h("ul", { class: "files" }, provider.keys.map((key) => {
        const name = calledKey(words, key);
        return h(
          "li",
          { data: { key: String(key.id) } },
          h("span", { class: "strong" }, h("bdi", {}, name)),
          ofKey(words, key),
          key.using
            ? h("span", { class: "tag free" }, words.say("keys.in_use"))
            : button("plain", words.say("keys.use_this"), () => does("providers.key_use", { id: key.id }), { label: words.text("keys.use_this.named", { name }) }),
          button("quiet", words.say("keys.rename"), () => named(provider, key), { label: words.text("keys.rename.named", { name }) }),
          !key.using && button("danger", words.say("keys.drop"), () => does("providers.key_remove", { id: key.id }), { label: words.text("keys.drop.named", { name }) }),
        );
      })),
      h("p", {}, button("plain", words.say("keys.more"), () => more(provider), { icon: "plus" })),
    );
  };

  /** One more key of a provider he has, under a name of his. */
  const more = (provider: ProviderView, said: Child = null, was = ""): void => {
    const name = h("input", { type: "text", id: "key-name", value: was, dir: "auto", autocomplete: "off", on: { input: () => ready() } });
    const key = h("input", { type: "password", id: "key", autocomplete: "new-password", spellcheck: "false", dir: "ltr", on: { input: () => ready(), keydown: (event) => void (event.key === "Enter" && save.click()) } });
    const save = button("main", words.say("keys.check"), () => {
      const typed = { name: name.value.trim(), key: key.value.trim() };
      key.value = "";
      void attempt(() => link.ask<ProviderView>("providers.key_add", { provider: provider.name, ...typed }), (now) => one(now, h("p", { class: "note good", role: "status" }, words.say("keys.added", { name: typed.name }))), (why) => more(provider, why, typed.name));
    });
    const ready = (): void => void (save.disabled = name.value.trim() === "" || key.value.trim() === "");
    ready();
    fill(
      holder,
      h("h3", {}, h("bdi", {}, provider.title)),
      said,
      h("div", { class: "field" }, h("label", { for: "key-name" }, words.say("keys.name")), name),
      h("div", { class: "field" }, h("label", { for: "key" }, words.say("keys.paste")), key, h("p", { class: "caption" }, words.say("keys.unseen"))),
      h("div", { class: "actions" }, button("quiet", words.say("back"), () => one(provider)), save),
    );
    (was === "" ? name : key).focus();
  };

  const named = (provider: ProviderView, key: Kept, said: Child = null): void => {
    const name = h("input", { type: "text", id: "key-name", value: calledKey(words, key), dir: "auto", autocomplete: "off", on: { input: () => void (save.disabled = name.value.trim() === ""), keydown: (event) => void (event.key === "Enter" && save.click()) } });
    const save = button("main", words.say("rename.save"), () => void attempt(() => link.ask<ProviderView>("providers.key_rename", { provider: provider.name, id: key.id, name: name.value.trim() }), (now) => one(now), (why) => named(provider, key, why)));
    fill(
      holder,
      h("h3", {}, h("bdi", {}, provider.title)),
      said,
      h("div", { class: "field" }, h("label", { for: "key-name" }, words.say("keys.name")), name),
      h("div", { class: "actions" }, button("quiet", words.say("back"), () => one(provider)), save),
    );
    name.focus();
  };

  /** One small real question to a model of it, and what came of it (D-779). */
  const tried = (provider: ProviderView, model: string | null, then: (said: Child) => void, fine = provider.needs.includes("key") || provider.own?.keyed === true ? "keys.works" : "keys.works.open"): void =>
    void attempt(
      () => link.ask<{ ok: boolean; detail: string }>("providers.test", { provider: provider.name, ...(model === null ? {} : { model }) }),
      ({ ok, detail }) => then(ok ? good(fine, provider) : problem(words, new Refused({ code: "try", message: detail }))),
      then,
    );

  /** What is told of a provider beside it (the service's own sentence). */
  const noted = (provider: ProviderView): HTMLElement | false => provider.note !== "" && h("p", { class: "soft", dir: "auto" }, provider.note);

  const sure = (provider: ProviderView): void => {
    const keep = button("main", words.say("keys.keep"), () => one(provider));
    fill(
      holder,
      h("p", { class: "strong" }, words.say(provider.keys.length > 1 ? "keys.remove.sure.all" : "keys.remove.sure", { provider: provider.title })),
      h("p", { class: "soft" }, words.say("keys.remove.says")),
      h("div", { class: "actions" }, keep, button("danger", words.say(provider.keys.length > 1 ? "keys.remove.all" : "keys.remove"), () => void attempt(() => link.ask("providers.remove", { provider: provider.name }), () => list(good("keys.removed", provider)), (why) => one(provider, why)))),
    );
    keep.focus();
  };

  const give = (provider: ProviderView, said: Child = null): void => {
    const keyed = provider.needs.includes("key");
    const account = provider.needs.includes("account") && !provider.added ? h("input", { type: "text", id: "account", autocomplete: "off", spellcheck: "false", dir: "ltr", on: { input: () => ready() } }) : null;
    const field = keyed ? h("input", { type: "password", id: "key", autocomplete: "new-password", spellcheck: "false", dir: "ltr", on: { input: () => ready(), keydown: (event) => void (event.key === "Enter" && check.click()) } }) : null;
    const ready = (): void => void (check.disabled = field?.value.trim() === "" || account?.value.trim() === "");
    const check = button("main", words.say(keyed ? "keys.check" : "keys.look"), () => {
      const key = field?.value.trim() ?? "";
      const id = account?.value.trim() ?? "";
      if (field !== null) field.value = "";
      if (!keyed || key !== "") void attempt(() => link.ask<ProviderOffer>("providers.offer", { provider: provider.name, ...(key === "" ? {} : { key }), ...(id === "" ? {} : { account: id }) }), (offer) => choose(provider, offer), (why) => give(provider, why));
    }, { disabled: keyed });
    const page = [button("plain", words.say("keys.page"), () => void link.ask("app.open_link", { address: provider.key_page }).catch(() => undefined), { icon: "link" }), h("p", { class: "caption", dir: "ltr" }, provider.key_page)];
    fill(
      holder,
      h("h3", {}, h("bdi", {}, provider.title)),
      said,
      noted(provider),
      h("ol", { class: "steps" },
        h("li", {}, h("p", {}, words.say(keyed ? "keys.make" : "keys.start", { provider: provider.title })), page),
        account !== null && h("li", {}, h("label", { for: "account" }, words.say("keys.account")), account),
        field !== null && h("li", {}, h("label", { for: "key" }, words.say("keys.paste")), field, h("p", { class: "caption" }, words.say("keys.unseen")))),
      h("div", { class: "actions" }, back(), check),
    );
    (account ?? field ?? check).focus();
  };

  /** A provider he describes (D-777): new, or `provider`, one of his that he changes. */
  const another = (provider: ProviderView | null = null, said: Child = null, was: Readonly<Record<string, string>> = {}): void => {
    const text = (id: string, value: string, hint: string): HTMLInputElement => h("input", { type: "text", id, value, placeholder: hint, autocomplete: "off", spellcheck: "false", dir: id === "name" ? "auto" : "ltr", on: { input: () => ready() } });
    const name = text("name", was["title"] ?? provider?.title ?? "", "");
    const address = text("address", was["address"] ?? provider?.own?.address ?? "", "https://…/v1");
    const model = text("model", was["model"] ?? "", "");
    const key = h("input", { type: "password", id: "key", autocomplete: "new-password", spellcheck: "false", dir: "ltr" });
    const chosen = was["form"] ?? provider?.own?.form ?? "";
    const forms = ["", "openai", "anthropic", "gemini"].map((form) => ({ form, radio: h("input", { type: "radio", name: "form", value: form, checked: form === chosen }) }));
    const check = button("main", words.say("keys.check"), () => {
      const form = forms.find((each) => each.radio.checked)?.form ?? "";
      const typed = { title: name.value.trim(), address: address.value.trim(), form, model: model.value.trim() };
      const secret = key.value.trim();
      key.value = "";
      void attempt(
        () => link.ask<ProviderOffer>("providers.custom", { title: typed.title, address: typed.address, ...(provider === null ? {} : { provider: provider.name }), ...(secret === "" ? {} : { key: secret }), ...(form === "" ? {} : { form }), ...(typed.model === "" ? {} : { model: typed.model }) }),
        // It lists no models: he names one, and the same form stands with what he wrote.
        (offer) => (offer.typed === true && offer.models.length === 0 ? another(provider, h("p", { class: "note", role: "status" }, words.say("keys.no_list")), typed) : choose({ ...(provider ?? BLANK), name: offer.provider, title: offer.title ?? offer.provider }, offer)),
        (why) => another(provider, why, typed),
      );
    });
    const ready = (): void => void (check.disabled = name.value.trim() === "" || address.value.trim() === "");
    ready();
    const row = (id: string, label: string, field: HTMLElement, says: string | null = null): HTMLElement => h("div", { class: "field" }, h("label", { for: id }, words.say(label)), field, says !== null && h("p", { class: "caption" }, words.say(says)));
    fill(
      holder,
      h("h3", {}, provider === null ? words.say("keys.another") : h("bdi", {}, provider.title)),
      said,
      row("name", "keys.name", name),
      row("address", "keys.address", address, "keys.address.says"),
      row("key", "keys.paste", key, provider?.own?.keyed === true ? "keys.key.kept" : "keys.key.own"),
      h("fieldset", {}, h("legend", {}, words.say("keys.form")), forms.map(({ form, radio }) => h("label", { class: "choice" }, radio, h("span", {}, words.say(`keys.form.${form === "" ? "find" : form}`))))),
      (was["model"] !== undefined) && row("model", "keys.model", model, "keys.model.says"),
      h("div", { class: "actions" }, back(), check),
    );
    (name.value === "" ? name : address.value === "" ? address : was["model"] !== undefined ? model : check).focus();
  };

  const choose = (provider: ProviderView, { offer, models }: ProviderOffer): void => {
    const boxes = models.map(({ model, chosen, paid }) => {
      const box = h("input", { type: "checkbox", checked: chosen, value: model, on: { change: () => count() } });
      return { box, row: h("li", { data: { find: model.toLowerCase() } }, h("label", {}, box, h("bdi", {}, model), costOf(words, provider.cost, paid))) };
    });
    const picked = (): string[] => boxes.filter(({ box }) => box.checked).map(({ box }) => box.value);
    // Saved, then asked one small real question: he is told at once whether it works, and what fails.
    const use = button("main", "", () => {
      const names = picked();
      void attempt(
        () => link.ask<ProviderView>("providers.add", { offer, models: names }),
        (saved) => tried(saved, names[0] ?? null, (said) => list(said), "keys.ready"),
        (why) => list(why),
      );
    });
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
      provider.cost === "free" && h("p", { class: "note" }, words.say("cost.free.says")),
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
