import type { ChangeView, UndoView } from "../../service/src/index.js";
import { type Opened, dialog } from "./dialog.js";
import { type Child, fill, h } from "./dom.js";
import { Refused } from "./link.js";
import { within } from "./log.js";
import { button, problem, waiting } from "./parts.js";
import type { State } from "./state.js";

type SinceView = UndoView["since"][number];

/** What this conversation changed in his files, and the way back (3B.2): `sessions` are its own and those it goes on from, the last one first. Before anything of his own is lost, it shows him what he changed since. */
export function openChanges(state: State, sessions: readonly string[], folder: string): Opened {
  const { words, link } = state;
  const holder = h("div", { class: "changes" });
  const undo = async (session: string, ask: Readonly<Record<string, unknown>>): Promise<void> => {
    fill(holder, waiting(words.text("undo.going"), ["line", "line"]));
    try {
      const answer = await link.ask<UndoView>("sessions.undo", { session, screen: "page", ...ask });
      if (answer.outcome === "undone") return await show(h("p", { class: "note quiet", role: "status" }, words.count("undone", answer.files.length, { files: answer.files.map(({ path, shown }) => within(folder, shown ?? path)).join(", ") })));
      if (answer.since.length > 0) return showSince(answer.since, session, { ...ask, seen: answer.seen });
      await show(problem(words, new Refused({ code: answer.outcome === "failed" ? "undo_part" : "undo", message: answer.reason ?? "" })));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      await show(problem(words, error));
    }
  };
  const showSince = (since: readonly SinceView[], session: string, ask: Readonly<Record<string, unknown>>): void => {
    const side = (label: string, lines: readonly string[], look: string): Child => h("div", {}, h("p", { class: "caption" }, words.say(label)), h("pre", { dir: "ltr", tabindex: 0, class: look }, h("code", {}, lines.length === 0 ? " " : lines.join("\n"))));
    const go = button("danger", words.say("since.undo"), () => void undo(session, { ...ask, anyway: true }));
    const keep = button("main", words.say("since.keep"), () => void show());
    fill(
      holder,
      h("p", { class: "strong" }, words.count("since", since.length)),
      h("p", { class: "soft" }, words.say("since.says")),
      since.map(({ path, shown, known, removed, lines }) => h("section", { class: "since" }, h("h3", {}, h("code", { dir: "ltr" }, within(folder, shown ?? path))), removed ? h("p", { class: "soft" }, words.say("since.removed")) : lines === null || !known ? h("p", { class: "soft" }, words.say("since.unknown")) : [h("p", { class: "caption" }, words.say("since.line", { line: lines.from })), side("since.left", lines.left, "removed"), side("since.now", lines.now, "added")])),
      h("div", { class: "actions" }, keep, go),
    );
    keep.focus();
  };
  const show = async (said: Child = null): Promise<void> => {
    try {
      /** What each conversation's changes were when he was shown them: an undo is of those. */
      const marks = new Map<string, string>();
      const made = await Promise.all(sessions.map(async (session) => {
        const { changes, seen } = await link.ask<{ changes: readonly ChangeView[]; seen: string }>("sessions.changes", { session, screen: "page" });
        marks.set(session, seen);
        return changes.map((change) => ({ ...change, session }));
      }));
      const left = made.flat().map((change) => ({ ...change, files: change.files.filter(({ undone }) => !undone) })).filter(({ files }) => files.length > 0);
      // The newest change is undone first, in the conversation that made it.
      const of = (path: string | null): string => left.find(({ files }) => path === null || files.some((file) => file.path === path))?.session ?? "";
      const files = [...new Set(left.flatMap((change) => change.files.map(({ path }) => path)))];
      const shownOf = (path: string): string => left.flatMap((change) => change.files).find((file) => file.path === path)?.shown ?? path;
      fill(
        holder,
        said,
        files.length === 0
          ? h("p", { class: "soft" }, words.say("changes.none"))
          : [
              h("p", { class: "soft" }, words.say("changes.says")),
              h("ul", { class: "files" }, files.map((path) => h("li", {}, h("code", { dir: "ltr", title: shownOf(path) }, within(folder, shownOf(path))), h("span", { class: "caption" }, words.count("changes.times", left.filter((change) => change.files.some((file) => file.path === path)).length)), button("plain", words.say("undo.file"), () => void undo(of(path), { file: path, count: 1, seen: marks.get(of(path)) }))))),
              h("div", { class: "actions" }, button("main", words.say("undo.last"), () => void undo(of(null), { count: 1, seen: marks.get(of(null)) }))),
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
