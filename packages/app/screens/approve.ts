import type { ApprovalAnswer, AskedApproval, BridgePort } from "../src/bridge.js";
import { add, fill, h } from "./dom.js";
import { orbit } from "./icons.js";
import { look } from "./look.js";
import { button } from "./parts.js";
import { Words } from "./words.js";

/**
 * The approval's own window (R4; D-1018): what he approves, whole, and his yes or no. The app's page has no way in here:
 * this page is told one thing by the app's own side, and says one thing back. Closing the window is a no.
 */
const { juno } = window as unknown as { readonly juno: BridgePort };

juno.listen((text) => {
  const { draft, settings, languages, pause } = JSON.parse(text) as AskedApproval;
  const words = new Words(languages, settings.language, navigator.languages);
  look(settings, words);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => look(settings, words));

  let said = false;
  const say = (approved: boolean): void => {
    if (said) return;
    said = true;
    juno.send(JSON.stringify({ approved } satisfies ApprovalAnswer));
    // The system asks him now, or JUNO signs: the window goes once that is over.
    if (approved) fill(actions, h("p", { class: "status", role: "status" }, h("span", { class: "pulse" }), words.say(`approve.now.${way}`)));
  };
  const way = draft.approval ?? "other";
  const no = button("plain", words.say("approve.no"), () => say(false));
  const yes = button("main", words.say("approve.yes"), () => say(true), { disabled: true });
  const actions = h("div", { class: "actions" }, no, yes);
  document.title = words.text("approve");
  add(document.body, [
    h(
      "main",
      { class: "approval", aria: { labelledby: "asks" } },
      h("header", {}, orbit(0), h("div", {}, h("h1", { id: "asks" }, words.say("approve")), h("p", { class: "strong" }, h("bdi", {}, draft.project.name)), h("p", { class: "caption" }, h("code", { dir: "ltr" }, draft.project.path)))),
      // His language's short words for the level; the service's own, whole, stand beneath, and those are what he approves.
      words.has(`trust.${draft.trust}`) && h("p", { class: "short" }, words.say("approve.trust", { level: words.text(`trust.${draft.trust}`) })),
      h("div", { class: "whole", tabindex: 0, role: "group", aria: { label: words.text("approve.whole") } }, h("ul", {}, draft.says.map((line) => h("li", { dir: "auto" }, line)))),
      h("footer", {}, h("p", { class: "soft" }, words.say(`approve.then.${way}`)), actions),
    ),
  ]);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") say(false);
  });
  // The safe answer has the keyboard, and a click that was meant for the page beneath finds no Approve to press.
  no.focus();
  setTimeout(() => void (yes.disabled = false), pause * 1000);
});
