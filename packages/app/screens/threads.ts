import type { Continuation, EntryView, ParkFix, ParkOffer, SessionBrief, SessionView } from "../../service/src/index.js";
import type { BridgeEvent } from "../src/bridge.js";
import { type Item, Tray } from "./files.js";
import { type Link, Refused } from "./link.js";

/** A conversation as `sessions.show` gives it. */
export type Detail = SessionView & SessionBrief & { readonly next: Continuation; readonly fix: ParkFix | null; readonly offer: ParkOffer | null };

/** The notes after which a conversation stands differently: its detail, and the list, are asked for again. */
const TURNS: readonly EntryView["kind"][] = ["input", "outcome", "park", "operator", "run", "interruption", "switched", "handoff", "undo"];

/** What he wrote first, and what he wrote since: neither takes the other's place. */
export const joined = (first: string, since: string): string => [first, since].filter((text) => text.trim() !== "").join("\n");

/**
 * One conversation as the app follows it: every note's view, from its first to the one that has just come. It is
 * watched before its past is read, so nothing falls between the two; what comes twice is kept once.
 */
export class Thread {
  readonly id: string;
  readonly views: EntryView[] = [];
  detail: Detail | null = null;
  /** The words so far of the answer that is being written. */
  partial: readonly string[] = [];
  /** Why it could not be read, or null. */
  lost: Refused | null = null;
  /** Its past is read. */
  whole = false;
  /** What he has written and not sent. */
  draft = "";
  /** The files beside what he writes. */
  readonly tray = new Tray();
  /** Why his last message was not taken, or null. */
  refused: Refused | null = null;
  /** A message of his is on its way, or being answered. */
  sending = false;
  /** The message on its way stands in the conversation. */
  #taken = false;
  #asked = 0;
  readonly #link: Link;
  readonly #turned: () => void;
  readonly #before: Map<string, readonly string[]>;
  readonly #early: EntryView[] = [];
  readonly #listeners = new Set<(view: EntryView | null) => void>();
  readonly #writing = new Set<() => void>();
  watch: string | null = null;
  /** The conversations this one goes on from, the last one first: to him they are one. */
  before: readonly Detail[] = [];

  /** `before`: what came of an answer for a watch nobody here knew yet. */
  constructor(link: Link, id: string, turned: () => void, before: Map<string, readonly string[]>) {
    this.#link = link;
    this.#before = before;
    this.id = id;
    this.#turned = turned;
  }

  /** Why his last message was not taken, unless the conversation says it already: its engine did not start. */
  get problem(): Refused | null {
    const run = this.views.findLast((view) => view.kind === "run");
    return run === undefined || run.refused === null ? this.refused : null;
  }

  /** Hears each new view, and null when anything else of it changed; until the answer is called. */
  on(listener: (view: EntryView | null) => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  #tell(view: EntryView | null): void {
    for (const listener of this.#listeners) listener(view);
  }

  /** Reads it whole; again after it could not be read. */
  async open(): Promise<void> {
    this.lost = null;
    this.views.length = 0;
    try {
      this.watch ??= (await this.#link.ask<{ watch: string }>("sessions.watch", { session: this.id })).watch;
      this.partial = this.#before.get(this.watch) ?? this.partial;
      this.#before.delete(this.watch);
      this.views.push(...(await this.#past(this.id)));
      const newest = this.views.at(-1)?.seq ?? -1;
      await this.refresh();
      const earlier: Detail[] = [];
      for (let from = this.detail?.handoff.from ?? null; from !== null; ) {
        this.views.unshift(...(await this.#past(from)));
        const detail: Detail = await this.#link.ask<Detail>("sessions.show", { session: from });
        earlier.push(detail);
        from = detail.handoff.from;
      }
      this.before = earlier;
      this.whole = true;
      this.views.push(...this.#early.splice(0).filter(({ seq }) => seq > newest));
      this.#tell(null);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.lost = error;
      this.#tell(null);
    }
  }

  async #past(session: string): Promise<EntryView[]> {
    const past: EntryView[] = [];
    for (let from = 0; ; ) {
      const { entries, limit } = await this.#link.ask<{ entries: readonly { readonly seq: number; readonly view: EntryView | null }[]; limit: number }>("sessions.history", { session, from });
      for (const { view } of entries) if (view !== null) past.push(view);
      const last = entries.at(-1);
      if (last === undefined || entries.length < limit) return past;
      from = last.seq + 1;
    }
  }

  async refresh(): Promise<void> {
    const asked = (this.#asked += 1);
    const detail = await this.#link.ask<Detail>("sessions.show", { session: this.id, screen: "page" });
    // Of two readings at once the later one stands, in whichever order they end.
    if (asked === this.#asked) this.detail = detail;
  }

  /** Reads how it stands again and draws it: after what he did to it that no note of the conversation tells (D-795). */
  async renamed(): Promise<void> {
    await this.refresh();
    this.#tell(null);
  }

  /** Sends what he wrote. A message the conversation did not take comes back to where he writes, before anything he wrote since. */
  async send(text: string, files: readonly Item[] = [], secrets: readonly string[] = []): Promise<void> {
    [this.draft, this.refused, this.sending, this.#taken] = ["", null, true, false];
    this.#tell(null);
    try {
      // One that stopped, or was cut off, starts again first; the service says which.
      if (this.detail?.next.resume === "new_run" && !this.detail.next.send) await this.#link.ask("sessions.resume", { session: this.id });
      const attached = files.flatMap((item) => (item.id === null ? [] : [item.id]));
      await this.#link.ask("sessions.send", { session: this.id, text, ...(attached.length === 0 ? {} : { files: attached, ...(secrets.length === 0 ? {} : { secrets }) }) });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.refused = error;
      if (!this.#taken) {
        this.draft = joined(text, this.draft);
        this.tray.giveBack(files);
      }
    } finally {
      this.sending = false;
      this.#tell(null);
    }
  }

  /** The answer grows. */
  writes(lines: readonly string[]): void {
    this.partial = lines;
    if (this.whole) for (const listener of this.#writing) listener();
  }

  /** Hears that the answer has grown; until the answer is called. */
  onWriting(listener: () => void): () => void {
    this.#writing.add(listener);
    return () => void this.#writing.delete(listener);
  }

  /** What he writes while the model works reaches it with its next turn. */
  async steer(text: string): Promise<void> {
    [this.draft, this.refused] = ["", null];
    this.#tell(null);
    try {
      await this.#link.ask("sessions.send", { session: this.id, text });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      [this.refused, this.draft] = [error, joined(text, this.draft)];
      this.#tell(null);
    }
  }

  heard(view: EntryView): void {
    if (view.kind === "input") this.#taken = true;
    if (this.whole) {
      this.views.push(view);
      this.#tell(view);
    } else this.#early.push(view);
    if (!TURNS.includes(view.kind)) return;
    this.#turned();
    void this.refresh().then(
      () => this.#tell(null),
      () => undefined,
    );
  }
}

/** Every conversation he opened since the service was reached. Each stays followed, so several go on at once and none is read twice. */
export class Threads {
  readonly #link: Link;
  readonly #turned: () => void;
  readonly #open = new Map<string, Thread>();
  /** The words of an answer may come before the watch they are for is known here. */
  readonly #before = new Map<string, readonly string[]>();

  constructor(link: Link, turned: () => void) {
    this.#link = link;
    this.#turned = turned;
    link.onEvent((event: BridgeEvent) => {
      if (event.kind === "partial") {
        const thread = [...this.#open.values()].find(({ watch }) => watch === event.watch);
        if (thread === undefined && event.lines.length === 0) this.#before.delete(event.watch);
        else if (thread === undefined) this.#before.set(event.watch, event.lines);
        else thread.writes(event.lines);
      }
      if (event.kind !== "entry" || event.view === null) return;
      for (const thread of this.#open.values()) if (thread.watch === event.watch) thread.heard(event.view as EntryView);
    });
  }

  get(id: string): Thread {
    const known = this.#open.get(id);
    if (known !== undefined) {
      if (known.lost !== null) void known.open();
      return known;
    }
    const thread = new Thread(this.#link, id, this.#turned, this.#before);
    this.#open.set(id, thread);
    void thread.open();
    return thread;
  }

  /** Lets go of conversations that are no more (D-793): nothing of them is kept on the page. */
  drop(ids: readonly string[]): void {
    for (const id of ids) this.#open.delete(id);
  }

  /** After the service was away its watches are gone: every conversation is read again, and what he was writing is kept. */
  again(): void {
    const drafts = [...this.#open.values()].map(({ id, draft }) => ({ id, draft }));
    this.#open.clear();
    for (const { id, draft } of drafts) if (draft !== "") this.get(id).draft = draft;
  }
}
