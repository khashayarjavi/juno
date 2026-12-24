import { type Child, fill, h } from "./dom.js";
import type { Frame } from "./frame.js";
import { heldCard } from "./held.js";
import { icon, orbit } from "./icons.js";
import { Refused } from "./link.js";
import { reasonWords, toolWords, within } from "./log.js";
import { type Choice, inUse, nameOf, readChoices } from "./models.js";
import { button, notice, problem, waiting } from "./parts.js";
import type { Conversation, Project, State } from "./state.js";
import type { Detail, Threads } from "./threads.js";

/**
 * The control room (3B.5): every conversation that wants him or is at work, what needs him first at the top, and what
 * each uses. Which is which is the service's to say (`wants`, `at_work`, `doing`; D-1013); this only sets them out.
 */
export function showControl(frame: Frame, state: State, threads: Threads): { readonly end: () => void; readonly again: () => void } {
  const { words, link } = state;
  const said = h("div", { aria: { live: "polite" } });
  const column = h("div", { class: "column control" });
  let ended = false;
  let drawing = 0;
  /** The details of those that wait for his answer, and a card for each: one he has his hands on is not made anew. */
  const cards = new Map<string, { readonly of: string; readonly element: HTMLElement }>();
  /** The choices of each project, to call a model what he calls it. */
  const choices = new Map<string, readonly Choice[]>();
  /** What stops hearing each conversation that is followed here. */
  const followed = new Map<string, () => void>();

  const act = async (doing: () => Promise<unknown>): Promise<void> => {
    fill(said);
    try {
      await doing();
      await state.refresh();
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      fill(said, problem(words, error));
    }
  };
  const titleOf = ({ title }: Conversation): Child => (title === null ? words.say("untitled") : h("bdi", {}, title));
  const open = ({ id, project }: Conversation): void => void state.go({ project, session: id });
  /** Its name, which leads to it, and where it is. */
  const head = (each: Conversation, project: Project): Child => [h("h3", {}, h("button", { type: "button", class: "to", data: { key: each.id }, on: { click: () => open(each) } }, titleOf(each))), h("p", { class: "caption" }, h("bdi", {}, project.name), " · ", h("bdi", {}, called(each)))];
  const called = (each: Conversation): string => {
    const choice = inUse(choices.get(each.project) ?? [], each);
    return choice === null ? each.model : nameOf(words, choice);
  };
  const uses = ({ used }: Conversation): Child =>
    used.tokens_in + used.tokens_out + used.tokens_cached === 0
      ? words.say("used.nothing")
      : [words.say("used", { read: words.short(used.tokens_in), written: words.short(used.tokens_out) }), used.tokens_cached > 0 && [" ", words.say("used.again", { again: words.short(used.tokens_cached) })]];

  const asks = (each: Conversation, project: Project, detail: Detail): HTMLElement => {
    const of = JSON.stringify([detail.fix, detail.reason, detail.runs, detail.title, called(each), project]);
    const had = cards.get(each.id);
    if (had?.of === of) return had.element;
    const element = heldCard(state, project, detail, () => void act(() => link.ask("queue.decide", { session: each.id, decision: "stop" })), h("header", { class: "whose" }, icon("hand"), h("div", {}, head(each, project))));
    cards.set(each.id, { of, element });
    return element;
  };
  const working = (each: Conversation, project: Project): HTMLElement => {
    const { doing } = each;
    const target = doing?.target ?? null;
    return h(
      "li",
      { class: "at-work" },
      h("header", {}, orbit(1, "orbit small"), h("div", {}, head(each, project))),
      h("p", { class: "doing" }, doing === null ? words.say("doing.thinking") : [toolWords(words, doing.tool), target !== null && [" ", h("code", { dir: "ltr", title: target }, within(project.shown, target))]]),
      h("footer", {}, h("p", { class: "caption" }, uses(each)), button("quiet", words.say("stop"), () => void act(() => link.ask("sessions.stop", { session: each.id })), { icon: "stop", label: words.text("stop.named", { title: each.title ?? words.text("untitled") }) })),
    );
  };
  const line = (each: Conversation, project: Project): HTMLElement =>
    h("li", {}, h("button", { type: "button", class: "package", data: { key: each.id }, on: { click: () => open(each) } }, h("span", { class: "title" }, titleOf(each)), h("span", { class: "caption" }, h("bdi", {}, project.name), " · ", h("bdi", {}, called(each)), " · ", uses(each)), each.wants === "look" && h("span", { class: "soft" }, words.has(`state.${each.state}`) && [words.say(`state.${each.state}`), each.reason !== null && ". "], each.reason !== null && reasonWords(words, each.reason)), icon("forward")));

  /** Hears each conversation that is at work or waits, so that the room is as things are; the list is read again when one moves. */
  const follow = (these: readonly Conversation[]): void => {
    for (const [id, off] of followed) {
      if (these.some((each) => each.id === id)) continue;
      off();
      followed.delete(id);
    }
    for (const { id } of these) if (!followed.has(id)) followed.set(id, threads.get(id).on((view) => void (view?.kind === "tool_call" && state.look())));
  };

  const draw = async (): Promise<void> => {
    const { projects, conversations } = state;
    if (projects.is !== "here" || conversations.is !== "here") return;
    const mine = (drawing += 1);
    const there = conversations.value.flatMap((each) => {
      const project = projects.value.find(({ id }) => id === each.project);
      return project === undefined || each.handoff.to !== null ? [] : [{ each, project }];
    });
    const newest = there.sort((one, other) => other.each.place - one.each.place);
    // What he began first comes first among those that wait for his answer; elsewhere the newest does.
    const answers = newest.filter(({ each }) => each.wants === "answer").reverse();
    const looks = newest.filter(({ each }) => each.wants === "look");
    const works = newest.filter(({ each }) => each.at_work);
    const rest = newest.filter(({ each }) => each.wants === null && !each.at_work && each.title !== null);
    follow([...answers, ...works].map(({ each }) => each));
    await Promise.all([...new Set(newest.map(({ project }) => project.id))].filter((id) => !choices.has(id)).map(async (id) => void choices.set(id, await readChoices(link, id).catch((): readonly Choice[] => []))));
    const details = await Promise.all(answers.map(({ each }) => link.ask<Detail>("sessions.show", { session: each.id, screen: "page" }).catch((error: unknown) => {
      if (error instanceof Refused) return null;
      throw error;
    })));
    if (ended || mine !== drawing) return;
    for (const id of cards.keys()) if (!answers.some(({ each }) => each.id === id)) cards.delete(id);
    const held = document.activeElement instanceof HTMLElement && column.contains(document.activeElement) ? document.activeElement : null;
    const key = held?.dataset["key"] ?? "";
    const part = (name: string, count: number, list: Child): Child => count > 0 && h("section", {}, h("h2", {}, words.say(name), " ", h("span", { class: "many" }, words.number(count))), list);
    fill(
      column,
      said,
      answers.length + looks.length + works.length === 0 && notice(orbit(0, "orbit large"), words.say("control.quiet"), words.say("control.quiet.says"), button("main", words.say("untitled"), () => void state.go({ project: state.place.project, session: null }), { icon: "plus" })),
      part("control.answer", answers.length, h("ul", { class: "asking" }, answers.map(({ each, project }, index) => {
        const detail = details[index];
        // One whose question cannot be read here is still named: it leads to the conversation.
        return detail === null || detail === undefined || detail.next.resume !== "park" ? line(each, project) : h("li", {}, asks(each, project, detail));
      }))),
      part("control.work", works.length, h("ul", { class: "works" }, works.map(({ each, project }) => working(each, project)))),
      part("control.look", looks.length, h("ul", {}, looks.map(({ each, project }) => line(each, project)))),
      rest.length > 0 && h("details", { class: "rest", open: resting }, h("summary", {}, words.count("control.rest", rest.length)), h("ul", {}, rest.map(({ each, project }) => line(each, project)))),
    );
    column.querySelector("details.rest")?.addEventListener("toggle", (event) => void (resting = (event.currentTarget as HTMLDetailsElement).open));
    if (held !== null && document.activeElement !== held) (held.isConnected ? held : key === "" ? null : column.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`))?.focus();
  };
  let resting = false;

  fill(frame.main, h("header", { class: "bar titled" }, frame.menu(), h("div", { class: "names" }, h("h1", { class: "name", tabindex: -1 }, words.say("control")))), h("div", { class: "scroll", tabindex: -1 }, column));
  fill(column, waiting(words.text("loading"), ["title", "line", "short", "line", "short"]));
  const again = (): void =>
    void draw().catch((error: unknown) => {
      if (!(error instanceof Refused)) throw error;
      if (!ended) fill(column, problem(words, error, button("plain", words.say("retry"), again)));
    });
  again();
  return {
    end: () => {
      ended = true;
      for (const off of followed.values()) off();
    },
    again,
  };
}
