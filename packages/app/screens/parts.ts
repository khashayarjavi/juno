import { type Child, fill, h } from "./dom.js";
import { type Icon, icon } from "./icons.js";
import type { Refused } from "./link.js";
import type { Words } from "./words.js";

/** The parts every screen is made of, each made in one place. */

export type ButtonLook = "main" | "plain" | "quiet" | "danger";

/** A button with words. A screen has at most one `main`: the one clear thing to do. */
export function button(look: ButtonLook, words: Child, press: () => void, more: { readonly icon?: Icon; readonly disabled?: boolean; readonly keys?: string; readonly id?: string; readonly current?: boolean; /** Its name to a screen reader, where several buttons say the same. */ readonly label?: string } = {}): HTMLButtonElement {
  return h("button", { type: "button", class: `button ${look}`, ...(more.id === undefined ? {} : { id: more.id }), disabled: more.disabled ?? false, aria: { label: more.label, keyshortcuts: more.keys, current: more.current === true ? "page" : undefined }, on: { click: press } }, more.icon !== undefined && icon(more.icon), h("span", {}, words));
}

/** A button that is only an icon: its name is said to a screen reader and shown on hover. */
export function iconButton(name: Icon, label: string, press: () => void, more: { readonly class?: string; readonly keys?: string } = {}): HTMLButtonElement {
  return h("button", { type: "button", class: `icon-button ${more.class ?? ""}`.trim(), title: label, aria: { label, keyshortcuts: more.keys }, on: { click: press } }, icon(name));
}

/** Puts text where he can paste it. The system may refuse the first way; the second works on his click. */
async function toClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const was = document.activeElement;
    const holds = h("textarea", { class: "unseen", value: text });
    document.body.appendChild(holds);
    holds.select();
    const copied = document.execCommand("copy");
    holds.remove();
    if (was instanceof HTMLElement) was.focus({ preventScroll: true });
    return copied;
  }
}

/** A button that copies this text, and says whether it did until he leaves it. */
export function copyButton(words: Words, name: "copy.code" | "copy.answer", text: string): HTMLButtonElement {
  const said = h("span", { class: "unseen", role: "status" });
  const made = h("button", { type: "button", class: "icon-button copy", title: words.text(name), aria: { label: words.text(name) } }, icon("copy"), said);
  const stand = (says: "copy.done" | "copy.failed" | null): void => {
    made.title = made.ariaLabel = words.text(says ?? name);
    fill(said, says !== null && words.say(says));
    fill(made, icon(says === "copy.done" ? "check" : says === "copy.failed" ? "alert" : "copy"), said);
  };
  made.addEventListener("click", () => void toClipboard(text).then((copied) => stand(copied ? "copy.done" : "copy.failed")));
  for (const left of ["blur", "pointerleave"] as const) made.addEventListener(left, () => stand(null));
  return made;
}

/** A whole screen that says one thing: what is here, or is not, and the one thing to do. */
export function notice(drawing: Node, title: Child, says: Child, ...actions: readonly Child[]): HTMLElement {
  return h("section", { class: "notice" }, drawing, h("h1", { tabindex: -1 }, title), h("p", {}, says), actions.length > 0 && h("div", { class: "actions" }, actions));
}

/** What went wrong, in the app's words where it knows them, with the service's own words beneath. */
export function problem(words: Words, error: Refused, ...actions: readonly Child[]): HTMLElement {
  const known = `problem.${error.code}`;
  return h("div", { class: "problem", role: "alert" }, icon("alert"), h("div", {}, h("p", { class: "strong" }, words.say(words.has(known) ? known : "problem.other")), error.message !== "" && h("p", { class: "soft", dir: "auto" }, error.message), actions.length > 0 && h("div", { class: "actions" }, actions)));
}

/** Grey shapes where the words will be, for as long as they are on their way. */
export function waiting(label: string, rows: readonly ("title" | "line" | "short")[]): HTMLElement {
  return h("div", { class: "waiting", role: "status", aria: { label } }, rows.map((row) => h("span", { class: `shape ${row}` })));
}
