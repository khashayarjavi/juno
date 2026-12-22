import type { InstallResult, PackageChanges, PackageView, ServiceClient } from "../../service/src/index.js";
import type { TuiConfig, Words } from "./config.js";
import type { Lines } from "./lines.js";
import type { Painter } from "./render.js";

/**
 * `/install` and `/extensions` (Phase 2 Increment 2.1 item 7), from the project list and inside a project. Numbered
 * lists only: no package's name is ever typed. Everything it shows and does is the service's (`extensions.*`).
 */

export type At = {
  readonly client: ServiceClient;
  readonly config: TuiConfig;
  readonly painter: Painter;
  readonly write: (line: string) => void;
  readonly lines: Lines;
  /** The project he is in, or null at the project list. */
  readonly project: string | null;
};
type Role = Parameters<Painter["say"]>[0];
type Values = Readonly<Record<string, string | number>>;
/** One thing he may do now: its words, and what doing it asks of the service. */
type Choice = { readonly word: keyof Words; readonly values?: Values; readonly op: string; readonly args: Record<string, unknown>; readonly done: keyof Words };

class Refused extends Error {}

const saying = (at: At) => (role: Role, word: keyof Words, values: Values = {}): void => at.write(at.painter.say(role, word, values));

async function call<T>(at: At, op: string, args: Record<string, unknown>): Promise<T> {
  const answer = await at.client.request(op, args);
  if (answer["ok"] === true) return answer["result"] as T;
  const error = answer["error"] as { message?: unknown } | undefined;
  saying(at)("error", "refused", { why: typeof error?.message === "string" ? error.message : "no reason given" });
  throw new Refused();
}

/** One of `count` numbers, or null to go back. */
async function pick(at: At, count: number): Promise<number | null> {
  for (;;) {
    const typed = ((await at.lines.next()) ?? "").trim();
    if (typed === "") return null;
    const number = /^[0-9]{1,6}$/.test(typed) ? Number(typed) : 0;
    if (number >= 1 && number <= count) return number - 1;
    saying(at)("error", "keys_number", { count });
  }
}

/** The things he may do, numbered; does the one he picks. False when he goes back. */
async function choose(at: At, view: PackageView, choices: readonly Choice[]): Promise<boolean> {
  const say = saying(at);
  choices.forEach(({ word, values = {} }, index) => say("text", word, { number: index + 1, ...values }));
  say("text", "ext_number");
  const chosen = await pick(at, choices.length);
  const choice = chosen === null ? undefined : choices[chosen];
  if (choice === undefined) return false;
  if (choice.op === "extensions.remove") {
    say("park", "ext_remove_sure", { package: view.title });
    if ((await pick(at, 1)) === null) {
      say("text", "ext_kept");
      return true;
    }
  }
  await call(at, choice.op, { package: view.name, ...choice.args });
  say("allow", choice.done, { package: view.title, ...choice.values });
  return true;
}

const turnOn = (at: At, view: PackageView): Choice[] => [
  ...(at.project === null || view.on.here === true ? [] : [{ word: "ext_do_here", op: "extensions.enable", args: { hash: view.hash, project: at.project }, done: "ext_done_here" } as const]),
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

function where(at: At, view: PackageView): string {
  const { everywhere, except, projects } = view.on;
  const words = at.config.words;
  if (everywhere) return except.length === 0 ? words.ext_everywhere : words.ext_except.replace("{projects}", except.join(", "));
  return projects.length === 0 ? words.ext_off : words.ext_only.replace("{projects}", projects.join(", "));
}

/** What it wants, what that means, and what JUNO does not do with it yet. */
function showAsks(at: At, view: PackageView): void {
  const say = saying(at);
  if (view.asks.length === 0) say("dim", "ext_asks_nothing");
  for (const ask of view.asks) say("text", "ext_asks", { ask });
  if (view.asks.length > 0) say("dim", "ext_asks_only");
  if (view.not_yet !== null) say("park", "ext_not_yet", { why: view.not_yet });
}

function showChanges(at: At, changes: PackageChanges): void {
  const say = saying(at);
  const { words, page } = at.config;
  if (changes.moved_from !== null) say("park", "ext_change_moved", { place: changes.moved_from });
  for (const ask of changes.asks_more) say("park", "ext_asks_more", { ask });
  for (const ask of changes.asks_less) say("text", "ext_asks_less", { ask });
  say("text", "ext_change_files", { added: changes.added.length, changed: changes.changed.length, removed: changes.removed.length });
  const files = [...changes.added.map((path) => ({ how: words.ext_new, path })), ...changes.changed.map((path) => ({ how: words.ext_changed, path })), ...changes.removed.map((path) => ({ how: words.ext_gone, path }))];
  for (const { how, path } of files.slice(0, page)) say("dim", "ext_change_file", { how, path });
  if (files.length > page) say("dim", "diff_hidden", { count: files.length - page });
}

/** `/install`: a folder or a zip file picked in Windows (`ask`), or an https address; then whether to turn it on. */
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
    const { outcome, changes } = result;
    const view = at.project === null ? result.package : await call<PackageView>(at, "extensions.show", { package: result.package.name, project: at.project });
    const facts = { package: view.title, kind: view.kind, version: view.version, from: changes?.from ?? "", to: changes?.to ?? "" };
    if (outcome === "repaired") return say("allow", "ext_repaired", facts);
    say(outcome === "waiting" ? "park" : "allow", outcome === "installed" ? "ext_installed" : outcome === "waiting" ? "ext_waiting" : "ext_upgraded", facts);
    if (changes !== null) showChanges(at, changes);
    if (outcome === "waiting") return void (await choose(at, view, decideWaiting(view)));
    showAsks(at, view);
    if (!view.on.anywhere) await choose(at, view, turnOn(at, view));
  } catch (error: unknown) {
    if (!(error instanceof Refused)) throw error;
  }
}

/** `/extensions`: every installed package, where it is on and what it wants; then one of them, and what to do with it. */
export async function manageExtensions(at: At): Promise<void> {
  const say = saying(at);
  try {
    for (;;) {
      const { packages, available } = await call<{ packages: PackageView[]; available: boolean }>(at, "extensions.list", at.project === null ? {} : { project: at.project });
      if (!available) return say("error", "ext_unavailable");
      if (packages.length === 0) return say("text", "ext_empty", { command: Object.entries(at.config.commands).find(([, { action }]) => action === "install")?.[0] ?? "" });
      say("heading", "ext_heading");
      packages.forEach((view, index) => {
        say("text", "ext_line", { number: index + 1, package: view.title, version: view.version, kind: view.kind, where: where(at, view) });
        for (const ask of view.asks) say("dim", "ext_asks", { ask });
        sayTrouble(at.painter, at.write, view);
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

async function one(at: At, view: PackageView): Promise<void> {
  const say = saying(at);
  say("heading", "ext_title", { package: view.title, version: view.version, kind: view.kind, where: where(at, view) });
  if (view.description !== "") say("text", "ext_description", { description: view.description });
  const { place, commit } = view.source;
  say("dim", commit === null ? "ext_source" : "ext_source_commit", { place, commit: commit ?? "" });
  showAsks(at, view);
  sayTrouble(at.painter, at.write, view);
  if (view.waiting !== null) showChanges(at, view.waiting.changes);
  await choose(at, view, [
    ...decideWaiting(view),
    ...(view.damaged === null ? turnOn(at, view) : []),
    ...(view.on.here === true ? [{ word: "ext_do_off_here", op: "extensions.disable", args: { project: at.project }, done: "ext_done_off_here" } as const] : []),
    ...(view.on.anywhere ? [{ word: "ext_do_off", op: "extensions.disable", args: {}, done: "ext_done_off" } as const] : []),
    ...(view.before === null ? [] : [{ word: "ext_do_back", values: { version: view.before }, op: "extensions.back", args: {}, done: "ext_done_back" } as const]),
    { word: "ext_do_remove", op: "extensions.remove", args: {}, done: "ext_done_remove" },
  ]);
}

/** A package JUNO does not use because its content changed, or a version that waits: said wherever packages are. */
function sayTrouble(painter: Painter, write: (line: string) => void, view: PackageView): void {
  if (view.damaged !== null) write(painter.say("error", "ext_damaged", { package: view.title, why: view.damaged }));
  if (view.waiting !== null) write(painter.say("park", "ext_has_waiting", { package: view.title, version: view.waiting.version }));
}

/** As the app opens: only the packages that need the operator, if any. */
export async function sayPackages(client: ServiceClient, painter: Painter, write: (line: string) => void): Promise<void> {
  if (!client.api.operations.includes("extensions.list")) return;
  const listed = await client.request("extensions.list");
  if (listed["ok"] === true) for (const view of (listed["result"] as { packages: PackageView[] }).packages) sayTrouble(painter, write, view);
}
