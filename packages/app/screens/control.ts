import { arrange, type Child, fill, h } from "./dom.js";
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
  const scroll = h("div", { class: "scroll", tabindex: -1 }, column);
  let ended = false;
  let drawing = 0;
  /** What stands in the room, by its key, with what it was made of: it is made anew only when that differs. */
  const kept = new Map<string, { readonly of: string; readonly element: HTMLElement }>();
  const used = new Set<string>();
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

  /** The element of this key; `of` is all that it says. */
  const keep = (key: string, of: unknown, make: () => HTMLElement): HTMLElement => {
    used.add(key);
    const text = JSON.stringify(of);
    const had = kept.get(key);
    // While the platform asks for his approval the card he pressed stands, so that what comes of it is said there.
    if (had !== undefined && (had.of === text || had.element.querySelector("[aria-busy=true]") !== null)) return had.element;
    const element = make();
    kept.set(key, { of: text, element });
    return element;
  };
  /** The same element for as long as it stands, holding these. */
  const holding = (key: string, make: () => HTMLElement, children: readonly HTMLElement[]): HTMLElement => {
    const element = keep(key, null, make);
    arrange(element, children);
    return element;
  };

  const asks = (each: Conversation, project: Project, detail: Detail): HTMLElement =>
    keep(`asks ${each.id}`, [detail.fix, detail.reason, detail.runs, detail.title, called(each), project.id, project.name], () =>
      h("li", {}, heldCard(state, project, detail, () => void act(() => link.ask("queue.decide", { session: each.id, decision: "stop" })), h("header", { class: "whose" }, icon("hand"), h("div", {}, head(each, project))))),
    );
  const working = (each: Conversation, project: Project): HTMLElement => {
    const { id, doing, title } = each;
    const target = doing?.target ?? null;
    return holding(`work ${id}`, () => h("li", { class: "at-work" }), [
      keep(`work head ${id}`, [title, project.name, called(each)], () => h("header", {}, orbit(1, "orbit small"), h("div", {}, head(each, project)))),
      keep(`work doing ${id}`, [doing, project.shown], () => h("p", { class: "doing" }, doing === null ? words.say("doing.thinking") : [toolWords(words, doing.tool), target !== null && [" ", h("code", { dir: "ltr", title: target }, within(project.shown, target))]])),
      holding(`work foot ${id}`, () => h("footer"), [
        keep(`work uses ${id}`, each.used, () => h("p", { class: "caption" }, uses(each))),
        keep(`work stop ${id}`, title, () => button("quiet", words.say("stop"), () => void act(() => link.ask("sessions.stop", { session: id })), { icon: "stop", label: words.text("stop.named", { title: title ?? words.text("untitled") }) })),
      ]),
    ]);
  };
  const line = (each: Conversation, project: Project): HTMLElement =>
    keep(`line ${each.id}`, [each.title, project.name, called(each), each.used, each.wants, each.state, each.reason], () =>
      h("li", {}, h("button", { type: "button", class: "package", data: { key: each.id }, on: { click: () => open(each) } }, h("span", { class: "title" }, titleOf(each)), h("span", { class: "caption" }, h("bdi", {}, project.name), " · ", h("bdi", {}, called(each)), " · ", uses(each)), each.wants === "look" && h("span", { class: "soft" }, words.has(`state.${each.state}`) && [words.say(`state.${each.state}`), each.reason !== null && ". "], each.reason !== null && reasonWords(words, each.reason)), icon("forward"))),
    );
  /** A group with its name and how many it holds; none is no group. */
  const part = (name: string, className: string, rows: readonly HTMLElement[]): readonly HTMLElement[] =>
    rows.length === 0 ? [] : [holding(name, () => h("section"), [keep(`${name} name`, rows.length, () => h("h2", {}, words.say(name), " ", h("span", { class: "many" }, words.number(rows.length)))), holding(`${name} list`, () => h("ul", { class: className }), rows)])];

  /** Hears each conversation that is at work or waits, so that the room is as things are; the list is read again when one moves. */
  const follow = (these: readonly Conversation[]): void => {
    for (const [id, off] of followed) {
      if (these.some((each) => each.id === id)) continue;
      off();
      followed.delete(id);
    }
    for (const { id } of these) if (!followed.has(id)) followed.set(id, threads.get(id).on((view) => void ((view?.kind === "tool_call" || view?.kind === "usage") && state.look())));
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
    await Promise.all([...new Set(newest.map(({ project }) => project.id))].filter((id) => !choices.has(id)).map(async (id) => {
      // One that cannot be read is asked for again the next time; until then a model goes by the service's name for it.
      const read = await readChoices(link, id).catch((error: unknown) => {
        if (error instanceof Refused) return null;
        throw error;
      });
      if (read !== null) choices.set(id, read);
    }));
    const details = await Promise.all(answers.map(({ each }) => link.ask<Detail>("sessions.show", { session: each.id, screen: "page" }).catch((error: unknown) => {
      if (error instanceof Refused) return null;
      throw error;
    })));
    if (ended || mine !== drawing) return;
    const held = document.activeElement instanceof HTMLElement && column.contains(document.activeElement) ? document.activeElement : null;
    if (column.firstChild !== said) fill(column);
    used.clear();
    arrange(column, [
      said,
      ...(answers.length + looks.length + works.length > 0 ? [] : [keep("quiet", null, () => notice(orbit(0, "orbit large"), words.say("control.quiet"), words.say("control.quiet.says"), button("main", words.say("untitled"), () => void state.go({ project: state.place.project, session: null }), { icon: "plus" })))]),
      ...part("control.answer", "asking", answers.map(({ each, project }, index) => {
        const detail = details[index];
        // One whose question cannot be read here is still named: it leads to the conversation.
        return detail === null || detail === undefined || detail.next.resume !== "park" ? line(each, project) : asks(each, project, detail);
      })),
      ...part("control.work", "works", works.map(({ each, project }) => working(each, project))),
      ...part("control.look", "", looks.map(({ each, project }) => line(each, project))),
      ...(rest.length === 0 ? [] : [holding("rest", () => h("details", { class: "rest" }), [keep("rest name", rest.length, () => h("summary", {}, words.count("control.rest", rest.length))), holding("rest list", () => h("ul"), rest.map(({ each, project }) => line(each, project)))])]),
    ]);
    for (const key of kept.keys()) if (!used.has(key)) kept.delete(key);
    if (held === null || document.activeElement === held) return;
    // What he was on moved, was made anew or is gone: he goes with it, or stays in the room.
    const key = held.dataset["key"];
    const to = held.isConnected ? held : key === undefined ? null : column.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
    (to ?? scroll).focus({ preventScroll: true });
  };

  fill(frame.main, h("header", { class: "bar titled" }, frame.menu(), h("div", { class: "names" }, h("h1", { class: "name", tabindex: -1 }, words.say("control")))), scroll);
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
