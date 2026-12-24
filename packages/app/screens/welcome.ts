import { fill, h } from "./dom.js";
import type { Frame } from "./frame.js";
import { icon, orbit } from "./icons.js";
import { openKeys } from "./keys.js";
import { type ButtonLook, button, notice, problem, waiting } from "./parts.js";
import { openSignIn } from "./sign-in.js";
import type { State } from "./state.js";

/** The screen with no project to show: the service is away, the answer is on its way, or this is his first start. */
export function showWelcome(frame: Frame, state: State): void {
  const { words, projects, service, said } = state;
  const bar = h("header", { class: "bar" }, frame.menu());
  if (!service.up && service.why === null) {
    fill(frame.main, bar, h("div", { class: "late" }, notice(orbit(1, "orbit large"), words.say("service.starting"), words.say("service.starting.says"))));
    return;
  }
  if (!service.up) {
    fill(frame.main, bar, notice(icon("alert"), words.say("service.away"), words.say("service.away.says"), h("p", { class: "status", role: "status" }, h("span", { class: "pulse" }), words.say("service.trying"))), service.why !== null && h("details", { class: "why" }, h("summary", {}, words.say("why")), h("p", { dir: "auto" }, service.why)));
    return;
  }
  if (projects.is === "waiting") return fill(frame.main, bar, h("div", { class: "column" }, waiting(words.text("loading"), ["title", "line", "line", "short"])));
  if (projects.is === "lost") return fill(frame.main, bar, h("div", { class: "column" }, problem(words, projects.error)));
  // First what does the work: without it a folder is of no use. Whether he has one is the service's and Claude's own word.
  if (state.ais === null) void state.readAis();
  if (state.ais === null || state.ais.is === "waiting") return fill(frame.main, bar, h("div", { class: "column" }, waiting(words.text("loading"), ["title", "line", "line", "short"])));
  const { claude, keys, usable } = state.ais.is === "here" ? state.ais.value : { claude: null, keys: true, usable: true };
  if (!state.aisLater && !keys && (claude === false || (claude === null && !usable))) {
    const again = (): void => void state.readAis();
    const free = (look: ButtonLook): HTMLButtonElement => button(look, words.say("ais.free"), () => openKeys(state).element.addEventListener("close", again), { icon: "key" });
    const later = button("quiet", words.say("ais.later"), () => {
      state.aisLater = true;
      showWelcome(frame, state);
    });
    fill(frame.main, bar, notice(orbit(0, "orbit large"), words.say("ais"), words.say(claude === null ? "ais.says.free" : "ais.says"), ...(claude === null ? [free("main")] : [button("main", words.say("claude.sign_in"), () => void openSignIn(state, again)), free("plain")]), later));
    return;
  }
  fill(frame.main, bar, notice(orbit(0, "orbit large"), words.say("welcome"), words.say("welcome.says"), button("main", words.say("project.first"), () => void frame.addProject(), { icon: "folder" }), said !== null && ("key" in said ? h("p", { class: "soft", role: "status" }, words.say(said.key)) : problem(words, said.error))));
}
