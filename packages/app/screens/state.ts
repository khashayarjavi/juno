import type { AppSettings, Language, Opened, Place } from "../src/bridge.js";
import type { GrantStatus, ProjectView, SessionBrief, SessionView } from "../../service/src/index.js";
import type { Tray } from "./files.js";
import type { Choice } from "./models.js";
import type { Link } from "./link.js";
import { Refused } from "./link.js";
import type { Said } from "./projects.js";
import { Words } from "./words.js";

/** A conversation in the list, as the service gives it. */
export type Conversation = SessionView & SessionBrief;
export type Project = ProjectView & { /** Its folder, in words a page may show. */ readonly shown: string; readonly grant_status?: GrantStatus | null };

/** The conversation another goes on as, however often it went on; itself when it did not. */
export function lastOf(conversations: readonly Conversation[], of: Conversation): Conversation {
  const next = of.handoff.to === null ? undefined : conversations.find(({ id }) => id === of.handoff.to);
  return next === undefined ? of : lastOf(conversations, next);
}

/** What a screen shows while it waits for an answer, and when none came. */
export type Loaded<T> = { readonly is: "waiting" } | { readonly is: "here"; readonly value: T } | { readonly is: "lost"; readonly error: Refused };

/** Whether he is signed in to Claude (null: this JUNO has none), whether another company's key is there, and whether the service has any model to use. */
export type Ais = { readonly claude: boolean | null; readonly keys: boolean; readonly usable: boolean };

/**
 * What the screens share: the settings, the words, and the projects and conversations as the service last gave them. It
 * holds answers and decides nothing (R2). A screen that shows a part of it listens for that part.
 */
export type Part = "settings" | "service" | "lists" | "place" | "said";

export class State {
  readonly link: Link;
  readonly languages: readonly Language[];
  settings: AppSettings;
  words: Words;
  place: Place;
  /** Set while the library is on the screen: the package he looks at, or none. The library changes it within; a new one begins the library anew. */
  library: { package: string | null } | null = null;
  /** Set while the control room is on the screen. */
  control: boolean;
  readonly settingsRefused: string | null;
  /** What he has written for a conversation that is not begun, by the project. */
  readonly drafts = new Map<string, string>();
  /** The files beside them, by the project. */
  readonly trays = new Map<string, Tray>();
  /** A first message whose conversation is being begun, by the project. */
  readonly starting = new Map<string, string>();
  /** The model he chose for the next conversation in a project, by the project; without one, the service's own choice. */
  readonly choices = new Map<string, Choice>();
  service: { up: boolean; why: string | null };
  projects: Loaded<readonly Project[]> = { is: "waiting" };
  conversations: Loaded<readonly Conversation[]> = { is: "waiting" };
  /** What came of his last attempt to add a project. */
  said: Said = null;
  #moved = false;
  #looking = false;
  #asked = 0;
  #read = 0;
  /** What there is for a conversation to run on, read when he has no project yet: null before it is asked for. */
  ais: Loaded<Ais> | null = null;
  /** He chose to see to it later. */
  aisLater = false;
  readonly #listeners = new Map<Part, Set<() => void>>();

  constructor(link: Link, opened: Opened) {
    this.link = link;
    this.languages = opened.languages;
    this.settings = opened.settings;
    this.place = opened.place;
    this.control = opened.settings.view === "control";
    this.settingsRefused = opened.settings_refused;
    this.service = { up: opened.service.up, why: opened.service.why };
    this.words = new Words(this.languages, this.settings.language, navigator.languages);
  }

  on(part: Part, listener: () => void): void {
    const listeners = this.#listeners.get(part) ?? new Set();
    this.#listeners.set(part, listeners.add(listener));
  }

  changed(part: Part): void {
    for (const listener of this.#listeners.get(part) ?? []) listener();
  }

  async set(id: string, value: unknown): Promise<void> {
    this.settings = await this.link.ask<AppSettings>("app.set", { id, value });
    this.words = new Words(this.languages, this.settings.language, navigator.languages);
    this.changed("settings");
  }

  async go(place: Place): Promise<void> {
    this.place = place;
    [this.library, this.control] = [null, false];
    this.changed("place");
    await this.link.ask("app.remember", place);
  }

  openLibrary(name: string | null = null): void {
    [this.library, this.control] = [{ package: name }, false];
    this.changed("place");
  }

  openControl(): void {
    [this.library, this.control] = [null, true];
    this.changed("place");
    // What each does and used since the last reading is read now, and not at the next thing that happens.
    if (this.service.up) this.look();
  }

  /** Reads them again because something moved: once more after the reading under way, however much moves meanwhile. */
  look(): void {
    this.#moved = true;
    if (this.#looking) return;
    this.#looking = true;
    void (async () => {
      try {
        while (this.#moved) {
          this.#moved = false;
          await this.refresh();
        }
      } finally {
        this.#looking = false;
      }
    })();
  }

  /** Reads what there is to run on, again after he changed it. */
  async readAis(): Promise<void> {
    this.ais ??= { is: "waiting" };
    try {
      const [{ signed_in }, { providers, usable }] = await Promise.all([this.link.ask<{ signed_in: boolean | null }>("app.claude"), this.link.ask<{ providers: readonly { readonly added: boolean }[]; usable: boolean }>("providers.list")]);
      this.ais = { is: "here", value: { claude: signed_in, keys: providers.some(({ added }) => added), usable } };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.ais = { is: "lost", error };
    }
    this.changed("lists");
  }

  /** Reads the projects and the conversations again. */
  async refresh(): Promise<void> {
    const read = async <T>(op: "projects.list" | "sessions.list", args: Readonly<Record<string, unknown>> = {}): Promise<Loaded<readonly T[]>> => {
      try {
        return { is: "here", value: await this.link.ask<readonly T[]>(op, args) };
      } catch (error) {
        if (error instanceof Refused) return { is: "lost", error };
        throw error;
      }
    };
    const asked = (this.#asked += 1);
    const [projects, conversations] = await Promise.all([read<Project>("projects.list", { screen: "page" }), read<Conversation>("sessions.list")]);
    // Of two readings at once the later one stands, in whichever order they end.
    if (asked < this.#read) return;
    this.#read = asked;
    [this.projects, this.conversations] = [projects, conversations];
    this.changed("lists");
  }
}
