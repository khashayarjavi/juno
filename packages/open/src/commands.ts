import { randomBytes } from "node:crypto";
import type { Duplex, Readable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { type AgentLauncher, type AgentProcess, Door } from "../../engine/src/index.js";
import { type EngineBox, type EngineBoxes, judgedCommand } from "../../mediated/src/index.js";
import { platform } from "../../platform/src/index.js";
import { type Clock, machineClock, unlessAborted } from "./clock.js";
import { CallFailed } from "./files.js";
import { ofCall } from "./words.js";

/**
 * The commands of one session (Phase 3A Increment 3A.9): the only thing of engine `open` that runs in a box. Each starts
 * in a box made for it, with the project as it is then and the session's own home, no internet, no key and nothing of
 * JUNO's; it is over when its result is told, or it is one the session was told runs on.
 */
export type Ran = { readonly code: number | null; readonly output: string; readonly timedOut: boolean };
type Running = { readonly process: AgentProcess; readonly said: Said; readonly over: Promise<number | null>; ended: boolean; code: number | null };

/** What a command printed, its middle left out where it is more than a model is told. */
class Said {
  #first = "";
  #last = "";
  #all = 0;
  #told = 0;
  readonly #most: number;
  /** Told once something new has come. */
  heard: () => void = () => undefined;

  constructor(most: number) {
    this.#most = Math.max(2, most);
  }

  get unheard(): boolean {
    return this.#all > this.#told;
  }

  add(words: string): void {
    if (words !== "") this.heard();
    this.#all += words.length;
    const half = Math.floor(this.#most / 2);
    const room = half - this.#first.length;
    this.#first += words.slice(0, room);
    this.#last = `${this.#last}${words.slice(Math.max(0, room))}`.slice(-half);
  }

  whole(): string {
    const left = this.#all - this.#first.length - this.#last.length;
    return left > 0 ? `${this.#first}\n${ofCall("cut_output", { chars: left })}\n${this.#last}` : this.#first + this.#last;
  }

  /** What came since it was last told; what was cut out meanwhile is said. */
  fresh(): string {
    const [from, to] = [this.#told, this.#all];
    this.#told = to;
    if (from < this.#first.length) return from === 0 ? this.whole() : `${this.#first.slice(from)}${this.#all - this.#first.length > this.#last.length ? `\n${ofCall("cut_output", { chars: this.#all - this.#first.length - this.#last.length })}\n` : ""}${this.#last}`;
    const missed = to - from - this.#last.length;
    return missed > 0 ? `${ofCall("cut_output", { chars: missed })}\n${this.#last}` : to === from ? "" : this.#last.slice(from - to);
  }
}

/** What each command is told beside its words: no colours, no program that waits for a key. */
const PLAIN = Object.freeze({ NO_COLOR: "1", PAGER: "cat", GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", npm_config_update_notifier: "false" });

/** The box's one way out, which opens only what the kernel let the command reach: a program that asks for more is told so at once. */
const WAY_OUT = Object.freeze({ HTTPS_PROXY: "JUNO_ADDRESS", HTTP_PROXY: "JUNO_ADDRESS", NO_PROXY: "127.0.0.1,localhost,::1" });

export class Commands {
  readonly #launcher: AgentLauncher;
  readonly #boxes: EngineBoxes | undefined;
  readonly #cwd: string;
  readonly #clock: Clock;
  readonly #running = new Map<string, Running>();
  /** The first box's folder is every box's home. */
  #home: EngineBox | null = null;
  #gone: Promise<unknown> = Promise.resolve();
  #closed = false;

  constructor(options: { readonly launcher: AgentLauncher; readonly boxes?: EngineBoxes; readonly cwd: string; readonly clock?: Clock }) {
    this.#launcher = options.launcher;
    this.#boxes = options.boxes;
    this.#cwd = options.cwd;
    this.#clock = options.clock ?? machineClock;
  }

  /** The box as the project is now: what is refused in it is refused to JUNO's own file tools too. */
  async box(): Promise<EngineBox | null> {
    if (this.#boxes === undefined) return null;
    const made = await this.#boxes(this.#cwd, this.#home?.home);
    this.#home ??= made;
    return made;
  }

  async #start(command: string, chars: number, reaches: readonly string[]): Promise<Running> {
    const words = judgedCommand(command);
    if (words === null) throw new CallFailed(ofCall("failed", { why: "JUNO could not read the command back as it was judged" }));
    const box = await this.box();
    if (this.#closed) throw new CallFailed(ofCall("stopped"));
    if (this.#launcher.boxed && box === null) throw new CallFailed(ofCall("failed", { why: "there is no sandbox to run it in" }));
    const { through } = this.#launcher;
    // What starts another program reads a word with `=` as a variable of its own.
    if (through !== undefined && words.program.includes("=")) throw new CallFailed(ofCall("failed", { why: "the program's path holds an equals sign" }));
    const start = through === undefined ? { program: words.program, args: words.argv } : { program: through, args: [words.program, ...words.argv] };
    // The hosts the kernel let this one command reach (D-769), and nothing else.
    const door = new Door({ hosts: reaches });
    const process = this.#launcher.launch({ ...start, cwd: this.#cwd, env: { ...PLAIN, ...(box === null ? {} : WAY_OUT) }, home: "private", ...(box === null ? {} : { confines: box.confines({ read: [], keep: [], address: (): Duplex => door.open() }) }) });
    const said = new Said(chars);
    const hear = (from: Readable): Promise<void> => {
      const letters = new TextDecoder();
      from.on("data", (piece: Buffer) => said.add(stripVTControlCharacters(letters.decode(piece, { stream: true }))));
      return new Promise((resolve) => from.once("close", resolve).once("end", resolve));
    };
    const heard = Promise.all([process.stdout, ...(process.stderr === undefined ? [] : [process.stderr])].map(hear));
    // Nobody types into it.
    process.stdin.on("error", () => undefined);
    process.stdin.end();
    let running: Running | null = null;
    const over = new Promise<number | null>((resolve, reject) => {
      process.once("exit", (code) => resolve(code));
      process.started.catch(reject);
    }).then(async (code) => {
      // What it left running is over too, before its result is told.
      await process.gone;
      await heard;
      return code;
    }).finally(() => door.close());
    over.then((code) => (running === null ? undefined : Object.assign(running, { ended: true, code })), () => (running === null ? undefined : Object.assign(running, { ended: true })));
    this.#gone = Promise.all([this.#gone, process.gone]);
    running = { process, said, over, ended: false, code: null };
    return running;
  }

  async run(command: string, limits: { readonly reaches: readonly string[]; readonly ms: number; readonly chars: number; readonly signal: AbortSignal }): Promise<Ran> {
    const running = await this.#start(command, limits.chars, limits.reaches);
    let timedOut = false;
    const end = (): void => void running.process.kill("SIGKILL");
    const off = this.#clock.after(limits.ms, () => {
      timedOut = true;
      end();
    });
    const { signal } = limits;
    signal.addEventListener("abort", end, { once: true });
    if (signal.aborted) end();
    try {
      // Stopped: the turn ends at once, and what the command may have left alive is waited for in `close`, not here (D-669).
      const code = await unlessAborted(signal, running.over);
      return { code, output: running.said.whole(), timedOut };
    } finally {
      off();
      signal.removeEventListener("abort", end);
    }
  }

  /** Starts a command that runs on, under an id; `over` is called once nothing of it is alive. */
  async begin(command: string, chars: number, reaches: readonly string[], over: () => void): Promise<string> {
    const running = await this.#start(command, chars, reaches);
    await running.process.started;
    const id = `bash_${randomBytes(3).toString("hex")}`;
    this.#running.set(id, running);
    running.over.then(over, over);
    return id;
  }

  /** What command `id` said since it was last asked, or null when there is none. */
  look(id: string): { readonly said: string; readonly ended: boolean; readonly code: number | null } | null {
    const running = this.#running.get(id);
    return running === undefined ? null : { said: running.said.fresh(), ended: running.ended, code: running.code };
  }

  /** Waits until command `id` said something new or ended, `ms` at most. */
  async news(id: string, ms: number, signal: AbortSignal): Promise<void> {
    const running = this.#running.get(id);
    if (running === undefined || running.ended || running.said.unheard || signal.aborted) return;
    await new Promise<void>((resolve) => {
      const off = this.#clock.after(ms, resolve);
      const over = (): void => {
        off();
        resolve();
      };
      running.said.heard = over;
      signal.addEventListener("abort", over, { once: true });
      running.over.then(over, over);
    });
  }

  /** The commands that still run on. */
  get alive(): readonly string[] {
    return [...this.#running].flatMap(([id, { ended }]) => (ended ? [] : [id]));
  }

  async end(id: string): Promise<boolean> {
    const running = this.#running.get(id);
    if (running === undefined) return false;
    if (!running.ended) running.process.kill("SIGKILL");
    await running.over.catch(() => undefined);
    return true;
  }

  /** Ends every command; it resolves once nothing any of them started is alive (D-669). */
  async close(): Promise<void> {
    this.#closed = true;
    for (const { process, ended } of this.#running.values()) if (!ended) process.kill("SIGKILL");
    await this.#gone;
    this.#home?.remove();
    this.#home = null;
  }
}

/** Where commands are read by another shell than the one the kernel's words are named after, the model is told so. */
export const ownShell = (): boolean => platform().programs.commandShell !== null;
