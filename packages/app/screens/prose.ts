import markdownIt, { type Token } from "../vendor/markdown-it.js";
import { type Child, add, h } from "./dom.js";

/**
 * What a model writes, laid out (R3; D-1007, D-801). The text is read as CommonMark with GitHub's tables, tasks and
 * struck words, and only its tokens are taken: every element is made here, with text in it. It never makes markup from
 * text, an image, or an address the page can go to: a link is a button that tells `open` where it leads, and shows the
 * site's name unless its words are the address. No word of the text is left out without a sign.
 */
export type OpenLink = (address: string) => void;
/** Makes the button that copies this code. */
export type CopyCode = (code: string) => HTMLElement;

/** How deep one mark may hold another. The reader leaves out what lies deeper, so such a text is shown as written. */
const DEEPEST = 40;
const reader = markdownIt("default", { html: false, linkify: true, breaks: false, typographer: false, maxNesting: DEEPEST });
reader.disable("image");
reader.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });
for (const scheme of ["ftp:", "mailto:", "//"]) reader.linkify.add(scheme, null);
reader.validateLink = (address) => /^https?:\/\//i.test(address.trim());
// An address written out is shown as it was written.
reader.normalizeLinkText = (address) => address;
// A line that only names an address for later (`[1]: https://…`) is shown too, and not silently taken away.
const reference = reader.block.ruler.__rules__[reader.block.ruler.__find__("reference")]?.fn;
if (reference !== undefined) {
  reader.block.ruler.at("reference", (state, start, end, silent) => {
    const read = reference(state, start, end, silent);
    if (read && !silent) state.push("definition", "", 0).content = state.src.slice(state.bMarks[start], state.eMarks[state.line - 1]).trim();
    return read;
  });
}

type Direction = "ltr" | "rtl";
const RIGHT_TO_LEFT = /^[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
const WORD = /\p{L}[\p{L}\p{M}\u200c]*(?:[.'’_-]\p{L}[\p{L}\p{M}\u200c]*)*/gu;
/** How many words of each direction some text has, and which came first. */
type Count = { ltr: number; rtl: number; first: Direction | null };

function count(into: Count, text: string): void {
  for (const [word] of text.matchAll(WORD)) {
    const way: Direction = RIGHT_TO_LEFT.test(word) ? "rtl" : "ltr";
    into[way] += 1;
    into.first ??= way;
  }
}

/**
 * THE direction a block is read in, by the words it is made of and not by its first letter alone: a Farsi sentence that
 * begins with an English name is still a Farsi sentence. Null where it has no word.
 */
function wayOf({ ltr, rtl, first }: Count): Direction | null {
  if (first === null) return null;
  return first === "rtl" ? (ltr > 3 * rtl ? "ltr" : "rtl") : rtl > ltr ? "rtl" : "ltr";
}

/** The words of these notes that say which way they are read: code and written-out addresses say nothing of it. */
function saidBy(tokens: readonly Token[], from: number, to: number): Direction | null {
  const counted: Count = { ltr: 0, rtl: 0, first: null };
  for (let at = from; at < to; at += 1) {
    let written = false;
    for (const child of tokens[at]?.children ?? []) {
      if (child.type === "link_open") written = child.markup === "linkify" || child.markup === "autolink";
      else if (child.type === "link_close") written = false;
      else if (child.type === "text" && !written) count(counted, child.content);
    }
  }
  return wayOf(counted);
}

/** Where an address truly leads: its scheme and host as the browser reads them. */
function siteOf(address: string): { readonly host: string; readonly begins: string } | null {
  try {
    const { protocol, hostname } = new URL(address);
    return { host: hostname, begins: `${protocol}//${hostname}` };
  } catch {
    return null;
  }
}

/** A path, part by part: a line breaks between its parts, and within one only where a part alone is too long for it. */
function parts(path: string): Child[] {
  return (path.match(/[^\\/]*[\\/]+|[^\\/]+/g) ?? []).flatMap((part, at) => [at > 0 && h("wbr"), h("span", { class: "part" }, part)]);
}
const isPath = (word: string): boolean => word.length > 12 && /[\\/]/.test(word) && /[A-Za-z]/.test(word) && !/[<>"'`|]|:\/\//.test(word);

/** Without the marks of the sentence around it: a full stop on a word, and a bracket or quote that has no partner. */
function bare(run: string): string {
  let made = run.replace(/^(?:[.,;:!?]+\s+)+/, "").replace(/(?<=[A-Za-z0-9)\]}"'])[.,;:!?]+$/, "");
  for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"], ["<", ">"], ['"', '"'], ["'", "'"]] as const) {
    if (made.startsWith(open) && !made.slice(1).includes(close)) made = made.slice(1);
    if (made.endsWith(close) && !made.slice(0, -1).includes(open)) made = made.slice(0, -1);
  }
  return made.replace(/(?<=[A-Za-z0-9])[.,;:!?]+$/, "");
}
const signed = (word: string): boolean => /[A-Za-z0-9]/.test(word) && /^[^A-Za-z0-9]|[^A-Za-z0-9%]$/.test(word);

/** Each long path among these words, set apart, and broken only between its parts. */
function paths(text: string): Child[] {
  const made: Child[] = [];
  let from = 0;
  for (const match of text.matchAll(/[!-~]+/g)) {
    const word = bare(match[0]);
    if (!isPath(word)) continue;
    const at = match.index + match[0].indexOf(word);
    made.push(text.slice(from, at), h("bdi", { dir: "ltr" }, parts(word)));
    from = at + word.length;
  }
  made.push(text.slice(from));
  return made;
}

/**
 * Text with what would be read wrong kept together. In a text read from the right, a run of left-to-right words that
 * holds a name with signs at an end (`C++`, `--version`, `./run.sh`) is set apart whole, so that a command keeps its order.
 */
function names(text: string, way: Direction): Child[] {
  if (way === "ltr") return paths(text);
  const made: Child[] = [];
  let from = 0;
  for (const match of text.matchAll(/[!-~]+(?:[ \n]+[!-~]+)*/g)) {
    const run = bare(match[0]);
    if (!run.split(/\s+/).some((word) => signed(bare(word)))) continue;
    const at = match.index + match[0].indexOf(run);
    made.push(paths(text.slice(from, at)), h("bdi", { dir: "ltr" }, paths(run)));
    from = at + run.length;
  }
  made.push(paths(text.slice(from)));
  return made;
}

const LETTERS = /\p{L}/gu;
const wayOfLetter = (letter: string | undefined): Direction | null => (letter === undefined ? null : RIGHT_TO_LEFT.test(letter) ? "rtl" : "ltr");

/**
 * The words of a block: sentences written the other way than their block are read on their own, their full stop with
 * them. Only whole ones that stand in this run of text are taken so (`begins` and `ends` say whether the block does
 * there), those that follow one another together, and never where the text beside them runs their own way: a command
 * that holds a full stop is not cut in two.
 */
function words(text: string, way: Direction, begins: boolean, ends: boolean): Child[] {
  const sentences = text.split(/(?<=[.!?\u061f\u2026])(?=\s)/);
  const other = sentences.map((sentence, at) => {
    const counted: Count = { ltr: 0, rtl: 0, first: null };
    count(counted, sentence);
    const own = wayOf(counted);
    const whole = (at > 0 || begins) && (at < sentences.length - 1 || ends || /[.!?\u061f\u2026]\s*$/.test(sentence));
    return own !== null && own !== way && whole && counted.ltr + counted.rtl > 1;
  });
  /** The way of the first letter from each sentence on, found in one pass from the end: a long text is read once. */
  const after: (Direction | null)[] = new Array<Direction | null>(sentences.length + 1).fill(null);
  for (let at = sentences.length - 1; at >= 0; at -= 1) after[at] = wayOfLetter(/\p{L}/u.exec(sentences[at] ?? "")?.[0]) ?? after[at + 1] ?? null;
  const made: Child[] = [];
  /** The way of the last letter before the sentence looked at. */
  let before: Direction | null = null;
  let kept = "";
  for (let at = 0; at < sentences.length; ) {
    let to = at + 1;
    while (other[at] === true && other[to] === true) to += 1;
    const run = sentences.slice(at, to).join("");
    const space = /^\s*/.exec(run)?.[0] ?? "";
    const said = run.slice(space.length);
    const own: Direction = way === "ltr" ? "rtl" : "ltr";
    // It begins as a sentence does: with a capital, or a letter read from the right.
    const apart = other[at] === true && before !== own && /^["'«“(]*[\p{Lu}\p{Lo}]/u.test(said) && after[to] !== own;
    // What is not set apart stays one piece, so that a run of names in it is seen whole.
    if (apart) {
      made.push(names(kept, way), space, h("bdi", { dir: own }, names(said, own)));
      kept = "";
    } else kept += run;
    before = wayOfLetter(run.match(LETTERS)?.at(-1)) ?? before;
    at = to;
  }
  made.push(names(kept, way));
  return made;
}

/** A button that leads where `address` says; `says` is how its words are laid out. */
function link(says: Child, text: string, address: string, title: string | null, open: OpenLink): Child {
  const site = siteOf(address);
  if (site === null) return says;
  const shown = text !== address || !text.toLowerCase().startsWith(site.begins);
  return h("button", { type: "button", class: "link", role: "link", title: title === null ? address : `${address}\n${title}`, on: { click: () => open(address) } }, h("bdi", {}, text === "" ? address : says), shown && h("bdi", { class: "site", dir: "ltr" }, site.host));
}

const attribute = (token: Token, name: string): string | null => token.attrs?.find(([each]) => each === name)?.[1] ?? null;

/** The words and marks within one block. */
function inline(given: readonly Token[], way: Direction, open: OpenLink): Child[] {
  // The lines a writer broke by hand are one run of text again.
  const tokens: Token[] = [];
  for (const token of given) {
    const last = tokens.at(-1);
    const joins = (type: string): boolean => type === "text" || type === "softbreak";
    if (last !== undefined && joins(token.type) && joins(last.type)) tokens[tokens.length - 1] = { ...last, type: "text", content: last.content + (token.type === "softbreak" ? "\n" : token.content) };
    else tokens.push(token.type === "softbreak" ? { ...token, type: "text", content: "\n" } : token);
  }
  /** The first and the last place with words: the block begins and ends there. */
  const first = tokens.findIndex(({ content }) => content !== "");
  const last = tokens.findLastIndex(({ content }) => content !== "");
  /** Where each link ends, and whether one is open: an address written within a link's words is words. */
  const ends = new Map<number, number>();
  const opened_: number[] = [];
  tokens.forEach(({ type }, at) => {
    if (type === "link_open") opened_.push(at);
    else if (type === "link_close") ends.set(opened_.pop() ?? 0, at);
  });
  let links = 0;
  const made: Child[] = [];
  let into = made;
  const outer: { into: Child[]; close: () => Child }[] = [];
  const begin = (close: (within: Child[]) => Child): void => {
    const within: Child[] = [];
    outer.push({ into, close: () => close(within) });
    into = within;
  };
  const end = (): void => {
    const last = outer.pop();
    if (last === undefined) return;
    const child = last.close();
    into = last.into;
    into.push(child);
  };
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at];
    if (token === undefined) break;
    switch (token.type) {
      case "text":
        into.push(words(token.content, way, at <= first, at >= last));
        break;
      case "hardbreak":
        into.push(h("br"));
        break;
      case "code_inline":
        into.push(h("code", { dir: "ltr" }, isPath(token.content) && !/\s/.test(token.content) ? parts(token.content) : token.content));
        break;
      case "strong_open":
        begin((within) => h("strong", {}, within));
        break;
      case "em_open":
        begin((within) => h("em", {}, within));
        break;
      case "s_open":
        begin((within) => h("s", {}, within));
        break;
      case "link_open": {
        links += 1;
        if (links > 1) break;
        const address = attribute(token, "href") ?? "";
        const written = token.markup === "linkify" || token.markup === "autolink";
        const close = ends.get(at) ?? tokens.length;
        let label = tokens.slice(at + 1, close).map(({ content }) => content).join("");
        // An address written out is the address as he sees it; the button's words say it part by part.
        if (written) {
          // A browser reads these signs as the dot in a site's name: what follows is part of the address he sees.
          const after = tokens[close + 1];
          const more = after?.type === "text" ? /^[\u3002\uff0e\uff61][^\s<>"'`]*/.exec(after.content)?.[0] : undefined;
          if (after !== undefined && more !== undefined) {
            label += more;
            after.content = after.content.slice(more.length);
          }
          into.push(link(label, label, label, null, open));
          links -= 1;
          at = close;
          break;
        }
        begin((within) => link(within, label, address, attribute(token, "title"), open));
        break;
      }
      case "strong_close":
      case "em_close":
      case "s_close":
        end();
        break;
      case "link_close":
        links -= 1;
        if (links === 0) end();
        break;
      default:
        into.push(token.content);
    }
  }
  while (outer.length > 0) end();
  return made;
}

/** The cells of one row of a table, as written. */
const cells = (row: string): string[] => row.replace(/^(?:\s*>)*\s*\|?/, "").replace(/(?<!\\)\|\s*$/, "").split(/(?<!\\)\|/);

/** The blocks of a text. Each is read in the direction of its own words; code is always read from left to right. */
export function prose(text: string, open: OpenLink, copy?: CopyCode): HTMLElement[] {
  const source = text.replace(/\r\n?/g, "\n");
  const tokens = reader.parse(source, {});
  const rows = source.split("\n");
  if (tokens.some(({ level }) => level >= DEEPEST - 2)) {
    const counted: Count = { ltr: 0, rtl: 0, first: null };
    count(counted, source);
    return [h("p", { class: "plain", dir: wayOf(counted) ?? "ltr" }, source)];
  }
  const closes = new Map<number, number>();
  const opened: number[] = [];
  tokens.forEach(({ nesting }, at) => {
    if (nesting === 1) opened.push(at);
    else if (nesting === -1) closes.set(opened.pop() ?? 0, at);
  });
  const whole = saidBy(tokens, 0, tokens.length) ?? "ltr";
  const made: HTMLElement[] = [];
  const stack: { into: HTMLElement | null; way: Direction }[] = [{ into: null, way: whole }];
  const top = (): { into: HTMLElement | null; way: Direction } => stack.at(-1) ?? { into: null, way: whole };
  const put = (element: HTMLElement): void => {
    const { into } = top();
    if (into === null) made.push(element);
    else into.appendChild(element);
  };
  const push = (element: HTMLElement, way: Direction, within: HTMLElement = element): void => {
    put(element);
    stack.push({ into: within, way });
  };
  const code = (says: string, content: string): void => {
    if (says !== "") put(h("p", { class: "caption", dir: "auto" }, says));
    const written = content.replace(/\n$/, "");
    const pre = h("pre", { dir: "ltr", tabindex: 0 }, h("code", {}, written));
    put(copy === undefined ? pre : h("div", { class: "code", dir: "ltr" }, copy(written), pre));
  };
  /** The columns of the table being made, and whether its body is. */
  let columns = 0;
  let body = false;
  /** The cells a row has beyond its table's head: they are shown in its last cell. */
  let more: string | null = null;
  let column = 0;

  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at];
    if (token === undefined) break;
    if (token.nesting === -1) {
      if (token.type === "paragraph_close" && token.hidden) continue;
      stack.pop();
      if (token.type === "table_close") stack.pop();
      continue;
    }
    const close = closes.get(at) ?? at + 1;
    const own = (): Direction => saidBy(tokens, at + 1, close) ?? top().way;
    switch (token.type) {
      case "inline": {
        const { into, way } = top();
        const said = inline(token.children ?? [], way, open);
        if (into === null) made.push(h("p", { dir: way }, said));
        else add(into, said);
        break;
      }
      case "paragraph_open": {
        // In a close list a line stands in its item itself.
        if (token.hidden) break;
        const way = own();
        push(h("p", { dir: way }), way);
        break;
      }
      case "heading_open": {
        const way = own();
        const heading = h(token.tag === "h1" || token.tag === "h2" ? "h3" : "h4", { dir: way });
        // A mark with no words after it is shown as written.
        if (tokens[at + 1]?.content === "") heading.append(token.markup);
        push(heading, way);
        break;
      }
      case "blockquote_open": {
        const way = own();
        push(h("blockquote", { dir: way }), way);
        break;
      }
      case "bullet_list_open":
      case "ordered_list_open": {
        const way = own();
        const start = attribute(token, "start");
        push(h(token.type === "bullet_list_open" ? "ul" : "ol", { dir: way, ...(start === null ? {} : { start: Number(start) }) }), way);
        break;
      }
      case "list_item_open": {
        const line = tokens[at + 1]?.type === "paragraph_open" ? tokens[at + 2] : undefined;
        const first = line?.children?.find(({ type, content }) => type === "text" && content !== "");
        const task = first === undefined || line?.content.startsWith("[") !== true ? null : /^\[([ xX])\](?:\s+|$)/.exec(first.content);
        const way = saidBy(line === undefined ? [] : [line], 0, 1) ?? top().way;
        const item = h("li", { dir: way, ...(task === null ? {} : { class: "task" }) });
        push(item, way);
        if (task !== null && first !== undefined) {
          first.content = first.content.slice(task[0].length);
          item.append(h("input", { type: "checkbox", class: "task-box", disabled: true, checked: task[1] !== " ", aria: { label: line?.content.slice(task[0].length) } }));
        }
        break;
      }
      case "table_open": {
        const way = own();
        const table = h("table", { dir: way });
        put(h("div", { class: "table", tabindex: 0 }, table));
        // Two levels, as its close takes: the box that scrolls, and the table.
        stack.push({ into: null, way }, { into: table, way });
        [columns, body] = [0, false];
        break;
      }
      case "thead_open":
        push(h("thead"), top().way);
        break;
      case "tbody_open":
        body = true;
        push(h("tbody"), top().way);
        break;
      case "tr_open": {
        column = 0;
        const written = body && token.map !== null ? cells(rows[token.map[0]] ?? "") : [];
        more = written.length > columns ? written.slice(columns).join("|").trim() : null;
        push(h("tr"), top().way);
        break;
      }
      case "th_open":
      case "td_open": {
        column += 1;
        if (!body) columns += 1;
        const side = /text-align:(left|center|right)/.exec(attribute(token, "style") ?? "")?.[1];
        const place = side === "center" ? "align-center" : side === "right" ? "align-end" : undefined;
        const said = saidBy(tokens, at + 1, close);
        const way = said ?? top().way;
        const cell = h(token.type === "th_open" ? "th" : "td", { dir: way, ...(token.type === "th_open" ? { scope: "col" as const } : {}), ...(place === undefined ? {} : { class: place }) });
        const extra = more !== null && column === columns ? more : null;
        const content = tokens[at + 1]?.children ?? [];
        // Numbers alone are read from left to right, or a right-to-left line would turn their groups round.
        const within = said === null && way === "rtl" ? h("bdi", { dir: "ltr" }) : null;
        const holds = within ?? cell;
        add(holds, [inline(content, way, open), extra !== null && [" | ", inline(reader.parseInline(extra, {})[0]?.children ?? [], way, open)]]);
        if (within !== null) cell.append(within);
        put(cell);
        // Its words and its close are done with.
        at = close;
        break;
      }
      case "fence":
        code(token.info.trim(), token.content);
        break;
      case "code_block":
        code("", token.content);
        break;
      case "hr":
        put(h("hr"));
        break;
      case "definition":
        put(h("p", { class: "caption", dir: "auto" }, inline(reader.parseInline(token.content, {})[0]?.children ?? [], "ltr", open)));
        break;
      default:
        if (token.content !== "") put(h("p", { dir: "auto" }, token.content));
    }
  }
  return made;
}
