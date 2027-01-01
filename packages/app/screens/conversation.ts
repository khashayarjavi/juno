import type { ChangeView, ProviderView } from "../../service/src/index.js";
import { openChanges } from "./changes.js";
import { Composer } from "./composer.js";
import { fill, h, renew } from "./dom.js";
import { Tray, askSecrets, sightWarning } from "./files.js";
import type { Frame } from "./frame.js";
import { heldCard } from "./held.js";
import { icon, orbit } from "./icons.js";
import { calledKey, openKeyChoice } from "./keys.js";
import { Refused } from "./link.js";
import { Log } from "./log.js";
import { askDelete, askRename } from "./manage.js";
import { type Choice, asked, inUse, nameOf, openModels, readChoices, same } from "./models.js";
import { button, copyButton, iconButton, problem, waiting } from "./parts.js";
import { prose } from "./prose.js";
import { olderNote } from "./project.js";
import type { Said } from "./projects.js";
import type { Project, State } from "./state.js";
import { type Threads, joined } from "./threads.js";

/** How near the end of the page, in pixels, counts as reading along: new words then stay in view. */
const NEAR = 80;

/** One conversation: what was said and done, what it waits for, and where he writes. Answers what ends it. */
export function showConversation(frame: Frame, state: State, threads: Threads, project: Project, session: string): () => void {
  const { words, link } = state;
  const thread = threads.get(session);
  /** The sessions he sees as this one, the last one first. */
  const all = (): readonly string[] => [session, ...thread.before.map(({ id }) => id)];
  const title = h("h1", { class: "name", tabindex: -1 });
  const model = button("quiet", "", () => openModels(state, project.id, (all) => (thread.detail === null ? null : inUse(all, thread.detail)), change, thread.detail?.next.resume === "park" ? words.say("models.held") : null), { id: "open-models" });
  /** Which key this conversation's provider is asked with, where he has more than one: a click here and one on a key changes it (D-799). */
  const keys = button("quiet", "", () => void (keyed !== null && openKeyChoice(state, keyed, () => readKeys())), { id: "switch-key" });
  keys.hidden = true;
  let keyed: ProviderView | null = null;
  const rename = iconButton("pencil", words.text("rename.title"), () => askRename(state, threads, { id: session, title: thread.detail?.title ?? null }));
  const remove = iconButton("trash", words.text("delete.this"), () => askDelete(state, threads, { sessions: [session] }));
  const changes = button("quiet", words.say("changes"), () => openChanges(state, all(), project.shown), { icon: "undo", id: "open-changes" });
  changes.hidden = true;
  const said = h("div", { aria: { live: "polite" } });
  const unsent = h("div", { aria: { live: "polite" } });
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
  /** Goes on with another model: the service says whether in this conversation or in a new one, which is this one to him. */
  const change = async (choice: Choice): Promise<void> => {
    const { id } = await link.ask<{ id: string }>("sessions.switch", { session, ...asked(choice) });
    if (id === session) return;
    const next = threads.get(id);
    [next.draft, thread.draft] = [joined(thread.draft, next.draft), ""];
    await state.refresh();
    await state.go({ project: project.id, session: id });
  };
  let choices: readonly Choice[] = [];
  const named = (): void => {
    const { detail } = thread;
    if (detail === null) return;
    const choice = inUse(choices, detail);
    fill(model, h("bdi", {}, choice === null ? detail.model : nameOf(words, choice)), icon("chevron"));
    model.disabled = !detail.next.switch;
    model.title = words.text("models");
  };
  void readChoices(link, project.id).then((read) => {
    choices = read;
    named();
    sight();
    readKeys();
    if (thread.before.length > 0) whole();
  }, () => undefined);
  const showKey = (providers: readonly ProviderView[]): void => {
    const { detail } = thread;
    const name = detail === null ? undefined : inUse(choices, detail)?.provider?.name;
    keyed = providers.find((each) => each.name === name && each.keys.length > 1) ?? null;
    keys.hidden = keyed === null;
    const used = keyed?.keys.find((key) => key.using);
    if (used === undefined) return;
    fill(keys, h("bdi", {}, words.say("keys.button", { name: calledKey(words, used) })), used.limit !== null && h("span", { class: "tag paid" }, words.say("keys.limit.short")), icon("chevron"));
    keys.title = words.text("keys.switch", { provider: keyed?.title ?? "" });
  };
  /** Asked again as the conversation moves, one question at a time: a limit is reached while it works. */
  let asking = false;
  let again = false;
  const readKeys = (): void => {
    if (asking) return void (again = true);
    asking = true;
    void link.ask<{ providers: readonly ProviderView[] }>("providers.list").then(({ providers }) => showKey(providers), () => undefined).then(() => {
      asking = false;
      if (again) {
        again = false;
        readKeys();
      }
    });
  };
  const stop = (): void => void act(() => link.ask("sessions.stop", { session }));
  /** What the model he is on can take of what is beside his words. */
  const sight = (): void => {
    const { detail } = thread;
    const choice = detail === null ? null : inUse(choices, detail);
    composer.warn(sightWarning(words, thread.tray, choice, choices, (other) => void act(() => change(other))));
  };
  /** Files go with a message of their own, once he has said what may go. */
  const give = async (text: string): Promise<void> => {
    const choice = thread.detail === null ? null : inUse(choices, thread.detail);
    const secrets = await askSecrets(words, link, thread.tray, choice === null ? (thread.detail?.model ?? "") : nameOf(words, choice));
    if (secrets !== null) await thread.send(text, thread.tray.take(), secrets);
  };
  const composer: Composer = new Composer(words, {
    draft: thread.draft,
    placeholder: words.text("composer.next"),
    wrote: (text) => void (thread.draft = text),
    stop,
    send: (text) => void (thread.tray.items.length > 0 ? give(text) : thread.detail?.next.steer === true ? thread.steer(text) : thread.send(text)),
    files: { link, project: project.id, tray: thread.tray, changed: () => sight() },
  });

  /** What he calls the model a session of these ran on. */
  const calls = (at: number, model: string): string => {
    const detail = [...thread.before].reverse()[at] ?? thread.detail;
    const choice = detail === null ? null : inUse(choices, detail);
    return choice === null ? model : nameOf(words, choice);
  };
  const written = (): Log => new Log(words, project.shown, (address) => void act(() => link.ask("app.open_link", { address })), calls);
  let log = written();
  const follow = (draw: () => void): void => {
    const along = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < NEAR;
    draw();
    if (along) scroll.scrollTop = scroll.scrollHeight;
  };
  /** The answer as far as it is written: it stands below the conversation until it is whole. */
  const growing = h("div", {});
  const grown = h("div", { class: "prose" });
  const writes = (): void => {
    if (thread.partial.length === 0) return fill(growing);
    if (grown.parentElement !== growing) fill(growing, grown);
    renew(grown, prose(thread.partial.join("\n"), (address) => void act(() => link.ask("app.open_link", { address })), (code) => copyButton(words, "copy.code", code)));
  };
  /** How it stands now: its name, whether it works or waits, and what he can do. */
  const stand = (): void => {
    const { detail } = thread;
    if (composer.text !== thread.draft) composer.write(thread.draft);
    fill(unsent, thread.problem !== null && problem(words, thread.problem));
    if (detail === null) return composer.allow(!thread.sending, false);
    fill(title, detail.title === null ? words.say("untitled") : h("bdi", {}, detail.title));
    named();
    sight();
    readKeys();
    const working = detail.state === "running";
    fill(below, detail.next.resume === "park" ? heldCard(state, project, detail, stop) : working ? h("p", { class: "status working", role: "status" }, orbit(1, "orbit small"), words.say("working")) : detail.state === "damaged" ? problem(words, new Refused({ code: "damaged", message: detail.next.why })) : null);
    composer.allow(detail.next.steer || (!thread.sending && (detail.next.send || detail.next.resume === "new_run")), working);
    composer.element.hidden = detail.next.resume === "park" || detail.state === "damaged";
    if (detail.next.undo) void Promise.all(all().map((of) => link.ask<{ changes: readonly ChangeView[] }>("sessions.changes", { session: of }))).then((made) => void (changes.hidden = made.every((each) => each.changes.every(({ files }) => files.every(({ undone }) => undone)))), () => undefined);
    else changes.hidden = true;
  };
  const whole = (): void => {
    if (thread.lost !== null) return fill(column, problem(words, thread.lost, button("plain", words.say("retry"), () => (void thread.open(), whole()))));
    if (!thread.whole) return fill(column, waiting(words.text("loading"), ["title", "line", "line", "short", "line", "line"]));
    log = written();
    for (const view of thread.views) log.add(view);
    fill(column, log.element, growing, below);
    writes();
    stand();
    scroll.scrollTop = scroll.scrollHeight;
  };

  fill(frame.main, h("header", { class: "bar titled" }, frame.menu(), h("div", { class: "names" }, title, h("p", { class: "caption" }, h("bdi", {}, project.name))), rename, remove, changes, keys, model), scroll, h("div", { class: "foot" }, olderNote(state, project), unsent, said, composer.element));
  let drawn = false;
  const draw = (): void => {
    whole();
    drawn = thread.whole;
  };
  draw();
  const off = thread.on((view) => {
    if (!drawn) return draw();
    follow(() => (view === null ? stand() : (log.add(view), readKeys())));
  });
  const quiet = thread.onWriting(() => {
    if (drawn) follow(writes);
  });
  composer.focus();
  return () => {
    off();
    quiet();
    composer.close();
  };
}

/** Begins a conversation with his first message, once, wherever he looks meanwhile; a refusal gives him his words back. */
async function begin(state: State, threads: Threads, project: Project, text: string, tray: Tray, secrets: readonly string[]): Promise<void> {
  const chosen = state.choices.get(project.id);
  const here = (): boolean => state.library === null && state.place.session === null && (state.place.project ?? project.id) === project.id;
  const draw = (said: Said): void => {
    if (!here()) return;
    state.said = said;
    state.changed("said");
  };
  state.drafts.delete(project.id);
  state.starting.set(project.id, text);
  draw(null);
  const since = (): string => {
    const wrote = state.drafts.get(project.id) ?? "";
    state.drafts.delete(project.id);
    state.starting.delete(project.id);
    return wrote;
  };
  try {
    const { id } = await state.link.ask<{ id: string }>("sessions.create", { project: project.id, ...(chosen === undefined ? {} : asked(chosen)) });
    const thread = threads.get(id);
    const sent = thread.send(text, tray.take(), secrets);
    await state.refresh();
    thread.draft = joined(thread.draft, since());
    // Where he went meanwhile, he stays.
    if (here()) await state.go({ project: project.id, session: id });
    await sent;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    state.drafts.set(project.id, joined(text, since()));
    draw({ error });
  }
}

/** A new conversation in a project: one question, and where to answer it. */
export function showNew(frame: Frame, state: State, threads: Threads, project: Project, before: Said): () => void {
  const { words, link } = state;
  const chosen = (): Choice | undefined => state.choices.get(project.id);
  const said = h("div", { aria: { live: "polite" } }, before !== null && ("key" in before ? h("p", { class: "soft" }, words.say(before.key)) : problem(words, before.error)));
  const tray = state.trays.get(project.id) ?? new Tray();
  state.trays.set(project.id, tray);
  let current: Choice | null = null;
  let offered: readonly Choice[] = [];
  const sight = (): void => composer.warn(sightWarning(words, tray, current, offered, (other) => {
    state.choices.set(project.id, other);
    void stand();
  }));
  const send = async (text: string): Promise<void> => {
    const secrets = await askSecrets(words, link, tray, current === null ? "" : nameOf(words, current));
    if (secrets !== null) await begin(state, threads, project, text, tray, secrets);
  };
  const composer: Composer = new Composer(words, {
    draft: state.drafts.get(project.id) ?? "",
    placeholder: words.text("composer.first"),
    wrote: (text) => void state.drafts.set(project.id, text),
    send: (text) => void send(text),
    files: { link, project: project.id, tray, changed: () => sight() },
  });
  const starting = state.starting.get(project.id);
  if (starting !== undefined) {
    // It is on its way: he sees his words, and what he writes meanwhile waits for the conversation.
    composer.allow(false, false);
    fill(frame.main, h("header", { class: "bar" }, frame.menu()), h("div", { class: "scroll" }, h("div", { class: "column" }, h("div", { class: "log" }, h("div", { class: "his" }, h("div", { dir: "auto" }, starting))), h("p", { class: "status working", role: "status" }, orbit(1, "orbit small"), words.say("working")))), h("div", { class: "foot" }, composer.element));
    composer.focus();
    return () => composer.close();
  }
  fill(frame.main, h("header", { class: "bar" }, frame.menu()), h("section", { class: "start" }, orbit(0, "orbit large"), h("h1", { tabindex: -1 }, words.say("start", { project: project.name })), h("p", { class: "caption", dir: "ltr" }, project.shown), olderNote(state, project), said, composer.element));
  // What it would run on, or why it cannot: the service decides.
  let now: (choices: readonly Choice[]) => Choice | null = () => null;
  const pick = (): void => void openModels(state, project.id, (choices) => now(choices), (choice) => {
    state.choices.set(project.id, choice);
    return stand();
  });
  const stand = async (): Promise<void> => {
    const choice = chosen();
    const [next, choices] = await Promise.all([link.ask<{ engine: string | null; model: string | null; refusal: string | null }>("sessions.next", { project: project.id, ...(choice === undefined ? {} : { engine: choice.engine, model: choice.model }) }), readChoices(link, project.id)]);
    const { engine, model, refusal } = next;
    now = (all) => (choice === undefined ? (all.find((each) => each.usual && each.engine === engine && each.model === model) ?? null) : same(all, choice));
    [current, offered] = [now(choices), choices];
    sight();
    const use = button("quiet", "", pick, { id: "open-models" });
    fill(use, h("bdi", {}, current === null ? (model ?? "") : nameOf(words, current)), icon("chevron"));
    fill(composer.under, model !== null && refusal === null && use);
    if (refusal !== null) fill(said, problem(words, new Refused({ code: "no_model", message: refusal }), button("plain", words.say("models"), pick)));
    else if (before === null) fill(said);
  };
  void stand().catch((error: unknown) => {
    if (!(error instanceof Refused)) throw error;
  });
  composer.focus();
  return () => composer.close();
}

