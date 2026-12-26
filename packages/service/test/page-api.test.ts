import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry, ParameterStore, defineParameter } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import { ROUTER_PARAMETERS, readModelCatalogue } from "../../router/src/index.js";
import { type DraftAnswer, CALLED, type EntryView, SCREENS, SERVICE_PARAMETERS, SERVICE_VIEW_TITLE_CHARACTERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, type ServiceClient, SessionManager, connectService, layerJournal, readTrustLevels, sessionAccess } from "../src/index.js";
import { ScriptEngine, scriptRegistry } from "./index.js";

/**
 * The Service API, what the desktop app needs of the service (Phase 3B, R2; D-1003): text written for a page, a
 * session's title and use in a list, and a park's fix as facts. All of it is added; a client that asks for none of it
 * is answered as before (the other suites of this package).
 */

/** An engine that names one model and picks behind it by a parameter of its own, as `claude-sdk` does (D-543). */
const PICK = defineParameter({ id: "engine.picky.model", type: "enum", values: ["small", "large"], default: "small", scope: ["operator", "project", "session"], governance: "free", hot: false, owner: "picky", doc: "Which model the picky engine asks for." });
class PickyEngine extends ScriptEngine {
  override describe(): ReturnType<ScriptEngine["describe"]> {
    return { ...super.describe(), parameters: [PICK] };
  }
}
let picky: PickyEngine;

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS, PICK]);
type History = { entries: { seq: number; view: EntryView | null }[] };
/** "it becomes" as Farsi writes it, with the zero-width non-joiner between two letters. */
const FARSI = "\u0645\u06cc\u200c\u0634\u0648\u062f";

let dir: string;
let layer: SessionLayer;
let server: ServiceApiServer;
let client: ServiceClient;

async function ok<T = Record<string, unknown>>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await client.request(op, args);
  expect(answer, op).toMatchObject({ ok: true });
  return answer["result"] as T;
}
const session = async (): Promise<string> => (await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model: "script-model" })).id;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-page-"));
  const work = join(dir, "work");
  mkdirSync(join(work, "app"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  const socket = join(dir, "sock", "api.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  const base = [{ layer: "operator" as const, source: "operator.jsonc", values: { [SERVICE_VIEW_TITLE_CHARACTERS.id]: 10 } }];
  const store = new ParameterStore(REGISTRY, base);
  const manager = SessionManager.open({
    journal: layerJournal(layer),
    engines: await scriptRegistry(new ScriptEngine(), (picky = new PickyEngine("picky", { models: ["one"] }))),
    settings: (name, run) => ({ cwd: run.project.path, engine: name, access: sessionAccess(run.project) }),
    registry: REGISTRY,
    base: () => base,
    trust: { levels: () => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]), grants: new GrantStore(TEST_ANCHOR), workspace: work, checkCommand: () => null },
    models: () => readModelCatalogue([{ source: "the test's catalogue", text: JSON.stringify({ schema: 1, models: Object.fromEntries(["script/script-model", "picky/one"].map((key) => [key, { says: "Scripted.", ceiling: "confidential", fallback: [] }])) }) }]),
  });
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
  client = await connectService(socket);
  const draft = await ok<DraftAnswer>("grants.draft", { name: "app", path: join(work, "app"), trust: "edit" });
  await ok("grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
});

afterEach(async () => {
  client.close();
  await server.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the Service API: words for a page (D-1003)", () => {
  // proves R3 and D-249: a page is given what Farsi, an indent and one emoji need, and nothing that hides or reorders
  it("keeps the joiners where they are spelling, and escapes them anywhere else", () => {
    const { page, terminal } = SCREENS;
    expect(page.one(FARSI)).toBe(FARSI);
    expect(terminal.one(FARSI)).toContain("\\u{200c}");
    expect(page.one("\tx")).toBe("\tx");
    expect(page.one("\u{1f469}\u200d\u{1f4bb}")).toBe("\u{1f469}\u200d\u{1f4bb}");
    // Beside a letter with its vowel mark it is spelling; between digits, or beside a sign, it only hides.
    expect(page.one("\u0633\u064e\u200c\u0633")).toBe("\u0633\u064e\u200c\u0633");
    for (const beside of ["\u0661", "\u061c", "\u0600"]) expect(page.one(`${beside}\u200c${beside}`)).toContain("\\u{200c}");
    for (const [hidden, shown] of [["pay\u200cpal", "pay\\u{200c}pal"], ["a\u200db", "a\\u{200d}b"], ["\u0633\u200c", "\u0633\\u{200c}"], ["x\u202egnp.exe", "x\\u{202e}gnp.exe"], ["\u0633\u2067\u0633", "\u0633\\u{2067}\u0633"], ["\u001b[2J", "\\u{1b}[2J"]] as const) expect(page.one(hidden)).toBe(shown);
  });

  // proves the service cannot be held by what a model writes (review of #153): the work grows with the text and not with its
  // square. 400,000 marks take about 10 ms so; looked behind at each place they would take over an hour, and the test's
  // ordinary limit of 5 s ends it on any machine (D-465: nothing here depends on how fast one is).
  it("reads a long run of marks once", () => {
    const marks = "\u0301".repeat(400_000);
    expect(SCREENS.page.one(`${marks}\u0633${marks}\u200c\u0633`)).toBe(`${marks}\u0633${marks}\u200c\u0633`);
  });

  // proves the additive rule: only a client that asks for a page's words is given them, in the history and the stream
  it("gives them in the history and the stream when asked, and a terminal's otherwise", async () => {
    const id = await session();
    const streamed: EntryView[] = [];
    client.onStream((_watch, _entry, view) => void streamed.push(view as EntryView));
    await ok("sessions.watch", { session: id, screen: "page" });
    await ok("sessions.send", { session: id, text: FARSI });
    const said = (history: History): unknown => history.entries.find((entry) => entry.view?.kind === "input")?.view;
    expect(said(await ok<History>("sessions.history", { session: id, screen: "page" }))).toMatchObject({ lines: [FARSI] });
    expect(said(await ok<History>("sessions.history", { session: id }))).toMatchObject({ lines: [SCREENS.terminal.one(FARSI)] });
    expect(streamed.find((view) => view.kind === "input")).toMatchObject({ lines: [FARSI] });
    expect(await client.request("sessions.history", { session: id, screen: "phone" })).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });
});

describe("the Service API: a list's facts about a session (D-1003)", () => {
  // proves R2: the title and what it used are the service's, cut at the parameter's length
  it("gives a session's title, from his first words, and the sum of what its runs reported", async () => {
    const id = await session();
    expect(await ok("sessions.list", { project: "app" })).toMatchObject([{ id, title: null, used: { tokens_in: 0, tokens_out: 0, tokens_cached: 0 } }]);
    await ok("sessions.send", { session: id, text: "\n  edit the long file\nand more" });
    await ok("sessions.send", { session: id, text: "edit a.txt" });
    const [listed] = await ok<{ title: string; used: { tokens_in: number; tokens_out: number } }[]>("sessions.list", { project: "app" });
    expect(listed?.title).toBe("edit the l");
    expect(listed?.used.tokens_in).toBe(20);
    expect(await ok("sessions.show", { session: id })).toMatchObject({ title: "edit the l", used: { tokens_in: 20 } });
    // Its place among all he started, whatever their ids: a list sorts by it.
    const later = [await session(), await session()];
    const places = new Map((await ok<{ id: string; place: number }[]>("sessions.list")).map((each) => [each.id, each.place]));
    expect([id, ...later].map((each) => places.get(each))).toEqual([0, 1, 2]);
  });
});

describe("the Service API: a title is whole, and no longer than its limit (D-1009)", () => {
  // proves D-1009: the cut never leaves a joiner at the end, nor makes more characters than the parameter allows
  it.each<[string, string]>([
    ["abcdefg\u0645\u06cc\u200c\u0634\u0648\u062f", "abcdefg\u0645\u06cc"],
    ["\u202e\u202e\u202e", "\\u{202e}"],
    ["\u200c\nthe next", "the next"],
    // A long run of blanks inside a line is read once: with work that grows with its square this would take over a minute.
    [`a${" ".repeat(400_000)}b`, "a"],
  ])("%j is called %j", async (said, title) => {
    const id = await session();
    await ok("sessions.send", { session: id, text: said });
    expect(await ok("sessions.show", { session: id })).toMatchObject({ title });
  });
});

describe("the Service API: the pick behind an engine's one model (D-1009)", () => {
  type Row = { engine: string; model: string; picks: unknown };
  const on = { project: "app", engine: "picky", model: "one" };

  // proves R2: which models there are behind the name, and which is in force, are the engine's and the service's facts
  it("says what an engine lets him pick, and nothing for one that names its models itself", async () => {
    const rows = await ok<Row[]>("models.list", { project: "app" });
    expect(rows.find(({ engine }) => engine === "picky")?.picks).toEqual({ parameter: PICK.id, values: ["small", "large"], now: "small" });
    expect(rows.find(({ engine }) => engine === "script")?.picks).toBeNull();
    await ok("parameters.set", { scope: "project", target: "app", id: PICK.id, value: "large" });
    expect((await ok<Row[]>("models.list", { project: "app" })).find(({ engine }) => engine === "picky")?.picks).toMatchObject({ now: "large" });
  });

  // proves D-1009: the first run already has the pick; another pick goes on in a new session that has the first one's title
  it("starts a session on a pick, and goes on under the same title on another", async () => {
    const made = await ok<{ id: string }>("sessions.create", { ...on, values: { [PICK.id]: "large" } });
    expect(picky.started.at(-1)?.parameters?.read(PICK)).toBe("large");
    await ok("sessions.send", { session: made.id, text: "hello" });
    const next = await ok<{ id: string; handoff: unknown }>("sessions.switch", { session: made.id, model: "one", values: { [PICK.id]: "small" } });
    expect(next).toMatchObject({ handoff: { from: made.id, to: null }, values: { [PICK.id]: "small" }, effective: { [PICK.id]: { value: "small" } } });
    expect(picky.started.at(-1)?.parameters?.read(PICK)).toBe("small");
    expect(await ok("sessions.show", { session: next.id })).toMatchObject({ title: "hello" });
    // The pick already in force is no switch, as the model already in use is none.
    expect(await client.request("sessions.switch", { session: next.id, model: "one", values: { [PICK.id]: "small" } })).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  // proves the review of #153: a pick he names is the one the next run has, also when the project's changed meanwhile
  it("keeps the pick he names, whatever the project's is by then", async () => {
    const made = await ok<{ id: string }>("sessions.create", on);
    await ok("parameters.set", { scope: "project", target: "app", id: PICK.id, value: "large" });
    const next = await ok<{ values: unknown; handoff: unknown }>("sessions.switch", { session: made.id, model: "one", values: { [PICK.id]: "small" } });
    expect(next).toMatchObject({ handoff: { from: made.id }, values: { [PICK.id]: "small" } });
    expect(picky.started.at(-1)?.parameters?.read(PICK)).toBe("small");
  });

  // proves architecture 5.2: these values have the session's authority and no more, and a wrong one starts nothing
  it("refuses a value of no such pick, and one the session's layer may not set", async () => {
    const before = (await ok<unknown[]>("sessions.list")).length;
    for (const values of [{ [PICK.id]: "huge" }, { "no.such": 1 }, { [ROUTER_PARAMETERS[0]?.id ?? ""]: "picky" }]) expect(await client.request("sessions.create", { ...on, values })).toMatchObject({ ok: false });
    expect(await ok("sessions.list")).toHaveLength(before);
    const made = await ok<{ id: string }>("sessions.create", on);
    expect(await client.request("sessions.switch", { session: made.id, model: "one", values: { [PICK.id]: "huge" } })).toMatchObject({ ok: false });
    expect(await ok("sessions.show", { session: made.id })).toMatchObject({ handoff: { to: null }, values: {} });
  });
});

describe("the Service API: a client is told when the connection ends (D-1003)", () => {
  // proves D-1003: a stopped service is told to every listener once, a late one included
  it("tells each listener once, at once when it already ended", async () => {
    const told: string[] = [];
    const ended = new Promise<void>((resolve) => client.onClose(() => {
      told.push("first");
      resolve();
    }));
    await server.close();
    await ended;
    client.onClose(() => told.push("late"));
    expect(told).toEqual(["first", "late"]);
    expect(await client.request("projects.list")).toMatchObject({ ok: false, error: { code: "closed" } });
  });
});

describe("the Service API: what would allow a parked call, as facts (D-1003)", () => {
  // proves R2 and D-413: the fix says what stopped the call and what he can do; the remedy's words come from the same one
  it("says what stopped it, and the way out", async () => {
    const parked = async (text: string): Promise<unknown> => {
      const id = await session();
      await ok("sessions.send", { session: id, text });
      return (await ok("sessions.show", { session: id }))["fix"];
    };
    expect(await parked("need cc.bash.fixed command=npm test")).toEqual({ what: "command", value: "npm test", way: "trust", level: "build", once: true, always: true });
    expect(await parked("need cc.bash.fixed command=make deploy")).toEqual({ what: "command", value: "make deploy", way: "approve_call", level: null, once: true, always: true });
    expect(await parked("need cc.webfetch url=https://example.com/")).toEqual({ what: "address", value: "https://example.com/", way: "approve_call", level: null, once: true, always: true });
    expect(await parked("need cc.write")).toEqual({ what: "ability", value: "cc.write", way: "renew", level: "edit", once: false, always: false });
    expect(await parked("need cc.bash.fixed cwd=/elsewhere")).toEqual({ what: "folder", value: "/elsewhere", way: "none", level: null, once: false, always: false });
    expect(await parked("hello")).toBeNull();
  });
});

describe("the Service API: what the control room and a conversation's lines need (D-1013)", () => {
  // proves R2 and D-413: what wants him is the service's to say: an answer, a look, or nothing
  it("says what a session wants of him", async () => {
    const wanting = async (text: string): Promise<unknown> => {
      const id = await session();
      await ok("sessions.send", { session: id, text });
      const listed = await ok<{ id: string; wants: unknown; at_work: unknown; doing: unknown }[]>("sessions.list");
      expect(await ok("sessions.show", { session: id })).toMatchObject({ wants: listed.find((each) => each.id === id)?.wants });
      return listed.find((each) => each.id === id);
    };
    expect(await wanting("need cc.write")).toMatchObject({ wants: "answer", at_work: false, doing: null });
    expect(await wanting("no answer")).toMatchObject({ wants: "look", at_work: false, doing: null });
    expect(await wanting("edit a.txt")).toMatchObject({ wants: null, at_work: false, doing: null });
  });

  // proves D-1013: an answer names the tool as the model called it, for every tool of the kernel's own table
  it("names the tool of a capability as the kernel's table does", async () => {
    const table = readFileSync(new URL("../../mediated/src/session.ts", import.meta.url), "utf8");
    expect(Object.fromEntries([...table.matchAll(/^ {2}(\w+): \{ capability: "(cc\.\w+)", fields:/gm)].map(([, tool, capability]) => [capability, tool]))).toEqual(CALLED);
    const id = await session();
    await ok("sessions.send", { session: id, text: "need cc.bash.read command=ls" });
    const { entries } = await ok<History>("sessions.history", { session: id });
    expect(entries.find(({ view }) => view?.kind === "decision")?.view).toMatchObject({ tool: "cc.bash.read", called: "Bash" });
    const other = await session();
    await ok("sessions.send", { session: other, text: "deny" });
    expect((await ok<History>("sessions.history", { session: other })).entries.find(({ view }) => view?.kind === "decision")?.view).not.toHaveProperty("called");
  });

  // proves R3: a path that would read as another is written out for a page, beside the path itself
  it("gives a path's words for a page beside it", async () => {
    const path = join(dir, "work", "a\u202etxt.exe");
    mkdirSync(path);
    await ok("projects.add", { name: "odd", path });
    const shown = join(dir, "work", "a\\u{202e}txt.exe");
    expect((await ok<{ id: string }[]>("projects.list", { screen: "page" })).find(({ id }) => id === "odd")).toMatchObject({ path, shown });
    expect(await ok("projects.find", { path, screen: "page" })).toMatchObject({ project: { path, shown } });
    expect(await ok("projects.show", { project: "odd", screen: "page" })).toMatchObject({ project: { path, shown } });
    expect((await ok<{ id: string }[]>("projects.list")).find(({ id }) => id === "odd")).not.toHaveProperty("shown");
    const id = await session();
    await ok("sessions.send", { session: id, text: "need cc.bash.fixed command=make \u202eyolped" });
    expect(await ok("sessions.show", { session: id, screen: "page" })).toMatchObject({ fix: { value: "make \u202eyolped", shown: "make \\u{202e}yolped" } });
  });
});
