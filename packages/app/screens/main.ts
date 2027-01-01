import type { BridgePort, Opened } from "../src/bridge.js";
import { showControl } from "./control.js";
import { showConversation, showNew } from "./conversation.js";
import { Frame } from "./frame.js";
import { showLibrary } from "./library.js";
import { Link } from "./link.js";
import { openSettings } from "./settings.js";
import { type Conversation, State, lastOf } from "./state.js";
import { Threads } from "./threads.js";
import { showWelcome } from "./welcome.js";

/** The page's start: it knows the bridge, and nothing of the shell that shows it (R1). */
const link = new Link((window as unknown as { readonly juno: BridgePort }).juno);
const state = new State(link, await link.ask<Opened>("app.open"));
const threads = new Threads(link, () => state.look());
const frame = new Frame(state, threads);
if (state.settings.opens_on === "new_conversation") state.place = { project: state.place.project, session: null };

/** What is on the screen now, so that a list read again does not draw it anew under his hands; and what ends it. */
let shown = "";
let end: () => void = () => undefined;
/** The library or the control room, when one is there: `of` is the library it was made for. */
let room: { readonly of: State["library"]; readonly again: () => void } | null = null;
const show = (again: boolean): void => {
  const { service, projects, conversations, place, said } = state;
  const here = projects.is === "here" && conversations.is === "here" && service.up;
  const placed = here ? conversations.value.find(({ id }) => id === place.session) : undefined;
  const conversation = here && placed !== undefined ? lastOf(conversations.value, placed) : undefined;
  const project = here ? (projects.value.find(({ id }) => id === (conversation?.project ?? place.project)) ?? projects.value.at(-1)) : undefined;
  const next = here && state.library !== null ? "library" : here && state.control && project !== undefined ? "control" : project === undefined ? "none" : (conversation?.id ?? `new in ${project.id}`);
  if (!again && next === shown && next !== "none" && (next !== "library" || room?.of === state.library)) return;
  shown = next;
  end();
  end = () => undefined;
  room = null;
  if (next === "library" || next === "control") {
    const made = next === "library" ? showLibrary(frame, state) : showControl(frame, state, threads);
    end = made.end;
    room = { of: state.library, again: made.again };
    return;
  }
  if (project === undefined) return showWelcome(frame, state);
  end = conversation === undefined ? showNew(frame, state, threads, project, said) : showConversation(frame, state, threads, project, conversation.id);
};
state.on("settings", () => show(true));
state.on("service", () => show(true));
state.on("said", () => show(true));
state.on("lists", () => {
  show(false);
  room?.again();
});
state.on("place", () => {
  state.said = null;
  show(false);
  // He picked it: he goes on writing there, even where it was open already.
  (frame.main.querySelector<HTMLElement>("textarea") ?? frame.main.querySelector<HTMLElement>("h1"))?.focus();
});

link.onEvent((event) => {
  if (event.kind !== "service") return;
  state.service = { up: event.up, why: event.why };
  if (event.up) threads.again();
  state.changed("service");
  if (event.up) void (arrived ? state.refresh() : arrive());
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => frame.look());
// What another surface did meanwhile is seen as soon as he looks here.
window.addEventListener("focus", () => void (state.service.up && state.refresh()));

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && frame.sideOpen) {
    frame.showSide(false);
    frame.main.focus();
  }
  if (!(event.ctrlKey || event.metaKey) || document.querySelector("dialog") !== null) return;
  if (event.code === "Comma") {
    event.preventDefault();
    openSettings(state);
  }
  if (event.code === "KeyN" && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    void state.go({ project: state.place.project, session: null });
  }
});

/** The first reading, once the service answers: with nothing kept of where he was, his last conversation is the newest one, wherever he began it. */
let arrived = false;
async function arrive(): Promise<void> {
  arrived = true;
  await state.refresh();
  if (state.control || state.settings.opens_on !== "last_conversation" || state.place.project !== null || state.conversations.is !== "here") return;
  const newest = state.conversations.value.reduce<Conversation | null>((last, each) => (last === null || each.place > last.place ? each : last), null);
  if (newest !== null) await state.go({ project: newest.project, session: newest.id });
}

show(true);
if (state.service.up) await arrive();
