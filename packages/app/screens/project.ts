import type { ShownDraft } from "../src/bridge.js";
import type { GrantStatus, ProjectServerView } from "../../service/src/index.js";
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
  const ask = async (change: { readonly hosts?: readonly string[]; readonly server_files?: readonly string[] }): Promise<void> => {
    fill(said);
    holder.ariaBusy = "true";
    try {
      const approved = await approve(state, await link.ask<ShownDraft>("grants.draft", { project: id, ...change }));
      // Nothing changed: the card stays as it is, with what he wrote in it.
      if (approved === null) return void fill(said, h("p", { class: "soft" }, words.say("project.unchanged")));
      await state.refresh();
      await show();
      await serving("projects.served");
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
    const readable = access?.own?.server_files ?? [];
    const { files: closed } = await link.ask<{ files: string[] }>("projects.closed", { project: id });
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
      h(
        "div",
        { class: "field" },
        h("h3", {}, words.say("project.server")),
        server,
        closed.length + readable.length === 0
          ? null
          : [
              h("p", { class: "soft" }, words.say("project.server.files")),
              h("ul", { class: "addresses files" }, [...new Set([...readable, ...closed])].map((file) => {
                const may = readable.includes(file);
                return h("li", {}, h("bdi", { dir: "ltr" }, file), button("plain", words.say(may ? "project.server.shut" : "project.server.open"), () => void ask({ server_files: may ? readable.filter((each) => each !== file) : [...readable, file] }), { label: words.text(may ? "project.server.shut_file" : "project.server.open_file", { file }) }));
              })),
            ],
      ),
    );
  };
  /** The project's own web server as it is now, or once it was started or ended. */
  const server = h("div", { class: "server", aria: { live: "polite" } });
  const serving = async (operation: "projects.served" | "projects.serve" | "projects.unserve"): Promise<void> => {
    if (operation !== "projects.served") fill(server, waiting(words.text("project.server.waits"), ["short"]));
    let shown: ProjectServerView | null = null;
    let why: HTMLElement | null = null;
    try {
      shown = await link.ask<ProjectServerView | null>(operation, { project: id });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      why = problem(words, error);
    }
    const address = shown?.address ?? null;
    fill(
      server,
      why,
      address !== null && h("div", { class: "actions" }, button("main", words.say("project.server.look"), () => void link.ask("app.open_link", { address }).catch(() => undefined), { icon: "link" }), h("bdi", { dir: "ltr" }, address)),
      shown !== null && address === null && [h("p", { class: "soft" }, words.say(shown.alive ? "project.server.silent" : "project.server.ended")), h("pre", { dir: "ltr" }, shown.says.join("\n"))],
      h("div", { class: "actions" }, shown?.alive === true ? button("plain", words.say("project.server.stop"), () => void serving("projects.unserve")) : button("plain", words.say("project.server.start"), () => void serving("projects.serve"))),
    );
  };
  const name = state.projects.is === "here" ? (state.projects.value.find((each) => each.id === id)?.name ?? id) : id;
  const opened = dialog(words, words.text("project.of", { project: name }), [said, holder]);
  void Promise.all([show(), serving("projects.served")]).catch((error: unknown) => {
    if (!(error instanceof Refused)) throw error;
    fill(holder, problem(words, error));
  });
  return opened;
}
