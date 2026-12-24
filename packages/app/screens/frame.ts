import { type Child, fill, h } from "./dom.js";
import { icon, orbit } from "./icons.js";
import { button, iconButton, problem, waiting } from "./parts.js";
import { openSettings } from "./settings.js";
import type { Conversation, State } from "./state.js";

/** THE rule of which conversations are at work: the ones the service says run now. */
const atWork = ({ state }: Conversation): boolean => state === "running";

/** The states a list says in words: the ones that want him. The others are a dot, or nothing, and a word for a screen reader. */
const WANTS_HIM: readonly string[] = ["parked", "failed", "interrupted", "damaged"];

/** The frame round every screen: his projects and conversations at the side, and one screen beside them. */
export class Frame {
  readonly #state: State;
  readonly #rail = h("nav", { class: "rail", id: "rail" });
  readonly #app = h("div", { class: "app" });
  readonly main = h("main", { id: "main", tabindex: -1 });

  constructor(state: State) {
    this.#state = state;
    this.#app.append(this.#rail, this.main);
    document.body.replaceChildren(this.#app);
    state.on("settings", () => this.#look());
    state.on("lists", () => this.#side());
    state.on("service", () => this.#side());
    state.on("place", () => {
      this.showSide(false);
      this.#side();
    });
    this.#look();
  }

  /** On a narrow window the side lies over the screen, and opens and closes. */
  showSide(open: boolean): void {
    this.#app.classList.toggle("side-open", open);
    if (open) this.#rail.querySelector<HTMLElement>("button")?.focus();
  }

  get sideOpen(): boolean {
    return this.#app.classList.contains("side-open");
  }

  #look(): void {
    const { settings, words } = this.#state;
    const root = document.documentElement;
    root.lang = words.language.code;
    root.dir = words.language.direction;
    const dark = settings.theme === "dark" || (settings.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    root.dataset["theme"] = dark ? "dark" : "light";
    root.style.fontSize = `${String(settings.text_scale * 100)}%`;
    this.#side();
  }

  #side(): void {
    const { words, projects, conversations } = this.#state;
    const held = document.activeElement instanceof HTMLElement && this.#rail.contains(document.activeElement) ? (document.activeElement.dataset["key"] ?? document.activeElement.id) : "";
    const running = conversations.is === "here" ? conversations.value.filter(atWork).length : 0;
    this.#rail.setAttribute("aria-label", words.text("side"));
    fill(
      this.#rail,
      h("header", { class: "brand" }, orbit(running), h("span", { class: "name" }, "JUNO"), h("span", { class: "caption", role: "status" }, running > 0 && words.count("at_work", running)), iconButton("close", words.text("side.close"), () => this.showSide(false), { class: "narrow-only" })),
      h("div", { class: "list" }, this.#list(projects, conversations)),
      h("footer", {}, button("quiet", words.text("settings"), () => openSettings(this.#state), { icon: "settings", keys: "Control+Comma", id: "open-settings" })),
    );
    if (held !== "") this.#rail.querySelector<HTMLElement>(`[data-key="${CSS.escape(held)}"], #${CSS.escape(held)}`)?.focus();
  }

  #list(projects: State["projects"], conversations: State["conversations"]): Child {
    const { words, place } = this.#state;
    if (projects.is === "waiting" && !this.#state.service.up) return null;
    if (projects.is === "waiting" || conversations.is === "waiting") return waiting(words.text("loading.list"), ["short", "line", "line", "short", "line"]);
    if (projects.is === "lost") return problem(words, projects.error);
    if (conversations.is === "lost") return problem(words, conversations.error);
    if (projects.value.length === 0) return h("p", { class: "soft empty" }, words.say("side.none"));
    // The newest first.
    const newest = [...conversations.value].sort((one, other) => other.place - one.place);
    return [...projects.value].reverse().map((project) => {
      const mine = newest.filter((conversation) => conversation.project === project.id);
      return h("section", { class: "project" }, h("h2", { title: project.path }, icon("folder"), h("bdi", {}, project.name)), mine.length === 0 ? h("p", { class: "soft empty" }, words.say("side.no_conversations")) : h("ul", {}, mine.map((conversation) => h("li", {}, this.#row(conversation, conversation.id === place.session)))));
    });
  }

  #row(conversation: Conversation, here: boolean): HTMLElement {
    const { words } = this.#state;
    const { id, project, title, state } = conversation;
    const says = `state.${state}`;
    return h("button", { type: "button", class: "row", data: { key: id, state }, aria: { current: here ? "page" : undefined }, on: { click: () => void this.#state.go({ project, session: id }) } }, h("span", { class: "dot" }), h("span", { class: "title" }, title === null ? words.say("untitled") : h("bdi", {}, title)), words.has(says) && h("span", { class: WANTS_HIM.includes(state) ? "caption" : "unseen" }, words.say(says)));
  }
}
