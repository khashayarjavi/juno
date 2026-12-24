import type { BridgePort, Opened } from "../src/bridge.js";
import { Frame } from "./frame.js";
import { Link } from "./link.js";
import { openSettings } from "./settings.js";
import { State } from "./state.js";
import { showWelcome } from "./welcome.js";

/** The page's start: it knows the bridge, and nothing of the shell that shows it (R1). */
const link = new Link((window as unknown as { readonly juno: BridgePort }).juno);
const state = new State(link, await link.ask<Opened>("app.open"));
const frame = new Frame(state);
const show = (): void => showWelcome(frame, state);
for (const part of ["settings", "service", "lists", "place"] as const) state.on(part, show);

link.onEvent((event) => {
  if (event.kind !== "service") return;
  state.service = { up: event.up, why: event.why };
  state.changed("service");
  if (event.up) void state.refresh();
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => state.changed("settings"));

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && frame.sideOpen) {
    frame.showSide(false);
    frame.main.focus();
  }
  if ((event.ctrlKey || event.metaKey) && event.key === "," && document.querySelector("dialog") === null) {
    event.preventDefault();
    openSettings(state);
  }
});

show();
if (state.service.up) await state.refresh();
