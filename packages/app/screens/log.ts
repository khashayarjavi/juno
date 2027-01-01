import type { DiffView, EntryView } from "../../service/src/index.js";
import { type Child, h } from "./dom.js";
import { fileChips } from "./files.js";
import { icon } from "./icons.js";
import { copyButton } from "./parts.js";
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

/** THE words for what a tool does. */
export const toolWords = (words: Words, tool: string): Child => (words.has(`tool.${tool.toLowerCase()}`) ? words.say(`tool.${tool.toLowerCase()}`) : words.say("tool.other", { tool }));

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
  /** Whether JUNO answered it, and whether it may run or has run. */
  at: "asked" | "allowed" | "held" | "refused" | "done" = "asked";

  constructor(words: Words, folder: string, view: Call) {
    this.#words = words;
    this.tool = view.tool;
    const target = view.target === null ? null : within(folder, view.target);
    const line: Child[] = [icon("forward"), h("span", { class: "verb" }, toolWords(words, view.tool)), target !== null && h("code", { class: "target", dir: "ltr", title: target }, target), this.#says];
    const more = view.diff !== null ? diff(words, view.diff) : target !== null ? h("pre", { dir: "ltr", tabindex: 0 }, h("code", {}, target)) : null;
    this.element = more === null ? h("div", { class: "call plain" }, h("div", { class: "line" }, line)) : h("details", { class: "call" }, h("summary", { class: "line" }, line), h("div", { class: "more" }, more));
    this.#stand("asked");
  }

  #stand(at: CallLine["at"]): void {
    this.at = at;
    this.element.dataset["at"] = at;
  }

  /** Something JUNO has to say about a call that runs. */
  caution(reason: string): void {
    this.element.insertAdjacentElement("afterend", h("p", { class: "because" }, reasonWords(this.#words, reason)));
  }

  decision(decision: string, reason: string | null): void {
    if (decision === "allow") return this.#stand("allowed");
    this.#stand(decision === "park" ? "held" : "refused");
    this.#says.replaceChildren(...[h("span", {}, this.#words.say(decision === "park" ? "call.held" : "call.refused"))]);
    if (decision !== "park") this.element.insertAdjacentElement("afterend", h("p", { class: "because" }, reasonWords(this.#words, reason)));
  }

  result(): void {
    this.#stand("done");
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
  /** The model's list of steps, as it is now. */
  #steps: HTMLElement | null = null;
  readonly #name: (session: number, model: string) => string;
  /** What the conversation written now runs on, and which of those he sees as one it is. */
  #model = "";
  #session = -1;
  /** It goes on in another: its end is no stop of his (D-665). */
  #left = false;

  /** `name`: what he calls the model of the session written as the `session`-th, from 0. */
  constructor(words: Words, folder: string, open: OpenLink, name: (session: number, model: string) => string) {
    this.#name = name;
    this.#words = words;
    this.#folder = folder;
    this.#open = open;
  }

  #note(look: "quiet" | "bad" | "wants", ...says: readonly Child[]): void {
    this.element.append(h("p", { class: `note ${look}` }, says));
  }

  /** The call an answer is about. An engine names the tool and not the call: the first that waits for such an answer and has that name, or the only one that waits at all. */
  #about(tool: string, waits: readonly CallLine["at"][]): CallLine | undefined {
    const waiting = this.#calls.filter(({ at }) => waits.includes(at));
    return waiting.find((call) => call.tool === tool) ?? (waiting.length === 1 ? waiting[0] : undefined);
  }

  #decision({ tool: ability, called, decision, reason }: Extract<EntryView, { kind: "decision" }>): void {
    const tool = called ?? ability;
    const words = this.#words;
    if (decision === "allow" && reason !== null) {
      const running = this.#about(tool, ["allowed"]) ?? this.#about(tool, ["asked"]);
      return running === undefined ? this.#note("quiet", h("span", { dir: "auto" }, reasonWords(words, reason))) : running.caution(reason);
    }
    const call = this.#about(tool, ["asked", "held"]);
    if (call !== undefined) return call.decision(decision, reason);
    // Never on a line it may not belong to, and never unsaid.
    if (decision === "deny") this.#note("quiet", words.say("call.refused"), ": ", h("bdi", {}, tool), ". ", h("span", { dir: "auto" }, reasonWords(words, reason)));
  }

  /** What was written, laid out, each code with its button. */
  #laid(text: string): HTMLElement {
    return h("div", { class: "prose" }, prose(text, this.#open, (code) => copyButton(this.#words, "copy.code", code)));
  }

  add(view: EntryView): void {
    const words = this.#words;
    switch (view.kind) {
      case "created":
        [this.#model, this.#left] = [view.model, false];
        this.#session += 1;
        return;
      case "input":
        this.#calls = [];
        this.element.append(h("div", { class: "his" }, view.skill !== undefined && h("p", { class: "caption" }, words.say("with_skill", { skill: view.skill })), view.lines.length > 0 && h("div", { dir: "auto" }, view.lines.join("\n")), view.files !== undefined && fileChips(view.files)));
        return;
      case "text":
        if (view.lines.join("").trim() !== "") this.element.append(h("div", { class: "answer" }, this.#laid(view.lines.join("\n")), copyButton(words, "copy.answer", view.lines.join("\n"))));
        return;
      case "tool_call": {
        const call = new CallLine(words, this.#folder, view);
        this.#calls.push(call);
        this.element.append(call.element);
        return;
      }
      case "decision":
        return this.#decision(view);
      case "tool_result":
        return this.#about(view.called ?? view.tool, ["allowed", "held", "asked"])?.result();
      case "run":
        if (view.refused !== null) this.#note("bad", h("span", {}, words.say("run.refused"), " "), h("span", { class: "soft", dir: "auto" }, view.refused.join(" ")));
        return;
      case "outcome":
        if (view.state === "failed" || view.state === "refused") this.#note("bad", h("span", {}, words.say("turn.failed"), " "), view.reason !== null && h("span", { class: "soft", dir: "auto" }, reasonWords(words, view.reason)));
        if (view.state === "stopped" && !this.#left) this.#note("quiet", words.say("turn.stopped"));
        return;
      case "notice":
        return this.#note("quiet", h("span", { dir: "auto" }, view.lines.join("\n")));
      case "todos":
        // One list, always as it is now and where he looks: below what was done last.
        this.#steps?.remove();
        this.#steps = view.steps.length === 0 ? null : h("ul", { class: "todo", aria: { label: words.text("steps") } }, view.steps.map(({ text, state }) => h("li", { class: state }, h("span", { class: "mark", title: words.text(`step.${state}`), role: "img", aria: { label: words.text(`step.${state}`) } }, state === "completed" && icon("check")), h("span", { dir: "auto" }, text))));
        if (this.#steps !== null) this.element.append(this.#steps);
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
        if (view.to === null) this.#note("quiet", words.say("switched", { model: this.#name(this.#session, this.#model) }));
        else this.#left = true;
        return;
      case "skill":
        return this.#note("quiet", words.say("skill.opened", { skill: view.skill }));
      case "document":
        return this.#note("quiet", words.say(`document.${view.outcome}`, { title: view.title }));
      case "plugin":
        return this.#note(view.outcome === "failed" ? "bad" : "quiet", words.say("plugin.says", { plugin: view.plugin }), " ", h("span", { dir: "auto" }, view.why));
      case "plugin_words":
        this.element.append(h("div", { class: "note quiet" }, words.say("plugin.says", { plugin: view.plugin }), this.#laid(view.lines.join("\n"))));
        return;
      default:
        return;
    }
  }
}
