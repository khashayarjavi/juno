import { dialog } from "./dialog.js";
import { fill, h } from "./dom.js";
import type { Choice } from "./models.js";
import { nameOf } from "./models.js";
import { Refused, type Link } from "./link.js";
import { button, iconButton, problem } from "./parts.js";
import type { Words } from "./words.js";

/**
 * The files he attaches (D-783): by the button, by dropping them or by pasting. Each goes to the service at once, in
 * pieces, which keeps its own copy and says what it is; nothing here reads or judges a file.
 */

export type Item = {
  readonly name: string;
  readonly size: number;
  /** The service's id of it, once it is there. */
  id: string | null;
  kind: "picture" | "pdf" | "text" | null;
  secrets: readonly string[];
  /** Set when he said it may go to the provider: asked once. */
  allowed: boolean;
  cut: boolean;
  /** Why no text could be taken from it, or null. */
  why: string | null;
};

/** How many letters of a chunk become one call: a long list of values overflows the stack. */
const AT_ONCE = 8192;

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += AT_ONCE) text += String.fromCharCode(...bytes.subarray(at, at + AT_ONCE));
  return btoa(text);
}

/** The files beside what he is writing, for one conversation or one not yet begun. */
export class Tray {
  items: Item[] = [];
  /** Why the last one was not taken. */
  refused: Refused | null = null;
  readonly #listeners = new Set<() => void>();

  on(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Whether every file of it is with the service. */
  get whole(): boolean {
    return this.items.every((item) => item.id !== null);
  }

  get ids(): readonly string[] {
    return this.items.flatMap((item) => (item.id === null ? [] : [item.id]));
  }

  async add(link: Link, project: string, files: Iterable<File>): Promise<void> {
    this.refused = null;
    await Promise.all(
      [...files].map(async (file) => {
        const item: Item = { name: file.name, size: file.size, id: null, kind: null, secrets: [], allowed: false, cut: false, why: null };
        this.items.push(item);
        this.#changed();
        try {
          const { file: id, piece_bytes: piece } = await link.ask<{ file: string; piece_bytes: number }>("attachments.start", { project, name: file.name, size: file.size });
          for (let at = 0; at < file.size && this.items.includes(item); at += piece) await link.ask("attachments.add", { file: id, data: base64(new Uint8Array(await file.slice(at, at + piece).arrayBuffer())) });
          const read = await link.ask<{ id: string; kind: Item["kind"]; secrets: readonly string[]; cut: boolean; why: string | null }>("attachments.finish", { file: id });
          // He may have taken it away while it was on its way.
          if (!this.items.includes(item)) return void link.ask("attachments.drop", { file: id }).catch(() => undefined);
          [item.id, item.kind, item.secrets, item.cut, item.why] = [read.id, read.kind, read.secrets, read.cut, read.why];
        } catch (error) {
          this.items = this.items.filter((each) => each !== item);
          if (!(error instanceof Refused)) throw error;
          this.refused = error;
        }
        this.#changed();
      }),
    );
  }

  remove(link: Link, item: Item): void {
    this.items = this.items.filter((each) => each !== item);
    this.#changed();
    if (item.id !== null) void link.ask("attachments.drop", { file: item.id }).catch(() => undefined);
  }

  /** Takes them out, to go with a message. */
  take(): readonly Item[] {
    const taken = this.items;
    [this.items, this.refused] = [[], null];
    this.#changed();
    return taken;
  }

  /** A message was not taken: its files stand again, before any added since. */
  giveBack(items: readonly Item[]): void {
    this.items = [...items, ...this.items];
    this.#changed();
  }
}

/** The names of files, as they stand in a message that was sent. */
export const fileChips = (names: readonly string[]): HTMLElement => h("ul", { class: "chips" }, names.map((name) => h("li", { class: "chip" }, h("bdi", {}, name))));

/** The chips of a tray, with what JUNO says of each, drawn as it changes. */
export function trayView(words: Words, link: Link, tray: Tray): HTMLElement {
  return h(
    "div",
    { class: "tray" },
    tray.items.length > 0 &&
      h(
        "ul",
        { class: "chips" },
        tray.items.map((item) => h("li", { class: item.id === null ? "chip sending" : "chip" }, h("bdi", {}, item.name), iconButton("close", words.text("attach.remove", { name: item.name }), () => tray.remove(link, item)))),
      ),
    tray.items.map((item) => [
      item.id === null && h("p", { class: "caption", role: "status" }, words.say("attach.sending", { name: item.name })),
      item.cut && h("p", { class: "caption" }, words.say("attach.cut", { name: item.name })),
      item.why !== null && h("p", { class: "caption" }, words.say("attach.no_text", { name: item.name }), " ", h("span", { dir: "auto" }, item.why)),
    ]),
    tray.refused !== null && problem(words, tray.refused),
  );
}

/**
 * What the model he is on can take of these (D-783), said before he sends: `blocks` when it cannot go as it is, and a
 * button for a model that sees. Null when there is nothing to say.
 */
export function sightWarning(words: Words, tray: Tray, choice: Choice | null, choices: readonly Choice[], use: (choice: Choice) => void): { readonly element: HTMLElement; readonly blocks: boolean } | null {
  if (choice === null || tray.items.length === 0) return null;
  const takes = choice.files;
  const pictures = tray.items.some((item) => item.kind === "picture");
  if (takes && (!pictures || choice.sees === true)) return null;
  const other = choices.find((each) => each.files && (!pictures || each.sees === true) && each.refusal === null && each.provider === choice.provider) ?? choices.find((each) => each.files && (!pictures || each.sees === true) && each.refusal === null);
  const name = nameOf(words, choice);
  const says = !takes ? "attach.none" : choice.sees === false ? "attach.blind" : "attach.unsure";
  return {
    blocks: !takes || choice.sees === false,
    element: h("div", { class: "warning", role: "status" }, h("p", {}, words.say(says, { model: name })), other !== undefined && button("plain", words.say("attach.use", { model: nameOf(words, other) }), () => use(other))),
  };
}

/** Asks before a file in which JUNO saw a secret goes: once for each. Answers the ids he allowed, or null when he does not send. */
export async function askSecrets(words: Words, link: Link, tray: Tray, model: string): Promise<readonly string[] | null> {
  for (const item of tray.items.filter((each) => each.secrets.length > 0 && !each.allowed)) {
    const yes = await new Promise<boolean>((done) => {
      let said = false;
      const answer = (yes: boolean): void => {
        said = yes;
        opened.close();
      };
      const opened = dialog(words, words.text("attach.secret.title", { model }), [h("p", {}, words.say("attach.secret", { name: item.name })), h("p", { class: "soft", dir: "auto" }, item.secrets.join(" · ")), h("div", { class: "actions" }, button("main", words.say("attach.secret.send"), () => answer(true)), button("plain", words.say("attach.secret.remove"), () => (tray.remove(link, item), answer(false))))], { closed: () => done(said) });
    });
    if (!yes) return null;
    item.allowed = true;
  }
  return tray.items.flatMap((item) => (item.allowed && item.id !== null ? [item.id] : []));
}

/** Files dropped anywhere on the page, or pasted into what he writes, go to the tray; until the answer is called. */
export function takeFiles(add: (files: Iterable<File>) => void): () => void {
  const over = (event: DragEvent): void => {
    if (event.dataTransfer?.types.includes("Files") !== true) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };
  const drop = (event: DragEvent): void => {
    const files = event.dataTransfer?.files;
    if (files === undefined || files.length === 0) return;
    event.preventDefault();
    add([...files]);
  };
  const paste = (event: ClipboardEvent): void => {
    const files = event.clipboardData?.files;
    if (files === undefined || files.length === 0) return;
    // Text copied from an office program comes with a picture of itself: he pasted the words.
    if (event.clipboardData?.getData("text/plain") !== "" && [...files].every((file) => /^image\.\w+$/.test(file.name) && file.type.startsWith("image/"))) return;
    event.preventDefault();
    add([...files]);
  };
  window.addEventListener("dragover", over);
  window.addEventListener("drop", drop);
  window.addEventListener("paste", paste);
  return () => {
    window.removeEventListener("dragover", over);
    window.removeEventListener("drop", drop);
    window.removeEventListener("paste", paste);
  };
}

/** The button that opens the system's window for files. */
export function attachButton(words: Words, add: (files: Iterable<File>) => void): HTMLElement {
  const field: HTMLInputElement = h("input", {
    type: "file",
    hidden: true,
    on: {
      change: () => {
        add([...(field.files ?? [])]);
        fill(field);
        field.value = "";
      },
    },
  });
  field.multiple = true;
  return h("span", { class: "attach" }, iconButton("attach", words.text("attach"), () => field.click(), { class: "attach-button" }), field);
}
