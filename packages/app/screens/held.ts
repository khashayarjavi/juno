import type { ShownDraft } from "../src/bridge.js";
import { type Child, fill, h } from "./dom.js";
import { icon } from "./icons.js";
import { Refused } from "./link.js";
import { button, problem } from "./parts.js";
import { approve } from "./projects.js";
import type { Project, State } from "./state.js";
import type { Detail } from "./threads.js";

/**
 * A conversation that waits for him: what it wants, in plain words, and what he can do about it. Every fact is THE fix the
 * service gives (`sessions.show`, D-1003); the card only says it. An approval is the platform's, after his click (R4).
 * `among`: where several stand together, whose it is, and what to do once an approval he was asked for is settled.
 */
export function heldCard(state: State, project: Project, detail: Detail, stop: () => void, among?: { readonly header: Child; readonly done: () => void }): HTMLElement {
  const { words, link } = state;
  const { fix } = detail;
  const said = h("div", { aria: { live: "polite" } });
  const card = h("section", { class: "held", aria: { label: words.text("held") } });
  const busy = (on: boolean): void => {
    card.ariaBusy = String(on);
    card.querySelectorAll("button").forEach((each) => void (each.disabled = on));
  };

  /** Asks for the approval, and lets the conversation go on with it. */
  const allow = async (draft: () => Promise<ShownDraft>): Promise<void> => {
    busy(true);
    fill(said);
    try {
      const approved = await approve(state, await draft());
      if (approved === null) fill(said, h("p", { class: "soft" }, words.say("held.not_approved")));
      else await link.ask("queue.decide", { session: detail.id, decision: "resume", grants: [approved.grant] });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      fill(said, problem(words, error));
    } finally {
      busy(false);
      among?.done();
    }
  };
  // A renewal names no level, so what he always allows here stays (D-764).
  const signed = (level: string | null) => (): Promise<ShownDraft> => link.ask<ShownDraft>("grants.draft", { project: project.id, ...(level === null ? {} : { trust: level }) });
  /** The call is not done, the model is told so, and the work goes on. */
  const decline = async (): Promise<void> => {
    busy(true);
    try {
      await link.ask("queue.decide", { session: detail.id, decision: "decline" });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      fill(said, problem(words, error));
    } finally {
      busy(false);
      among?.done();
    }
  };

  const value = fix?.value ?? null;
  const what = fix === null ? words.say("held.unknown") : fix.what === "ability" ? words.say(words.has(`ability.${value ?? ""}`) ? `ability.${value ?? ""}` : "ability.other", { ability: fix.shown ?? value ?? "" }) : words.say(`held.${fix.what}`);
  const remedy = fix === null ? "held.way.unknown" : fix.way === "none" && fix.what === "ability" ? "held.way.unknown" : fix.way === "approve_call" && fix.always ? "held.way.exactly" : `held.way.${fix.way}`;
  const level = fix?.level ?? null;
  const exactly = (always: boolean) => (): Promise<ShownDraft> => link.ask<ShownDraft>("tools.draft_call", { session: detail.id, ...(always ? { always } : {}) });
  // The first of them is the main one.
  const ways: [string, () => void, icon?: "library"][] = [];
  if (fix !== null) {
    if (fix.way === "trust" && level !== null) ways.push(["held.allow", () => void allow(signed(level))]);
    if (fix.way === "renew") ways.push(["held.renew", () => void allow(signed(null))]);
    if (fix.once) ways.push(["held.allow_once", () => void allow(exactly(false))]);
    if (fix.always) ways.push(["held.allow_always", () => void allow(exactly(true))]);
    if (fix.way === "new_session") ways.push(["library", () => state.openLibrary(), "library"]);
  }
  if (detail.offer?.decisions.includes("decline") === true) ways.push(["held.decline", () => void decline()]);
  fill(
    card,
    among?.header ?? h("header", {}, icon("hand"), h("h2", {}, words.say("held"))),
    h("p", { class: "strong" }, what),
    value !== null && fix?.what !== "ability" && fix?.what !== "tools" && h("pre", { dir: "ltr", tabindex: 0 }, h("code", {}, fix?.shown ?? value)),
    h("p", { class: "soft" }, words.say(remedy, { project: project.name, level: level === null ? "" : words.has(`trust.${level}`) ? words.text(`trust.${level}`) : level })),
    said,
    h("div", { class: "actions" }, ...ways.map(([name, act, sign], at) => button(at === 0 ? "main" : "plain", words.say(name), act, sign === undefined ? undefined : { icon: sign })), button(ways.length === 0 ? "main" : "plain", words.say("held.stop"), stop)),
  );
  return card;
}
