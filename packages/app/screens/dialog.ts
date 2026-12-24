import { type Child, h } from "./dom.js";
import { iconButton } from "./parts.js";
import type { Words } from "./words.js";

/**
 * THE one kind of window over the page: the browser's own dialog, which keeps the keyboard inside, closes on Escape, and
 * gives the focus back to what opened it. A click beside it closes it too, unless `held`.
 */
export type Opened = { readonly element: HTMLDialogElement; readonly close: () => void };

export function dialog(words: Words, title: Child, body: readonly Child[], more: { readonly class?: string; readonly held?: boolean; readonly closed?: () => void } = {}): Opened {
  const before = document.activeElement;
  const element = h("dialog", { class: `dialog ${more.class ?? ""}`.trim(), aria: { labelledby: "dialog-title" } });
  const close = (): void => element.close();
  element.append(h("div", { class: "sheet" }, h("header", {}, h("h2", { id: "dialog-title" }, title), iconButton("close", words.text("close"), close)), h("div", { class: "body" }, body)));
  element.addEventListener("close", () => {
    element.remove();
    // What opened it may have been drawn again meanwhile: it is found by its id then.
    const back = before instanceof HTMLElement && !before.isConnected && before.id !== "" ? document.getElementById(before.id) : before;
    if (back instanceof HTMLElement) back.focus();
    more.closed?.();
  });
  element.addEventListener("click", (event) => {
    if (event.target === element && more.held !== true) close();
  });
  document.body.appendChild(element);
  element.showModal();
  return { element, close };
}
