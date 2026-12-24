import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SERVICE_OPERATIONS } from "../../service/src/index.js";
import { APP_OPERATIONS, type AppFiles, type BridgeEvent, BridgeHost, SCREEN_OPERATIONS, Settings, loadLanguages, runDesktop, webAddress } from "../src/index.js";
import { Stage } from "./stage.js";

/** Phase 3B Increment 3B.1: the bridge against JUNO's real service (D-1004). */

type Answer = { readonly id: number; readonly ok: boolean; readonly result?: Record<string, unknown>; readonly error?: { readonly code: string; readonly message: string } };

let stage: Stage;
let host: BridgeHost;
let said: string[];
let events: BridgeEvent[];
let waiting: Map<number, (answer: Answer) => void>;
let opened: string[];
let approve: (draft: { readonly signing_bytes: string }) => string | null | Promise<string | null>;
let folder: string | null;
let file: string | null;
let taken: (readonly [string, string])[];
/** What the host asked to be called back for, instead of a clock. */
let later: (() => void)[];
let next = 1;

const files: AppFiles = { read: () => null, write: () => undefined };
const heardEvent = (): Promise<void> => new Promise((resolve) => (wake = resolve));
let wake: () => void = () => undefined;

function ask(op: string, args?: unknown, bridge = 1): Promise<Answer> {
  const id = next++;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    void host.heard(JSON.stringify({ bridge, id, op, ...(args === undefined ? {} : { args }) }));
  });
}

beforeEach(async () => {
  stage = new Stage();
  await stage.up();
  said = [];
  events = [];
  waiting = new Map();
  opened = [];
  later = [];
  folder = null;
  file = null;
  taken = [];
  approve = () => null;
  host = new BridgeHost({
    connect: stage.connect,
    settings: new Settings({ settings: "app.jsonc", place: "place.json" }, files),
    languages: loadLanguages(),
    driver: { openLink: (address) => Promise.resolve(void opened.push(address)), pickFolder: () => Promise.resolve(folder), pickFile: (kind) => Promise.resolve(kind.endings.includes("zip") ? file : null) },
    approve: (draft) => Promise.resolve(approve(draft)),
    take: (kind, place) => Promise.resolve(void taken.push([kind, place])).then(() => "u1"),
    after: (_seconds, call) => {
      later.push(call);
      return () => undefined;
    },
    send: (text) => {
      said.push(text);
      const message = JSON.parse(text) as Answer & { readonly event?: BridgeEvent };
      if (message.event !== undefined) {
        events.push(message.event);
        wake();
      } else waiting.get(message.id)?.(message);
    },
  });
});

afterEach(async () => {
  host.close();
  await stage.close();
});

describe("the bridge (R1; D-1004)", () => {
  // proves R1: what a page may ask for is a list, each a real operation of the service's, and nothing else passes
  it("passes on the listed operations and no other", async () => {
    for (const op of SCREEN_OPERATIONS) expect(SERVICE_OPERATIONS, op).toContain(op);
    for (const op of ["grants.sign", "grants.held", "projects.add", "projects.find", "service.stop", "app.nothing", "", "__proto__", "constructor"]) expect(await ask(op, {}), op).toMatchObject({ ok: false, error: { code: "bad_request" } });
    expect(await ask("projects.list")).toMatchObject({ ok: true, result: [] });
  });

  // proves R1: a page of another major version is told so, and is not half understood
  it("refuses another major version", async () => {
    expect(await ask("projects.list", {}, 2)).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  // proves R3: whatever text comes from the page, the bridge stands and goes on answering
  it("answers or leaves anything it is told", async () => {
    for (const text of ["", "{", "null", "[]", "7", '{"bridge":1}', '{"bridge":1,"id":"1","op":"app.open"}', '{"bridge":1,"id":1,"op":"app.open","args":[]}', '{"bridge":1,"id":1,"op":"app.open","more":1}']) await host.heard(text);
    expect(said).toEqual([]);
    for (const op of APP_OPERATIONS) if (op !== "app.pick_folder") expect(await ask(op, { stray: 1 }), op).toMatchObject({ ok: false, error: { code: "bad_request" } });
    expect(await ask("projects.show", { project: "../../etc" })).toMatchObject({ ok: false });
    expect(await ask("projects.list")).toMatchObject({ ok: true });
  });

  // proves B-1018 and R3: a page names no place on the disk: it asks for the system's window, and hears an id or nothing
  it("takes in only the folder or file he picked", async () => {
    expect(await ask("app.pick_package", { kind: "folder" })).toMatchObject({ ok: true, result: { upload: null } });
    expect(taken).toEqual([]);
    [folder, file] = ["/picked/tools", "/picked/tools.zip"];
    expect((await ask("app.pick_package", { kind: "folder" })).result).toEqual({ upload: "u1" });
    expect((await ask("app.pick_package", { kind: "zip" })).result).toEqual({ upload: "u1" });
    expect(taken).toEqual([["folder", "/picked/tools"], ["zip", "/picked/tools.zip"]]);
    for (const args of [{}, { kind: "git" }, { kind: "folder", place: "/etc" }]) expect(await ask("app.pick_package", args)).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  // proves R2: the service's own refusal reaches the page unchanged
  it("gives the service's refusal as the service says it", async () => {
    const direct = await stage.as(async () => (await (await stage.connect()).request("projects.show", { project: "none" }))["error"]);
    expect((await ask("projects.show", { project: "none" })).error).toEqual(direct);
  });

  // proves D-1003 and D-1004: a watched conversation comes as it happens, its text written for a page
  it("streams a conversation, with Farsi whole", async () => {
    const farsi = "\u0645\u06cc\u200c\u0634\u0648\u062f";
    stage.engine.otherwise = (say) => {
      say({ type: "text", text: farsi });
      return "ended";
    };
    const session = await stage.conversation(await stage.project("shop"));
    expect(await ask("sessions.watch", { session })).toMatchObject({ ok: true });
    expect(await ask("sessions.send", { session, text: "hello" })).toMatchObject({ ok: true });
    const texts = events.flatMap((event) => (event.kind === "entry" && (event.view as { kind?: string } | null)?.kind === "text" ? [(event.view as unknown as { lines: string[] }).lines] : []));
    expect(texts).toEqual([[farsi]]);
  });

  // proves D-1004: the page is told when the service goes and when it is back, and the bridge goes back by itself
  it("tells the page when the service goes, and reaches it again", async () => {
    await ask("projects.list");
    const gone = heardEvent();
    await stage.down();
    await gone;
    expect(events).toMatchObject([{ kind: "service", up: false }]);
    expect(await ask("projects.list")).toMatchObject({ ok: false, error: { code: "no_service" } });
    await stage.up();
    const back = heardEvent();
    later.at(-1)?.();
    await back;
    expect(events.at(-1)).toMatchObject({ kind: "service", up: true });
    expect(await ask("projects.list")).toMatchObject({ ok: true });
  });
});

describe("an approval (R4)", () => {
  const draft = async (): Promise<Record<string, unknown>> => (await ask("grants.draft", { name: "shop", path: stage.folder("shop"), trust: "edit" })).result ?? {};

  // proves R4: the page is given the words to show, and neither what is signed nor the signature, nor may it hand one in
  it("shows the page the words of a draft and never its bytes or its signature", async () => {
    approve = (given) => stage.sign(given as never);
    const shown = await draft();
    expect(Object.keys(shown).sort()).toEqual(["approval", "draft", "expires_at", "project", "says", "trust"]);
    expect(await ask("app.approve", { draft: shown["draft"], signature: "mine" })).toMatchObject({ ok: false, error: { code: "bad_request" } });
    expect(await ask("app.approve", { draft: shown["draft"] })).toMatchObject({ ok: true, result: { approved: true } });
    expect(said.join("\n")).not.toMatch(/SSH SIGNATURE|signing_bytes/);
    expect((await ask("projects.list")).result).toMatchObject([{ name: "shop" }]);
  });

  // proves R4: only the platform's approval approves; when he closes it, or signs something else, nothing is added
  it("adds nothing when he does not approve", async () => {
    const shown = await draft();
    expect(await ask("app.approve", { draft: shown["draft"] })).toMatchObject({ ok: true, result: { approved: false } });
    approve = () => "not a signature";
    expect(await ask("app.approve", { draft: shown["draft"] })).toMatchObject({ ok: false });
    expect(await ask("app.approve", { draft: "d0000" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect((await ask("projects.list")).result).toEqual([]);
  });

  // proves R4: a page that asks again and again opens one approval, not many
  it("opens one approval at a time", async () => {
    let settle: (signature: string | null) => void = () => undefined;
    let shownTimes = 0;
    const open = new Promise<void>((resolve) => {
      approve = () => {
        shownTimes += 1;
        resolve();
        return new Promise((done) => (settle = done));
      };
    });
    const shown = await draft();
    const first = ask("app.approve", { draft: shown["draft"] });
    await open;
    expect(await ask("app.approve", { draft: shown["draft"] })).toMatchObject({ ok: false, error: { code: "refused" } });
    settle(null);
    expect(await first).toMatchObject({ ok: true, result: { approved: false } });
    expect(shownTimes).toBe(1);
  });
});

describe("a link (R3)", () => {
  // proves R3: only a web address, with no name or password in it, ever reaches the system
  it("opens a web address and nothing else", async () => {
    for (const address of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "ms-settings:about", "ssh://host", "smb://host/x", "https://good.example@bad.example/", "http://", "C:\\Windows", "//host/x", " ", "https://a b/"]) expect(await ask("app.open_link", { address }), address).toMatchObject({ ok: false, error: { code: "refused" } });
    expect(opened).toEqual([]);
    expect(await ask("app.open_link", { address: "https://example.com/a?b=c d" })).toMatchObject({ ok: true });
    expect(opened).toEqual(["https://example.com/a?b=c%20d"]);
    expect(webAddress("HTTPS://EXAMPLE.com")).toBe("https://example.com/");
  });
});

describe("juno app (D-1019)", () => {
  // proves D-1019: a copy of JUNO without the window says so, and nothing is left on the disk
  it("says when it cannot open", async () => {
    const said: string[] = [];
    const io = { connect: () => Promise.reject(new Error("asked to connect")), approver: { ready: () => undefined, sign: () => Promise.resolve(null) }, take: () => Promise.resolve(""), folder: "/nowhere/juno", err: (text: string) => void said.push(text) };
    expect(await runDesktop([], io)).toBe(1);
    expect(await runDesktop(["--stray"], io)).toBe(2);
    expect(said).toEqual([expect.stringContaining("the app's window is not part of this copy of JUNO"), "usage: juno app [--window <program>]\n"]);
  });
});
