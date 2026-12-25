import { displayLine } from "../../journal/src/index.js";
import type { DiffLine, EntryView } from "../../service/src/index.js";
import { type Role, type TuiConfig, commandFor, fill } from "./config.js";

/** A package's part as he sees it: its title, and beside it the name JUNO knows it by, so none can pass for another. */
export function shown(view: { readonly title: string; readonly name?: string; readonly package?: string | object | null }): string {
  const name = view.name ?? (typeof view.package === "string" ? view.package : view.title);
  return view.title === name ? name : `${view.title} (${name})`;
}

/**
 * How the terminal app puts things on the screen (Phase 1 Increment 1.5 item 2; D-536): presentation only. What each
 * entry is, what a change's diff holds and which text may reach a screen are the service's (`view.ts`, D-534); this
 * file only chooses words and colours from the configuration, and decides nothing (architecture §3).
 */
export class Painter {
  readonly #config: TuiConfig;
  readonly #color: boolean;

  constructor(config: TuiConfig, color: boolean) {
    this.#config = config;
    this.#color = color;
  }

  /** A line in a role's colour. */
  paint(role: Role, text: string): string {
    const code = this.#config.theme[role];
    return this.#color && code !== "" ? `\u001b[${code}m${text}\u001b[0m` : text;
  }

  /**
   * One of the app's words, filled and painted. Every value put into it is escaped first (D-249): a value from the
   * service, the operator's own folder or a refusal can never act on the terminal.
   */
  say(role: Role, word: keyof TuiConfig["words"], values: Readonly<Record<string, string | number>> = {}): string {
    const safe = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, typeof value === "string" ? displayLine(value) : value]));
    return this.paint(role, fill(this.#config.words[word], safe));
  }

  /** A state's or a decision's name on screen (the configured word, or the name itself). */
  stateWord(state: string): string {
    return Object.hasOwn(this.#config.states, state) ? (this.#config.states[state] ?? state) : state;
  }

  decisionWord(decision: string): string {
    return Object.hasOwn(this.#config.decisions, decision) ? (this.#config.decisions[decision] ?? decision) : decision;
  }

  /** The lines that show one entry's view (the service's), in order. */
  entry(view: EntryView, session: string): string[] {
    switch (view.kind) {
      case "created":
        return [this.say("dim", "created", { session, engine: view.engine, model: view.model, profile: view.profile ?? this.#config.words.no_profile }), ...(view.agent === null ? [] : [this.say("dim", "created_agent", { agent: shown(view.agent), version: view.agent.version })])];
      case "run":
        return view.refused === null ? [this.say("dim", "run", { cause: view.cause })] : [this.say("error", "run_refused"), ...view.refused.map((line) => this.paint("error", `  ${line}`))];
      case "input":
        return [...(view.skill === undefined ? [] : [this.say("dim", "input_skill", { skill: view.skill })]), ...view.lines.map((line, index) => this.paint("operator", `${index === 0 ? this.#config.words.prompt : " ".repeat(this.#config.words.prompt.length)}${line}`))];
      case "text":
        return view.lines.map((line) => this.paint("text", line));
      case "tool_call":
        return [view.target === null ? this.say("tool", "tool_call", { tool: view.tool, call: view.call }) : this.say("tool", "tool_call_target", { tool: view.tool, target: this.#cut(view.target) }), ...(view.input_omitted ? [this.say("dim", "input_omitted")] : []), ...(view.diff === null ? [] : this.diff(view.diff.file === view.target ? null : view.diff.file, view.diff.lines, view.diff.hidden))];
      case "decision": {
        const role: Role = Object.hasOwn(DECISION_ROLES, view.decision) ? (DECISION_ROLES[view.decision] ?? "dim") : "dim";
        return [view.reason === null ? this.say(role, "decision", { decision: this.decisionWord(view.decision), tool: view.tool }) : this.say(role, "decision_reason", { decision: this.decisionWord(view.decision), tool: view.tool, reason: view.reason })];
      }
      case "skills":
        return [
          ...(view.listed.length === 0 ? [] : [this.say("dim", "skills_told", { skills: view.listed.join(", ") })]),
          ...(view.left_off.length === 0 ? [] : [this.say("park", "skills_left", { skills: view.left_off.join(", "), bytes: view.bytes, command: commandFor(this.#config, "skill") })]),
        ];
      case "skill":
        return [this.say("tool", "skill_used", { skill: view.skill, version: view.version, file: view.file })];
      case "document": {
        const values = { document: view.title, version: view.version, model: view.model, need: view.need, context: view.context };
        const [role, word] = Object.hasOwn(DOCUMENT_WORDS, view.outcome) ? (DOCUMENT_WORDS[view.outcome] ?? DOCUMENT_REFUSED) : DOCUMENT_REFUSED;
        const lines = [this.say(role, word, values)];
        if (word !== "document_no_room" && word !== "document_taken_back") return lines;
        return [...lines, view.fits.length === 0 ? this.say("park", "document_fits_none", { command: commandFor(this.#config, "keys") }) : this.say("park", "document_fits", { models: view.fits.join(", "), command: commandFor(this.#config, "model") })];
      }
      case "plugin":
        return [this.say(view.outcome === "withheld" ? "park" : "error", view.outcome === "turned_off" ? "plugin_off" : view.outcome === "skipped" ? "plugin_skipped" : view.outcome === "withheld" ? "plugin_withheld" : "plugin_failed", { plugin: view.plugin, why: view.why })];
      case "notice":
        return view.lines.map((text) => this.say("dim", "notice", { text }));
      case "todos":
        return view.steps.map(({ text, state }) => this.say("text", "step", { mark: this.#config.words[`step_${state}`], text }));
      case "plugin_words":
        return [view.tool === null ? this.say("dim", "plugin_adds", { plugin: view.plugin }) : this.say("dim", "plugin_shows", { plugin: view.plugin, tool: view.tool }), ...view.lines.map((line) => this.paint("dim", `  ${line}`)), ...(view.hidden === 0 ? [] : [this.say("dim", "diff_hidden", { count: view.hidden })])];
      case "tool_result":
        return [this.say("dim", "tool_result", { tool: view.tool })];
      case "usage":
        return [this.say("dim", "usage", { tokens_in: view.tokens_in, tokens_out: view.tokens_out, tokens_cached: view.tokens_cached })];
      case "park":
        return [this.say("park", "parked", { reason: view.reason }), ...(view.target === null ? [] : [this.say("park", "parked_target", { field: view.target.field, value: view.target.value })])];
      case "outcome":
        return [view.reason === null ? this.say("dim", "outcome", { state: this.stateWord(view.state) }) : this.say(Object.hasOwn(OUTCOME_ROLES, view.state) ? (OUTCOME_ROLES[view.state] ?? "dim") : "dim", "outcome_reason", { state: this.stateWord(view.state), reason: view.reason })];
      case "operator":
        return [this.say("dim", "operator_decision", { decision: this.decisionWord(view.decision) })];
      case "values":
        return [this.say("dim", "values", { values: Object.entries(view.values).map(([id, value]) => `${id}=${value}`).join(", ") })];
      case "interruption":
        return [this.say("error", "interrupted", { reason: view.reason })];
      case "route":
        return [view.chosen === null ? this.say("error", "route_refused", { asked: view.asked, why: view.why }) : this.say("park", "route_fallback", { asked: view.asked, chosen: view.chosen, why: view.why })];
      case "switched":
        return [this.say("dim", "switched", { model: view.model, live: "" })];
      case "handoff":
        return [view.from !== null ? this.say("dim", "handoff_from", { from: view.from }) : this.say("dim", "handoff_to", { to: view.to ?? "-" })];
      case "undo": {
        // The outcome is the service's (D-547); here only its words and colour are chosen.
        const [role, word] = Object.hasOwn(UNDO_WORDS, view.outcome) ? (UNDO_WORDS[view.outcome] ?? UNDO_FAILED) : UNDO_FAILED;
        return [this.say(role, word, { reason: view.reason ?? "-" }), ...view.files.map((file) => this.say("text", file.removed ? "undo_removed" : "undo_file", { path: file.path }))];
      }
    }
  }

  /** A long target, cut to what the configuration shows. */
  #cut(target: string): string {
    return target.length <= this.#config.tool_target ? target : `${target.slice(0, this.#config.tool_target)}...`;
  }

  /** A diff's lines (already escaped by the service), each painted by what it does. */
  diff(file: string | null, lines: readonly DiffLine[], hidden: number): string[] {
    return [...(file === null ? [] : [this.say("diff_head", "diff_file", { file })]), ...lines.map((line) => this.paint(DIFF_ROLES[line.op], `  ${line.op === "@" ? "" : `${line.op} `}${line.text}`)), ...(hidden > 0 ? [this.say("dim", "diff_hidden", { count: hidden })] : [])];
  }
}

/** Each undo outcome's colour and words (D-547); an outcome the app does not know is shown as a failure. */
const UNDO_FAILED: readonly [Role, keyof TuiConfig["words"]] = ["error", "undo_failed"];
/** The states whose reason he must not miss (D-663); every other end is quiet. */
const OUTCOME_ROLES: Readonly<Record<string, Role>> = { failed: "error" };
const UNDO_WORDS: Readonly<Record<string, readonly [Role, keyof TuiConfig["words"]]>> = { undone: ["heading", "undo_done"], refused: ["park", "undo_refused"], failed: UNDO_FAILED };
/** Each reference document's outcome (Phase 2 Increment 2.6), in its colour and words. */
const DOCUMENT_REFUSED: readonly [Role, keyof TuiConfig["words"]] = ["park", "document_no_room"];
const DOCUMENT_WORDS: Readonly<Record<string, readonly [Role, keyof TuiConfig["words"]]>> = { opened: ["tool", "document_opened"], given: ["tool", "document_given"], no_room: DOCUMENT_REFUSED, taken_back: ["park", "document_taken_back"], dropped: ["park", "document_dropped"] };
const DIFF_ROLES: Readonly<Record<DiffLine["op"], Role>> = { "+": "diff_add", "-": "diff_remove", "@": "diff_head" };
const DECISION_ROLES: Readonly<Record<string, Role>> = { allow: "allow", deny: "deny", park: "park" };
