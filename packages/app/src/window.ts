import { type ChildProcess, execFile } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type FileKind, SHELL_CONTRACT_VERSION, type Shell, type ShellPage, type ShellWindow } from "./shell.js";

/**
 * THE app's window on a person's own system (D-1002, D-1015): a driver of the shell's contract whose window is a small
 * program of its own (`packages/app/shell`). The two pass lines of JSON over the program's standard input and output, so
 * there is no port and no file between them, and the window is gone when either of them is.
 */
export type WindowOptions = {
  /** The window's program, by its whole path. */
  readonly program: string;
  /** The folder where the system's web view may keep what it needs while it runs, one for each window. Nothing of a page is kept there. */
  readonly data: string;
  readonly title: string;
  readonly size: { readonly width: number; readonly height: number };
  /** The smallest it can be made. */
  readonly least: { readonly width: number; readonly height: number };
  /** Where the window stood when it was last closed (null: nowhere yet), and what keeps where it stands as it closes. */
  readonly stood?: { readonly last: WindowStood | null; readonly keep: (stood: WindowStood) => void };
  /** The menu on top of the screen, where a system has one (a Mac). */
  readonly menu?: readonly WindowMenu[];
  /** Hears what the program says went wrong. */
  readonly trouble?: (text: string) => void;
};

/** Where a window stands on the screen, and how large it is when it does not fill it. */
export type WindowStood = { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly maximized: boolean };
/** One menu: each line's words, the system's own name for what it does, and its key; null is a line between two. */
export type WindowMenu = { readonly title: string; readonly items: readonly ({ readonly title: string; readonly does: string; readonly key: string } | null)[] };

/** JUNO's window is open already: another program holds it, so this one opened none. */
export class OpenElsewhere extends Error {
  override readonly name = "OpenElsewhere";
}

/** What the window says, a line each. */
type Said =
  | { readonly opened: Record<string, never> }
  | { readonly elsewhere: Record<string, never> }
  | { readonly stood: WindowStood }
  | { readonly file: { readonly id: number; readonly over: boolean; readonly address: string } }
  | { readonly heard: { readonly over: boolean; readonly text: string } }
  | { readonly link_opened: { readonly id: number; readonly why: string | null } }
  | { readonly picked: { readonly id: number; readonly path: string | null } }
  | { readonly over_opened: Record<string, never> }
  | { readonly over_closed: { readonly why: string | null } };

/** The window over the first, from the asking to its end. */
type Over = { readonly page: ShellPage; readonly opened: () => void; readonly ended: (why: string) => void };

export class WindowShell implements Shell {
  readonly version = SHELL_CONTRACT_VERSION;
  readonly name = "JUNO's window";
  readonly #options: WindowOptions;
  #program: ChildProcess | null = null;
  #over: Over | null = null;
  #asked = 0;
  /** What waits for an answer of the window: each is settled by it, or by the window's end. */
  readonly #waiting = new Map<number, { readonly done: (answer: string | null) => void; readonly gone: () => void }>();

  constructor(options: WindowOptions) {
    this.#options = options;
  }

  open({ start, file, heard }: Parameters<Shell["open"]>[0]): Promise<ShellWindow> {
    if (this.#program !== null) return Promise.reject(new Error("the window is open already"));
    const { program, data, title, size, least, stood, menu, trouble } = this.#options;
    return new Promise((resolve, reject) => {
      let why = "";
      let ended: () => void = () => undefined;
      const closed = new Promise<void>((settle) => (ended = settle));
      const window = execFile(program, ["--page"], { shell: false, encoding: "utf8", maxBuffer: Number.POSITIVE_INFINITY }, (error) => {
        this.#program = null;
        for (const { gone } of this.#waiting.values()) gone();
        this.#waiting.clear();
        this.#over?.ended("the window was closed");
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
            const { id, over, address } = said.file;
            const given = over ? (this.#over?.page.file(address) ?? null) : file(address);
            const body = given?.body ?? null;
            // A line carries text alone, so bytes go written in base64.
            this.#tell({ file: { id, ...(typeof body === "string" || body === null ? { body } : { bytes: Buffer.from(body).toString("base64") }), headers: given?.headers ?? null } });
          } else if ("heard" in said) {
            if (said.heard.over) this.#over?.page.heard(said.heard.text);
            else heard(said.heard.text);
          } else if ("over_opened" in said) this.#over?.opened();
          else if ("over_closed" in said) this.#over?.ended(said.over_closed.why ?? "it was closed");
          else if ("stood" in said) stood?.keep(said.stood);
          else if ("elsewhere" in said) reject(new OpenElsewhere("JUNO is open already"));
          else if ("picked" in said) this.#settle(said.picked.id, said.picked.path);
          else if ("link_opened" in said) this.#settle(said.link_opened.id, said.link_opened.why);
          else
            resolve({
              send: (text) => this.#tell({ send: { over: false, text } }),
              closed,
              close: () => {
                this.#tell({ close: {} });
                return closed;
              },
            });
        });
      this.#tell({ open: { start, title, width: size.width, height: size.height, data: join(data, "app"), least: [least.width, least.height], stood: stood?.last ?? null, alone: join(data, "open"), menu: menu ?? [] } });
    });
  }

  over({ title, size, ...page }: Parameters<Shell["over"]>[0]): Promise<ShellWindow> {
    if (this.#program === null) return Promise.reject(new Error("the window is not open"));
    if (this.#over !== null) return Promise.reject(new Error("another window is open over it already"));
    return new Promise((resolve, reject) => {
      let settle: () => void = () => undefined;
      const closed = new Promise<void>((ended) => (settle = ended));
      this.#over = {
        page,
        opened: () =>
          resolve({
            send: (text) => this.#tell({ send: { over: true, text } }),
            closed,
            close: () => {
              this.#tell({ close_over: {} });
              return closed;
            },
          }),
        ended: (why) => {
          this.#over = null;
          settle();
          // Once it was open this changes nothing any more.
          reject(new Error(`the window did not open: ${why}`));
        },
      };
      this.#tell({ over: { start: page.start, title, width: size.width, height: size.height, data: join(this.#options.data, "over") } });
    });
  }

  /** Brings the window to the front of his screen, as when he opens JUNO again. */
  front(): void {
    this.#tell({ front: {} });
  }

  async openLink(address: string): Promise<void> {
    const why = await this.#ask((id) => ({ open_link: { id, address } }));
    if (why !== null) throw new Error(why);
  }

  pickFolder(): Promise<string | null> {
    return this.#ask((id) => ({ pick_folder: { id } }));
  }

  pickFile({ name, endings }: FileKind): Promise<string | null> {
    return this.#ask((id) => ({ pick_file: { id, kind: name, endings } }));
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
