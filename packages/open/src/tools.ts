import { isAbsolute, join, resolve } from "node:path";
import type { EffectiveParameters } from "../../config/src/index.js";
import { ContentScanner, isSecretFile, loadSecretPatterns, nameRules, nameVerdict, readFixedCommand } from "../../enforcement/src/index.js";
import { readPatch } from "../../mediated/src/index.js";
import { platform, realPlace } from "../../platform/src/index.js";
import type { Clock } from "./clock.js";
import type { Commands } from "./commands.js";
import { CallFailed, type FileEdit, ProjectFiles, editsOf, patchOf, replaced, textOf } from "./files.js";
import { OPEN_COMMAND_LOOK_SECONDS, OPEN_COMMAND_MOST_SECONDS, OPEN_COMMAND_SECONDS, OPEN_FILE_BYTES, OPEN_FOUND, OPEN_LINE_CHARS, OPEN_PAGE_BYTES, OPEN_PAGE_SECONDS, OPEN_READ_LINES, OPEN_RESULT_CHARS, OPEN_SEARCH_SECONDS, OPEN_SEARCH_SKIPS } from "./parameters.js";
import { type SearchLimits, findFiles, globbed, searchFiles } from "./search.js";
import type { ToolServer } from "./tool-server.js";
import { type FetchPage, pageText } from "./web.js";
import { ofCall } from "./words.js";

/**
 * The tools of engine `open` (spec/architecture.md §4.2; Phase 3A Increment 3A.9). A call goes through here twice: first
 * it is written in the terms of the kernel's tool table, which decides nothing; then, once the kernel has allowed it, what
 * the kernel judged is done, by JUNO's own hands or, for a command alone, in a box.
 */
export type Input = Readonly<Record<string, unknown>>;
/** One call in the kernel's terms. */
export type Asking = { readonly tool: string; readonly input: Input };
export type Done = { readonly text: string; readonly failed: boolean; /** The command that runs on, under this id. */ readonly runs?: string };

export type ToolsOptions = {
  readonly cwd: string;
  readonly parameters: EffectiveParameters;
  /** The service's own, by which it is judged what holds a secret. */
  readonly service: EffectiveParameters;
  readonly commands: Commands;
  readonly clock: Clock;
  readonly fetchPage: FetchPage;
  /** Asks one of `allowed` for a web search (D-771). */
  readonly searchWeb: (query: string, allowed: readonly string[], signal: AbortSignal) => Promise<string>;
  readonly server: () => Promise<ToolServer | null>;
  /** Nothing of a command that ran on is alive any more. */
  readonly commandOver: (id: string) => void;
  /** How many letters of one result the model has room for. */
  readonly room?: () => number;
};

const word = (input: Input, field: string): string | null => (typeof input[field] === "string" ? input[field] : null);
const number = (input: Input, field: string): number | null => (typeof input[field] === "number" ? input[field] : null);
const plural = (count: number, one: string): string => `${String(count)} ${one}${count === 1 ? "" : "s"}`;
const linesOf = (content: string): number => (content === "" ? 0 : content.split("\n").length - (content.endsWith("\n") ? 1 : 0));

export class Tools {
  readonly #options: ToolsOptions;
  readonly #cwd: string;
  readonly #files: ProjectFiles;
  readonly #scanner: ContentScanner;
  /** The files of the project its box refuses, as last looked through; null: there is no box, and each name is judged anew. */
  #refused: ReadonlySet<string> | null = null;

  constructor(options: ToolsOptions) {
    this.#options = options;
    this.#cwd = realPlace(options.cwd);
    this.#files = new ProjectFiles([this.#cwd]);
    this.#scanner = new ContentScanner(loadSecretPatterns(), { parameters: options.service });
  }

  /** How much of a result a model is told: what he set, and never more than the model has room for. */
  get #output(): number {
    return Math.min(this.#options.parameters.read(OPEN_RESULT_CHARS), this.#options.room?.() ?? Number.POSITIVE_INFINITY);
  }

  /** Looks through the project for what no AI may have, as it is now. */
  async look(): Promise<void> {
    const box = await this.#options.commands.box();
    if (box !== null) this.#refused = new Set(box.confines({ read: [], keep: [], address: () => { throw new Error("no program is started here"); } }).refuse.map(realPlace));
  }

  /**
   * A path the model named, as the kernel is asked for it: where it really lies, for a program at work in the project may
   * have put a link there. A link that leads out of the project is thus judged by where it leads.
   */
  #asked(given: string): string {
    const path = isAbsolute(given) ? resolve(given) : resolve(this.#options.cwd, given);
    const { within } = platform().files;
    const inside = within(path, this.#options.cwd) ?? within(path, this.#cwd);
    // Outside the project no AI's program makes a link: the kernel follows the operator's own.
    if (inside === null) return path;
    const real = realPlace(join(this.#cwd, inside));
    const still = within(real, this.#cwd);
    return still === null ? real : join(this.#options.cwd, still);
  }

  /** A path the model named for the page reader, as the kernel is asked for it. */
  asked(given: string): string {
    return this.#asked(given);
  }

  /** Puts the page reader's file where the kernel allowed it. */
  put(path: string, content: Uint8Array): void {
    this.#files.write(this.#real(path), content);
  }

  /** Where a path the kernel judged lies. */
  #real(asked: string): string {
    const inside = platform().files.within(asked, this.#options.cwd);
    return inside === null ? realPlace(asked) : join(this.#cwd, inside);
  }

  /** Refuses a file that holds secrets, whatever its name: the kernel judged the name alone. */
  async #open(asked: string): Promise<string> {
    const real = this.#real(asked);
    const inside = platform().files.within(real, this.#cwd);
    if (inside === null) return real;
    const secret = this.#refused === null ? await isSecretFile(this.#cwd, inside, this.#options.service, this.#scanner) : [...this.#refused].some((path) => platform().files.within(real, path) !== null);
    if (secret) throw new CallFailed(ofCall("secret", { path: asked }));
    return real;
  }

  /** A call in the kernel's terms. What the kernel's table does not know goes to it as it is, and is refused there. */
  asking(name: string, input: Input, server: ToolServer | null): Asking {
    const { parameters } = this.#options;
    const at = (field: string, fallback?: string): Input => {
      const given = word(input, field) ?? fallback;
      return given === undefined ? {} : { [field]: this.#asked(given) };
    };
    switch (name) {
      case "Read":
      case "Write":
      case "Edit":
        return { tool: name, input: { ...input, ...at("file_path") } };
      case "Glob":
      case "Grep":
        return { tool: name, input: { ...input, ...at("path", this.#options.cwd) } };
      case "MultiEdit": {
        const edits = (Array.isArray(input["edits"]) ? (input["edits"] as Input[]) : []).map((edit): FileEdit => ({ path: this.#asked(word(edit, "file_path") ?? ""), old: word(edit, "old_string") ?? "", new: word(edit, "new_string") ?? "", all: edit["replace_all"] === true }));
        const patch = patchOf(edits);
        if (patch === null) throw new CallFailed(ofCall("failed", { why: "a text of these edits holds a sign JUNO cannot write in a patch (a carriage return or a zero byte); use Edit" }));
        return { tool: "Patch", input: { patch_text: patch } };
      }
      case "Bash": {
        // JUNO's own process starts no shell, so a text that needs one can never run here: said at once, never held for him (D-764).
        const reading = platform().programs.commandShell === null ? readFixedCommand(word(input, "command") ?? "", "/") : null;
        if (reading?.ok === false) throw new CallFailed(ofCall("one_program", { why: reading.reason }));
        const most = parameters.read(OPEN_COMMAND_MOST_SECONDS) * 1000;
        return { tool: name, input: { ...input, timeout: Math.min(number(input, "timeout") ?? parameters.read(OPEN_COMMAND_SECONDS) * 1000, most) } };
      }
      default:
        return { tool: server?.named(name) ?? name, input };
    }
  }

  /** Does what the kernel judged; `reaches`: the hosts it says a command, or a web search, may reach. Throws `CallFailed`, in words for the model, when it comes to nothing. */
  async run(tool: string, input: Input, signal: AbortSignal, reaches: readonly string[] = []): Promise<Done> {
    const done = (text: string): Done => ({ text: this.#cut(text), failed: false });
    switch (tool) {
      case "Read":
        return done(await this.#read(input));
      case "Write": {
        const [path, content] = [word(input, "file_path") ?? "", word(input, "content") ?? ""];
        const made = this.#files.write(await this.#open(path), Buffer.from(content, "utf8"));
        return done(ofCall(made ? "written_new" : "written", { path, lines: linesOf(content) }));
      }
      case "Edit":
        return done(await this.#edit([{ path: word(input, "file_path") ?? "", old: word(input, "old_string") ?? "", new: word(input, "new_string") ?? "", all: input["replace_all"] === true }]));
      case "Patch": {
        const read = readPatch(word(input, "patch_text") ?? "");
        if (!read.ok) throw new CallFailed(ofCall("failed", { why: read.reason }));
        return done(await this.#edit(editsOf(read.operations)));
      }
      case "Glob": {
        const path = this.#real(word(input, "path") ?? this.#options.cwd);
        const limit = number(input, "limit") ?? this.#options.parameters.read(OPEN_FOUND);
        const { paths, more } = await findFiles(this.#files, path, { pattern: word(input, "pattern") ?? "", hidden: input["hidden"] === true, limit }, this.#searching(signal));
        return done(this.#found(paths, more));
      }
      case "Grep":
        return done(await this.#grep(input, signal));
      case "Bash":
        return this.#bash(input, signal, reaches);
      case "BashOutput":
      case "KillBash": {
        const id = word(input, "bash_id") ?? "";
        const { commands, parameters } = this.#options;
        if (tool === "KillBash") await commands.end(id);
        else await commands.news(id, parameters.read(OPEN_COMMAND_LOOK_SECONDS) * 1000, signal);
        const seen = commands.look(id);
        if (seen === null) throw new CallFailed(ofCall("no_such_command", { id }));
        const how = !seen.ended ? ofCall("still_running") : seen.code === null ? ofCall("ended") : ofCall("exit", { code: seen.code });
        return done(`${seen.said === "" ? ofCall("nothing_new") : seen.said}\n${how}`);
      }
      case "WebFetch":
        return done(await this.#page(input, signal));
      case "WebSearch": {
        const found = await this.#options.searchWeb(word(input, "query") ?? "", reaches, signal);
        return done(found === "" ? ofCall("none_found") : found);
      }
      case "TodoWrite":
        return done(ofCall("todos"));
      default: {
        const server = await this.#options.server();
        if (server === null || !tool.startsWith("mcp__")) throw new CallFailed(ofCall("failed", { why: `JUNO has no hand for ${tool}` }));
        const answer = await server.call(tool, input, signal);
        return { text: this.#cut(answer.text === "" ? ofCall("nothing_said") : answer.text), failed: answer.failed };
      }
    }
  }

  /** What a model is told at most: the beginning and the end. */
  #cut(text: string): string {
    if (text.length <= this.#output) return text;
    const half = Math.floor(this.#output / 2);
    return `${text.slice(0, half)}\n${ofCall("cut_output", { chars: text.length - 2 * half })}\n${text.slice(-half)}`;
  }

  async #read(input: Input): Promise<string> {
    const { parameters } = this.#options;
    const path = word(input, "file_path") ?? "";
    const most = parameters.read(OPEN_FILE_BYTES);
    const real = await this.#open(path);
    const found = this.#files.read(real, most);
    if (found.kind === "large") throw new CallFailed(ofCall("too_large", { path, bytes: found.bytes, most }));
    if (found.kind === "folder") {
      const shown = parameters.read(OPEN_FOUND);
      return [ofCall("folder", { path }), this.#found(found.names.slice(0, shown), found.names.length > shown)].join("\n");
    }
    const text = textOf(found.bytes);
    if (text === null) throw new CallFailed(ofCall("binary", { path, bytes: found.bytes.length }));
    if (text === "") return ofCall("empty_file");
    const lines = text.replaceAll("\r\n", "\n").split("\n");
    if (lines.at(-1) === "") lines.pop();
    const from = Math.max(1, number(input, "offset") ?? 1);
    const chars = parameters.read(OPEN_LINE_CHARS);
    const shown: string[] = [];
    let size = 0;
    for (const line of lines.slice(from - 1, from - 1 + (number(input, "limit") ?? parameters.read(OPEN_READ_LINES)))) {
      const told = `${String(from + shown.length)}\t${line.length > chars ? `${line.slice(0, chars)}${ofCall("long_line", { chars: line.length })}` : line}`;
      size += told.length + 1;
      // A file is shown up to whole lines, with where to go on, never with its middle left out.
      if (shown.length > 0 && size > this.#output * 0.9) break;
      shown.push(told);
    }
    const to = from + shown.length - 1;
    if (shown.length === 0) throw new CallFailed(ofCall("failed", { why: `${path} has ${plural(lines.length, "line")}` }));
    return to < lines.length || from > 1 ? `${shown.join("\n")}\n${ofCall(to < lines.length ? "more_lines" : "last_lines", { from, to, all: lines.length, next: to + 1 })}` : shown.join("\n");
  }

  /** Several edits at once: each is made in memory first, so all of them reach the disk, or none when one does not fit. */
  async #edit(edits: readonly FileEdit[]): Promise<string> {
    const most = this.#options.parameters.read(OPEN_FILE_BYTES);
    const files = new Map<string, { readonly real: string; readonly was: Buffer; now: string; places: number }>();
    for (const edit of edits) {
      let file = files.get(edit.path);
      if (file === undefined) {
        const real = await this.#open(edit.path);
        const was = this.#files.content(real, most);
        if (was === null) throw new CallFailed(ofCall("failed", { why: `there is no file ${edit.path}; use Write to make it` }));
        const now = textOf(was);
        if (now === null) throw new CallFailed(ofCall("binary", { path: edit.path, bytes: was.length }));
        file = { real, was, now, places: 0 };
        files.set(edit.path, file);
      }
      const { content, places } = replaced(edit.path, file.now, edit);
      file.now = content;
      file.places += places;
    }
    const written: { readonly real: string; readonly was: Buffer }[] = [];
    try {
      for (const { real, was, now } of files.values()) {
        written.push({ real, was });
        this.#files.write(real, Buffer.from(now, "utf8"));
      }
    } catch (error: unknown) {
      for (const { real, was } of written) this.#files.write(real, was);
      throw error;
    }
    return [...files].map(([path, { places }]) => ofCall("edited", { path, places: plural(places, "place") })).join("\n");
  }

  #found(lines: readonly string[], more: boolean): string {
    if (lines.length === 0) return ofCall("none_found");
    return more ? `${lines.join("\n")}\n${ofCall("more_found", { shown: lines.length })}` : lines.join("\n");
  }

  #searching(signal: AbortSignal): SearchLimits {
    const { parameters } = this.#options;
    const skips = parameters.read(OPEN_SEARCH_SKIPS).split(" ").map((pattern) => globbed(pattern));
    const rules = nameRules(this.#options.service);
    const refused = this.#refused;
    return {
      skipped: (name) => skips.some((fits) => fits(name)),
      refused: (path) => {
        const verdict = nameVerdict(platform().files.within(path, this.#cwd) ?? path, rules);
        return verdict === "secret" || (refused === null ? verdict !== "clear" : refused.has(path));
      },
      bytes: parameters.read(OPEN_FILE_BYTES),
      seconds: parameters.read(OPEN_SEARCH_SECONDS),
      signal,
      now: this.#options.clock.now,
    };
  }

  async #grep(input: Input, signal: AbortSignal): Promise<string> {
    const { parameters } = this.#options;
    const unheld = ["type", "-o", "multiline"].find((field) => input[field] !== undefined && input[field] !== false);
    if (unheld !== undefined) throw new CallFailed(ofCall("failed", { why: `Grep here has no ${unheld}` }));
    const context = number(input, "context") ?? number(input, "-C") ?? 0;
    const mode = word(input, "output_mode");
    const { lines, more } = await searchFiles(this.#files, this.#real(word(input, "path") ?? this.#options.cwd), {
      pattern: word(input, "pattern") ?? "",
      literal: input["literal"] === true,
      ignoreCase: input["-i"] === true || input["case_sensitive"] === false,
      glob: word(input, "glob"),
      before: number(input, "-B") ?? context,
      after: number(input, "-A") ?? context,
      mode: mode === "files_with_matches" || mode === "count" ? mode : "content",
      limit: number(input, "head_limit") || parameters.read(OPEN_FOUND),
      offset: number(input, "offset") ?? 0,
      lineChars: parameters.read(OPEN_LINE_CHARS),
    }, this.#searching(signal));
    return this.#found(lines, more);
  }

  async #bash(input: Input, signal: AbortSignal, reaches: readonly string[]): Promise<Done> {
    const { commands } = this.#options;
    const command = word(input, "command") ?? "";
    if (input["run_in_background"] === true) {
      const id: string = await commands.begin(command, this.#output, reaches, () => this.#options.commandOver(id));
      return { text: ofCall("started", { id }), failed: false, runs: id };
    }
    const ms = number(input, "timeout") ?? 0;
    const { code, output, timedOut } = await commands.run(command, { reaches, ms, chars: this.#output, signal });
    if (signal.aborted) throw new CallFailed(ofCall("stopped"));
    const said = output.trimEnd() === "" ? ofCall("nothing_said") : output.trimEnd();
    if (timedOut) return { text: `${said}\n${ofCall("timed_out", { seconds: Math.round(ms / 1000) })}`, failed: true };
    return code === 0 ? { text: said, failed: false } : { text: `${said}\n${code === null ? ofCall("ended") : ofCall("exit", { code })}`, failed: true };
  }

  async #page(input: Input, signal: AbortSignal): Promise<string> {
    const { parameters, fetchPage } = this.#options;
    const page = await fetchPage(word(input, "url") ?? "", { bytes: parameters.read(OPEN_PAGE_BYTES), seconds: Math.min(parameters.read(OPEN_PAGE_SECONDS), (number(input, "timeout") ?? Number.POSITIVE_INFINITY)), signal });
    if (page.moved !== null) return ofCall("page_moved", { url: page.moved });
    const type = page.type.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!/^(?:text\/|application\/(?:[a-z0-9.+-]*(?:json|xml|javascript|yaml)))|^$/.test(type)) throw new CallFailed(ofCall("page_not_text", { type }));
    const charset = /charset="?([A-Za-z0-9_-]+)/i.exec(page.type)?.[1] ?? "utf-8";
    let text: string;
    try {
      text = new TextDecoder(charset).decode(page.bytes);
    } catch {
      text = page.bytes.toString("utf8");
    }
    if (/html/.test(type) && word(input, "format") !== "html") text = pageText(text);
    const from = number(input, "offset") ?? 0;
    const to = Math.min(text.length, from + Math.floor(this.#output * 0.9));
    const shown = `${text.slice(from, to)}${to < text.length ? `\n${ofCall("page_more", { from, to, all: text.length })}` : ""}`;
    if (page.status >= 400) throw new CallFailed(`${ofCall("page_status", { status: page.status })}\n${shown}`);
    return shown === "" ? ofCall("nothing_said") : shown;
  }
}

