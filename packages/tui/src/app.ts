import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Interface, createInterface } from "node:readline";
import type { EntryView, ServiceClient } from "../../service/src/index.js";
import { type TuiAction, type TuiConfig, TuiConfigError, loadTuiConfig } from "./config.js";
import { Painter } from "./render.js";

/**
 * `juno`, the terminal app (layer L8; Phase 1 Increment 1.5; D-535, D-536). A thin client of the Service API: every fact
 * it shows comes from the service (a session's view, what it may do next, what a park offers, a project's grant); it
 * decides none of them (architecture §3, D-413). It reads the operator's lines, turns each into one or more Service API
 * requests, and prints what the service answers and streams.
 *
 *   juno [--api <socket>] [--config <file>] [--project <id>] [--last <file>] [--app-request <file>]
 *
 * Increment 1.12 (D-576): started by the JUNO shortcut (`juno app open`), it opens the project named, else the last one
 * (`--last`, which it keeps), else the project list. /add, /send-back, /renew and /trust are the Windows app's: the app
 * writes the request to `--app-request` and ends, and the Windows app does it and opens the app again.
 */

export type TuiIo = {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream & { readonly isTTY?: boolean };
  /** The folder `juno` was started in: the project is the one holding it. */
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly connect: (socket: string) => Promise<ServiceClient>;
  /** Reads a configuration file (default: the file system); null when it is not there. */
  readonly read?: (path: string | URL) => string | null;
  /** Writes the app's request and last-project files (default: the file system, mode 0600). */
  readonly write?: (path: string, text: string) => void;
};

/** The operations each action asks of the service: an action the service does not offer is said so, never faked. */
const ACTION_OPERATIONS: Readonly<Record<TuiAction, readonly string[]>> = {
  help: [],
  model: ["models.list", "sessions.create", "sessions.switch"],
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
  projects: [],
};

type Detail = { readonly id: string; readonly engine: string; readonly model: string; readonly profile: string | null; readonly next: { readonly send: boolean; readonly resume: string | false; readonly why: string }; readonly offer: { readonly remedy: string | null; readonly decisions: readonly string[] } | null };
type Project = { readonly id: string; readonly path: string; readonly trust: string | null; readonly grant_status: { readonly warning: string | null } | null };
type HistoryEntry = { readonly seq: number; readonly view: EntryView | null };

class Refused extends Error {}

export class TerminalApp {
  readonly #client: ServiceClient;
  readonly #config: TuiConfig;
  readonly #p: Painter;
  readonly #out: (line: string) => void;
  readonly #project: Project;
  /** Where the Windows app reads what to do next (Increment 1.12, D-576); null outside the JUNO app. */
  readonly #handoff: ((request: Readonly<Record<string, string>>) => void) | null;
  #session: string | null = null;
  #watch: string | null = null;
  #next: { engine: string | null; model: string | null; profile: string | null };
  #busy = false;

  /** On a terminal the operator's line is already on the screen as he typed it, so its streamed echo is not printed again. */
  readonly #typed: boolean;

  constructor(client: ServiceClient, config: TuiConfig, painter: Painter, out: (line: string) => void, project: Project, typed = false, handoff: ((request: Readonly<Record<string, string>>) => void) | null = null) {
    this.#client = client;
    this.#handoff = handoff;
    this.#config = config;
    this.#p = painter;
    this.#out = out;
    this.#project = project;
    this.#next = { engine: config.engine, model: config.model, profile: null };
    this.#typed = typed;
    client.onStream((watch, _entry, view) => {
      if (watch !== this.#watch || view === null || this.#session === null) return;
      const shown = view as EntryView;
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

  /** Whether a send is waiting for the engine's turn to end (Ctrl+C then stops the session). */
  get busy(): boolean {
    return this.#busy;
  }

  /** Ctrl+C while a turn runs: the session is told to stop at its next safe point. */
  async interrupt(): Promise<void> {
    if (this.#session === null) return;
    await this.#call("sessions.stop", { session: this.#session }).catch(() => undefined);
  }

  /** One line the operator typed. Returns false when the app should end. */
  async line(raw: string): Promise<boolean> {
    const text = raw.trim();
    if (text === "") return true;
    try {
      if (text.startsWith("/")) return await this.#command(text);
      await this.#say(raw);
    } catch (error: unknown) {
      if (!(error instanceof Refused)) throw error;
    }
    return true;
  }

  async #say(text: string): Promise<void> {
    if (this.#session !== null) {
      const detail = await this.#detail(this.#session);
      if (detail.offer !== null) return this.#decide(text.trim(), detail);
      if (!detail.next.send) {
        this.#print([this.#p.say("error", "cannot_send", { why: detail.next.why, session: detail.id })]);
        return;
      }
    } else if (!(await this.#newSession())) return;
    await this.#turn("sessions.send", { session: this.#session, text });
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
    this.#print([this.#p.say("park", "park_choice", { resume: this.#config.keys.resume, stop: this.#config.keys.stop })]);
  }

  /** The operator's decision on a park, taken in place: the resume key (with any grant ids after it) or the stop key. */
  async #decide(text: string, detail: Detail): Promise<void> {
    const [key, ...grants] = text.split(/\s+/);
    const decision = key === this.#config.keys.resume ? "resume" : key === this.#config.keys.stop ? "stop" : null;
    if (decision === null) {
      this.#offer(detail);
      return;
    }
    await this.#turn("queue.decide", { session: detail.id, decision, ...(grants.length === 0 ? {} : { grants }) });
  }

  /** A new session: on the engine and model the operator picked, else on the project's defaults (the service's). */
  async #newSession(): Promise<boolean> {
    const { engine, model, profile } = this.#next;
    const created = await this.#call<{ id: string }>("sessions.create", { project: this.#project.id, ...(engine === null || model === null ? {} : { engine, model }), ...(profile === null ? {} : { profile }) });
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

  /** Every model, with its ceiling and, for this project, the router's answer (the service's). */
  async #models(): Promise<void> {
    const models = await this.#call<{ engine: string; model: string; ceiling: string; refusal: string | null }[]>("models.list", { project: this.#project.id });
    this.#print(models.map((listed) => (listed.refusal === null ? this.#p.say("text", "model_line", { engine: listed.engine, model: listed.model, ceiling: listed.ceiling }) : this.#p.say("dim", "model_refused", { engine: listed.engine, model: listed.model, why: listed.refusal }))));
  }

  async #command(text: string): Promise<boolean> {
    const [word = "", ...args] = text.split(/\s+/);
    const command = Object.hasOwn(this.#config.commands, word) ? this.#config.commands[word] : undefined;
    if (command === undefined) {
      this.#print([this.#p.say("error", "unknown_command", { command: word })]);
      return true;
    }
    const missing = ACTION_OPERATIONS[command.action].find((op) => !this.#client.api.operations.includes(op));
    if (missing !== undefined) {
      this.#print([this.#p.say("dim", "not_offered", { command: word, operation: missing })]);
      return true;
    }
    switch (command.action) {
      case "quit":
        return false;
      case "help":
        this.#print(Object.entries(this.#config.commands).map(([name, entry]) => this.#p.say("text", "help_line", { command: name, help: entry.help })));
        return true;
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
        return true;
      case "undo":
        return this.#undo(word, args);
      case "changes":
        return this.#changes();
      case "add":
      case "sendback":
      case "renew":
      case "trust":
      case "projects":
        if (command.action === "trust" && (args.length !== 1 || args[0] === undefined)) return this.#usage(word, "<level>");
        return this.#hand(word, { action: command.action, ...(command.action === "add" || command.action === "projects" ? {} : { project: this.#project.id }), ...(command.action === "trust" ? { level: args[0] ?? "" } : {}) });
    }
  }

  /** Hands a Windows action to the Windows app and ends (D-576); outside the JUNO app, says where it works. */
  #hand(word: string, request: Readonly<Record<string, string>>): boolean {
    if (this.#handoff === null) {
      this.#print([this.#p.say("dim", "windows_only", { command: word })]);
      return true;
    }
    this.#handoff(request);
    this.#print([this.#p.say("dim", "handed", { command: word })]);
    return false;
  }

  #usage(word: string, usage: string): boolean {
    this.#print([this.#p.say("error", "usage_of", { usage: `${word} ${usage}` })]);
    return true;
  }

  async #model(args: readonly string[]): Promise<boolean> {
    if (args.length === 0) {
      const { engine, model, profile } = this.#next;
      this.#print([this.#p.say("text", "next_model", { engine: engine ?? "-", model: model ?? "-", profile: profile ?? "-" })]);
      await this.#models();
      return true;
    }
    const [engine, model] = args;
    if (engine === undefined || model === undefined || args.length !== 2) return this.#usage("/model", "<engine> <model>");
    this.#next = { ...this.#next, engine, model };
    if (this.#session === null) {
      await this.#newSession();
      return true;
    }
    // Increment 1.6 item 2: the service switches the session in place, or continues it in a new one on another engine.
    const went = await this.#call<{ id: string }>("sessions.switch", { session: this.#session, engine, model });
    if (went.id !== this.#session) await this.#open(went.id);
    return true;
  }

  /**
   * `/undo [<n>] [<file>]` (Increment 1.7, D-547): the service undoes, and journals the outcome, which streams here as
   * the session's entry; what is undone is the kernel's to decide.
   */
  async #undo(word: string, args: readonly string[]): Promise<boolean> {
    if (this.#session === null) {
      this.#print([this.#p.say("error", "no_session")]);
      return true;
    }
    const [first, second] = args;
    const counted = first !== undefined && /^[1-9][0-9]{0,3}$/.test(first);
    const file = counted ? second : first;
    if (args.length > 2 || (args.length === 2 && !counted)) return this.#usage(word, "[<n>] [<file>]");
    await this.#call("sessions.undo", { session: this.#session, ...(counted ? { count: Number(first) } : {}), ...(file === undefined ? {} : { file }) });
    return true;
  }

  /** `/changes`: the session's changes as the service lists them, each file marked when undone. */
  async #changes(): Promise<boolean> {
    if (this.#session === null) {
      this.#print([this.#p.say("error", "no_session")]);
      return true;
    }
    const { changes } = await this.#call<{ changes: { run: string; call: number; tool: string; files: { path: string; undone: boolean }[] }[] }>("sessions.changes", { session: this.#session });
    if (changes.length === 0) this.#print([this.#p.say("text", "changes_none")]);
    for (const change of changes) {
      this.#print([this.#p.say("text", "change_line", { tool: change.tool, run: change.run, call: change.call }), ...change.files.map((file) => this.#p.say(file.undone ? "dim" : "text", file.undone ? "change_undone" : "change_file", { path: file.path }))]);
    }
    return true;
  }

  async #profile(args: readonly string[]): Promise<boolean> {
    if (args.length === 0) {
      const profiles = await this.#call<{ name: string }[]>("profiles.list");
      this.#print(profiles.length === 0 ? [this.#p.say("text", "profiles_none")] : profiles.map((profile) => this.#p.say("text", "profile_line", { name: profile.name })));
      return true;
    }
    if (args.length !== 1 || args[0] === undefined) return this.#usage("/profile", "<name>");
    this.#next = { ...this.#next, profile: args[0] };
    await this.#newSession();
    return true;
  }

  async #params(word: string, args: readonly string[]): Promise<boolean> {
    if (args.length === 0) {
      const effective = await this.#call<Record<string, { value: unknown; layer: string }>>("parameters.effective", this.#session === null ? { scope: "project", target: this.#project.id } : { scope: "session", target: this.#session });
      this.#print(Object.entries(effective).map(([id, held]) => this.#p.say("text", "params_line", { id, value: JSON.stringify(held.value) ?? "null", layer: held.layer })));
      return true;
    }
    const [verb, id, ...rest] = args;
    if (verb !== "set" || id === undefined || rest.length === 0) return this.#usage(word, "set <id> <value>");
    if (this.#session === null) {
      this.#print([this.#p.say("error", "no_session")]);
      return true;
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
    return true;
  }

  async #sessions(): Promise<boolean> {
    const sessions = await this.#call<{ id: string; engine: string; model: string; state: string }[]>("sessions.list", { project: this.#project.id });
    this.#print(sessions.length === 0 ? [this.#p.say("text", "sessions_none")] : sessions.map((view) => this.#p.say("text", "session_line", { session: view.id, engine: view.engine, model: view.model, state: this.#p.stateWord(view.state) })));
    return true;
  }

  async #resume(word: string, args: readonly string[]): Promise<boolean> {
    const [session] = args;
    if (session === undefined || args.length !== 1) return this.#usage(word, "<session>");
    const detail = await this.#detail(session);
    await this.#open(session);
    this.#next = { engine: detail.engine, model: detail.model, profile: detail.profile };
    // A park is decided in place; a session that takes no input but may resume starts a new engine run (the service's rule).
    if (detail.offer === null && !detail.next.send && detail.next.resume !== false) await this.#turn("sessions.resume", { session });
    else this.#offer(detail);
    return true;
  }

  async #grant(): Promise<boolean> {
    const shown = await this.#call<{ grant_status: { grant: string | null; trust: string | null; expires_at: string | null; days_left: number | null; warning: string | null } | null; grant_says: string[] | null; approval: { now: string | null; grant: string | null } }>("projects.show", { project: this.#project.id });
    const status = shown.grant_status;
    const current = shown.approval.now === null ? [] : [this.#p.say("text", "approval_now", { method: shown.approval.now })];
    if (status === null || status.grant === null) {
      this.#print([this.#p.say("park", "grant_none"), ...current]);
      return true;
    }
    this.#print([this.#p.say("heading", "grant_status", { grant: status.grant, trust: status.trust ?? "-", expires: status.expires_at ?? "-", days: status.days_left ?? 0 }), ...(shown.grant_says ?? []).map((line) => this.#p.say("text", "grant_line", { line })), ...(shown.approval.grant === null ? [] : [this.#p.say("text", "grant_approved", { method: shown.approval.grant })]), ...current]);
    if (status.warning !== null) this.#print([this.#p.say("park", "grant_warning", { warning: status.warning })]);
    return true;
  }

  /** On leaving: the session goes on in the service. */
  async close(): Promise<void> {
    if (this.#watch !== null) await this.#client.request("sessions.unwatch", { watch: this.#watch });
    if (this.#session !== null) this.#print([this.#p.say("dim", "bye")]);
  }
}

function flags(args: readonly string[]): Map<string, string> | null {
  const out = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index], args[index + 1]];
    if (!["--api", "--config", "--project", "--last", "--app-request"].includes(flag ?? "") || flag === undefined || value === undefined || out.has(flag)) return null;
    out.set(flag, value);
  }
  return out;
}

/** The operator's own configuration file: `--config`, else `$XDG_CONFIG_HOME/juno/tui.jsonc`, else `~/.config/juno/tui.jsonc`. */
function operatorConfig(given: string | undefined, io: TuiIo): string {
  if (given !== undefined) return given;
  const base = io.env["XDG_CONFIG_HOME"];
  return join(base !== undefined && base.startsWith("/") ? base : join(io.home, ".config"), "juno", "tui.jsonc");
}

/** `juno`: opens the terminal app on the project holding the current folder, or offers to add it. */
export async function runTui(args: readonly string[], io: TuiIo): Promise<number> {
  const write = (line: string): void => {
    io.output.write(`${line}\n`);
  };
  const parsed = flags(args);
  if (parsed === null) {
    write("usage: juno [--api <socket>] [--config <file>] [--project <id>] [--last <file>] [--app-request <file>]");
    return 2;
  }
  const requestFile = parsed.get("--app-request");
  const lastFile = parsed.get("--last");
  const writeFile = io.write ?? ((path: string, text: string): void => writeFileSync(path, text, { mode: 0o600 }));
  const handoff = requestFile === undefined ? null : (request: Readonly<Record<string, string>>): void => writeFile(requestFile, `${JSON.stringify(request)}\n`);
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
  let reader: Interface | null = null;
  const lineReader = (): Interface => {
    if (reader === null) {
      reader = createInterface({ input: io.input, output: io.output, terminal: io.output.isTTY === true });
      reader.setPrompt(config.words.prompt);
    }
    return reader;
  };
  let ahead: readonly string[] = [];
  let driving = false;
  try {
    const found = await client.request("projects.find", { path: io.cwd });
    let project = found["ok"] === true ? (found["result"] as { project: Project | null }).project : null;
    if (found["ok"] !== true) {
      write(p.say("error", "refused", { why: String((found["error"] as { message?: unknown } | undefined)?.message ?? "no reason given") }));
      return 1;
    }
    // D-576: the JUNO app opens the project named, else the last one, else the list to pick from.
    if (project === null && (parsed.has("--project") || lastFile !== undefined)) {
      const listed = await client.request("projects.list");
      const projects = listed["ok"] === true ? (listed["result"] as Project[]) : [];
      const wanted = parsed.get("--project") ?? (lastFile === undefined ? undefined : (io.read ?? readText)(lastFile)?.trim());
      project = projects.find((candidate) => candidate.id === wanted) ?? null;
      if (project === null) {
        const picked = await pick(projects, p, write, io, lineReader(), handoff, config);
        if (picked.project === null) return 0;
        project = picked.project;
        ahead = picked.ahead;
      }
      if (lastFile !== undefined) writeFile(lastFile, `${project.id}\n`);
    }
    if (project === null) {
      write(p.say("heading", "not_a_project", { folder: io.cwd }));
      const levels = await client.request("grants.levels");
      if (levels["ok"] === true) for (const level of levels["result"] as { name: string; says: string[] }[]) write(p.say("text", "level", { name: level.name, says: level.says.join(" ") }));
      write(p.say("text", "add_command", { folder: io.cwd, socket }));
      return 1;
    }
    const app = new TerminalApp(client, config, p, write, project, io.output.isTTY === true, handoff);
    app.opened();
    driving = true;
    return await drive(app, io, lineReader(), ahead);
  } finally {
    if (!driving) (reader as Interface | null)?.close();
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

/**
 * The project list (D-576): each project with its trust level, and any expiry warning, as the service gives them; the
 * operator types a number or a name, or /add (handed to the Windows app), or /quit. Null when he leaves.
 */
async function pick(projects: readonly Project[], p: Painter, write: (line: string) => void, io: TuiIo, lines: Interface, handoff: ((request: Readonly<Record<string, string>>) => void) | null, config: TuiConfig): Promise<{ readonly project: Project | null; readonly ahead: readonly string[] }> {
  write(p.say("heading", projects.length === 0 ? "projects_none" : "projects_heading"));
  projects.forEach((project, index) => {
    write(p.say("text", "project_line", { number: index + 1, project: project.id, trust: project.trust ?? "-", folder: project.path }));
    if (project.grant_status?.warning !== null && project.grant_status?.warning !== undefined) write(p.say("park", "grant_warning", { warning: project.grant_status.warning }));
  });
  write(p.say("text", "project_pick"));
  // Lines the operator typed ahead are kept for the app (readline may read several at once).
  const pending: string[] = [];
  let closed = false;
  const onAhead = (text: string): void => {
    pending.push(text);
  };
  const onEnd = (): void => {
    closed = true;
  };
  lines.on("line", onAhead);
  lines.on("close", onEnd);
  try {
    for (;;) {
      if (io.output.isTTY === true) lines.prompt();
      const line = pending.length > 0 ? (pending.shift() ?? null) : closed ? null : await new Promise<string | null>((resolve) => {
        const done = (value: string | null): void => {
          lines.off("line", onLine);
          lines.off("close", onClose);
          resolve(value);
        };
        const onLine = (): void => done(pending.shift() ?? null);
        const onClose = (): void => done(null);
        lines.on("line", onLine);
        lines.on("close", onClose);
      });
      if (line === null) return { project: null, ahead: [] };
      const text = line.trim();
      if (text === "") continue;
      const command = Object.hasOwn(config.commands, text) ? config.commands[text] : undefined;
      if (command?.action === "quit") return { project: null, ahead: [] };
      if (command?.action === "add") {
        if (handoff === null) {
          write(p.say("dim", "windows_only", { command: text }));
          continue;
        }
        handoff({ action: "add" });
        write(p.say("dim", "handed", { command: text }));
        return { project: null, ahead: [] };
      }
      const number = /^[0-9]+$/.test(text) ? Number(text) : NaN;
      const found = Number.isInteger(number) ? projects[number - 1] : projects.find((project) => project.id === text);
      if (found !== undefined) {
        // The input may have ended already: the app then runs the lines typed ahead, and ends.
        if (closed) pending.push("\u0000end");
        return { project: found, ahead: [...pending.splice(0)] };
      }
      write(p.say("error", "project_unknown", { project: text }));
    }
  } finally {
    lines.off("line", onAhead);
    lines.off("close", onEnd);
    if (closed) lines.close();
  }
}

/** Reads the operator's lines one at a time, in order, until he quits or the input ends. */
function drive(app: TerminalApp, io: TuiIo, lines: Interface, ahead: readonly string[] = []): Promise<number> {
  return new Promise((resolve, reject) => {
    let queue: Promise<boolean> = Promise.resolve(true);
    // Lines typed while the project list was open come first, in order.
    const endedEarly = ahead.at(-1) === "\u0000end";
    for (const line of endedEarly ? ahead.slice(0, -1) : ahead) {
      queue = queue.then(async (going) => {
        if (!going) return false;
        const next = await app.line(line);
        if (!next) lines.close();
        return next;
      });
    }
    let ended = false;
    const prompt = (): void => {
      if (!ended && io.output.isTTY === true) lines.prompt();
    };
    lines.on("line", (line) => {
      queue = queue.then(async (going) => {
        if (!going) return false;
        const next = await app.line(line);
        if (!next) lines.close();
        else prompt();
        return next;
      });
    });
    lines.on("SIGINT", () => {
      if (app.busy) void app.interrupt();
      else lines.close();
    });
    const finish = (): void => {
      ended = true;
      void queue
        .then(() => app.close())
        .then(() => resolve(0))
        .catch(reject);
    };
    lines.on("close", finish);
    if (endedEarly) finish();
    else prompt();
  });
}
