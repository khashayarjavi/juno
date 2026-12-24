import type { DiffView, EntryView } from "../../service/src/index.js";
import { type Child, h } from "./dom.js";
import { icon } from "./icons.js";
import { type OpenLink, prose } from "./prose.js";
import type { Words } from "./words.js";

type Call = Extract<EntryView, { kind: "tool_call" }>;

/** THE words for why JUNO held or refused a call: a sentence of the app's for each reason it knows (B-573); a plugin's or an engine's own words as they came. */
export function reasonWords(words: Words, reason: string | null): Child {
  if (reason === null) return words.say("reason.none");
  const code = /^[a-z]+(?:_[a-z]+)*$/.exec(reason)?.[0];
  if (code === undefined) return h("bdi", {}, reason);
  return words.has(`reason.${code}`) ? words.say(`reason.${code}`) : words.say("reason.unknown", { reason: code });
}

/** A path as he knows it: without his project's own folder before it. */
export function within(folder: string, path: string): string {
  return path.startsWith(folder) && /^[\\/]/.test(path.slice(folder.length)) ? path.slice(folder.length + 1) : path;
}

export function diff(words: Words, view: DiffView): HTMLElement {
  const kinds = { "+": "added", "-": "removed", "@": "place" } as const;
  return h("div", { class: "diff", dir: "ltr", tabindex: 0 }, h("div", { class: "lines" }, view.lines.map(({ op, text }) => h("div", { class: kinds[op] }, h("span", { class: "sign" }, op === "@" ? "" : op), h("code", {}, text)))), view.hidden > 0 && h("p", { class: "caption", dir: "auto" }, words.count("diff.hidden", view.hidden)));
}

/** One call of a tool: a line that opens to what it changes, or to the whole of what it is about. */
class CallLine {
  readonly tool: string;
  readonly element: HTMLElement;
  readonly #words: Words;
  readonly #says = h("span", { class: "says" });
  decided = false;
  done = false;

  constructor(words: Words, folder: string, view: Call) {
    this.#words = words;
    this.tool = view.tool;
    const named = `tool.${view.tool.toLowerCase()}`;
    const target = view.target === null ? null : within(folder, view.target);
    const line: Child[] = [icon("forward"), h("span", { class: "verb" }, words.has(named) ? words.say(named) : words.say("tool.other", { tool: view.tool })), target !== null && h("code", { class: "target", dir: "ltr", title: target }, target), this.#says];
    const more = view.diff !== null ? diff(words, view.diff) : target !== null ? h("pre", { dir: "ltr", tabindex: 0 }, h("code", {}, target)) : null;
    this.element = more === null ? h("div", { class: "call plain" }, h("div", { class: "line" }, line)) : h("details", { class: "call" }, h("summary", { class: "line" }, line), h("div", { class: "more" }, more));
    this.element.dataset["at"] = "asked";
  }

  decision(decision: string, reason: string | null): void {
    this.decided = true;
    if (decision === "allow") return;
    this.element.dataset["at"] = decision === "park" ? "held" : "refused";
    this.#says.replaceChildren(...[h("span", {}, this.#words.say(decision === "park" ? "call.held" : "call.refused"))]);
    if (decision !== "park") this.element.insertAdjacentElement("afterend", h("p", { class: "because" }, reasonWords(this.#words, reason)));
  }

  result(): void {
    this.done = true;
    this.element.dataset["at"] = "done";
    this.#says.replaceChildren(icon("check"), h("span", { class: "unseen" }, this.#words.say("call.done")));
  }
}

/** A conversation written out, note by note. What the app has nothing to say about shows nothing. */
export class Log {
  readonly element = h("div", { class: "log", role: "log" });
  readonly #words: Words;
  readonly #folder: string;
  readonly #open: OpenLink;
  #calls: CallLine[] = [];
  /** What the conversation written now runs on. */
  #model = "";

  constructor(words: Words, folder: string, open: OpenLink) {
    this.#words = words;
    this.#folder = folder;
    this.#open = open;
  }

  #note(look: "quiet" | "bad" | "wants", ...says: readonly Child[]): void {
    this.element.append(h("p", { class: `note ${look}` }, says));
  }

  add(view: EntryView): void {
    const words = this.#words;
    switch (view.kind) {
      case "created":
        this.#model = view.model;
        return;
      case "input":
        this.#calls = [];
        this.element.append(h("div", { class: "his" }, view.skill !== undefined && h("p", { class: "caption" }, words.say("with_skill", { skill: view.skill })), view.lines.length > 0 && h("div", { dir: "auto" }, view.lines.join("\n"))));
        return;
      case "text":
        if (view.lines.join("").trim() !== "") this.element.append(h("div", { class: "prose" }, prose(view.lines.join("\n"), this.#open)));
        return;
      case "tool_call": {
        const call = new CallLine(words, this.#folder, view);
        this.#calls.push(call);
        this.element.append(call.element);
        return;
      }
      case "decision":
        // An engine names the tool and not the call: the decision is the first undecided one's of that tool.
        this.#calls.find((call) => !call.decided && call.tool === view.tool)?.decision(view.decision, view.reason);
        return;
      case "tool_result":
        this.#calls.find((call) => !call.done && call.tool === view.tool)?.result();
        return;
      case "outcome":
        if (view.state === "failed" || view.state === "refused") this.#note("bad", h("span", {}, words.say("turn.failed"), " "), view.reason !== null && h("span", { class: "soft", dir: "auto" }, reasonWords(words, view.reason)));
        if (view.state === "stopped") this.#note("quiet", words.say("turn.stopped"));
        return;
      case "interruption":
        return this.#note("quiet", words.say("turn.interrupted"));
      case "undo":
        if (view.outcome === "undone") this.#note("quiet", words.count("undone", view.files.length, { files: view.files.map(({ path }) => within(this.#folder, path)).join(", ") }));
        return;
      case "switched":
        return this.#note("quiet", words.say("switched", { model: view.model }));
      case "route":
        return this.#note("quiet", view.chosen === null ? words.say("route.none", { asked: view.asked }) : words.say("route.other", { asked: view.asked, chosen: view.chosen }), " ", h("span", { dir: "auto" }, view.why));
      case "handoff":
        // It goes on below, and says there on which model.
        if (view.to === null) this.#note("quiet", words.say("switched", { model: this.#model }));
        return;
      case "skill":
        return this.#note("quiet", words.say("skill.opened", { skill: view.skill }));
      case "document":
        return this.#note("quiet", words.say(`document.${view.outcome}`, { title: view.title }));
      case "plugin":
        return this.#note(view.outcome === "failed" ? "bad" : "quiet", words.say("plugin.says", { plugin: view.plugin }), " ", h("span", { dir: "auto" }, view.why));
      case "plugin_words":
        this.element.append(h("div", { class: "note quiet" }, words.say("plugin.says", { plugin: view.plugin }), h("div", { class: "prose" }, prose(view.lines.join("\n"), this.#open))));
        return;
      default:
        return;
    }
  }
}
