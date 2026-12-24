import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { type DraftAnswer, type EntryView, SCREENS, SERVICE_PARAMETERS, SERVICE_VIEW_TITLE_CHARACTERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, type ServiceClient, SessionManager, connectService, layerJournal, readTrustLevels, sessionAccess } from "../src/index.js";
import { ScriptEngine, scriptModels, scriptRegistry } from "./index.js";

/**
 * Service API 1.16, what the desktop app needs of the service (Phase 3B, R2; D-1003): text written for a page, a
 * session's title and use in a list, and a park's fix as facts. All of it is added; a client that asks for none of it
 * is answered as before (the other suites of this package).
 */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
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
    engines: await scriptRegistry(new ScriptEngine()),
    settings: (name, run) => ({ cwd: run.project.path, engine: name, access: sessionAccess(run.project) }),
    registry: REGISTRY,
    base: () => base,
    trust: { levels: () => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]), grants: new GrantStore(TEST_ANCHOR), workspace: work, checkCommand: () => null },
    models: scriptModels("confidential"),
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

describe("Service API 1.16: words for a page (D-1003)", () => {
  // proves R3 and D-249: a page is given what Farsi, an indent and one emoji need, and nothing that hides or reorders
  it("keeps the joiners where they are spelling, and escapes them anywhere else", () => {
    const { page, terminal } = SCREENS;
    expect(page.one(FARSI)).toBe(FARSI);
    expect(terminal.one(FARSI)).toContain("\\u{200c}");
    expect(page.one("\tx")).toBe("\tx");
    expect(page.one("\u{1f469}\u200d\u{1f4bb}")).toBe("\u{1f469}\u200d\u{1f4bb}");
    for (const [hidden, shown] of [["pay\u200cpal", "pay\\u{200c}pal"], ["a\u200db", "a\\u{200d}b"], ["\u0633\u200c", "\u0633\\u{200c}"], ["x\u202egnp.exe", "x\\u{202e}gnp.exe"], ["\u0633\u2067\u0633", "\u0633\\u{2067}\u0633"], ["\u001b[2J", "\\u{1b}[2J"]] as const) expect(page.one(hidden)).toBe(shown);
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

describe("Service API 1.16: a list's facts about a session (D-1003)", () => {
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

describe("Service API 1.16: a client is told when the connection ends (D-1003)", () => {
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

describe("Service API 1.16: what would allow a parked call, as facts (D-1003)", () => {
  // proves R2 and D-413: the fix says what stopped the call and what he can do; the remedy's words come from the same one
  it("says what stopped it, and the way out", async () => {
    const parked = async (text: string): Promise<unknown> => {
      const id = await session();
      await ok("sessions.send", { session: id, text });
      return (await ok("sessions.show", { session: id }))["fix"];
    };
    expect(await parked("need cc.bash.fixed command=npm test")).toEqual({ what: "command", value: "npm test", way: "trust", level: "build" });
    expect(await parked("need cc.bash.fixed command=make deploy")).toEqual({ what: "command", value: "make deploy", way: "list", level: null });
    expect(await parked("need cc.write")).toEqual({ what: "ability", value: "cc.write", way: "renew", level: "edit" });
    expect(await parked("need cc.bash.fixed cwd=/elsewhere")).toEqual({ what: "folder", value: "/elsewhere", way: "none", level: null });
    expect(await parked("hello")).toBeNull();
  });
});
