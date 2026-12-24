import type { ShownDraft } from "../src/bridge.js";
import type { ServerView, ToolLook } from "../../service/src/index.js";
import { type Opened, dialog } from "./dialog.js";
import { type Child, fill, h } from "./dom.js";
import { Refused } from "./link.js";
import { button, problem, waiting } from "./parts.js";
import { approve } from "./projects.js";
import type { Project, State } from "./state.js";

/** A tool server as `tools.list` gives it. */
export type Server = ServerView;

/**
 * The tools of one server in one project (3B.4). First what it is and the keys it wants, before anything of it runs; then
 * its tools, each with what he lets it do; then the platform's own approval (R4). A key goes one way, as a provider's does.
 */
export function openTools(state: State, { id: project, name: named }: Project, server: Server, ready: () => void): Opened {
  const { words, link } = state;
  const holder = h("div", { class: "keys" });
  const attempt = async <T>(doing: () => Promise<T>, then: (answer: T) => void, otherwise: (why: HTMLElement) => void): Promise<void> => {
    fill(holder, waiting(words.text("loading"), ["line", "short", "line"]));
    try {
      then(await doing());
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      otherwise(problem(words, error));
    }
  };
  const at = { project, package: server.package };

  const about = (view: Server, message: Child = null): void => {
    const again = (why: Child): void => about(view, why);
    const keep = (key: string, value: string | null): void => void attempt(() => link.ask<Server>("tools.key", { ...at, key, value }), (now) => about(now), again);
    fill(
      holder,
      message,
      h("div", { class: "says" }, view.says.map((line) => h("p", { dir: "auto" }, line))),
      view.keys.map(({ name, says, set }, index) => {
        const id = `key-${String(index)}`;
        const field = h("input", { type: "password", id, dir: "ltr", autocomplete: "new-password", spellcheck: "false" });
        const give = button("plain", words.say("tools.key.keep"), () => {
          const value = field.value.trim();
          field.value = "";
          if (value !== "") keep(name, value);
        });
        const kept = h("div", { class: "actions" });
        const calm = (): void => fill(kept, h("span", { class: "soft" }, words.say("tools.key.kept"), " ", words.say("tools.key.all")), button("plain", words.say("tools.key.remove"), sure, { label: words.text("tools.key.remove.named", { name }) }));
        const sure = (): void => {
          const stay = button("main", words.say("keep"), calm);
          fill(kept, h("span", { class: "strong" }, words.say("tools.key.sure", { name })), stay, button("danger", words.say("tools.key.remove"), () => keep(name, null)));
          stay.focus();
        };
        calm();
        return h("div", { class: "field" }, h("label", { for: id }, words.say("tools.key", { name })), says !== "" && h("p", { class: "caption", dir: "auto" }, says), set ? kept : h("div", { class: "beside" }, field, give));
      }),
      h("div", { class: "actions" }, button("main", words.say("tools.look"), () => void attempt(() => link.ask<ToolLook>("tools.look", at), (look) => tools(look), again))),
    );
    holder.querySelector<HTMLElement>("input, button")?.focus();
  };

  /** `chosen`: what he set already, by the tool's name; without it, what he approved before or the service proposes. */
  const tools = (look: ToolLook, message: Child = null, chosen: ReadonlyMap<string, string> = new Map()): void => {
    const picks = look.listed.map((tool) => {
      const choice = h("select", { aria: { label: tool.name } }, [...Object.keys(look.classes), "off"].map((each) => h("option", { value: each }, words.has(`class.${each}`) ? words.text(`class.${each}`) : each)));
      choice.value = chosen.get(tool.name) ?? tool.class;
      return { tool, choice };
    });
    const use = (): void => {
      const set = new Map(picks.map(({ tool, choice }) => [tool.name, choice.value]));
      void attempt(
        async () => {
          const draft = await link.ask<ShownDraft>("tools.draft", { ...at, seen: look.seen, classes: Object.fromEntries(set) });
          // He closed the window: he is asked for nothing more.
          return !opened.element.open ? null : approve(state, draft);
        },
        (approved) => {
          if (approved === null) return tools(look, h("p", { class: "soft" }, words.say("tools.not_approved")), set);
          opened.close();
          ready();
        },
        (why) => tools(look, why, set),
      );
    };
    // The request cannot carry a class for a tool of this name (an object's key of that name is its prototype), so what he sets for it would be lost: nothing of this server is approved.
    const unsaid = look.listed.some(({ name }) => name === "__proto__");
    fill(
      holder,
      message,
      unsaid && h("p", { class: "note" }, words.say("tools.unsaid", { name: "__proto__" })),
      h("p", { class: "soft" }, words.say(look.listed.length === 0 ? "tools.none" : "tools.says", { project: named })),
      h("ul", { class: "tools" }, picks.map(({ tool, choice }) => h("li", {}, h("span", { class: "strong" }, h("bdi", {}, tool.name), tool.state === "changed" && h("span", { class: "tag paid" }, words.say("tools.changed"))), h("span", { class: "soft", dir: "auto" }, tool.description), choice))),
      look.gone.length > 0 && h("p", { class: "note" }, words.say("tools.gone", { tools: look.gone.join(", ") })),
      look.refused.length > 0 && h("details", {}, h("summary", {}, words.count("tools.refused", look.refused.length)), h("ul", { class: "plain" }, look.refused.map(({ name, reason }) => h("li", {}, h("bdi", {}, name), " ", h("bdi", {}, reason))))),
      h("div", { class: "actions" }, button("quiet", words.say("back"), () => about(look)), look.listed.length > 0 && !unsaid && button("main", words.say("tools.use"), use)),
    );
    holder.querySelector<HTMLElement>("select, button")?.focus();
  };

  const opened = dialog(words, h("bdi", {}, server.title), [holder], { class: "tall" });
  about(server);
  return opened;
}
