import { type Child, h } from "./dom.js";

/**
 * What a model writes, laid out (R3; D-1007). It reads the common marks of Markdown and makes elements with text in them;
 * a mark it does not know stays as written. It never makes markup from text, an image, or an address the page can go to:
 * a link is a button that tells `open` where it leads, and shows the site's name when its words are not the address.
 */
export type OpenLink = (address: string) => void;

const INLINE = /(`+)([^`]|[^`][\s\S]{0,2000}?[^`])\1(?!`)|\*\*(?=\S)([\s\S]{0,2000}?\S)\*\*|(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*]{0,2000}[^\s*])\*(?![\p{L}\p{N}*])|\[([^\]\n]{1,500})\]\((https?:\/\/[^\s)]{1,2000})\)|(https?:\/\/[^\s<>"'`]{1,2000}[^\s<>"'`.,;:!?)\]}])/gu;
/** How deep a mark may hold another: text made to nest for ever is shown as written. */
const DEEPEST = 6;

function siteOf(address: string): string | null {
  try {
    return new URL(address).hostname;
  } catch {
    return null;
  }
}

export function link(words: string, address: string, open: OpenLink): Child {
  const site = siteOf(address);
  if (site === null) return words;
  return h("button", { type: "button", class: "link", role: "link", title: address, on: { click: () => open(address) } }, h("bdi", {}, words), words !== address && h("bdi", { class: "site", dir: "ltr" }, site));
}

export function inline(text: string, open: OpenLink, depth = 0): Child[] {
  if (depth > DEEPEST) return [text];
  const made: Child[] = [];
  let from = 0;
  for (const match of text.matchAll(INLINE)) {
    const [whole, , code, strong, soft, label, address, bare] = match;
    made.push(text.slice(from, match.index));
    if (code !== undefined) made.push(h("code", { dir: "ltr" }, code));
    else if (strong !== undefined) made.push(h("strong", {}, inline(strong, open, depth + 1)));
    else if (soft !== undefined) made.push(h("em", {}, inline(soft, open, depth + 1)));
    else if (label !== undefined && address !== undefined) made.push(link(label, address, open));
    else if (bare !== undefined) made.push(link(bare, bare, open));
    from = match.index + whole.length;
  }
  made.push(text.slice(from));
  return made;
}

const lines = (rows: readonly string[], open: OpenLink): Child[] => rows.flatMap((row, index) => (index === 0 ? inline(row, open) : [h("br"), ...inline(row, open)]));
const cells = (row: string): string[] => row.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
const ITEM = /^(\s*)(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/;

/** The blocks of a text. Each takes the direction of its own first letter; code always reads from left to right. */
export function prose(text: string, open: OpenLink, depth = 0): HTMLElement[] {
  const rows = text.replace(/\r\n?/g, "\n").split("\n");
  const made: HTMLElement[] = [];
  let at = 0;
  const here = (): string => rows[at] ?? "";
  while (at < rows.length) {
    const row = here();
    const fence = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(row);
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(row);
    if (row.trim() === "") {
      at += 1;
    } else if (fence !== null) {
      const code: string[] = [];
      for (at += 1; at < rows.length && !here().trim().startsWith(fence[1] ?? "```"); at += 1) code.push(here());
      at += 1;
      made.push(h("pre", { dir: "ltr", tabindex: 0 }, h("code", {}, code.join("\n"))));
    } else if (heading !== null) {
      made.push(h((heading[1] ?? "").length < 3 ? "h3" : "h4", { dir: "auto" }, inline(heading[2] ?? "", open)));
      at += 1;
    } else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(row)) {
      made.push(h("hr"));
      at += 1;
    } else if (/^\s*>/.test(row) && depth < DEEPEST) {
      const quoted: string[] = [];
      for (; /^\s*>/.test(here()); at += 1) quoted.push(here().replace(/^\s*>\s?/, ""));
      made.push(h("blockquote", { dir: "auto" }, prose(quoted.join("\n"), open, depth + 1)));
    } else if (row.includes("|") && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/.test(rows[at + 1] ?? "")) {
      const head = cells(row);
      const body: string[][] = [];
      for (at += 2; here().includes("|"); at += 1) body.push(cells(here()));
      made.push(h("div", { class: "table", tabindex: 0 }, h("table", { dir: "auto" }, h("thead", {}, h("tr", {}, head.map((cell) => h("th", { scope: "col", dir: "auto" }, inline(cell, open))))), h("tbody", {}, body.map((cols) => h("tr", {}, head.map((_, index) => h("td", { dir: "auto" }, inline(cols[index] ?? "", open)))))))));
    } else if (ITEM.test(row) && depth < DEEPEST) {
      const [, indent = "", number] = ITEM.exec(row) ?? [];
      const items: string[][] = [];
      for (; at < rows.length; at += 1) {
        const item = ITEM.exec(here());
        if (item !== null && (item[1] ?? "").length <= indent.length && (item[2] === undefined) === (number === undefined)) items.push([item[3] ?? ""]);
        else if (here().trim() !== "" && (/^\s/.test(here()) || item !== null) && items.length > 0) items.at(-1)?.push(here().slice(Math.min(indent.length + 2, here().search(/\S/))));
        else break;
      }
      made.push(h(number === undefined ? "ul" : "ol", { dir: "auto" }, items.map((item) => h("li", { dir: "auto" }, item.length === 1 ? inline(item[0] ?? "", open) : [inline(item[0] ?? "", open), prose(item.slice(1).join("\n"), open, depth + 1)]))));
    } else {
      const paragraph = [row];
      for (at += 1; at < rows.length && here().trim() !== "" && !/^\s*(?:`{3}|~{3}|#{1,6}\s|>)/.test(here()) && !ITEM.test(here()); at += 1) paragraph.push(here());
      made.push(h("p", { dir: "auto" }, lines(paragraph, open)));
    }
  }
  return made;
}
