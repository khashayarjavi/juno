import type { Found, FoundSkill, InstallResult, PackageView } from "../../service/src/index.js";
import { type Opened, dialog } from "./dialog.js";
import { type Child, fill, h } from "./dom.js";
import type { Frame } from "./frame.js";
import { icon } from "./icons.js";
import { Refused } from "./link.js";
import { button, iconButton, notice, problem, waiting } from "./parts.js";
import type { Project, State } from "./state.js";
import { type Server, openTools } from "./tools.js";

/** How many lines of what a package asks for its page shows before "More" (B-572). */
const SHORT = 4;

/** What a package's own text is shown as: text, in its own direction. */
const own = (text: string): HTMLElement => h("bdi", {}, text);

const kindWords = (words: State["words"], kind: PackageView["kind"]): Child => words.say(`kind.${kind.replace("-", "_")}`);

/**
 * The library (3B.4): what he added, what waits for him, and what his projects bring. A package's words are its maker's:
 * they are shown and never followed. Every fact, and every refusal, is the service's.
 */
export function showLibrary(frame: Frame, state: State): () => void {
  const { words, link } = state;
  const projects: readonly Project[] = state.projects.is === "here" ? state.projects.value : [];
  const said = h("div", { aria: { live: "polite" } });
  const column = h("div", { class: "column library" });
  const bar = h("header", { class: "bar titled" });
  let ended = false;
  fill(frame.main, bar, h("div", { class: "scroll", tabindex: -1 }, column));

  const kindOf = ({ kind, version }: Pick<PackageView, "kind" | "version">): Child => [kindWords(words, kind), " · ", h("bdi", { dir: "ltr" }, version)];
  const nameOf = (id: string): string => projects.find((project) => project.id === id)?.name ?? id;
  /** Where it is on, in one line. */
  const onIn = ({ on }: PackageView): string => {
    const named = (ids: readonly string[]): string => ids.map(nameOf).join(", ");
    if (on.everywhere) return on.except.length === 0 ? words.text("on.everywhere") : words.text("on.except", { projects: named(on.except) });
    return on.projects.length === 0 ? words.text("on.off") : words.text("on.in", { projects: named(on.projects) });
  };

  /** Does one thing with the service; the page then shows what came of it, or why nothing did. */
  const act = async (doing: () => Promise<unknown>, then: () => Promise<void> | void): Promise<void> => {
    for (const each of column.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")) each.disabled = true;
    fill(said);
    try {
      await doing();
      if (!ended) await then();
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (ended) return;
      const { package: at } = state.library ?? { package: null };
      await (at === null ? list(problem(words, error)) : page(at, problem(words, error)));
    }
  };
  const good = (key: string, title: string): HTMLElement => h("p", { class: "note good", role: "status" }, words.say(key, { title }));
  const go = (name: string | null, message: Child = null): Promise<void> => {
    state.library = { package: name };
    return name === null ? list(message) : page(name, message);
  };
  const loading = (): void => fill(column, said, waiting(words.text("loading"), ["title", "line", "short", "line", "short"]));
  /** What an install came to, on the package's own page. */
  const added = (result: InstallResult): void => {
    if (result.outcome !== "choose") void go(result.package.name, good(`added.${result.outcome}`, result.package.title));
  };
  const add = (): void => void openAdd(state, added);

  /** Everything there is. */
  const list = async (message: Child = null): Promise<void> => {
    fill(bar, frame.menu(), h("div", { class: "names" }, h("h1", { class: "name", tabindex: -1 }, words.say("library"))));
    fill(said, message);
    loading();
    let packages: readonly PackageView[];
    let found: readonly (Found & { readonly project: Project })[];
    try {
      ({ packages } = await link.ask<{ packages: readonly PackageView[] }>("extensions.list"));
      found = await Promise.all(projects.map(async (project) => ({ project, ...(await link.ask<Found>("skills.found", { project: project.id })) })));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (!ended) fill(column, problem(words, error, button("plain", words.say("retry"), () => void list())));
      return;
    }
    if (ended || state.library?.package !== null) return;
    const wants = packages.filter(({ waiting: next, damaged }) => next !== null || damaged !== null);
    const skills = found.flatMap(({ project, skills: these }) => these.map((skill) => ({ project, skill })));
    const refused = found.flatMap(({ refused: these }) => these);
    if (packages.length + skills.length + refused.length === 0) {
      fill(column, said, notice(icon("library"), words.say("library.none"), words.say("library.says"), button("main", words.say("library.add"), add, { icon: "plus" })));
      return;
    }
    fill(
      column,
      said,
      h("div", { class: "lead" }, h("p", { class: "soft" }, words.say("library.says")), button("main", words.say("library.add"), add, { icon: "plus" })),
      wants.length > 0 && h("section", {}, h("h2", {}, words.say("library.wants")), h("ul", {}, wants.map((view) => row(view, h("span", { class: "tag paid" }, words.say(view.damaged === null ? "library.asks_more" : "library.damaged")))))),
      packages.length > wants.length && h("section", {}, h("h2", {}, words.say("library.yours")), h("ul", {}, packages.filter((view) => !wants.includes(view)).map((view) => row(view, null)))),
      skills.length > 0 && h("section", {}, h("h2", {}, words.say("library.found")), h("p", { class: "soft" }, words.say("library.found.says")), h("ul", {}, skills.map(({ project, skill }) => offered(project, skill)))),
      refused.length > 0 && h("details", {}, h("summary", {}, words.count("library.not_taken", refused.length)), h("ul", { class: "plain" }, refused.map(({ path, reason }) => h("li", {}, h("code", { dir: "ltr" }, path), " ", own(reason))))),
    );
  };
  const row = (view: PackageView, tag: Child): HTMLElement =>
    h("li", {}, h("button", { type: "button", class: "package", data: { key: view.name }, on: { click: () => void go(view.name) } }, h("span", { class: "title" }, own(view.title)), h("span", { class: "soft" }, own(view.description)), h("span", { class: "caption" }, kindWords(words, view.kind), " · ", onIn(view)), tag, icon("forward")));
  const offered = (project: Project, { title, description, path, hash, changed }: FoundSkill): HTMLElement =>
    h("li", { class: "offered" }, h("span", { class: "title" }, own(title)), h("span", { class: "soft" }, own(description)), h("span", { class: "caption" }, own(project.name)), button("plain", words.say(changed ? "found.take" : "found.add"), () => void act(async () => added(await link.ask<InstallResult>("extensions.install", { project: project.id, path, hash })), () => undefined)));

  /** One package: what it is, what it asks for and where it is on. The rest comes when he asks for it (B-572). */
  const page = async (name: string, message: Child = null): Promise<void> => {
    fill(bar, frame.menu(), iconButton("back", words.text("library.back"), () => void go(null)), h("div", { class: "names" }, h("h1", { class: "name", tabindex: -1 }, words.say("library"))));
    fill(said, message);
    loading();
    let view: PackageView;
    let here: readonly { readonly project: Project; readonly on: boolean; readonly servers: readonly Server[] }[];
    try {
      view = await link.ask<PackageView>("extensions.show", { package: name });
      const mine = [name, ...view.parts.map((part) => part.name)];
      here = await Promise.all(
        projects.map(async (project) => {
          const on = (await link.ask<PackageView>("extensions.show", { package: name, project: project.id })).on.here === true;
          const servers = on ? (await link.ask<{ servers: readonly Server[] }>("tools.list", { project: project.id })).servers.filter((server) => mine.includes(server.package)) : [];
          return { project, on, servers };
        }),
      );
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (!ended) fill(column, problem(words, error, button("plain", words.say("library.back"), () => void go(null))));
      return;
    }
    if (ended || state.library?.package !== name) return;
    const again = (key: string) => (): Promise<void> => page(name, good(key, view.title));
    const turn = (label: Child, on: boolean, project: string | null): HTMLElement => {
      const where = project === null ? {} : { project };
      const box = h("input", { type: "checkbox", role: "switch", checked: on, on: { change: () => void act(() => (box.checked ? link.ask("extensions.enable", { package: name, hash: view.hash, ...where }) : link.ask("extensions.disable", { package: name, ...where })), again(box.checked ? "turned.on" : "turned.off")) } });
      return h("label", { class: "switch" }, h("span", {}, label), box);
    };
    const { waiting: next } = view;
    const asks = view.asks_grouped;
    const servers = here.flatMap(({ project, servers: these }) => these.map((server) => ({ project, server })));
    fill(
      column,
      said,
      h("header", { class: "head" }, h("p", { class: "caption" }, kindOf(view)), h("h2", { class: "big", tabindex: -1 }, own(view.title)), h("p", { class: "soft" }, own(view.description))),
      view.damaged !== null && problem(words, new Refused({ code: "package", message: view.damaged })),
      view.not_yet !== null && h("p", { class: "note" }, own(view.not_yet)),
      next !== null &&
        h("section", { class: "held" }, h("header", {}, icon("hand"), h("h2", {}, words.say("update"))), h("p", { class: "strong" }, words.say("update.says", { version: next.version })), next.changes.asks_more.length > 0 && h("ul", { class: "asks" }, next.changes.asks_more.map((ask) => h("li", {}, own(ask)))), next.changes.moved_from !== null && h("p", {}, words.say("update.moved", { from: next.changes.moved_from, to: next.source.place })), h("p", { class: "soft" }, words.say("update.until")),
          h("div", { class: "actions" }, button("main", words.say("update.take"), () => void act(() => link.ask("extensions.decide", { package: name, hash: next.hash, decision: "accept" }), again("updated"))), button("plain", words.say("update.keep"), () => void act(() => link.ask("extensions.decide", { package: name, hash: next.hash, decision: "refuse" }), again("update.kept"))))),
      h("section", {}, h("h3", {}, words.say("asks")), asks.length === 0 ? h("p", { class: "soft" }, words.say("asks.none")) : [h("ul", { class: "asks" }, asks.slice(0, SHORT).map((ask) => h("li", {}, own(ask)))), h("p", { class: "caption" }, words.say("asks.says"))]),
      h("section", {}, h("h3", {}, words.say("on")), h("div", { class: "switches" }, turn(words.say("on.all"), view.on.everywhere, null), here.map(({ project, on }) => turn(own(project.name), on, project.id)))),
      servers.length > 0 &&
        h("section", {}, h("h3", {}, words.say("tools")), h("ul", { class: "files" }, servers.map(({ project, server }) => h("li", {}, h("span", {}, own(server.title), " · ", own(project.name)), h("span", { class: "caption" }, server.tools === 0 ? words.say("tools.unused") : words.count("tools.used", server.tools)), button(server.tools === 0 ? "main" : "plain", words.say("tools.choose"), () => openTools(state, project.id, server, () => void page(name, good("tools.ready", server.title)))))))),
      more(view, asks.slice(SHORT), again),
    );
    if (message === null) column.querySelector<HTMLElement>(".big")?.focus();
  };

  /** The rest of a package's page. */
  const more = (view: PackageView, asks: readonly string[], again: (key: string) => () => Promise<void>): HTMLElement => {
    const { name, title, source, parts, documents, later, files, order, before } = view;
    const part = (label: string, body: Child): Child => h("section", {}, h("h3", {}, words.say(label)), body);
    const lines = (all: readonly { readonly title: string; readonly description: string }[], says: (index: number) => Child): HTMLElement => h("ul", { class: "parts" }, all.map((each, index) => h("li", {}, h("span", { class: "strong" }, own(each.title)), h("span", { class: "caption" }, says(index)), h("span", { class: "soft" }, own(each.description)))));
    const end = h("div", { class: "actions" });
    const sure = (): void => {
      const keep = button("main", words.say("keep"), () => calm());
      fill(end, h("p", { class: "strong" }, words.say("remove.sure", { title })), h("p", { class: "soft" }, words.say("remove.says")), keep, button("danger", words.say("remove"), () => void act(() => link.ask("extensions.remove", { package: name }), () => go(null, good("removed", title)))));
      keep.focus();
    };
    const calm = (): void => fill(end, button("danger", words.say("remove"), sure));
    calm();
    return h(
      "details",
      { class: "rest" },
      h("summary", {}, words.say("more")),
      asks.length > 0 && part("asks.also", h("ul", { class: "asks" }, asks.map((ask) => h("li", {}, own(ask))))),
      parts.length > 0 && part("parts", lines(parts, (index) => { const each = parts[index]; return each === undefined ? null : [kindOf(each), each.off_in.length > 0 && [" · ", words.say("parts.off_in", { projects: each.off_in.map(nameOf).join(", ") })]]; })),
      documents.length > 0 && part("documents", lines(documents, () => null)),
      later.length > 0 && part("later", lines(later, (index) => own(later[index]?.why ?? ""))),
      order !== null && part("order", h("p", { class: "soft" }, words.say("order.says", { at: words.number(order.at), of: words.number(order.of) }))),
      part("source", [h("p", { class: "soft" }, words.say(`source.${source.kind}`)), h("p", {}, h("code", { dir: "ltr" }, source.place)), source.commit !== null && h("p", { class: "caption" }, h("code", { dir: "ltr" }, source.commit))]),
      before !== null && part("before", [h("p", { class: "soft" }, words.say(view.before_was_on === false ? "before.off" : "before.says", { version: before })), h("div", { class: "actions" }, button("plain", words.say("before.back"), () => void act(() => link.ask("extensions.back", { package: name }), again("went_back")), { icon: "undo" }))]),
      part("files", h("ul", { class: "paths" }, files.map((path) => h("li", {}, h("code", { dir: "ltr" }, path))))),
      end,
    );
  };

  void go(state.library?.package ?? null);
  return () => {
    ended = true;
  };
}

/** The window to add something in. Adding runs nothing and turns nothing on. */
function openAdd(state: State, added: (result: InstallResult) => void): Opened {
  const { words, link } = state;
  const holder = h("div", { class: "keys" });
  const ask = (message: Child, address = ""): void => {
    const go = button("main", words.say("add.go"), () => {
      if (field.value.trim() !== "") void install({ address: field.value.trim() }, (why) => ask(why, field.value));
    }, { disabled: address.trim() === "" });
    const field = h("input", { type: "text", id: "address", dir: "ltr", value: address, autocomplete: "off", spellcheck: "false", placeholder: "https://", on: { input: () => void (go.disabled = field.value.trim() === ""), keydown: (event) => void (event.key === "Enter" && go.click()) } });
    fill(holder, message, h("div", { class: "field" }, h("label", { for: "address" }, words.say("add.address")), field, h("p", { class: "caption" }, words.say("add.says"))), h("div", { class: "actions" }, go));
    field.focus();
  };
  const install = async (from: Readonly<Record<string, unknown>>, otherwise: (why: Child) => void): Promise<void> => {
    fill(holder, waiting(words.text("add.going"), ["line", "short", "line"]));
    try {
      const result = await link.ask<InstallResult>("extensions.install", from);
      if (result.outcome === "choose") return choose(result);
      opened.close();
      added(result);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      otherwise(problem(words, error));
    }
  };
  const choose = (result: Extract<InstallResult, { outcome: "choose" }>, message: Child = null): void => {
    const { offer, packages, refused } = result;
    fill(
      holder,
      message,
      h("p", { class: "strong" }, words.say("add.which")),
      h("ul", { class: "files" }, packages.map(({ path, name, kind, description }) => h("li", {}, h("span", { class: "both" }, h("span", { class: "strong" }, own(name)), h("span", { class: "soft" }, own(description))), h("span", { class: "caption" }, kindWords(words, kind)), button("plain", words.say("found.add"), () => void install({ offer, path }, (why) => choose(result, why)))))),
      refused.length > 0 && h("details", {}, h("summary", {}, words.count("library.not_taken", refused.length)), h("ul", { class: "plain" }, refused.map(({ path, reason }) => h("li", {}, h("code", { dir: "ltr" }, path), " ", own(reason))))),
    );
    holder.querySelector<HTMLElement>("button")?.focus();
  };
  const opened = dialog(words, words.text("library.add"), [holder], { class: "tall" });
  ask(null);
  return opened;
}
