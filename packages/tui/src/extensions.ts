import type { AgentView, Found, InstallResult, PackageChanges, PackageView, ServiceClient, SkillView } from "../../service/src/index.js";
import { type TuiConfig, type Words, commandFor } from "./config.js";
import type { Lines } from "./lines.js";
import { type Painter, shown } from "./render.js";
import { approveTools, isToolServer } from "./tools.js";

/**
 * `/install` and `/extensions` (Phase 2 Increment 2.1 item 7), from the project list and inside a project. Numbered
 * lists only: no package's name is ever typed. Everything it shows and does is the service's (`extensions.*`). `/skill`
 * (Increment 2.2) names a skill for the model, and offers the ones in the project's own folder. A tool server's tools
 * (Increment 2.4) are tools.ts's.
 */

export type At = {
  readonly client: ServiceClient;
  readonly config: TuiConfig;
  readonly painter: Painter;
  readonly write: (line: string) => void;
  readonly lines: Lines;
  /** The project he is in, or null at the project list. */
  readonly project: string | null;
  /** Asks him to approve a draft; null when he did not. */
  readonly approve: (draft: string) => Promise<unknown>;
};
type Role = Parameters<Painter["say"]>[0];
type Values = Readonly<Record<string, string | number>>;
/** One thing he may do now: its words, and what doing it asks of the service. */
type Choice = { readonly word: keyof Words; readonly values?: Values; readonly op: string; readonly args: Record<string, unknown>; readonly done: keyof Words };

export class Refused extends Error {}

export const saying = (at: At) => (role: Role, word: keyof Words, values: Values = {}): void => at.write(at.painter.say(role, word, values));

export async function call<T>(at: At, op: string, args: Record<string, unknown>): Promise<T> {
  const answer = await at.client.request(op, args);
  if (answer["ok"] === true) return answer["result"] as T;
  const error = answer["error"] as { message?: unknown } | undefined;
  saying(at)("error", "refused", { why: typeof error?.message === "string" ? error.message : "no reason given" });
  throw new Refused();
}

/** One of `count` numbers, or null to go back. */
export async function pick(at: At, count: number): Promise<number | null> {
  for (;;) {
    const typed = ((await at.lines.answer(at.config.commands)) ?? "").trim();
    if (typed === "") return null;
    const number = /^[0-9]{1,6}$/.test(typed) ? Number(typed) : 0;
    if (number >= 1 && number <= count) return number - 1;
    saying(at)("error", "keys_number", { count });
  }
}

/** The things he may do, numbered; does the one he picks. False when he goes back. */
async function choose(at: At, view: PackageView, offered: readonly Choice[]): Promise<boolean> {
  const say = saying(at);
  const choices: readonly Choice[] = saidShort(at, view) ? [...offered, { word: "ext_do_show", op: "", args: {}, done: "ext_do_show" }] : offered;
  choices.forEach(({ word, values = {} }, index) => say("text", word, { number: index + 1, ...values }));
  say("text", "ext_number");
  const chosen = await pick(at, choices.length);
  const choice = chosen === null ? undefined : choices[chosen];
  if (choice === undefined) return false;
  if (choice.word === "ext_do_show") {
    showParts(at, view, true);
    showAsks(at, view, true);
    return choose(at, view, offered);
  }
  if (choice.op === "tools.look") {
    await approveTools(at, typeof choice.args["package"] === "string" ? choice.args["package"] : view.name);
    return true;
  }
  if (choice.op === "extensions.remove") {
    say("park", "ext_remove_sure", { package: shown(view) });
    if ((await pick(at, 1)) === null) {
      say("text", "ext_kept");
      return true;
    }
  }
  const after = await call<PackageView | { readonly removed: string }>(at, choice.op, { package: view.name, ...choice.args });
  say("allow", choice.done, { package: shown(view), ...choice.values });
  // What he turned on may be a tool server, or a system that brings some: their tools need his approval in this project (Increment 2.4 item 3).
  const turnedOn = choice.op === "extensions.enable" || (choice.op === "extensions.decide" && choice.args["decision"] === "accept");
  // B-396, P3A-R6: the version before was never on, or not in every place, so the service left it off there: what it is, and whether to turn it on.
  if ((choice.done === "ext_done_back_off" || choice.done === "ext_done_back_some") && "kind" in after) {
    showPackage(at, after);
    return choose(at, after, turnOn(at, after));
  }
  if (turnedOn && "kind" in after) for (const { name } of [after, ...after.parts].filter(({ kind }) => kind === "mcp-server")) await approveTools(at, name);
  return true;
}

const turnOn = (at: At, view: PackageView): Choice[] => [
  ...(at.project === null || (view.on.here === true && !view.parts.some(({ off_in }) => off_in.includes(at.project ?? ""))) ? [] : [{ word: "ext_do_here", op: "extensions.enable", args: { hash: view.hash, project: at.project }, done: "ext_done_here" } as const]),
  ...(view.on.everywhere && view.on.except.length === 0 ? [] : [{ word: "ext_do_all", op: "extensions.enable", args: { hash: view.hash }, done: "ext_done_all" } as const]),
];

const decideWaiting = (view: PackageView): Choice[] => {
  if (view.waiting === null) return [];
  const { hash, version } = view.waiting;
  return [
    { word: "ext_do_accept", values: { version }, op: "extensions.decide", args: { hash, decision: "accept" }, done: "ext_done_accept" },
    { word: "ext_do_refuse", values: { version }, op: "extensions.decide", args: { hash, decision: "refuse" }, done: "ext_done_refuse" },
  ];
};

const goBack = (view: PackageView): Choice[] => {
  if (view.before === null) return [];
  const [word, done] = !view.on.anywhere || view.before_was_on !== false ? (["ext_do_back", "ext_done_back"] as const) : view.before_stays ? (["ext_do_back_some", "ext_done_back_some"] as const) : (["ext_do_back_off", "ext_done_back_off"] as const);
  return [{ word, values: { version: view.before }, op: "extensions.back", args: {}, done }];
};

function where(at: At, view: PackageView): string {
  const { everywhere, except, projects } = view.on;
  const words = at.config.words;
  if (everywhere) return except.length === 0 ? words.ext_everywhere : words.ext_except.replace("{projects}", except.join(", "));
  return projects.length === 0 ? words.ext_off : words.ext_only.replace("{projects}", projects.join(", "));
}

/** What a system brings, and what of it waits for a later JUNO (Phase 2 Increment 2.6). */
function showParts(at: At, view: PackageView, all = false): void {
  const say = saying(at);
  const parts = all ? view.parts : view.parts.slice(0, at.config.page);
  for (const part of parts) {
    say("text", "ext_part", { part: shown(part), version: part.version, kind: part.kind, description: part.description });
    if (part.order !== null) say("dim", "ext_order", part.order);
    if (part.off_in.length > 0) say("park", "ext_part_off", { part: shown(part), projects: part.off_in.join(", "), package: shown(view) });
  }
  if (parts.length < view.parts.length) say("dim", "diff_hidden", { count: view.parts.length - parts.length });
  for (const document of view.documents) say("text", "ext_document", { document: document.title, version: document.version, description: document.description });
  for (const later of view.later) say("dim", "ext_later", later);
}

/** Its asks in at most `asks_lines` lines, the last of them for how many more there are. */
function askLines(at: At, { asks_grouped: asks }: PackageView): readonly string[] {
  return asks.length <= at.config.asks_lines ? asks : asks.slice(0, at.config.asks_lines - 1);
}

/** Whether the screen says less than all of what it brings and wants. */
const saidShort = (at: At, view: PackageView): boolean => view.asks_grouped.length > at.config.asks_lines || view.asks_grouped.length < view.asks.length || view.parts.length > at.config.page;

/** What it wants, what that means, and what JUNO does not do with it yet. */
function showAsks(at: At, view: PackageView, all = false): void {
  const say = saying(at);
  const asks = all ? view.asks : askLines(at, view);
  if (view.asks.length === 0) say("dim", "ext_asks_nothing");
  for (const ask of asks) say("text", "ext_asks", { ask });
  if (!all && asks.length < view.asks_grouped.length) say("text", "ext_asks_left", { count: view.asks_grouped.length - asks.length });
  if (view.asks.length > 0) say("dim", "ext_asks_only");
  showHolds(at, view);
  if (view.not_yet !== null) say("park", "ext_not_yet", { why: view.not_yet });
}

/** What holds the programs of a version here, or that nothing does (P3A-R5; B-1030: of one that waits, too). */
function showHolds(at: At, of: Pick<PackageView, "holds"> | null): void {
  for (const words of of?.holds ?? []) saying(at)("dim", "ext_holds", { words });
}

function showChanges(at: At, changes: PackageChanges): void {
  const say = saying(at);
  const { words, page } = at.config;
  if (changes.moved_from !== null) say("park", "ext_change_moved", { place: changes.moved_from });
  for (const ask of changes.asks_more) say("park", "ext_asks_more", { ask });
  for (const ask of changes.asks_less) say("text", "ext_asks_less", { ask });
  for (const { name, title, kind, from, to } of changes.parts) say("text", from === null ? "ext_change_part_new" : to === null ? "ext_change_part_gone" : "ext_change_part", { part: shown({ name, title }), kind, from: from ?? "", to: to ?? "" });
  say("text", "ext_change_files", { added: changes.added.length, changed: changes.changed.length, removed: changes.removed.length });
  const files = [...changes.added.map((path) => ({ how: words.ext_new, path })), ...changes.changed.map((path) => ({ how: words.ext_changed, path })), ...changes.removed.map((path) => ({ how: words.ext_gone, path }))];
  for (const { how, path } of files.slice(0, page)) say("dim", "ext_change_file", { how, path });
  if (files.length > page) say("dim", "diff_hidden", { count: files.length - page });
}

/** `/install`: a folder or a zip file on this computer (`ask`), or an https address; then whether to turn it on. */
export async function installPackage(at: At, word: string, args: readonly string[], ask: (kind: "folder" | "zip") => Promise<{ readonly upload?: string | null } | null>): Promise<void> {
  const say = saying(at);
  const [first] = args;
  let from: Record<string, unknown>;
  if (first === undefined || (args.length === 1 && first === "zip")) {
    const upload = (await ask(first === undefined ? "folder" : "zip"))?.upload ?? null;
    if (upload === null) return;
    from = { upload };
  } else if (args.length === 1 && /^https:\/\//i.test(first)) from = { address: first };
  else return say("error", "ext_install_usage", { command: word });
  try {
    say("dim", "ext_looking");
    let result = await call<InstallResult>(at, "extensions.install", from);
    while (result.outcome === "choose") {
      const { offer, packages, refused } = result;
      say("text", "ext_choose", { count: packages.length });
      packages.forEach(({ name, kind, description }, index) => say("text", "ext_choice", { number: index + 1, package: name, kind, description }));
      for (const { path, reason } of refused) say("dim", "ext_not_choice", { path, why: reason });
      const chosen = await pick(at, packages.length);
      if (chosen === null) return say("text", "ext_none_installed");
      result = await call<InstallResult>(at, "extensions.install", { offer, path: packages[chosen]?.path ?? "" });
    }
    await settle(at, result);
  } catch (error: unknown) {
    if (!(error instanceof Refused)) throw error;
  }
}

/** What an install did, and what he may do about it now. */
async function settle(at: At, result: Exclude<InstallResult, { readonly outcome: "choose" }>): Promise<void> {
  const say = saying(at);
  const { outcome, changes } = result;
  const view = at.project === null ? result.package : await call<PackageView>(at, "extensions.show", { package: result.package.name, project: at.project });
  const facts = { package: shown(view), kind: view.kind, version: view.version, from: changes?.from ?? "", to: changes?.to ?? "" };
  if (outcome === "repaired") return say("allow", "ext_repaired", facts);
  const waits = changes?.asks_more.length === 0 ? "ext_waiting_changed" : "ext_waiting";
  say(outcome === "waiting" ? "park" : "allow", outcome === "installed" ? "ext_installed" : outcome === "waiting" ? waits : "ext_upgraded", facts);
  if (changes !== null) showChanges(at, changes);
  showHolds(at, view.waiting);
  if (outcome === "waiting") return void (await choose(at, view, decideWaiting(view)));
  showParts(at, view);
  showAsks(at, view);
  if (!view.on.anywhere) await choose(at, view, turnOn(at, view));
}

/**
 * `/skill`: the skills on in this project, and those in its own folder that are not in use as they are now. Picking one
 * that is on answers it with what he wants done; picking one of the folder's installs it and offers to turn it on.
 */
export async function pickSkill(at: At, project: string): Promise<{ readonly skill: string; readonly text: string } | null> {
  const say = saying(at);
  try {
    const { skills } = await call<{ skills: SkillView[] }>(at, "skills.list", { project });
    const { skills: found, refused } = await call<Found>(at, "skills.found", { project });
    if (skills.length + found.length > 0) say("heading", "skill_heading");
    skills.forEach((skill, index) => {
      say("text", "skill_line", { number: index + 1, skill: shown(skill), description: skill.description });
      if (!skill.listed) say("dim", "skill_not_listed");
    });
    found.forEach((skill, index) => say("park", skill.changed ? "skill_found_changed" : "skill_found", { number: skills.length + index + 1, skill: shown(skill), description: skill.description }));
    for (const { path, reason } of refused) say("dim", "skill_refused", { path, why: reason });
    if (skills.length === 0) say("text", "skill_none", { command: commandFor(at.config, "install"), manage: commandFor(at.config, "extensions") });
    if (skills.length + found.length === 0) return null;
    say("text", "ext_number");
    const chosen = await pick(at, skills.length + found.length);
    if (chosen === null) return null;
    const skill = skills[chosen];
    if (skill !== undefined) {
      say("text", "skill_what", { skill: shown(skill) });
      const text = await at.lines.answer(at.config.commands);
      return text === null ? null : { skill: skill.package, text: text.trim() };
    }
    const offered = found[chosen - skills.length];
    if (offered === undefined) return null;
    say("dim", "ext_looking");
    const result = await call<InstallResult>(at, "extensions.install", { project, path: offered.path, hash: offered.hash });
    if (result.outcome !== "choose") await settle(at, result);
  } catch (error: unknown) {
    if (!(error instanceof Refused)) throw error;
  }
  return null;
}

/**
 * `/agent` (Phase 2 Increment 2.3): the agents on in this project, and, while he works as one, going on without. Answers
 * the one he picks (`agent` null: none), and whether it brings its own model; null when he goes back.
 */
export async function pickAgent(at: At, project: string, current: string | null): Promise<{ readonly agent: string | null; readonly model: boolean } | null> {
  const say = saying(at);
  try {
    const { agents } = await call<{ agents: AgentView[] }>(at, "agents.list", { project });
    if (agents.length === 0) say("text", "agent_none", { command: commandFor(at.config, "install"), manage: commandFor(at.config, "extensions") });
    else say("heading", "agent_heading");
    const usable = agents.filter(({ refusal }) => refusal === null);
    usable.forEach((agent, index) => {
      say("text", "agent_line", { number: index + 1, agent: shown(agent), role: agent.role });
      if (agent.prefers !== null) say("dim", "agent_model", { ...agent.prefers, command: commandFor(at.config, "model") });
      if (agent.tools !== null) say("dim", agent.tools.length === 0 ? "agent_no_tools" : "agent_tools", { tools: agent.tools.join(", ") });
    });
    for (const agent of agents) if (agent.refusal !== null) say("dim", "agent_refused", { agent: shown(agent), why: agent.refusal });
    const choices = [...usable.map((agent) => ({ agent: agent.package, model: agent.prefers !== null })), ...(current === null ? [] : [{ agent: null, model: false }])];
    if (current !== null) say("text", "agent_leave", { number: choices.length });
    if (choices.length === 0) return null;
    say("text", "ext_number");
    const chosen = await pick(at, choices.length);
    return chosen === null ? null : (choices[chosen] ?? null);
  } catch (error: unknown) {
    if (!(error instanceof Refused)) throw error;
    return null;
  }
}

/** `/extensions`: every installed package on one line, with where it is on; then one of them, and what to do with it. */
export async function manageExtensions(at: At): Promise<void> {
  const say = saying(at);
  try {
    for (;;) {
      const { packages, available } = await call<{ packages: PackageView[]; available: boolean }>(at, "extensions.list", at.project === null ? {} : { project: at.project });
      if (!available) return say("error", "ext_unavailable");
      if (packages.length === 0) return say("text", "ext_empty", { command: commandFor(at.config, "install") });
      say("heading", "ext_heading");
      packages.forEach((view, index) => {
        const [role, word] = view.damaged !== null ? (["error", "ext_line_damaged"] as const) : view.waiting !== null ? (["park", "ext_line_waiting"] as const) : (["text", "ext_line"] as const);
        say(role, word, { number: index + 1, package: shown(view), version: view.version, kind: view.kind, where: where(at, view), waiting: view.waiting?.version ?? "" });
      });
      say("text", "ext_number");
      const chosen = await pick(at, packages.length);
      const view = chosen === null ? undefined : packages[chosen];
      if (view === undefined) return;
      try {
        await one(at, view);
      } catch (error: unknown) {
        if (!(error instanceof Refused)) throw error;
      }
    }
  } catch (error: unknown) {
    if (!(error instanceof Refused)) throw error;
  }
}

/** What a package is: where it is on and comes from, what it brings and what it wants. */
function showPackage(at: At, view: PackageView): void {
  const say = saying(at);
  say("heading", "ext_title", { package: shown(view), version: view.version, kind: view.kind, where: where(at, view) });
  if (view.description !== "") say("text", "ext_description", { description: view.description });
  const { place, commit } = view.source;
  say("dim", commit === null ? "ext_source" : "ext_source_commit", { place, commit: commit ?? "" });
  showParts(at, view);
  showAsks(at, view);
}

async function one(at: At, view: PackageView): Promise<void> {
  const say = saying(at);
  showPackage(at, view);
  if (view.order !== null) say("dim", "ext_order", view.order);
  sayTrouble(at.painter, at.write, view);
  if (view.waiting !== null) showChanges(at, view.waiting.changes);
  showHolds(at, view.waiting);
  const servers: Choice[] = [];
  for (const part of view.parts) if (part.kind === "mcp-server" && (await isToolServer(at, part.name))) servers.push({ word: "ext_do_tools_of", values: { part: shown(part) }, op: "tools.look", args: { package: part.name }, done: "ext_do_tools" });
  await choose(at, view, [
    ...decideWaiting(view),
    ...(view.damaged === null ? turnOn(at, view) : []),
    ...((await isToolServer(at, view.name)) ? [{ word: "ext_do_tools", op: "tools.look", args: {}, done: "ext_do_tools" } as const] : []),
    ...servers,
    ...(view.on.here === true ? [{ word: "ext_do_off_here", op: "extensions.disable", args: { project: at.project }, done: "ext_done_off_here" } as const] : []),
    ...(view.on.anywhere ? [{ word: "ext_do_off", op: "extensions.disable", args: {}, done: "ext_done_off" } as const] : []),
    ...goBack(view),
    { word: "ext_do_remove", op: "extensions.remove", args: {}, done: "ext_done_remove" },
  ]);
}

/** A package JUNO does not use because its content changed, or a version that waits: said wherever packages are. */
function sayTrouble(painter: Painter, write: (line: string) => void, view: PackageView): void {
  if (view.damaged !== null) write(painter.say("error", "ext_damaged", { package: shown(view), why: view.damaged }));
  if (view.waiting !== null) write(painter.say("park", "ext_has_waiting", { package: shown(view), version: view.waiting.version }));
}

/** As a project opens: only the packages that need the operator, if any, and that its folder holds skills not in use. */
export async function sayPackages(client: ServiceClient, project: string | null, config: TuiConfig, painter: Painter, write: (line: string) => void): Promise<void> {
  if (!client.api.operations.includes("extensions.list")) return;
  const listed = await client.request("extensions.list");
  if (listed["ok"] === true) for (const view of (listed["result"] as { packages: PackageView[] }).packages) sayTrouble(painter, write, view);
  if (project === null || !client.api.operations.includes("skills.found")) return;
  const found = await client.request("skills.found", { project });
  const count = found["ok"] === true ? (found["result"] as Found).skills.length : 0;
  if (count > 0) write(painter.say("park", "skill_offer", { count, command: commandFor(config, "skill") }));
}
