import { type Interface, createInterface } from "node:readline";
import { Writable } from "node:stream";

/**
 * The operator's lines (Phase 1 Increment 1.5; the director's ruling of 2026-12-22, D-592, D-595): one reader for the
 * whole life of the app, whatever is on the screen (the project list, a project, the keys), giving one line at a time,
 * in order. A secret line is never echoed, never kept in the reader's history, and nothing pasted after it in the same
 * go is read as another line.
 */
export type TerminalOutput = NodeJS.WritableStream & { readonly isTTY?: boolean; readonly columns?: number };

export class Lines {
  readonly #lines: Interface;
  readonly #terminal: boolean;
  readonly #prompt: string;
  #muted = false;
  /** Lines arriving now are thrown away: the rest of a paste after a secret line. */
  #dropping = false;
  #ended = false;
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
    this.#lines = createInterface({ input, output: shown, terminal: this.#terminal });
    this.#lines.setPrompt(prompt);
    // A secret line never stays in the reader's history, where the arrow keys would show it.
    this.#lines.on("history", (history: string[]) => {
      if (this.#muted) history.shift();
    });
    this.#lines.on("line", (line) => {
      if (this.#dropping) return;
      if (this.#muted) this.#dropping = true;
      if (this.#taker === null) this.#waiting.push(line);
      else this.#give(line);
    });
    this.#lines.on("SIGINT", () => {
      if (!this.onInterrupt()) this.close();
    });
    this.#lines.on("close", () => {
      this.#ended = true;
      this.#give(null);
    });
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
      this.#lines.prompt();
    }
    return new Promise((resolve) => {
      this.#taker = resolve;
    });
  }

  /** A line that is not shown as it is typed or pasted. On a terminal, lines typed before the question are not it. */
  async secret(): Promise<string | null> {
    if (!this.#terminal) return this.next();
    this.forget();
    this.#muted = true;
    try {
      const line = await this.next("");
      // What was pasted together with it is still arriving in this turn of the event loop; it is dropped, not read.
      await new Promise((resolve) => setImmediate(resolve));
      return line;
    } finally {
      this.#muted = false;
      this.#dropping = false;
    }
  }

  /** On a terminal, drops what was typed while nothing was asked. */
  forget(): void {
    if (this.#terminal) this.#waiting.length = 0;
  }

  close(): void {
    this.#lines.close();
  }
}
