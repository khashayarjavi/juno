import { h } from "./dom.js";
import { icon } from "./icons.js";
import type { Words } from "./words.js";

/** Where he writes. Enter sends and Shift with Enter starts a line, but not while a word is still being composed. */
export class Composer {
  readonly element: HTMLElement;
  readonly #text: HTMLTextAreaElement;
  readonly #send: HTMLButtonElement;
  readonly #stop: HTMLButtonElement;
  readonly #under = h("div", { class: "under" });
  #allowed = true;

  constructor(words: Words, given: { readonly draft: string; readonly placeholder: string; readonly wrote: (text: string) => void; readonly send: (text: string) => void; readonly stop?: () => void }) {
    const send = (): void => {
      const text = this.#text.value;
      if (this.#allowed && text.trim() !== "") given.send(text);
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
    this.element = h("div", { class: "composer" }, h("div", { class: "box" }, this.#text, h("div", { class: "row-end" }, this.#under, this.#send, this.#stop)));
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

  /** Whether a message can go now, and whether there is something to stop; both, where the model hears him while it works. */
  allow(send: boolean, stop: boolean): void {
    this.#allowed = send;
    this.#send.hidden = stop && !send;
    this.#stop.hidden = !stop;
    this.#send.disabled = !send || this.#text.value.trim() === "";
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
    this.#send.disabled = !this.#allowed || this.#text.value.trim() === "";
    this.#text.style.blockSize = "auto";
    this.#text.style.blockSize = `${String(this.#text.scrollHeight)}px`;
  }
}
