import { isHostPath } from "../../contracts/src/index.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { displayLine } from "../../journal/src/index.js";
import type { DraftAnswer, EntryView, ProjectServerView, ServiceClient } from "../../service/src/index.js";
import { type TuiAction, type TuiConfig, TuiConfigError, commandFor, loadTuiConfig } from "./config.js";
import { type At, installPackage, manageExtensions, pickAgent, pickSkill, pick as pickNumber, sayPackages } from "./extensions.js";
import { manageKeys } from "./keys.js";
import { CommandTyped, Lines, type TerminalOutput } from "./lines.js";
import { Painter, shown } from "./render.js";

/**
 * `juno`, the terminal app (layer L8; Phase 1 Increment 1.5; D-535, D-536). A thin client of the Service API: every fact
 * it shows comes from the service (a session's view, what it may do next, what a park offers, a project's grant); it
 * decides none of them (architecture §3, D-413). It reads the operator's lines, turns each into one or more Service API
 * requests, and prints what the service answers and streams.
 *
 *   juno [--api <socket>] [--config <file>] [--project <id>] [--last <file>]
 *
 * With `--last` (D-576) it opens the project named, else the last one (which it keeps there), else the project list. What
 * lies outside a conversation (/add, /renew, /trust, /install, /approve) is the desk's, which asks in this window (D-732).
 * /projects goes to the list and /keys to the providers and their keys (D-594), all in this window. /install and
 * /extensions (Phase 2 Increment 2.1) are in extensions.ts, a tool server's tools (Increment 2.4) in tools.ts.
 */

/** What came of what lies outside a conversation (packages/runner/src/own-desk.ts). */
export type DeskResult = { readonly status: "done" | "cancelled" | "problem"; readonly text: string; readonly project: string | null; readonly upload?: string | null };
/** JUNO's own window, in which the desk asks the person. */
type Talk = { say(line: string): void; answer(): Promise<string | null> };
type AskDesk = (request: Readonly<Record<string, string>>, signal: AbortSignal, talk: Talk) => Promise<DeskResult>;

export type TuiIo = {
  readonly input: NodeJS.ReadableStream;
  readonly output: TerminalOutput;
  /** The folder `juno` was started in: the project is the one holding it. */
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly connect: (socket: string) => Promise<ServiceClient>;
  /** Reads a configuration file (default: the file system); null when it is not there. */
  readonly read?: (path: string | URL) => string | null;
  /** Writes the last-project file (default: the file system, mode 0600). */
  readonly write?: (path: string, text: string) => void;
  /** Does what lies outside a conversation, asking the person in this window (D-732); absent when the app was opened without it. */
  readonly desk?: AskDesk;
};

/** The operations each action asks of the service: an action the service does not offer is said so, never faked. */
const ACTION_OPERATIONS: Readonly<Record<TuiAction, readonly string[]>> = {
  help: [],
  model: ["models.list", "sessions.next", "sessions.create", "sessions.switch"],
  profile: ["profiles.list", "sessions.create"],
  params: ["parameters.effective", "parameters.set"],
  sessions: ["sessions.list"],
  resume: ["sessions.show", "sessions.resume", "sessions.history"],
  undo: ["sessions.undo"],
  changes: ["sessions.changes"],
  grant: ["projects.show"],
  new: ["sessions.create"],
  quit: [],
  add: [],
  sendback: [],
  renew: ["projects.show"],
  trust: ["projects.show"],
  projects: ["projects.list"],
  keys: ["providers.list", "providers.offer", "providers.add", "providers.test", "providers.remove"],
  install: ["extensions.install", "extensions.enable"],
  extensions: ["extensions.list", "extensions.enable", "extensions.disable", "extensions.decide", "extensions.back", "extensions.remove"],
  skill: ["skills.list", "skills.found", "extensions.install", "extensions.enable", "sessions.create", "sessions.send"],
  agent: ["agents.list", "sessions.create"],
  approve: ["tools.draft_call", "queue.decide"],
  server: ["projects.serve", "projects.served", "projects.unserve", "projects.show", "grants.draft"],
  address: ["projects.show", "grants.draft"],
};

/** Where the operator goes after a line: on in this project, out of the app, to the project list, or to a project. */
type Going = "on" | "leave" | "list" | { readonly project: string };

type Detail = { readonly id: string; readonly engine: string; readonly model: string; readonly profile: string | null; readonly agent: { readonly name: string } | null; readonly next: { readonly send: boolean; readonly resume: string | false; readonly why: string }; readonly offer: { readonly remedy: string | null; readonly decisions: readonly string[] } | null; readonly fix: { readonly once: boolean; readonly always: boolean } | null };
/** A file somebody changed after JUNO did, as the service shows it before an undo (D-685). */
type Since = { readonly path: string; readonly removed: boolean; readonly lines: { readonly from: number; readonly left: readonly string[]; readonly now: readonly string[] } | null };
type Project = { readonly id: string; readonly path: string; readonly trust: string | null; readonly grant_status: { readonly warning: string | null } | null };
type HistoryEntry = { readonly seq: number; readonly view: EntryView | null };

class Refused extends Error {}

export class TerminalApp {
  readonly #client: ServiceClient;
  readonly #config: TuiConfig;
  readonly #p: Painter;
  readonly #out: (line: string) => void;
  #project: Project;
  readonly #lines: Lines;
  readonly #desk: AskDesk | null;
  /** Leaves what the desk asks (Ctrl+C) while it asks. */
  #waiting: AbortController | null = null;
  #session: string | null = null;
  #watch: string | null = null;
  /** What a new session uses: his picks, and `agents_model` while the agent he picked last brings its own model instead. */
  #next: { engine: string | null; model: string | null; profile: string | null; agent: string | null; agents_model: boolean };
  /** The profiles `/profile` listed last, as it numbered them. */
  #profiles: readonly string[] = [];
  /** The models `/model` listed last, as it numbered them. */
  #offered: readonly { readonly engine: string; readonly model: string }[] = [];
  #busy = false;
  /** This window is switching its session; `#left`: that one has handed over to the next. */
  #switching = false;
  #left = false;

  /** On a terminal the operator's line is already on the screen as he typed it, so its streamed echo is not printed again. */
  readonly #typed: boolean;

  constructor(client: ServiceClient, config: TuiConfig, painter: Painter, out: (line: string) => void, project: Project, lines: Lines, typed = false, desk: AskDesk | null = null) {
    this.#client = client;
    this.#lines = lines;
    this.#desk = desk;
    this.#config = config;
    this.#p = painter;
    this.#out = out;
    this.#project = project;
    this.#next = { engine: config.engine, model: config.model, profile: null, agent: null, agents_model: false };
    this.#typed = typed;
    client.onStream((watch, _entry, view) => {
      if (watch !== this.#watch || view === null || this.#session === null) return;
      if (this.#left) return;
      const shown = view as EntryView;
      // A switch goes on in another session: what the one before still says as it ends is not said here (D-665).
      if (this.#switching && shown.kind === "handoff" && shown.to !== null) this.#left = true;
      if (!(this.#typed && shown.kind === "input")) this.#print(this.#p.entry(shown, this.#session));
    });
  }

  #print(lines: readonly string[]): void {
    for (const line of lines) this.#out(line);
  }

  /** One request; a refusal is printed in the service's words and ends the operator's line. */
  async #call<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    const answer = await this.#client.request(op, args);
    if (answer["ok"] === true) return answer["result"] as T;
    const error = answer["error"] as { message?: unknown } | undefined;
    this.#print([this.#p.say("error", "refused", { why: typeof error?.message === "string" ? error.message : "no reason given" })]);
    throw new Refused();
  }

  opened(): void {
    this.#print([this.#p.say("heading", "opened", { project: this.#project.id, trust: this.#project.trust ?? "-", folder: this.#project.path })]);
    const warning = this.#project.grant_status?.warning ?? null;
    if (warning !== null) this.#print([this.#p.say("park", "grant_warning", { warning })]);
  }

  /** Ctrl+C: what the desk asks is left; a turn that runs is told to stop at its next safe point. False: neither. */
  interrupt(): boolean {
    if (this.#waiting !== null) {
      this.#waiting.abort();
      return true;
    }
    if (!this.#busy) return false;
    if (this.#session !== null) void this.#call("sessions.stop", { session: this.#session }).catch(() => undefined);
    return true;
  }

  /** One line the operator typed; where he goes after it. */
  async line(raw: string): Promise<Going> {
    const text = raw.trim();
    if (text === "") return "on";
    try {
      if (text.startsWith("/")) return await this.#command(text);
      await this.#say(raw);
    } catch (error: unknown) {
      if (!(error instanceof Refused || error instanceof CommandTyped)) throw error;
    }
    return "on";
  }

  /** Sends his words to the session, a new one when there is none; `skill`: the one he named for them. */
  async #say(text: string, skill: string | null = null): Promise<void> {
    if (this.#session !== null) {
      const detail = await this.#detail(this.#session);
      if (detail.offer !== null) return skill === null ? this.#decide(text.trim(), detail) : this.#offer(detail);
      if (!detail.next.send) {
        this.#print([this.#p.say("error", "cannot_send", { why: detail.next.why, session: detail.id })]);
        return;
      }
    } else if (!(await this.#newSession())) return;
    await this.#turn("sessions.send", { session: this.#session, text, ...(skill === null ? {} : { skill }) });
  }

  /** A request that runs a turn; its notes stream as they are journalled, then what the session offers is shown. */
  async #turn(op: string, args: Record<string, unknown>): Promise<void> {
    this.#busy = true;
    try {
      await this.#call(op, args);
    } finally {
      this.#busy = false;
    }
    if (this.#session !== null) this.#offer(await this.#detail(this.#session));
  }

  #detail(session: string): Promise<Detail> {
    return this.#call<Detail>("sessions.show", { session });
  }

  /** A park's remedy and the operator's choice, as the service offers them. */
  #offer(detail: Detail): void {
    if (detail.offer === null) return;
    if (detail.offer.remedy !== null) this.#print([this.#p.say("park", "remedy", { remedy: detail.offer.remedy })]);
    const { keys } = this.#config;
    if (detail.fix?.once === true) this.#print([this.#p.say("park", "park_once", { once: keys.once })]);
    if (detail.fix?.always === true) this.#print([this.#p.say("park", "park_always", { always: keys.always })]);
    if (detail.offer.decisions.includes("decline")) this.#print([this.#p.say("park", "park_decline", { decline: keys.decline })]);
    this.#print([this.#p.say("park", "park_choice", { resume: keys.resume, stop: keys.stop })]);
  }

  /** The operator's decision on a park, taken in place: the resume key (with any grant ids after it), the key that allows it once or always, the one that declines it, or the stop key. */
  async #decide(text: string, detail: Detail): Promise<void> {
    const [key, ...grants] = text.split(/\s+/);
    const { keys } = this.#config;
    if ((key === keys.once && detail.fix?.once === true) || (key === keys.always && detail.fix?.always === true)) {
      await this.#approveCall(key === keys.always);
      return;
    }
    const decision = key === keys.resume ? "resume" : key === keys.decline ? "decline" : key === keys.stop ? "stop" : null;
    if (decision === null) {
      this.#offer(detail);
      return;
    }
    await this.#turn("queue.decide", { session: detail.id, decision, ...(grants.length === 0 ? {} : { grants }) });
  }

  /** A new session: on the engine and model the operator picked, else on the project's defaults (the service's). */
  async #newSession(): Promise<boolean> {
    const created = await this.#call<{ id: string }>("sessions.create", this.#start());
    await this.#open(created.id);
    return true;
  }

  /** Shows a session's history and follows it from there. */
  async #open(session: string): Promise<void> {
    if (this.#watch !== null) await this.#call("sessions.unwatch", { watch: this.#watch }).catch(() => undefined);
    this.#watch = null;
    this.#session = session;
    let from = 0;
    for (;;) {
      const page = await this.#call<{ entries: HistoryEntry[]; limit: number }>("sessions.history", { session, from });
      for (const entry of page.entries) if (entry.view !== null) this.#print(this.#p.entry(entry.view, session));
      const last = page.entries.at(-1);
      if (last === undefined || page.entries.length < page.limit) break;
      from = last.seq + 1;
    }
    this.#watch = (await this.#call<{ watch: string }>("sessions.watch", { session })).watch;
  }

  /** Every model, with its ceiling and, for this project, the router's answer (the service's); the usable ones numbered. True when there is one. */
  async #models(): Promise<boolean> {
    const models = await this.#call<{ engine: string; model: string; ceiling: string; paid: boolean; refusal: string | null }[]>("models.list", { project: this.#project.id });
    this.#offered = models.filter((listed) => listed.refusal === null).map(({ engine, model }) => ({ engine, model }));
    let number = 0;
    this.#print(models.flatMap((listed) => (listed.refusal === null ? [this.#p.say("text", "model_line", { number: (number += 1), engine: listed.engine, model: listed.model, ceiling: listed.ceiling }), ...(listed.paid ? [this.#p.say("park", "model_paid")] : [])] : [this.#p.say("dim", "model_refused", { engine: listed.engine, model: listed.model, why: listed.refusal })])));
    this.#print([number === 0 ? this.#p.say("park", "no_model") : this.#p.say("text", "model_pick")]);
    return number > 0;
  }

  async #command(text: string): Promise<Going> {
    const [word = "", ...args] = text.split(/\s+/);
    const command = Object.hasOwn(this.#config.commands, word) ? this.#config.commands[word] : undefined;
    if (command === undefined) {
      this.#print([this.#p.say("error", "unknown_command", { command: word })]);
      return "on";
    }
    const missing = ACTION_OPERATIONS[command.action].find((op) => !this.#client.api.operations.includes(op));
    if (missing !== undefined) {
      this.#print([this.#p.say("dim", "not_offered", { command: word, operation: missing })]);
      return "on";
    }
    switch (command.action) {
      case "quit":
        return "leave";
      case "help":
        this.#print(Object.entries(this.#config.commands).map(([name, entry]) => this.#p.say("text", "help_line", { command: name, help: entry.help })));
        return "on";
      case "model":
        return this.#model(args);
      case "profile":
        return this.#profile(args);
      case "params":
        return this.#params(word, args);
      case "sessions":
        return this.#sessions();
      case "resume":
        return this.#resume(word, args);
      case "grant":
        return this.#grant();
      case "new":
        await this.#newSession();
        return "on";
      case "undo":
        return this.#undo(word, args);
      case "changes":
        return this.#changes();
      case "projects":
        return "list";
      case "keys":
        await manageKeys(this.#client, this.#config, this.#p, this.#out, this.#lines);
        return "on";
      case "extensions":
        await manageExtensions(this.#at());
        return "on";
      case "skill": {
        const picked = await pickSkill(this.#at(), this.#project.id);
        if (picked !== null) await this.#say(picked.text, picked.skill);
        return "on";
      }
      case "agent":
        return this.#agent();
      case "server":
        return this.#server(args);
      case "address":
        return this.#address(word, args);
      case "approve":
        return args.length === 0 || (args.length === 1 && args[0] === "always") ? this.#approveCall(args.length === 1) : this.#usage(word, "[always]");
      case "install": {
        const stop = new AbortController();
        this.#waiting = stop;
        await installPackage(this.#at(), word, args, (kind) => askDesk(this.#desk, word, { action: "install", kind }, stop.signal, this.#lines, this.#config, this.#p, this.#out)).finally(() => {
          this.#waiting = null;
        });
        return "on";
      }
      case "add":
      case "sendback":
      case "renew":
      case "trust":
        if (command.action === "trust" && (args.length !== 1 || args[0] === undefined)) return this.#usage(word, "<level>");
        return this.#onDesk(word, { action: command.action, ...(command.action === "add" ? {} : { project: this.#project.id }), ...(command.action === "trust" ? { level: args[0] ?? "" } : {}) });
    }
  }

  /** What lies outside a conversation (D-732): the desk asks in this window, which then shows what came of it and opens the project it is about. */
  async #onDesk(word: string, request: Readonly<Record<string, string>>): Promise<Going> {
    this.#waiting = new AbortController();
    let project: string | null;
    try {
      project = (await askDesk(this.#desk, word, request, this.#waiting.signal, this.#lines, this.#config, this.#p, this.#out))?.project ?? null;
    } finally {
      this.#waiting = null;
    }
    if (project === null) return "on";
    if (project !== this.#project.id) return { project };
    // The same project: its trust level and grant may have changed; its session goes on.
    const shown = await this.#call<{ project: Project; grant_status: Project["grant_status"] }>("projects.show", { project });
    this.#project = { ...shown.project, grant_status: shown.grant_status };
    this.opened();
    await sayProtection(this.#client, project, this.#p, this.#out);
    return "on";
  }

  /** What the packages' screens need of this window. */
  #at(): At {
    return { client: this.#client, config: this.#config, painter: this.#p, write: this.#out, lines: this.#lines, project: this.#project.id, approve: (draft) => this.#approve(draft) };
  }

  /** Asks him to approve a draft of the service (Phase 2 Increment 2.4); null when he did not. */
  async #approve(draft: string): Promise<DeskResult | null> {
    this.#waiting = new AbortController();
    try {
      return await askDesk(this.#desk, commandFor(this.#config, "approve"), { action: "approve", draft }, this.#waiting.signal, this.#lines, this.#config, this.#p, this.#out);
    } finally {
      this.#waiting = null;
    }
  }

  /** `/approve`: the one call this session waits on, allowed once with exactly its input, or `always` in this project; then the session goes on. */
  async #approveCall(always: boolean): Promise<Going> {
    if (this.#session === null) {
      this.#print([this.#p.say("error", "no_session")]);
      return "on";
    }
    const session = this.#session;
    const { draft, grant } = await this.#call<DraftAnswer>("tools.draft_call", { session, ...(always ? { always } : {}) });
    if ((await this.#approve(draft)) === null) return "on";
    this.#print([this.#p.say("allow", always ? "call_always" : "call_approved")]);
    await this.#turn("queue.decide", { session, decision: "resume", grants: [grant.id] });
    return "on";
  }

  /** `/address`: what an installation may open in this project (D-769); `add` and `remove` ask him to approve the project's grant with the change. */
  async #address(word: string, [what, host, ...rest]: readonly string[]): Promise<Going> {
    const { project: { grant } } = await this.#call<{ project: { grant: { access: { reach?: { hosts: string[] }; own?: { hosts?: string[] } } } | null } }>("projects.show", { project: this.#project.id });
    const own = grant?.access.own?.hosts ?? [];
    if (what === undefined) {
      const reach = grant?.access.reach?.hosts;
      this.#print(reach === undefined ? [this.#p.say("text", "addresses_none")] : [this.#p.say("text", "addresses_level", { hosts: reach.join(" ") }), this.#p.say("text", "addresses", { hosts: own.length === 0 ? "-" : own.join(" "), command: word })]);
      return "on";
    }
    if ((what !== "add" && what !== "remove") || host === undefined || rest.length > 0) return this.#usage(word, "add|remove <address>");
    const { draft } = await this.#call<DraftAnswer>("grants.draft", { project: this.#project.id, hosts: what === "add" ? [...own, host] : own.filter((each) => each !== host) });
    await this.#approve(draft);
    return "on";
  }

  #usage(word: string, usage: string): Going {
    this.#print([this.#p.say("error", "usage_of", { usage: `${word} ${usage}` })]);
    return "on";
  }

  async #model(args: readonly string[]): Promise<Going> {
    if (args.length === 0) {
      await this.#sayModel();
      const chosen = (await this.#models()) ? await pickNumber(this.#at(), this.#offered.length) : null;
      return chosen === null ? "on" : this.#model([String(chosen + 1)]);
    }
    // A number of the list shown last: no model's name need be typed.
    const picked = args.length === 1 && /^[1-9][0-9]{0,5}$/.test(args[0] ?? "") ? this.#offered[Number(args[0]) - 1] : undefined;
    const [engine, model] = picked === undefined ? args : [picked.engine, picked.model];
    if (engine === undefined || model === undefined || (picked === undefined && args.length !== 2)) return this.#usage("/model", "<number>");
    this.#next = { ...this.#next, engine, model, agents_model: false };
    if (this.#session === null) {
      await this.#newSession();
      return "on";
    }
    // Increment 1.6 item 2: the service switches the session in place, or continues it in a new one on another engine.
    this.#switching = true;
    try {
      const went = await this.#call<{ id: string }>("sessions.switch", { session: this.#session, engine, model });
      if (went.id !== this.#session) await this.#open(went.id);
    } finally {
      this.#switching = false;
      this.#left = false;
    }
    return "on";
  }

  /** What this session runs on, or what a new one would (the service's answer; D-665). */
  async #sayModel(): Promise<void> {
    const next = this.#session === null ? await this.#call<{ engine: string | null; model: string | null; profile: string | null; refusal: string | null }>("sessions.next", this.#start()) : null;
    const on = next ?? (await this.#detail(this.#session ?? ""));
    if (on.engine === null || on.model === null) return this.#print([this.#p.say("text", "next_model_none")]);
    const names = { engine: on.engine, model: on.model, profile: on.profile ?? this.#config.words.no_profile };
    this.#print([next === null ? this.#p.say("text", "current_model", names) : next.refusal === null ? this.#p.say("text", "next_model", names) : this.#p.say("park", "next_model_refused", { ...names, why: next.refusal })]);
  }

  /** What a new session of this window asks the service for. */
  #start(): Record<string, unknown> {
    const { engine, model, profile, agent, agents_model } = this.#next;
    return { project: this.#project.id, ...(engine === null || model === null || agents_model ? {} : { engine, model }), ...(profile === null ? {} : { profile }), ...(agent === null ? {} : { agent }) };
  }

  /**
   * `/undo [<n>] [<file>] [anyway]` (Increment 1.7, D-547): the service undoes, and journals the outcome, which streams here as
   * the session's entry; what is undone is the kernel's to decide. When somebody else changed a file since, he is shown
   * what differs and asked (D-685): the same command with `anyway` is his yes.
   */
  async #undo(word: string, args: readonly string[]): Promise<Going> {
    if (this.#session === null) {
      this.#print([this.#p.say("error", "no_session")]);
      return "on";
    }
    const anyway = args.at(-1) === "anyway";
    const asked = anyway ? args.slice(0, -1) : args;
    const [first, second] = asked;
    const counted = first !== undefined && /^[1-9][0-9]{0,3}$/.test(first);
    const file = counted ? second : first;
    if (asked.length > 2 || (asked.length === 2 && !counted)) return this.#usage(word, "[<n>] [<file>] [anyway]");
    const { since } = await this.#call<{ since?: Since[] }>("sessions.undo", { session: this.#session, ...(counted ? { count: Number(first) } : {}), ...(file === undefined ? {} : { file }), ...(anyway ? { anyway } : {}) });
    if (since !== undefined && since.length > 0) this.#print([...since.flatMap((one) => this.#since(one)), this.#p.say("park", "undo_ask", { command: [word, ...asked, "anyway"].join(" ") })]);
    return "on";
  }

  /** One file somebody changed after JUNO did: the lines that differ, each side cut to what the configuration shows. */
  #since({ path, removed, lines }: Since): string[] {
    if (removed) return [this.#p.say("text", "undo_since_gone", { path })];
    if (lines === null) return [this.#p.say("text", "undo_since_unknown", { path })];
    const most = this.#config.since_lines;
    const side = (heading: "undo_left" | "undo_now", all: readonly string[]): string[] => [
      this.#p.say("text", heading),
      ...(all.length === 0 ? [this.#p.say("dim", "undo_since_none")] : all.slice(0, most).map((line) => this.#p.say("dim", "undo_since_line", { line }))),
      ...(all.length > most ? [this.#p.say("dim", "undo_since_more", { count: all.length - most })] : []),
    ];
    return [this.#p.say("text", "undo_since", { path, from: lines.from }), ...side("undo_left", lines.left), ...side("undo_now", lines.now)];
  }

  /** `/changes`: the session's changes as the service lists them, each file marked when undone. */
  async #changes(): Promise<Going> {
    if (this.#session === null) {
      this.#print([this.#p.say("error", "no_session")]);
      return "on";
    }
    const { changes } = await this.#call<{ changes: { run: string; call: number; tool: string; files: { path: string; undone: boolean }[] }[] }>("sessions.changes", { session: this.#session });
    if (changes.length === 0) this.#print([this.#p.say("text", "changes_none")]);
    for (const change of changes) {
      this.#print([this.#p.say("text", "change_line", { tool: change.tool, run: change.run, call: change.call }), ...change.files.map((file) => this.#p.say(file.undone ? "dim" : "text", file.undone ? "change_undone" : "change_file", { path: file.path }))]);
    }
    return "on";
  }

  async #profile(args: readonly string[]): Promise<Going> {
    if (args.length === 0) {
      const profiles = await this.#call<{ name: string; title: string }[]>("profiles.list", { project: this.#project.id });
      this.#profiles = profiles.map(({ name }) => name);
      this.#print(profiles.length === 0 ? [this.#p.say("text", "profiles_none")] : profiles.map((profile, index) => this.#p.say("text", "profile_line", { number: index + 1, profile: shown(profile) })));
      if (profiles.length === 0) return "on";
      this.#print([this.#p.say("text", "profile_pick")]);
      const chosen = await pickNumber(this.#at(), profiles.length);
      return chosen === null ? "on" : this.#profile([String(chosen + 1)]);
    }
    if (args.length !== 1 || args[0] === undefined) return this.#usage("/profile", "<number>");
    // A number of the list shown last, or a name.
    this.#next = { ...this.#next, profile: (/^[1-9][0-9]{0,5}$/.test(args[0]) ? this.#profiles[Number(args[0]) - 1] : undefined) ?? args[0] };
    await this.#newSession();
    return "on";
  }

  /** `/agent`: a new session as the agent he picks, on that agent's own model when it names one; or without an agent. */
  async #agent(): Promise<Going> {
    const picked = await pickAgent(this.#at(), this.#project.id, this.#next.agent);
    if (picked === null) return "on";
    this.#next = { ...this.#next, agent: picked.agent, agents_model: picked.model };
    await this.#newSession();
    return "on";
  }

  async #params(word: string, args: readonly string[]): Promise<Going> {
    if (args.length === 0) {
      const effective = await this.#call<Record<string, { value: unknown; layer: string }>>("parameters.effective", this.#session === null ? { scope: "project", target: this.#project.id } : { scope: "session", target: this.#session });
      this.#print(Object.entries(effective).map(([id, held]) => this.#p.say("text", "params_line", { id, value: JSON.stringify(held.value) ?? "null", layer: held.layer })));
      return "on";
    }
    const [verb, id, ...rest] = args;
    if (verb !== "set" || id === undefined || rest.length === 0) return this.#usage(word, "set <id> <value>");
    if (this.#session === null) {
      this.#print([this.#p.say("error", "no_session")]);
      return "on";
    }
    const written = rest.join(" ");
    let value: unknown;
    try {
      value = JSON.parse(written);
    } catch {
      value = written;
    }
    const effective = await this.#call<Record<string, { value: unknown }>>("parameters.set", { scope: "session", target: this.#session, id, value });
    this.#print([this.#p.say("text", "params_set", { id, value: JSON.stringify(effective[id]?.value) ?? "null" })]);
    return "on";
  }

  async #sessions(): Promise<Going> {
    const sessions = await this.#call<{ id: string; engine: string; model: string; state: string }[]>("sessions.list", { project: this.#project.id });
    this.#print(sessions.length === 0 ? [this.#p.say("text", "sessions_none")] : sessions.map((view) => this.#p.say("text", "session_line", { session: view.id, engine: view.engine, model: view.model, state: this.#p.stateWord(view.state) })));
    return "on";
  }

  async #resume(word: string, args: readonly string[]): Promise<Going> {
    const [session] = args;
    if (session === undefined || args.length !== 1) return this.#usage(word, "<session>");
    const detail = await this.#detail(session);
    await this.#open(session);
    this.#next = { engine: detail.engine, model: detail.model, profile: detail.profile, agent: detail.agent?.name ?? null, agents_model: false };
    // A park is decided in place; a session that takes no input but may resume starts a new engine run (the service's rule).
    if (detail.offer === null && !detail.next.send && detail.next.resume !== false) await this.#turn("sessions.resume", { session });
    else this.#offer(detail);
    return "on";
  }

  /** `/server file`: which of the project's secret files its own server may read (D-770); `add` and `remove` ask him to approve the project's grant with the change. */
  async #serverFiles(word: string, [what, ...path]: readonly string[]): Promise<Going> {
    const { project: { grant } } = await this.#call<{ project: { grant: { access: { own?: { server_files?: string[] } } } | null } }>("projects.show", { project: this.#project.id });
    const own = grant?.access.own?.server_files ?? [];
    if (what === undefined) {
      this.#print([this.#p.say("text", "server_files", { files: own.length === 0 ? "-" : own.join(" | "), command: word })]);
      return "on";
    }
    const file = path.join(" ");
    if ((what !== "add" && what !== "remove") || file === "") return this.#usage(word, "file add|remove <file>");
    const { draft } = await this.#call<DraftAnswer>("grants.draft", { project: this.#project.id, server_files: what === "add" ? [...own, file] : own.filter((each) => each !== file) });
    await this.#approve(draft);
    return "on";
  }

  /** The project's own web server: started, looked at, or ended. */
  async #server(args: readonly string[]): Promise<Going> {
    const project = this.#project.id;
    const command = commandFor(this.#config, "server");
    const [word] = args;
    if (word === "file") return this.#serverFiles(command, args.slice(1));
    let server = await this.#call<ProjectServerView | null>(word === "stop" ? "projects.unserve" : "projects.served", { project });
    if (word !== "stop" && server?.alive !== true) {
      this.#print([this.#p.say("dim", "server_starting", { script: word ?? server?.script ?? "" })]);
      server = await this.#call<ProjectServerView>("projects.serve", { project, ...(word === undefined ? {} : { script: word }) });
    }
    if (word === "stop" || server === null) this.#print([this.#p.say("text", "server_none", { command })]);
    else if (server.address !== null) this.#print([this.#p.say("heading", "server_running", { address: server.address, script: server.script, command })]);
    else this.#print([this.#p.say("park", server.alive ? "server_silent" : "server_ended", { script: server.script, command }), ...server.says.map((line) => this.#p.say("dim", "server_line", { line }))]);
    return "on";
  }

  async #grant(): Promise<Going> {
    const shown = await this.#call<{ grant_status: { grant: string | null; trust: string | null; expires_at: string | null; days_left: number | null; warning: string | null } | null; grant_says: string[] | null; approval: { now: string | null; grant: string | null }; protection?: { says: string[] } }>("projects.show", { project: this.#project.id });
    const status = shown.grant_status;
    const current = shown.approval.now === null ? [] : [this.#p.say("text", "approval_now", { method: shown.approval.now })];
    this.#print((shown.protection?.says ?? []).map((line) => this.#p.say("text", "protection", { line })));
    const { files } = this.#client.api.operations.includes("projects.closed") ? await this.#call<{ files: string[] }>("projects.closed", { project: this.#project.id }) : { files: [] };
    this.#print(files.map((file) => this.#p.say("text", "closed_file", { file })));
    if (status === null || status.grant === null) {
      this.#print([this.#p.say("park", "grant_none"), ...current]);
      return "on";
    }
    this.#print([this.#p.say("heading", "grant_status", { grant: status.grant, trust: status.trust ?? "-", expires: status.expires_at ?? "-", days: status.days_left ?? 0 }), ...(shown.grant_says ?? []).map((line) => this.#p.say("text", "grant_line", { line })), ...(shown.approval.grant === null ? [] : [this.#p.say("text", "grant_approved", { method: shown.approval.grant })]), ...current]);
    if (status.warning !== null) this.#print([this.#p.say("park", "grant_warning", { warning: status.warning })]);
    return "on";
  }

  /** On leaving: the session goes on in the service. */
  async close(): Promise<void> {
    if (this.#watch !== null) await this.#client.request("sessions.unwatch", { watch: this.#watch });
    this.#watch = null;
    if (this.#session !== null) this.#print([this.#p.say("dim", "bye")]);
  }
}

/** Asks the desk and prints the result; what was done, or null when nothing was. */
async function askDesk(desk: AskDesk | null, word: string, request: Readonly<Record<string, string>>, signal: AbortSignal, lines: Lines, config: TuiConfig, p: Painter, write: (line: string) => void): Promise<DeskResult | null> {
  if (desk === null) {
    write(p.say("dim", "desk_none", { command: word }));
    return null;
  }
  const back = (): void => lines.back();
  signal.addEventListener("abort", back);
  const result = await desk(request, signal, { say: (line) => write(p.paint("text", displayLine(line))), answer: () => (signal.aborted ? Promise.resolve("") : lines.answer(config.commands)) }).finally(() => signal.removeEventListener("abort", back));
  const role = result.status === "done" ? "allow" : result.status === "problem" ? "error" : "text";
  for (const line of result.text.split("\n")) write(p.paint(role, displayLine(line)));
  return result.status === "done" ? result : null;
}

function flags(args: readonly string[]): Map<string, string> | null {
  const out = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index], args[index + 1]];
    if (!["--api", "--config", "--project", "--last"].includes(flag ?? "") || flag === undefined || value === undefined || out.has(flag)) return null;
    out.set(flag, value);
  }
  return out;
}

/** The operator's own configuration file: `--config`, else `$XDG_CONFIG_HOME/juno/tui.jsonc`, else `~/.config/juno/tui.jsonc`. */
function operatorConfig(given: string | undefined, io: TuiIo): string {
  if (given !== undefined) return given;
  const base = io.env["XDG_CONFIG_HOME"];
  return join(base !== undefined && isHostPath(base) ? base : join(io.home, ".config"), "juno", "tui.jsonc");
}

/** `juno`: opens the terminal app on the project holding the current folder, or offers to add it. */
export async function runTui(args: readonly string[], io: TuiIo): Promise<number> {
  const write = (line: string): void => {
    io.output.write(`${line}\n`);
  };
  const parsed = flags(args);
  if (parsed === null) {
    write("usage: juno [--api <socket>] [--config <file>] [--project <id>] [--last <file>]");
    return 2;
  }
  const lastFile = parsed.get("--last");
  const writeFile = io.write ?? ((path: string, text: string): void => writeFileSync(path, text, { mode: 0o600 }));
  let config: TuiConfig;
  try {
    config = loadTuiConfig(operatorConfig(parsed.get("--config"), io), io.read);
  } catch (error: unknown) {
    if (!(error instanceof TuiConfigError)) throw error;
    write(`The terminal app's configuration is refused: ${error.message}`);
    return 2;
  }
  const color = config.color === "always" || (config.color === "auto" && io.output.isTTY === true && io.env["NO_COLOR"] === undefined);
  const p = new Painter(config, color);
  const socket = parsed.get("--api") ?? config.socket;
  if (socket === null) {
    write(p.say("error", "no_socket"));
    return 2;
  }
  let client: ServiceClient;
  try {
    client = await io.connect(socket);
  } catch (error: unknown) {
    write(p.say("error", "cannot_connect", { socket, why: error instanceof Error ? error.message : String(error) }));
    return 1;
  }
  // The operator's lines are read only once the app is ready for them: the input waits until then (D-576).
  let reader: Lines | null = null;
  const lines = (): Lines => (reader ??= new Lines(io.input, io.output, config.words.prompt));
  const desk = io.desk ?? null;
  const listProjects = async (): Promise<Project[]> => {
    const listed = await client.request("projects.list");
    return listed["ok"] === true ? (listed["result"] as Project[]) : [];
  };
  try {
    const found = await client.request("projects.find", { path: io.cwd });
    if (found["ok"] !== true) {
      write(p.say("error", "refused", { why: String((found["error"] as { message?: unknown } | undefined)?.message ?? "no reason given") }));
      return 1;
    }
    let project = (found["result"] as { project: Project | null }).project;
    // D-576: the JUNO app opens the project named, else the last one, else the list to pick from.
    const picks = parsed.has("--project") || lastFile !== undefined;
    if (project === null && picks) {
      const wanted = parsed.get("--project") ?? (lastFile === undefined ? undefined : (io.read ?? readText)(lastFile)?.trim());
      project = (await listProjects()).find((candidate) => candidate.id === wanted) ?? null;
    }
    if (project === null && !picks) {
      write(p.say("heading", "not_a_project", { folder: io.cwd }));
      const levels = await client.request("grants.levels");
      if (levels["ok"] === true) for (const level of levels["result"] as { name: string; says: string[] }[]) write(p.say("text", "level", { name: level.name, says: level.says.join(" ") }));
      write(p.say("text", "add_command", { folder: io.cwd, socket }));
      return 1;
    }
    for (;;) {
      if (project === null) {
        const picked: Project | "leave" = await pick(client, listProjects, p, write, lines(), desk, config);
        if (picked === "leave") return 0;
        project = picked;
      }
      if (lastFile !== undefined) writeFile(lastFile, `${project.id}\n`);
      const app = new TerminalApp(client, config, p, write, project, lines(), io.output.isTTY === true, desk);
      app.opened();
      await sayProtection(client, project.id, p, write);
      await sayWithoutModel(client, project.id, p, write);
      await sayPackages(client, project.id, config, p, write);
      const going = await drive(app, lines());
      await app.close();
      if (going === "leave") return 0;
      project = going === "list" ? null : ((await listProjects()).find((candidate) => candidate.id === going.project) ?? null);
    }
  } finally {
    (reader as Lines | null)?.close();
    client.close();
  }
}

function readText(path: string | URL): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** How strongly this machine holds an AI's program here, and why no session may run at it, if so (architecture §5.6). */
async function sayProtection(client: ServiceClient, project: string, p: Painter, write: (line: string) => void): Promise<void> {
  const shown = await client.request("projects.show", { project });
  const protection = shown["ok"] === true ? (shown["result"] as { protection?: { says: string[]; refusal: string | null } }).protection : undefined;
  if (protection === undefined) return;
  write(p.say("dim", "protection", { line: protection.says[0] ?? "" }));
  if (protection.refusal !== null) write(p.say("park", "protection_refused", { why: protection.refusal }));
  const closed = client.api.operations.includes("projects.closed") ? await client.request("projects.closed", { project }) : {};
  const count = closed["ok"] === true ? (closed["result"] as { files: string[] }).files.length : 0;
  if (count > 0) write(p.say("dim", "closed_files", { count }));
}

/** With no model he can use, JUNO opens anyway and points to /keys (D-594); whether there is one is the service's answer. */
async function sayWithoutModel(client: ServiceClient, project: string | null, p: Painter, write: (line: string) => void): Promise<void> {
  if (!client.api.operations.includes("providers.list")) return;
  const listed = await client.request("providers.list", project === null ? {} : { project });
  if (listed["ok"] === true && (listed["result"] as { usable: boolean }).usable === false) write(p.say("park", "no_model"));
}

/** A command typed at a list only leaves the list: the next line read is that command (D-702). */
function unlessCommand(error: unknown): void {
  if (!(error instanceof CommandTyped)) throw error;
}

/**
 * The project list (D-576): each project with its trust level, and any expiry warning, as the service gives them; the
 * operator types a number or a name, /add (the new project opens), /keys, /install, /extensions, or /quit.
 */
async function pick(client: ServiceClient, listProjects: () => Promise<Project[]>, p: Painter, write: (line: string) => void, lines: Lines, desk: AskDesk | null, config: TuiConfig): Promise<Project | "leave"> {
  let projects: readonly Project[] = [];
  const show = async (): Promise<void> => {
    projects = await listProjects();
    write(p.say("heading", projects.length === 0 ? "projects_none" : "projects_heading"));
    projects.forEach((project, index) => {
      write(p.say("text", "project_line", { number: index + 1, project: project.id, trust: project.trust ?? "-", folder: project.path }));
      if (project.grant_status?.warning !== null && project.grant_status?.warning !== undefined) write(p.say("park", "grant_warning", { warning: project.grant_status.warning }));
    });
    await sayWithoutModel(client, null, p, write);
    await sayPackages(client, null, config, p, write);
    write(p.say("text", "project_pick"));
  };
  await show();
  for (;;) {
    const line = await lines.next();
    if (line === null) return "leave";
    const text = line.trim();
    if (text === "") continue;
    const [word = "", ...args] = text.split(/\s+/);
    const command = Object.hasOwn(config.commands, word) ? config.commands[word]?.action : undefined;
    // Only /install takes anything after it here.
    const action = args.length === 0 || command === "install" ? command : undefined;
    if (action === "quit") return "leave";
    if (action === "keys") {
      await manageKeys(client, config, p, write, lines).catch(unlessCommand);
      await show();
      continue;
    }
    /** Asks the desk; Ctrl+C leaves it. */
    const onDesk = (request: Readonly<Record<string, string>>): Promise<DeskResult | null> => {
      const stop = new AbortController();
      lines.onInterrupt = () => (stop.abort(), true);
      return askDesk(desk, word, request, stop.signal, lines, config, p, write).finally(() => {
        lines.onInterrupt = () => false;
      });
    };
    if (action === "extensions" || action === "install") {
      const at = { client, config, painter: p, write, lines, project: null, approve: (draft: string) => onDesk({ action: "approve", draft }) };
      await (action === "extensions" ? manageExtensions(at) : installPackage(at, word, args, (kind) => onDesk({ action, kind }))).catch(unlessCommand);
      await show();
      continue;
    }
    if (action === "add") {
      const added = (await onDesk({ action }))?.project ?? null;
      const found = added === null ? undefined : (await listProjects()).find((project) => project.id === added);
      if (found !== undefined) return found;
      if (desk !== null) await show();
      continue;
    }
    const found = /^[0-9]+$/.test(text) ? projects[Number(text) - 1] : projects.find((project) => project.id === text);
    if (found !== undefined) return found;
    write(command === undefined ? p.say("error", "project_unknown", { project: text }) : p.say("error", "project_first", { command: word }));
  }
}

/** Reads the operator's lines one at a time, in order, until he goes elsewhere or the input ends. */
async function drive(app: TerminalApp, lines: Lines): Promise<Exclude<Going, "on">> {
  lines.onInterrupt = () => app.interrupt();
  try {
    for (;;) {
      const line = await lines.next();
      if (line === null) return "leave";
      const going = await app.line(line);
      if (going !== "on") return going;
    }
  } finally {
    lines.onInterrupt = () => false;
  }
}
