import { fill, h } from "./dom.js";
import { icon, orbit } from "./icons.js";
import { iconButton, notice, problem, waiting } from "./parts.js";
import type { Frame } from "./frame.js";
import type { State } from "./state.js";

/** The screen with no conversation open: what is on its way, what is missing, or what to pick. */
export function showWelcome(frame: Frame, state: State): void {
  const { words, projects, service } = state;
  const menu = iconButton("menu", words.text("side.open"), () => frame.showSide(true), { class: "narrow-only" });
  const bar = h("header", { class: "bar" }, menu);
  if (!service.up) {
    fill(frame.main, bar, notice(icon("alert"), words.say("service.away"), words.say("service.away.says"), h("p", { class: "status", role: "status" }, h("span", { class: "pulse" }), words.say("service.trying"))), service.why !== null && h("details", { class: "why" }, h("summary", {}, words.say("why")), h("p", { dir: "auto" }, service.why)));
    return;
  }
  if (projects.is === "waiting") fill(frame.main, bar, h("div", { class: "column" }, waiting(words.text("loading"), ["title", "line", "line", "short"])));
  else if (projects.is === "lost") fill(frame.main, bar, h("div", { class: "column" }, problem(words, projects.error)));
  else if (projects.value.length === 0) fill(frame.main, bar, notice(orbit(0, "orbit large"), words.say("welcome.none"), words.say("welcome.none.says")));
  else fill(frame.main, bar, notice(orbit(0, "orbit large"), words.say("welcome.pick"), words.say("welcome.pick.says")));
}
