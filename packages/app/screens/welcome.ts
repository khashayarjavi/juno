import { fill, h } from "./dom.js";
import type { Frame } from "./frame.js";
import { icon, orbit } from "./icons.js";
import { button, notice, problem, waiting } from "./parts.js";
import type { State } from "./state.js";

/** The screen with no project to show: the service is away, the answer is on its way, or this is his first start. */
export function showWelcome(frame: Frame, state: State): void {
  const { words, projects, service, said } = state;
  const bar = h("header", { class: "bar" }, frame.menu());
  if (!service.up) {
    fill(frame.main, bar, notice(icon("alert"), words.say("service.away"), words.say("service.away.says"), h("p", { class: "status", role: "status" }, h("span", { class: "pulse" }), words.say("service.trying"))), service.why !== null && h("details", { class: "why" }, h("summary", {}, words.say("why")), h("p", { dir: "auto" }, service.why)));
    return;
  }
  if (projects.is === "waiting") return fill(frame.main, bar, h("div", { class: "column" }, waiting(words.text("loading"), ["title", "line", "line", "short"])));
  if (projects.is === "lost") return fill(frame.main, bar, h("div", { class: "column" }, problem(words, projects.error)));
  fill(frame.main, bar, notice(orbit(0, "orbit large"), words.say("welcome"), words.say("welcome.says"), button("main", words.say("project.first"), () => void frame.addProject(), { icon: "folder" }), said !== null && ("key" in said ? h("p", { class: "soft", role: "status" }, words.say(said.key)) : problem(words, said.error))));
}
