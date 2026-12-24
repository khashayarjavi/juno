import { type ChildProcess, execFile } from "node:child_process";
import { createInterface } from "node:readline";
import type { DraftAnswer } from "../../service/src/index.js";
import { SHELL_CONTRACT_VERSION, type Shell, type ShellWindow } from "./shell.js";

/**
 * THE app's window on a person's own system (D-1002, D-1015): a driver of the shell's contract whose window is a small
 * program of its own (`packages/app/shell`). The two pass lines of JSON over the program's standard input and output, so
 * there is no port and no file between them, and the window is gone when either of them is.
 */
export type WindowOptions = {
  /** The window's program, by its whole path. */
  readonly program: string;
  /** Where the system's web view may keep what it needs while it runs. Nothing of the page is kept there. */
  readonly data: string;
  readonly title: string;
  readonly size: { readonly width: number; readonly height: number };
  /** The platform's own approval (R4). It is not the window's: what shows the page never signs. */
  readonly approve: (draft: DraftAnswer) => Promise<string | null>;
  /** Hears what the program says went wrong. */
  readonly trouble?: (text: string) => void;
};

/** What the window says, a line each. */
type Said =
  | { readonly opened: Record<string, never> }
  | { readonly file: { readonly id: number; readonly address: string } }
  | { readonly heard: { readonly text: string } }
  | { readonly link_opened: { readonly id: number; readonly why: string | null } }
  | { readonly folder: { readonly id: number; readonly path: string | null } };

export class WindowShell implements Shell {
  readonly version = SHELL_CONTRACT_VERSION;
  readonly name = "JUNO's window";
  readonly #options: WindowOptions;
  #program: ChildProcess | null = null;
  #asked = 0;
  /** What waits for an answer of the window: each is settled by it, or by the window's end. */
  readonly #waiting = new Map<number, { readonly done: (answer: string | null) => void; readonly gone: () => void }>();

  constructor(options: WindowOptions) {
    this.#options = options;
  }

  open({ start, file, heard }: Parameters<Shell["open"]>[0]): Promise<ShellWindow> {
    if (this.#program !== null) return Promise.reject(new Error("the window is open already"));
    const { program, data, title, size, trouble } = this.#options;
    return new Promise((resolve, reject) => {
      let why = "";
      let ended: () => void = () => undefined;
      const closed = new Promise<void>((settle) => (ended = settle));
      const window = execFile(program, [], { shell: false, encoding: "utf8", maxBuffer: Number.POSITIVE_INFINITY }, (error) => {
        this.#program = null;
        for (const { gone } of this.#waiting.values()) gone();
        this.#waiting.clear();
        ended();
        // Once it was open this changes nothing any more.
        reject(new Error(`the window did not open: ${why === "" ? (error?.message ?? "it ended") : why.trim()}`));
      });
      this.#program = window;
      // A window that is gone is told nothing; its end is said above.
      window.stdin?.on("error", () => undefined);
      window.stderr?.on("data", (text: string) => {
        why = text;
        trouble?.(text);
      });
      if (window.stdout !== null)
        createInterface({ input: window.stdout, crlfDelay: Number.POSITIVE_INFINITY }).on("line", (line) => {
          const said = JSON.parse(line) as Said;
          if ("file" in said) {
            const { id, address } = said.file;
            const given = file(address);
            this.#tell({ file: { id, body: given?.body ?? null, headers: given?.headers ?? null } });
          } else if ("heard" in said) heard(said.heard.text);
          else if ("folder" in said) this.#settle(said.folder.id, said.folder.path);
          else if ("link_opened" in said) this.#settle(said.link_opened.id, said.link_opened.why);
          else
            resolve({
              send: (text) => this.#tell({ send: { text } }),
              closed,
              close: () => {
                this.#tell({ close: {} });
                return closed;
              },
            });
        });
      this.#tell({ open: { start, title, width: size.width, height: size.height, data } });
    });
  }

  async openLink(address: string): Promise<void> {
    const why = await this.#ask((id) => ({ open_link: { id, address } }));
    if (why !== null) throw new Error(why);
  }

  pickFolder(): Promise<string | null> {
    return this.#ask((id) => ({ pick_folder: { id } }));
  }

  approve(draft: DraftAnswer): Promise<string | null> {
    return this.#options.approve(draft);
  }

  #tell(what: Record<string, unknown>): void {
    this.#program?.stdin?.write(`${JSON.stringify(what)}\n`);
  }

  #ask(what: (id: number) => Record<string, unknown>): Promise<string | null> {
    if (this.#program === null) return Promise.reject(new Error("the window is not open"));
    const id = (this.#asked += 1);
    return new Promise((done, reject) => {
      this.#waiting.set(id, { done, gone: () => reject(new Error("the window was closed")) });
      this.#tell(what(id));
    });
  }

  #settle(id: number, answer: string | null): void {
    this.#waiting.get(id)?.done(answer);
    this.#waiting.delete(id);
  }
}
