import { fill, h } from "./dom.js";
import { type Tray, attachButton, takeFiles, trayView } from "./files.js";
import { icon } from "./icons.js";
import type { Link } from "./link.js";
import type { Words } from "./words.js";

/** Where he writes. Enter sends and Shift with Enter starts a line, but not while a word is still being composed. */
export class Composer {
  readonly element: HTMLElement;
  readonly #text: HTMLTextAreaElement;
  readonly #send: HTMLButtonElement;
  readonly #stop: HTMLButtonElement;
  readonly #under = h("div", { class: "under" });
  readonly #tray = h("div", {});
  readonly #warned = h("div", { aria: { live: "polite" } });
  readonly #files: Tray | null;
  #allowed = true;
  #blocked = false;
  #working = false;
  #off: (() => void)[] = [];

  constructor(words: Words, given: { readonly draft: string; readonly placeholder: string; readonly wrote: (text: string) => void; readonly send: (text: string) => void; readonly stop?: () => void; /** Files can be attached here (D-783): where they go, and what to do when they change. */ readonly files?: { readonly link: Link; readonly project: string; readonly tray: Tray; readonly changed: () => void } }) {
    this.#files = given.files?.tray ?? null;
    const send = (): void => {
      if (this.#ready()) given.send(this.#text.value);
    };
    this.#text = h("textarea", {
      rows: 1,
      placeholder: given.placeholder,
      value: given.draft,
      aria: { label: given.placeholder },
      on: {
        input: () => {
          given.wrote(this.#text.value);
          this.#side();
          this.#fit();
        },
        keydown: (event) => {
          if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
          event.preventDefault();
          send();
        },
      },
    });
    this.#send = h("button", { type: "button", class: "send", title: words.text("send"), aria: { label: words.text("send") }, on: { click: send } }, icon("send"));
    this.#stop = h("button", { type: "button", class: "send stop", hidden: true, title: words.text("stop"), aria: { label: words.text("stop") }, on: { click: () => given.stop?.() } }, icon("stop"));
    const { files } = given;
    let attach: HTMLElement | null = null;
    if (files !== undefined) {
      const add = (chosen: Iterable<File>): void => void files.tray.add(files.link, files.project, chosen);
      attach = attachButton(words, add);
      const drawn = (): void => {
        fill(this.#tray, trayView(words, files.link, files.tray));
        this.#fit();
      };
      // The screen hears of each change, and asks for its own first look once it stands.
      this.#off = [takeFiles(add), files.tray.on(() => (drawn(), files.changed()))];
      fill(this.#tray, trayView(words, files.link, files.tray));
    }
    this.element = h("div", { class: "composer" }, this.#warned, h("div", { class: "box" }, this.#tray, this.#text, h("div", { class: "row-end" }, attach, this.#under, this.#send, this.#stop)));
    this.#side();
    this.#fit();
    // A draft that is there from the start is measured once it stands on the page: before that it has no height.
    requestAnimationFrame(() => this.#fit());
  }

  /** What he writes has its own direction; while there is nothing, the placeholder has the app's. */
  #side(): void {
    if (this.#text.value === "") this.#text.removeAttribute("dir");
    else this.#text.dir = "auto";
  }

  /** What stands beside the button: the model, or why nothing can be sent. */
  get under(): HTMLElement {
    return this.#under;
  }

  /** What is said above the box, and whether it keeps the message back. */
  warn(warning: { readonly element: HTMLElement; readonly blocks: boolean } | null): void {
    fill(this.#warned, warning?.element);
    this.#blocked = warning?.blocks === true;
    this.#fit();
  }

  /** Ends what it hears of the page. */
  close(): void {
    for (const off of this.#off.splice(0)) off();
  }

  /** Words or files are there, every file is with JUNO, and nothing keeps them back. A file does not go into an answer that is being written. */
  #ready(): boolean {
    const some = this.#files !== null && this.#files.items.length > 0;
    if (!this.#allowed || (some && (this.#blocked || this.#working || this.#files?.whole !== true))) return false;
    return this.#text.value.trim() !== "" || some;
  }

  /** Whether a message can go now, and whether there is something to stop; both, where the model hears him while it works. */
  allow(send: boolean, stop: boolean): void {
    this.#allowed = send;
    this.#working = stop;
    this.#send.hidden = stop && !send;
    this.#stop.hidden = !stop;
    this.#send.disabled = !this.#ready();
  }

  get text(): string {
    return this.#text.value;
  }

  write(text: string): void {
    this.#text.value = text;
    this.#side();
    this.#fit();
  }

  focus(): void {
    this.#text.focus();
  }

  /** As tall as what he wrote; the style sheet holds the most. */
  #fit(): void {
    this.#send.disabled = !this.#ready();
    this.#text.style.blockSize = "auto";
    this.#text.style.blockSize = `${String(this.#text.scrollHeight)}px`;
  }
}
