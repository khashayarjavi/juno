import type { Found, FoundSkill, InstallResult, PackageChanges, PackageView } from "../../service/src/index.js";
import { PACKAGE_KINDS, type PackageKind } from "../src/bridge.js";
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

/** One project beside a package: whether it is on there, or why JUNO cannot say. */
interface Here {
  readonly project: Project;
  readonly on: boolean;
  readonly servers: readonly Server[];
  readonly why: string | null;
}

const kindWords = (words: State["words"], kind: PackageView["kind"]): Child => words.say(`kind.${kind.replace("-", "_")}`);

/**
 * The library (3B.4): what he added, what waits for him, and what his projects bring. A package's words are its maker's:
 * they are shown and never followed. Every fact, and every refusal, is the service's.
 */
export function showLibrary(frame: Frame, state: State): { readonly end: () => void; readonly again: () => void } {
  const { words, link } = state;
  const projects: readonly Project[] = state.projects.is === "here" ? state.projects.value : [];
  const said = h("div", { aria: { live: "polite" } });
  const column = h("div", { class: "column library" });
  const bar = h("header", { class: "bar titled" });
  const place = state.library ?? { package: null };
  let ended = false;
  /** Counts what he looks at: an answer that comes after he went on changes nothing on the page. */
  let looks = 0;
  /** How many things he asked for are on their way. */
  let busy = 0;
  /** What the page was last made of. */
  let made = "";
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
    busy += 1;
    const look = looks;
    const gone = (): boolean => ended || look !== looks;
    try {
      await doing();
      if (!gone()) await then();
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (!gone()) await go(place.package, problem(words, error));
    } finally {
      busy -= 1;
    }
  };
  const good = (key: string, title: string): HTMLElement => h("p", { class: "note good", role: "status" }, words.say(key, { title }));
  const go = (name: string | null, message: Child = null): Promise<void> => {
    place.package = name;
    looks += 1;
    return name === null ? list(message) : page(name, message);
  };
  const loading = (): void => fill(column, said, waiting(words.text("loading"), ["title", "line", "short", "line", "short"]));
  /** What an install came to, on the package's own page. */
  const added = (result: InstallResult): void => {
    if (!ended && result.outcome !== "choose") void go(result.package.name, good(`added.${result.outcome}`, result.package.title));
  };
  const add = (): void => {
    const look = looks;
    openAdd(state, (result) => void (look === looks && added(result)));
  };

  const readList = async (): Promise<{ readonly packages: readonly PackageView[]; readonly found: readonly (Found & { readonly project: Project })[] }> => ({
    packages: (await link.ask<{ packages: readonly PackageView[] }>("extensions.list")).packages,
    found: await Promise.all(
      projects.map(async (project) => {
        try {
          return { project, ...(await link.ask<Found>("skills.found", { project: project.id })) };
        } catch (error) {
          // One project that cannot be read hides nothing of the others.
          if (!(error instanceof Refused)) throw error;
          return { project, skills: [], refused: [{ path: project.name, reason: error.message }] };
        }
      }),
    ),
  });
  /** A package, and for each project whether it is on there and which of its tool servers are. */
  const readPage = async (name: string): Promise<{ readonly view: PackageView; readonly here: readonly Here[] }> => {
    const view = await link.ask<PackageView>("extensions.show", { package: name });
    const mine = [name, ...view.parts.map((part) => part.name)];
    const here = projects.map(async (project): Promise<Here> => {
      try {
        const on = (await link.ask<PackageView>("extensions.show", { package: name, project: project.id })).on.here === true;
        const servers = on ? (await link.ask<{ servers: readonly Server[] }>("tools.list", { project: project.id })).servers.filter((server) => mine.includes(server.package)) : [];
        return { project, on, servers, why: null };
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        return { project, on: false, servers: [], why: error.message };
      }
    });
    return { view, here: await Promise.all(here) };
  };

  /** Everything there is. */
  const list = async (message: Child = null): Promise<void> => {
    const look = looks;
    fill(bar, frame.menu(), h("div", { class: "names" }, h("h1", { class: "name", tabindex: -1 }, words.say("library"))));
    fill(said, message);
    loading();
    let read: Awaited<ReturnType<typeof readList>>;
    try {
      read = await readList();
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (!ended && look === looks) fill(column, problem(words, error, button("plain", words.say("retry"), () => void go(null))));
      return;
    }
    if (ended || look !== looks) return;
    made = JSON.stringify(read);
    const { packages, found } = read;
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
    h("li", { class: "offered" }, h("span", { class: "title" }, own(title)), h("span", { class: "soft" }, own(description)), h("span", { class: "caption" }, own(project.name)), button("plain", words.say(changed ? "found.take" : "found.add"), () => void act(async () => added(await link.ask<InstallResult>("extensions.install", { project: project.id, path, hash })), () => undefined), { label: words.text(changed ? "found.take.named" : "found.add.named", { title }) }));

  /** One package: what it is, what it asks for and where it is on. The rest comes when he asks for it (B-572). */
  const page = async (name: string, message: Child = null): Promise<void> => {
    const look = looks;
    fill(bar, frame.menu(), iconButton("back", words.text("library.back"), () => void go(null)), h("div", { class: "names" }, h("h1", { class: "name", tabindex: -1 }, words.say("library"))));
    fill(said, message);
    loading();
    let read: Awaited<ReturnType<typeof readPage>>;
    try {
      read = await readPage(name);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (!ended && look === looks) fill(column, problem(words, error, button("plain", words.say("library.back"), () => void go(null))));
      return;
    }
    if (ended || look !== looks) return;
    made = JSON.stringify(read);
    const { view, here } = read;
    const again = (key: string) => (): Promise<void> => go(name, good(key, view.title));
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
      view.parts.filter(({ off_in }) => off_in.length > 0).map((each) => h("p", { class: "note" }, own(each.title), ": ", words.say("parts.off_in", { projects: each.off_in.map(nameOf).join(", ") }))),
      view.not_yet !== null && h("p", { class: "note" }, own(view.not_yet)),
      next !== null &&
        h("section", { class: "held" }, h("header", {}, icon("hand"), h("h2", {}, words.say("update"))), h("p", { class: "strong" }, words.say(next.changes.asks_more.length > 0 ? "update.says" : "update.changed", { version: next.version })), next.changes.asks_more.length > 0 && h("ul", { class: "asks" }, next.changes.asks_more.map((ask) => h("li", {}, own(ask)))), next.changes.moved_from !== null && h("p", {}, words.say("update.moved", { from: next.changes.moved_from, to: next.source.place })), next.holds.map((line) => h("p", {}, own(line))), h("p", { class: "soft" }, words.say("update.until")), changed(next.changes),
          h("div", { class: "actions" }, button("main", words.say("update.take"), () => void act(() => link.ask("extensions.decide", { package: name, hash: next.hash, decision: "accept" }), again("updated"))), button("plain", words.say("update.keep"), () => void act(() => link.ask("extensions.decide", { package: name, hash: next.hash, decision: "refuse" }), again("update.kept"))))),
      h("section", {}, h("h3", {}, words.say("asks")), asks.length === 0 ? h("p", { class: "soft" }, words.say("asks.none")) : [h("ul", { class: "asks" }, asks.slice(0, SHORT).map((ask) => h("li", {}, own(ask)))), h("p", { class: "caption" }, words.say("asks.says"))]),
      // Before he turns it on he reads what holds its programs on this machine, or that nothing does (D-718).
      view.holds.length > 0 && h("section", {}, h("h3", {}, words.say("holds")), view.holds.map((line) => h("p", {}, own(line)))),
      h("section", {}, h("h3", {}, words.say("on")), h("div", { class: "switches" }, turn(words.say("on.all"), view.on.everywhere, null), here.map(({ project, on, why }) => (why === null ? turn(own(project.name), on, project.id) : h("p", { class: "note" }, words.say("on.unknown", { project: project.name }), " ", own(why)))))),
      servers.length > 0 &&
        h("section", {}, h("h3", {}, words.say("tools")), h("ul", { class: "files" }, servers.map(({ project, server }) => h("li", {}, h("span", {}, own(server.title), " · ", own(project.name)), h("span", { class: "caption" }, server.tools === 0 ? words.say("tools.unused") : words.count("tools.used", server.tools)), button(server.tools === 0 ? "main" : "plain", words.say("tools.choose"), () => openTools(state, project, server, () => void (!ended && look === looks && go(name, good("tools.ready", server.title))))))))),
      more(view, asks.slice(SHORT), again),
    );
    if (message === null) column.querySelector<HTMLElement>(".big")?.focus();
  };

  /** What a new version brings, file by file and part by part, on request. */
  const changed = ({ added: more, changed: other, removed: gone, parts }: PackageChanges): HTMLElement => {
    const of = (label: string, all: readonly string[]): Child => all.length > 0 && [h("p", { class: "caption" }, words.say(label)), h("ul", { class: "paths" }, all.map((each) => h("li", {}, own(each))))];
    return h("details", {}, h("summary", {}, words.say("update.what")), of("update.parts", parts.map(({ title, from, to }) => `${title}: ${from ?? "–"} → ${to ?? "–"}`)), of("update.added", more), of("update.other", other), of("update.gone", gone));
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
      before !== null && part("before", [h("p", { class: "soft" }, words.say(!view.on.anywhere || view.before_was_on !== false ? "before.says" : view.before_stays ? "before.some" : "before.off", { version: before })), h("div", { class: "actions" }, button("plain", words.say("before.back"), () => void act(() => link.ask("extensions.back", { package: name }), again("went_back")), { icon: "undo" }))]),
      part("files", h("ul", { class: "paths" }, files.map((path) => h("li", {}, h("code", { dir: "ltr" }, path))))),
      end,
    );
  };

  void go(place.package);
  return {
    end: () => void (ended = true),
    /** What another surface did meanwhile is shown, once nothing is under his hands. */
    again: () => {
      const [look, was] = [looks, made];
      const under = (): boolean => busy > 0 || document.querySelector("dialog") !== null;
      if (was === "" || under()) return;
      void (place.package === null ? readList() : readPage(place.package)).then((read) => {
        if (!ended && look === looks && was === made && JSON.stringify(read) !== was && !under()) void go(place.package);
      }, () => undefined);
    },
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
    fill(holder, message, h("div", { class: "field" }, h("label", { for: "address" }, words.say("add.address")), field, h("p", { class: "caption" }, words.say("add.says"))), h("div", { class: "actions" }, go), h("div", { class: "field" }, h("p", { class: "soft" }, words.say("add.here")), h("div", { class: "actions" }, PACKAGE_KINDS.map((kind) => button("plain", words.say(`add.${kind}`), () => void pick(kind), { icon: kind === "folder" ? "folder" : "package" })))));
    field.focus();
  };
  /** The system's own window for a folder or a file; what he picks there is taken in and added. */
  const pick = async (kind: PackageKind): Promise<void> => {
    try {
      const { upload } = await link.ask<{ upload: string | null }>("app.pick_package", { kind });
      if (upload !== null) await install({ upload }, (why) => ask(why));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      ask(problem(words, error));
    }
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
      h("ul", { class: "files" }, packages.map(({ path, name, kind, description }) => h("li", {}, h("span", { class: "both" }, h("span", { class: "strong" }, own(name)), h("span", { class: "soft" }, own(description))), h("span", { class: "caption" }, kindWords(words, kind)), button("plain", words.say("found.add"), () => void install({ offer, path }, (why) => choose(result, why)), { label: words.text("found.add.named", { title: name }) })))),
      refused.length > 0 && h("details", {}, h("summary", {}, words.count("library.not_taken", refused.length)), h("ul", { class: "plain" }, refused.map(({ path, reason }) => h("li", {}, h("code", { dir: "ltr" }, path), " ", own(reason))))),
    );
    holder.querySelector<HTMLElement>("button")?.focus();
  };
  const opened = dialog(words, words.text("library.add"), [holder], { class: "tall" });
  ask(null);
  return opened;
}
