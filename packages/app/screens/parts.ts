import { type Child, h } from "./dom.js";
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
