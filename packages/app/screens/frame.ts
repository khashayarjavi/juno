import { Kept, h } from "./dom.js";
import { dialog } from "./dialog.js";
import { icon, orbit } from "./icons.js";
import { look } from "./look.js";
import { button, iconButton, problem, waiting } from "./parts.js";
import { addProject } from "./projects.js";
import { openProject } from "./project.js";
import { openChoose } from "./manage.js";
import { openSettings } from "./settings.js";
import { type Conversation, type State, lastOf } from "./state.js";
import type { Threads } from "./threads.js";

/** The frame round every screen: his projects and conversations at the side, and one screen beside them. */
export class Frame {
  readonly #state: State;
  readonly #rail = h("nav", { class: "rail", id: "rail" });
  #kept = new Kept();
  readonly #app = h("div", { class: "app" });
  readonly main = h("main", { id: "main", tabindex: -1 });
  readonly #threads: Threads;

  constructor(state: State, threads: Threads) {
    this.#state = state;
    this.#threads = threads;
    this.#app.append(this.#rail, this.main);
    document.body.replaceChildren(this.#app);
    state.on("settings", () => this.look());
    state.on("lists", () => this.#side());
    state.on("service", () => this.#side());
    state.on("place", () => {
      this.showSide(false);
      this.#side();
    });
    this.look();
  }

  /** On a narrow window the side lies over the screen, and opens and closes. */
  showSide(open: boolean): void {
    this.#app.classList.toggle("side-open", open);
    if (open) this.#rail.querySelector<HTMLElement>("button")?.focus();
  }

  /** The way to the side, on a screen too narrow to hold it. */
  menu(): HTMLElement {
    return iconButton("menu", this.#state.words.text("side.open"), () => this.showSide(true), { class: "narrow-only" });
  }

  /** Adds a project, and says on the page what came of it. */
  async addProject(): Promise<void> {
    const state = this.#state;
    const came = await addProject(state);
    const begins = state.library === null && !state.control && state.place.session === null;
    // Where the page has no place for it, it is said in a window: he hears of it wherever he is.
    if (came !== null && !begins) return void dialog(state.words, state.words.text("project.new"), ["key" in came ? h("p", {}, state.words.say(came.key)) : problem(state.words, came.error)]);
    if (came === null && state.said === null) return;
    state.said = came;
    state.changed("said");
  }

  get sideOpen(): boolean {
    return this.#app.classList.contains("side-open");
  }

  look(): void {
    const { settings, words } = this.#state;
    // In another language nothing stays as it was.
    if (document.documentElement.lang !== words.language.code) this.#kept = new Kept();
    look(settings, words);
    this.#side();
  }

  #side(): void {
    const { words, projects, conversations, control, library } = this.#state;
    const kept = this.#kept;
    const running = conversations.is === "here" ? conversations.value.filter(({ at_work }) => at_work).length : 0;
    const wanting = conversations.is === "here" ? conversations.value.filter(({ wants }) => wants === "answer").length : 0;
    const any = projects.is === "here" && projects.value.length > 0;
    this.#rail.setAttribute("aria-label", words.text("side"));
    kept.draw(this.#rail, () => [
      kept.keep("brand", running, () => h("header", { class: "brand" }, orbit(running), h("span", { class: "name" }, "JUNO"), h("span", { class: "caption", role: "status" }, running > 0 && words.count("at_work", running)), iconButton("close", words.text("side.close"), () => this.showSide(false), { class: "narrow-only" }))),
      kept.holding("list", () => h("div", { class: "list" }), this.#list(projects, conversations)),
      ...(any ? [kept.keep("add", null, () => h("div", { class: "add" }, button("quiet", words.text("project.new"), () => void this.addProject(), { icon: "plus" })))] : []),
      kept.holding("foot", () => h("footer"), [
        ...(any ? [kept.keep("control", [wanting, control], () => button("quiet", [words.say("control"), wanting > 0 && h("span", { class: "tag paid many" }, words.number(wanting), h("span", { class: "unseen" }, " ", words.say("state.parked")))], () => this.#state.openControl(), { icon: "control", id: "open-control", current: control }))] : []),
        ...(projects.is === "here" ? [kept.keep("library", library !== null, () => button("quiet", words.text("library"), () => this.#state.openLibrary(), { icon: "library", id: "open-library", current: library !== null }))] : []),
        kept.keep("settings", null, () => button("quiet", words.text("settings"), () => openSettings(this.#state), { icon: "settings", keys: "Control+Comma", id: "open-settings" })),
      ]),
    ]);
  }

  #list(projects: State["projects"], conversations: State["conversations"]): readonly HTMLElement[] {
    const { words, place } = this.#state;
    const kept = this.#kept;
    if (projects.is === "waiting" && !this.#state.service.up) return [];
    if (projects.is === "waiting" || conversations.is === "waiting") return [kept.keep("waiting", null, () => waiting(words.text("loading.list"), ["short", "line", "line", "short", "line"]))];
    const lost = projects.is === "lost" ? projects.error : conversations.is === "lost" ? conversations.error : null;
    if (lost !== null) return [kept.keep("lost", [lost.code, lost.message], () => problem(words, lost))];
    if (projects.is === "lost" || conversations.is === "lost") return [];
    if (projects.value.length === 0) return [kept.keep("none", null, () => h("p", { class: "soft empty" }, words.say("side.none")))];
    const placed = this.#state.library !== null || this.#state.control ? undefined : conversations.value.find(({ id }) => id === place.session);
    const here = placed === undefined ? null : lastOf(conversations.value, placed).id;
    // The newest first; one that went on in another is that other.
    const newest = [...conversations.value].sort((one, other) => other.place - one.place);
    return [...projects.value].reverse().map((project) => {
      const { id, name, shown } = project;
      const mine = newest.filter((conversation) => conversation.project === id && conversation.handoff.to === null);
      return kept.holding(`project ${id}`, () => h("section", { class: "project" }), [
        kept.keep(`project name ${id}`, [name, shown, mine.map((each) => [each.id, each.title])], () => h("h2", { title: shown }, icon("folder"), h("bdi", {}, name), mine.length > 0 && iconButton("trash", words.text("delete.choose", { project: name }), () => openChoose(this.#state, this.#threads, project, mine)), iconButton("plus", words.text("conversation.new_in", { project: name }), () => void this.#state.go({ project: id, session: null })), iconButton("settings", words.text("project.of", { project: name }), () => openProject(this.#state, id)))),
        mine.length === 0 ? kept.keep(`project empty ${id}`, null, () => h("p", { class: "soft empty" }, words.say("side.no_conversations"))) : kept.holding(`project list ${id}`, () => h("ul"), mine.map((conversation) => this.#row(conversation, conversation.id === here))),
      ]);
    });
  }

  #row({ id, project, title, state, wants, at_work }: Conversation, here: boolean): HTMLElement {
    const { words } = this.#state;
    const says = `state.${state}`;
    return this.#kept.keep(`row ${id}`, [project, title, state, wants, at_work, here], () =>
      h("li", {}, h("button", { type: "button", class: "row", data: { key: id, wants: wants ?? (at_work ? "work" : undefined) }, aria: { current: here ? "page" : undefined }, on: { click: () => void this.#state.go({ project, session: id }) } }, h("span", { class: "dot" }), h("span", { class: "title" }, title === null ? words.say("untitled") : h("bdi", {}, title)), words.has(says) && h("span", { class: wants !== null ? "caption" : "unseen" }, words.say(says)))),
    );
  }
}
