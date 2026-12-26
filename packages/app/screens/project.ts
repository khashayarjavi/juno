import type { ShownDraft } from "../src/bridge.js";
import type { GrantStatus } from "../../service/src/index.js";
import { type Opened, dialog } from "./dialog.js";
import { fill, h } from "./dom.js";
import { Refused } from "./link.js";
import { button, iconButton, problem, waiting } from "./parts.js";
import { approve } from "./projects.js";
import type { Project, State } from "./state.js";

/** Where an approval of his is from before JUNO could let an installation open an address: that, and where to approve it again (D-769). */
export function olderNote(state: State, project: Project): HTMLElement | null {
  const { words } = state;
  return project.grant_status?.older === true ? h("div", { class: "older" }, h("p", { class: "soft" }, words.say("project.older")), button("plain", words.say("held.renew"), () => openProject(state, project.id), { id: "older" })) : null;
}

/**
 * What he lets JUNO do in one project, as its approval says it, and what he may add to it (D-769). Every change is a new
 * approval of his, which the service drafts and the platform asks him for (R4): nothing here changes anything by itself.
 */
export function openProject(state: State, id: string): Opened {
  const { words, link } = state;
  const holder = h("div", { class: "settings" }, waiting(words.text("loading"), ["line", "short"]));
  const said = h("div", { aria: { live: "polite" } });
  const ask = async (change: { readonly hosts?: readonly string[] }): Promise<void> => {
    fill(said);
    holder.ariaBusy = "true";
    try {
      const approved = await approve(state, await link.ask<ShownDraft>("grants.draft", { project: id, ...change }));
      if (approved === null) fill(said, h("p", { class: "soft" }, words.say("project.not_approved")));
      await state.refresh();
      await show();
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      fill(said, problem(words, error));
    } finally {
      holder.ariaBusy = "false";
    }
  };
  const show = async (): Promise<void> => {
    const { project, grant_status: status } = await link.ask<{ project: Project; grant_status: GrantStatus | null }>("projects.show", { project: id });
    const access = project.grant?.access;
    const added = access?.own?.hosts ?? [];
    const field = h("input", { type: "text", id: "address", dir: "ltr", autocomplete: "off", spellcheck: "false", on: { input: () => void (add.disabled = field.value.trim() === ""), keydown: (event) => void (event.key === "Enter" && !add.disabled && add.click()) } });
    const add = button("plain", words.say("project.reach.add"), () => void ask({ hosts: [...added, field.value.trim()] }), { disabled: true });
    const address = (host: string, more: HTMLElement): HTMLElement => h("li", {}, h("bdi", { dir: "ltr" }, host), more);
    fill(
      holder,
      h("div", { class: "field" }, h("p", { class: "caption" }, words.say("project.level")), h("p", {}, project.trust === null ? "-" : words.has(`trust.${project.trust}`) ? words.say(`trust.${project.trust}`) : h("bdi", {}, project.trust))),
      status?.older === true && h("div", { class: "field" }, h("p", {}, words.say("project.older")), button("main", words.say("held.renew"), () => void ask({}))),
      h(
        "div",
        { class: "field" },
        h("h3", {}, words.say("project.reach")),
        access?.reach === undefined
          ? status?.older !== true && h("p", { class: "soft" }, words.say("project.reach.none"))
          : [
              h("p", { class: "soft" }, words.say("project.reach.says")),
              h("ul", { class: "addresses" }, access.reach.hosts.map((host) => address(host, h("span", { class: "caption" }, words.say("project.reach.level")))), added.map((host) => address(host, iconButton("close", words.text("project.reach.remove", { address: host }), () => void ask({ hosts: added.filter((each) => each !== host) }))))),
              h("label", { for: "address" }, words.say("project.reach.new")),
              h("div", { class: "actions" }, field, add),
            ],
      ),
    );
  };
  const name = state.projects.is === "here" ? (state.projects.value.find((each) => each.id === id)?.name ?? id) : id;
  const opened = dialog(words, words.text("project.of", { project: name }), [said, holder]);
  void show().catch((error: unknown) => {
    if (!(error instanceof Refused)) throw error;
    fill(holder, problem(words, error));
  });
  return opened;
}
