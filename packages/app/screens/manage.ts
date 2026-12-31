import { type Opened, dialog } from "./dialog.js";
import { fill, h } from "./dom.js";
import { Refused } from "./link.js";
import { button, problem } from "./parts.js";
import { type Conversation, type Project, type State } from "./state.js";
import type { Threads } from "./threads.js";

/** His conversations: a name of his own, and deleting them for good (D-793 to D-795). The service decides all of it. */

/** What is to be deleted: these conversations, or every one of a project. */
export type Doomed = { readonly sessions: readonly string[] } | { readonly project: Project };

/** THE one question before anything is deleted: it says what goes, and that undo for it ends. */
export function askDelete(state: State, threads: Threads, doomed: Doomed): Opened {
  const { words, link } = state;
  const said = h("div", { aria: { live: "polite" } });
  const question = "project" in doomed ? words.say("delete.project", { project: doomed.project.name }) : words.count("delete.ask", doomed.sessions.length);
  const keep = button("main", words.say("delete.keep"), () => opened.close());
  const go = button("danger", words.say("delete.yes"), () => {
    [go.disabled, keep.disabled] = [true, true];
    fill(said);
    void (async () => {
      try {
        const { deleted, left } = await link.ask<{ deleted: readonly string[]; left: readonly string[] }>("sessions.delete", "project" in doomed ? { project: doomed.project.id } : { sessions: doomed.sessions });
        opened.close();
        threads.drop(deleted);
        if (state.place.session !== null && deleted.includes(state.place.session)) await state.go({ project: state.place.project, session: null });
        await state.refresh();
        if (left.length > 0) dialog(words, words.text("delete.left"), [left.map((each) => h("p", { dir: "auto" }, each))]);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        fill(said, problem(words, error));
        [go.disabled, keep.disabled] = [false, false];
      }
    })();
  });
  const opened = dialog(words, question, [h("p", {}, words.say("delete.says")), h("p", { class: "strong" }, words.say("delete.no_undo")), said, h("div", { class: "actions" }, keep, go)]);
  keep.focus();
  return opened;
}

/** Gives a conversation a name of his own. */
export function askRename(state: State, threads: Threads, conversation: { readonly id: string; readonly title: string | null }): Opened {
  const { words, link } = state;
  const said = h("div", { aria: { live: "polite" } });
  const field = h("input", { type: "text", id: "new-name", dir: "auto", autocomplete: "off", value: conversation.title ?? "", on: { input: () => void (save.disabled = field.value.trim() === ""), keydown: (event) => void (event.key === "Enter" && !save.disabled && save.click()) } });
  const save = button("main", words.say("rename.save"), () => {
    save.disabled = true;
    void (async () => {
      try {
        await link.ask("sessions.rename", { session: conversation.id, title: field.value.trim() });
        opened.close();
        await Promise.all([state.refresh(), threads.get(conversation.id).renamed()]);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        fill(said, problem(words, error));
        save.disabled = false;
      }
    })();
  }, { disabled: (conversation.title ?? "") === "" });
  const opened = dialog(words, words.text("rename.title"), [h("div", { class: "field" }, h("label", { for: "new-name" }, words.say("rename.label")), field), said, h("div", { class: "actions" }, save)]);
  field.focus();
  field.select();
  return opened;
}

/** The conversations of a project, to delete several of them, or all. */
export function openChoose(state: State, threads: Threads, project: Project, conversations: readonly Conversation[]): Opened {
  const { words } = state;
  const chosen = new Set<string>();
  const go = button("danger", words.say("delete.chosen"), () => {
    opened.close();
    askDelete(state, threads, { sessions: [...chosen] });
  }, { disabled: true });
  const all = button("plain", words.say("delete.all"), () => {
    opened.close();
    askDelete(state, threads, { project });
  });
  const rows = conversations.map(({ id, title }) => {
    const box = h("input", {
      type: "checkbox",
      id: `pick-${id}`,
      on: {
        change: () => {
          if (box.checked) chosen.add(id);
          else chosen.delete(id);
          go.disabled = chosen.size === 0;
        },
      },
    });
    return h("li", {}, box, h("label", { for: `pick-${id}` }, title === null ? words.say("untitled") : h("bdi", {}, title)));
  });
  const opened = dialog(words, words.text("delete.choose", { project: project.name }), [h("ul", { class: "addresses" }, rows), h("div", { class: "actions" }, go, all)]);
  return opened;
}
