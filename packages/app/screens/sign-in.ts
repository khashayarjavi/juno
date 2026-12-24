import { type Opened, dialog } from "./dialog.js";
import { type Child, fill, h } from "./dom.js";
import { Refused } from "./link.js";
import { button, problem, waiting } from "./parts.js";
import type { State } from "./state.js";

/**
 * Claude's own sign-in (D-1020): he opens the page it names, and pastes the code that page gives. Claude Code keeps the
 * sign-in; this page sees an address and hands in a code. Closing the window leaves the sign-in where it is: opening it
 * again goes on with it.
 */
export function openSignIn(state: State, done: () => void): Opened {
  const { words, link } = state;
  const holder = h("div", { class: "keys" });
  const said = h("div", { aria: { live: "polite" } });
  let open = true;

  const steps = (address: string): void => {
    const field = h("input", { type: "password", id: "code", autocomplete: "off", spellcheck: "false", dir: "ltr", on: { input: () => void (give.disabled = field.value.trim() === ""), keydown: (event) => void (event.key === "Enter" && give.click()) } });
    const give = button("main", words.say("claude.go"), () => {
      const code = field.value.trim();
      [field.value, give.disabled] = ["", true];
      if (code === "") return;
      fill(said, h("p", { class: "status", role: "status" }, h("span", { class: "pulse" }), words.say("claude.checking")));
      link.ask("app.claude_code", { code }).catch(trouble);
    }, { disabled: true });
    const page = button("plain", words.say("claude.page"), () => void link.ask("app.open_link", { address }).then(() => field.focus(), trouble), { icon: "link" });
    fill(
      holder,
      h("ol", { class: "steps" }, h("li", {}, h("p", {}, words.say("claude.open")), page), h("li", {}, h("label", { for: "code" }, words.say("claude.paste")), field, h("p", { class: "caption" }, words.say("claude.kept")))),
      said,
      h("div", { class: "actions" }, give),
    );
    page.focus();
  };
  const trouble = (error: unknown): void => {
    if (!(error instanceof Refused)) throw error;
    fill(said, problem(words, error));
  };
  const begin = (why: Child = null): void => {
    fill(holder, why, why === null ? waiting(words.text("loading"), ["line", "short", "line"]) : h("div", { class: "actions" }, button("main", words.say("claude.again"), () => begin())));
    if (why !== null) return;
    link.ask("app.claude_sign_in").then(
      () => {
        if (open) opened.close();
        done();
      },
      (error: unknown) => {
        if (!(error instanceof Refused)) throw error;
        if (open) begin(problem(words, new Refused({ code: "sign_in", message: error.message })));
      },
    );
  };
  const deaf = link.onEvent((event) => {
    if (event.kind === "sign_in") steps(event.address);
  });
  const opened = dialog(words, words.text("claude.sign_in"), [holder], {
    closed: () => {
      open = false;
      deaf();
    },
  });
  begin();
  return opened;
}
