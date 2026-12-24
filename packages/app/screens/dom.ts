/**
 * THE one way a screen makes something on the page (R3; D-1007). Text is only ever text: there is no way here to give
 * markup, a script, a style or an address, so a word from a model, a file or a package can be shown and nothing more.
 */
export type Child = Node | string | number | null | undefined | false | readonly Child[];

/** The attributes a screen may give. Nothing that loads, navigates or runs is among them. */
export type Props = {
  readonly class?: string;
  readonly id?: string;
  readonly type?: "button" | "submit" | "radio" | "checkbox" | "text" | "password" | "search";
  readonly role?: string;
  readonly dir?: "ltr" | "rtl" | "auto";
  readonly lang?: string;
  readonly name?: string;
  readonly for?: string;
  readonly title?: string;
  readonly placeholder?: string;
  readonly rows?: number;
  /** The number a list begins with. */
  readonly start?: number;
  readonly tabindex?: number;
  readonly scope?: "col";
  readonly autocomplete?: "off" | "new-password";
  readonly spellcheck?: "false";
  readonly hidden?: boolean;
  readonly disabled?: boolean;
  readonly checked?: boolean;
  readonly open?: boolean;
  readonly value?: string;
  readonly aria?: Readonly<Record<string, string | boolean | undefined>>;
  readonly data?: Readonly<Record<string, string | undefined>>;
  readonly on?: { readonly [E in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[E]) => void };
};

/** The elements a screen is made of. */
export type Tag = "a" | "article" | "aside" | "b" | "bdi" | "blockquote" | "br" | "button" | "code" | "dd" | "details" | "dialog" | "div" | "dl" | "dt" | "em" | "fieldset" | "footer" | "form" | "h1" | "h2" | "h3" | "h4" | "header" | "hr" | "input" | "kbd" | "label" | "legend" | "li" | "main" | "nav" | "ol" | "option" | "p" | "pre" | "section" | "select" | "span" | "strong" | "summary" | "table" | "tbody" | "td" | "textarea" | "th" | "thead" | "tr" | "ul";

const PLAIN = ["class", "id", "type", "role", "lang", "name", "for", "title", "placeholder", "rows", "start", "tabindex", "scope", "autocomplete", "spellcheck"] as const;

export function h<T extends Tag>(tag: T, props: Props = {}, ...children: readonly Child[]): HTMLElementTagNameMap[T] {
  const made = document.createElement(tag);
  for (const name of PLAIN) if (props[name] !== undefined) made.setAttribute(name, String(props[name]));
  for (const [name, value] of Object.entries(props.aria ?? {})) if (value !== undefined) made.setAttribute(`aria-${name}`, String(value));
  for (const [name, value] of Object.entries(props.data ?? {})) if (value !== undefined) made.setAttribute(`data-${name}`, value);
  for (const name of ["hidden", "disabled", "checked", "open"] as const) if (props[name] === true) made.setAttribute(name, "");
  for (const [name, heard] of Object.entries(props.on ?? {})) made.addEventListener(name, heard as EventListener);
  add(made, children);
  // Last: a direction taken from the words is worked out once then, and not again for each child.
  if (props.dir !== undefined) made.dir = props.dir;
  if (props.value !== undefined) (made as unknown as { value: string }).value = props.value;
  return made;
}

export function add(parent: Node, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) add(parent, child as readonly Child[]);
    else parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** Shows these children in an element, in place of what was there. */
export function fill(parent: Element, ...children: readonly Child[]): void {
  parent.replaceChildren();
  add(parent, children);
}

/**
 * Lets an element hold these, in this order, and touches only what differs: one that stays is never taken out, so a click
 * under way, the keyboard's place and how far he scrolled within it all stand.
 */
export function arrange(parent: Element, children: readonly Element[]): void {
  for (const child of [...parent.children]) if (!children.includes(child)) child.remove();
  let at = parent.firstElementChild;
  for (const child of children) {
    if (child === at) at = at.nextElementSibling;
    else parent.insertBefore(child, at);
  }
}

const SVG = "http://www.w3.org/2000/svg";
export type Shape = readonly ["path", { readonly d: string }] | readonly ["circle", { readonly cx: number; readonly cy: number; readonly r: number; readonly class?: string }];

/** A drawing of the app's own, from its own data. Never of anything heard. */
export function drawing(size: number, shapes: readonly Shape[], className: string): SVGSVGElement {
  const made = document.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({ viewBox: `0 0 ${String(size)} ${String(size)}`, class: className, "aria-hidden": "true", focusable: "false" })) made.setAttribute(name, value);
  for (const [kind, given] of shapes) {
    const shape = document.createElementNS(SVG, kind);
    for (const [name, value] of Object.entries(given)) shape.setAttribute(name, String(value));
    made.appendChild(shape);
  }
  return made;
}
