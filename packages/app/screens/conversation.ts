import type { ChangeView } from "../../service/src/index.js";
import { openChanges } from "./changes.js";
import { Composer } from "./composer.js";
import { fill, h } from "./dom.js";
import type { Frame } from "./frame.js";
import { heldCard } from "./held.js";
import { orbit } from "./icons.js";
import { Refused } from "./link.js";
import { Log } from "./log.js";
import { button, problem, waiting } from "./parts.js";
import type { Said } from "./projects.js";
import type { Project, State } from "./state.js";
import type { Threads } from "./threads.js";

/** How near the end of the page, in pixels, counts as reading along: new words then stay in view. */
const NEAR = 80;

/** One conversation: what was said and done, what it waits for, and where he writes. Answers what ends it. */
export function showConversation(frame: Frame, state: State, threads: Threads, project: Project, session: string): () => void {
  const { words, link } = state;
  const thread = threads.get(session);
  const title = h("h1", { class: "name", tabindex: -1 });
  const model = h("span", { class: "caption", dir: "ltr" });
  const changes = button("quiet", words.say("changes"), () => openChanges(state, session, project.path), { icon: "undo", id: "open-changes" });
  changes.hidden = true;
  const said = h("div", { aria: { live: "polite" } });
  const below = h("div", { class: "below" });
  const column = h("div", { class: "column" });
  const scroll = h("div", { class: "scroll", tabindex: -1 }, column);

  const act = async (doing: () => Promise<unknown>): Promise<boolean> => {
    fill(said);
    try {
      await doing();
      return true;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      fill(said, problem(words, error));
      return false;
    }
  };
  const stop = (): void => void act(() => link.ask("sessions.stop", { session }));
  const composer = new Composer(words, {
    draft: thread.draft,
    placeholder: words.text("composer.next"),
    wrote: (text) => void (thread.draft = text),
    stop,
    send: (text) => {
      composer.clear();
      thread.draft = "";
      composer.allow(false, false);
      void act(async () => {
        // One that stopped, or was cut off, starts again first; the service says which.
        if (thread.detail?.next.resume === "new_run" && !thread.detail.next.send) await link.ask("sessions.resume", { session });
        await link.ask("sessions.send", { session, text });
      }).then((sent) => {
        if (sent || thread.draft !== "") return;
        thread.draft = text;
        composer.write(text);
        stand();
      });
    },
  });

  let log = new Log(words, project.path, (address) => void act(() => link.ask("app.open_link", { address })));
  const follow = (draw: () => void): void => {
    const along = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < NEAR;
    draw();
    if (along) scroll.scrollTop = scroll.scrollHeight;
  };
  /** How it stands now: its name, whether it works or waits, and what he can do. */
  const stand = (): void => {
    const { detail } = thread;
    if (detail === null) return;
    fill(title, detail.title === null ? words.say("untitled") : h("bdi", {}, detail.title));
    fill(model, detail.model);
    const working = detail.state === "running";
    fill(below, detail.next.resume === "park" ? heldCard(state, project, detail, stop) : working ? h("p", { class: "status working", role: "status" }, orbit(1, "orbit small"), words.say("working")) : detail.state === "damaged" ? problem(words, new Refused({ code: "damaged", message: detail.next.why })) : null);
    composer.allow(detail.next.send || detail.next.resume === "new_run", working);
    composer.element.hidden = detail.next.resume === "park" || detail.state === "damaged";
    if (detail.next.undo) void link.ask<{ changes: readonly ChangeView[] }>("sessions.changes", { session }).then((made) => void (changes.hidden = made.changes.every(({ files }) => files.every(({ undone }) => undone))), () => undefined);
    else changes.hidden = true;
  };
  const whole = (): void => {
    if (thread.lost !== null) return fill(column, problem(words, thread.lost));
    if (!thread.whole) return fill(column, waiting(words.text("loading"), ["title", "line", "line", "short", "line", "line"]));
    log = new Log(words, project.path, (address) => void act(() => link.ask("app.open_link", { address })));
    for (const view of thread.views) log.add(view);
    fill(column, log.element, below);
    stand();
    scroll.scrollTop = scroll.scrollHeight;
  };

  fill(frame.main, h("header", { class: "bar titled" }, frame.menu(), h("div", { class: "names" }, title, h("p", { class: "caption" }, h("bdi", {}, project.name), " \u00b7 ", model)), changes), scroll, h("div", { class: "foot" }, said, composer.element));
  let drawn = false;
  const draw = (): void => {
    whole();
    drawn = thread.whole;
  };
  draw();
  const off = thread.on((view) => {
    if (!drawn) return draw();
    follow(() => (view === null ? stand() : log.add(view)));
  });
  composer.focus();
  return off;
}

/** A new conversation in a project: one question, and where to answer it. */
export function showNew(frame: Frame, state: State, project: Project, before: Said): () => void {
  const { words, link } = state;
  const said = h("div", { aria: { live: "polite" } }, before !== null && ("key" in before ? h("p", { class: "soft" }, words.say(before.key)) : problem(words, before.error)));
  const composer = new Composer(words, {
    draft: state.draft,
    placeholder: words.text("composer.first"),
    wrote: (text) => void (state.draft = text),
    send: (text) => {
      composer.allow(false, false);
      void (async () => {
        try {
          const { id } = await link.ask<{ id: string }>("sessions.create", { project: project.id });
          state.draft = "";
          await state.refresh();
          await state.go({ project: project.id, session: id });
          await link.ask("sessions.send", { session: id, text });
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          fill(said, problem(words, error));
          composer.allow(true, false);
        }
      })();
    },
  });
  fill(frame.main, h("header", { class: "bar" }, frame.menu()), h("section", { class: "start" }, orbit(0, "orbit large"), h("h1", { tabindex: -1 }, words.say("start", { project: project.name })), h("p", { class: "caption", dir: "ltr" }, project.path), said, composer.element));
  // What it would run on, or why it cannot: the service decides.
  void link.ask<{ model: string | null; refusal: string | null }>("sessions.next", { project: project.id }).then(({ model, refusal }) => {
    fill(composer.under, refusal === null ? h("span", { class: "caption", dir: "ltr" }, model) : null);
    if (refusal !== null) fill(said, problem(words, new Refused({ code: "no_model", message: refusal })));
  }, () => undefined);
  composer.focus();
  return () => undefined;
}

