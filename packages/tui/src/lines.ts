import { type Interface, createInterface } from "node:readline";
import { Writable } from "node:stream";

/**
 * The operator's lines (Phase 1 Increment 1.5; the director's ruling of 2026-12-22, D-592, D-595): one reader for the
 * whole life of the app, whatever is on the screen (the project list, a project, the keys), giving one line at a time,
 * in order. A secret line is never echoed, never kept in the reader's history, and nothing pasted after it in the same
 * go is read as another line.
 */
export type TerminalOutput = NodeJS.WritableStream & { readonly isTTY?: boolean; readonly columns?: number };

/** He typed a command where a question waited: the question is left as if he went back, and the command is the next line. */
export class CommandTyped extends Error {
  override readonly name = "CommandTyped";
}

export class Lines {
  #lines: Interface;
  readonly #input: NodeJS.ReadableStream;
  readonly #shown: Writable;
  readonly #terminal: boolean;
  readonly #prompt: string;
  #muted = false;
  /** Lines arriving now are thrown away: the rest of a paste after a secret line. */
  #dropping = false;
  #ended = false;
  /** The reader is being replaced by a new one (`secret`): its closing is not the end of the input. */
  #renewing = false;
  readonly #waiting: string[] = [];
  #taker: ((line: string | null) => void) | null = null;
  /** What Ctrl+C does now; false: nothing was running, so the app is left. */
  onInterrupt: () => boolean = () => false;

  constructor(input: NodeJS.ReadableStream, output: TerminalOutput, prompt: string) {
    this.#terminal = output.isTTY === true;
    this.#prompt = prompt;
    const shown = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        if (!this.#muted) output.write(chunk);
        done();
      },
    });
    Object.defineProperty(shown, "columns", { get: () => output.columns });
    output.on("resize", () => shown.emit("resize"));
    this.#input = input;
    this.#shown = shown;
    this.#lines = this.#open([]);
  }

  #open(kept: string[]): Interface {
    const lines = createInterface({ input: this.#input, output: this.#shown, terminal: this.#terminal, history: kept });
    lines.setPrompt(this.#prompt);
    // A secret line never stays in the reader's history, where the arrow keys would show it.
    lines.on("history", (history: string[]) => {
      if (this.#muted) history.shift();
    });
    lines.on("line", (line) => {
      if (this.#dropping) return;
      if (this.#muted) this.#dropping = true;
      if (this.#taker === null) this.#waiting.push(line);
      else this.#give(line);
    });
    lines.on("SIGINT", () => {
      if (!this.onInterrupt()) this.close();
    });
    lines.on("close", () => {
      if (this.#renewing) return;
      this.#ended = true;
      this.#give(null);
    });
    return lines;
  }

  #give(line: string | null): void {
    const taker = this.#taker;
    this.#taker = null;
    taker?.(line);
  }

  /** The next line, or null when the input has ended. `prompt` is written before it on a terminal. */
  next(prompt = this.#prompt): Promise<string | null> {
    const held = this.#waiting.shift();
    if (held !== undefined) return Promise.resolve(held);
    if (this.#ended) return Promise.resolve(null);
    if (this.#terminal) {
      this.#lines.setPrompt(prompt);
      // What he has typed already stays as it is: the next key goes after it, not before it.
      this.#lines.prompt(true);
    }
    return new Promise((resolve) => {
      this.#taker = resolve;
    });
  }

  /**
   * His answer to a question JUNO asks inside a command (a numbered list, or words for one of its entries). One of
   * `commands` typed there is no answer: it is kept as the next line, and the question is left (D-702).
   */
  async answer(commands: Readonly<Record<string, unknown>>): Promise<string | null> {
    const line = await this.next();
    if (line === null || !Object.hasOwn(commands, line.trim().split(/\s+/)[0] ?? "")) return line;
    this.#waiting.unshift(line);
    throw new CommandTyped();
  }

  /** A line that is not shown as it is typed or pasted. On a terminal, lines typed before the question are not it. */
  async secret(): Promise<string | null> {
    if (!this.#terminal) return this.next();
    this.#forget();
    this.#muted = true;
    try {
      const line = await this.next("");
      // What was pasted together with it is still arriving in this turn of the event loop; it is dropped, not read.
      await new Promise((resolve) => setImmediate(resolve));
      return line;
    } finally {
      // The reader also keeps what was cut or undone while typing (Ctrl+Y would show it): a new one goes on, with the
      // earlier lines only.
      if (!this.#ended) {
        const old = this.#lines as Interface & { readonly history: string[] };
        // Closed first: closing gives the terminal its own line editing back, which the new reader then turns off again.
        this.#renewing = true;
        old.close();
        this.#renewing = false;
        this.#lines = this.#open([...old.history]);
      }
      this.#muted = false;
      this.#dropping = false;
    }
  }

  /** Goes back from the question that waits, as Enter alone does. */
  back(): void {
    this.#give("");
  }

  /** On a terminal, drops what was typed while nothing was asked. */
  #forget(): void {
    if (this.#terminal) this.#waiting.length = 0;
  }

  close(): void {
    this.#lines.close();
  }
}
