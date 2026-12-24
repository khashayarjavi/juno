import type { ChangeView, UndoView } from "../../service/src/index.js";
import { type Opened, dialog } from "./dialog.js";
import { type Child, fill, h } from "./dom.js";
import { Refused } from "./link.js";
import { within } from "./log.js";
import { button, problem, waiting } from "./parts.js";
import type { State } from "./state.js";

type SinceView = UndoView["since"][number];

/** What this conversation changed in his files, and the way back (3B.2). Before anything of his own is lost, it shows him what he changed since. */
export function openChanges(state: State, session: string, folder: string): Opened {
  const { words, link } = state;
  const holder = h("div", { class: "changes" });
  const undo = async (ask: Readonly<Record<string, unknown>>): Promise<void> => {
    fill(holder, waiting(words.text("undo.going"), ["line", "line"]));
    try {
      const answer = await link.ask<UndoView>("sessions.undo", { session, ...ask });
      if (answer.outcome === "undone") return await show(h("p", { class: "note quiet", role: "status" }, words.count("undone", answer.files.length, { files: answer.files.map(({ path }) => within(folder, path)).join(", ") })));
      if (answer.since.length > 0) return showSince(answer.since, ask);
      await show(problem(words, new Refused({ code: "undo", message: answer.reason ?? "" })));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      await show(problem(words, error));
    }
  };
  const showSince = (since: readonly SinceView[], ask: Readonly<Record<string, unknown>>): void => {
    const side = (label: string, lines: readonly string[], look: string): Child => h("div", {}, h("p", { class: "caption" }, words.say(label)), h("pre", { dir: "ltr", tabindex: 0, class: look }, h("code", {}, lines.length === 0 ? " " : lines.join("\n"))));
    const go = button("danger", words.say("since.undo"), () => void undo({ ...ask, anyway: true }));
    const keep = button("main", words.say("since.keep"), () => void show());
    fill(
      holder,
      h("p", { class: "strong" }, words.count("since", since.length)),
      h("p", { class: "soft" }, words.say("since.says")),
      since.map(({ path, known, removed, lines }) => h("section", { class: "since" }, h("h3", {}, h("code", { dir: "ltr" }, within(folder, path))), removed ? h("p", { class: "soft" }, words.say("since.removed")) : lines === null || !known ? h("p", { class: "soft" }, words.say("since.unknown")) : [h("p", { class: "caption" }, words.say("since.line", { line: lines.from })), side("since.left", lines.left, "removed"), side("since.now", lines.now, "added")])),
      h("div", { class: "actions" }, keep, go),
    );
    keep.focus();
  };
  const show = async (said: Child = null): Promise<void> => {
    try {
      const { changes } = await link.ask<{ changes: readonly ChangeView[] }>("sessions.changes", { session });
      const left = changes.map((change) => ({ ...change, files: change.files.filter(({ undone }) => !undone) })).filter(({ files }) => files.length > 0);
      const files = [...new Set(left.flatMap((change) => change.files.map(({ path }) => path)))];
      fill(
        holder,
        said,
        files.length === 0
          ? h("p", { class: "soft" }, words.say("changes.none"))
          : [
              h("p", { class: "soft" }, words.say("changes.says")),
              h("ul", { class: "files" }, files.map((path) => h("li", {}, h("code", { dir: "ltr", title: path }, within(folder, path)), h("span", { class: "caption" }, words.count("changes.times", left.filter((change) => change.files.some((file) => file.path === path)).length)), button("plain", words.say("undo.file"), () => void undo({ file: path, count: 1 }))))),
              h("div", { class: "actions" }, button("main", words.say("undo.last"), () => void undo({ count: 1 }))),
            ],
      );
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      fill(holder, problem(words, error));
    }
  };
  fill(holder, waiting(words.text("loading"), ["line", "line"]));
  void show();
  return dialog(words, words.text("changes"), [holder]);
}
