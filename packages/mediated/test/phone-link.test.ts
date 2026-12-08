import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Presentation, type SessionLayer, type SessionLimits, planOfRecord, shownStatus } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/layer.js";
import { ConsoleService } from "../src/console-service.js";
import { PhoneService } from "../src/phone-service.js";
import { type TokenFileIo, linkRelay, runTelegramRelayCli, tokenFileRefusals } from "../src/relay-link.js";
import { type RelayMessage, TelegramRelay } from "../src/telegram-relay.js";
import { FakeTelegram } from "./fake-telegram.js";

/**
 * Slice 2 Increment 5 (D-286, D-435, D-436): the link between the service (which holds the phone desk) and the relay
 * (which holds the token and the network), over a real Unix socket, with the fake Telegram server and a throwaway token.
 */

const CHAT = 4242;
const USER = 777;
const LIMITS: SessionLimits = { rejection_limit: 3, ttl: 3_600_000, budget: { tokens: 1, currency: 1, wall_clock_ms: 3_600_000, turns: 10 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" };
const CLASS = { sensitivity: "internal" as const, integrity: "operator" as const };

let dir: string;
let socket: string;
let now: number;
let layer: SessionLayer;
let service: PhoneService;
let fake: FakeTelegram;
let api: string;

const waitFor = async (done: () => boolean): Promise<void> => {
  for (let index = 0; index < 200 && !done(); index += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!done()) throw new Error("timed out");
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-phone-link-"));
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  chmodSync(join(dir, "sock"), 0o700);
  socket = join(dir, "sock", "phone.sock");
  now = Date.parse("2026-12-08T09:00:00.000Z");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], state: [{ what: "the phone socket", path: socket, kind: "socket" }], clock: () => new Date(now) });
  service = new PhoneService(layer, { console: new ConsoleService(layer), chatId: CHAT, userId: USER, principal: "alireza", group: process.getgid?.() ?? 0, now: () => now, challengeTimeoutMs: 2_000 });
  await service.listen(socket);
  fake = new FakeTelegram(() => now);
  api = await fake.start();
});
afterEach(async () => {
  await service.close();
  await fake.stop();
  await layer.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

function parkedPresentation(id: string): Presentation {
  layer.admit(id, LIMITS, { dataClass: CLASS, actor: "test", payload: { mode: "hook", admitted_at: new Date(now).toISOString(), task: { ttl: 3_600_000 } } });
  const seq = layer.append(id, "park", CLASS, { mode: "hook", answer: "deny", reason: "scope_violation", overridable: true }, { actor: "test" });
  return { kind: "digest", slot: "reserved", at: now, items: [{ id: `${id}#${String(seq)}`, reason: "scope_violation", informational: true, status: shownStatus(planOfRecord(layer, id, now), true) }], waiting: 0 };
}

describe("D-435, D-436: the service decides, the relay carries, over the phone link", () => {
  // proves D-435, D-436, D-306: a relay that proves itself is linked; a digest the queue presents reaches Telegram through
  // it with its buttons; a press of "decline" comes back through the relay to the service's desk, which ends that one
  // session's admission, and the relay answers the press with the desk's words
  it("carries a message out and a press back, end to end", async () => {
    const relay = new TelegramRelay({ api, token: fake.token, chatId: CHAT, now: () => now, sleep: (ms) => { now += ms; return Promise.resolve(); }, pollSeconds: 0, requestMs: 5_000 });
    const received: RelayMessage[] = [];
    const link = await linkRelay(socket, (message) => received.push(message));
    await waitFor(() => service.linked);
    service.send(parkedPresentation("session-a"));
    await waitFor(() => received.length === 1);
    for (const message of received) relay.deliver(message);
    await relay.flush();
    const keyboard = (fake.sent()[0]?.params["reply_markup"] as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard;
    fake.pressButton(keyboard[0]?.[1]?.callback_data ?? "", CHAT, USER);
    await relay.poll((update) => link.ask(update));
    expect(layer.session("session-a")?.stopped).toBe("declined");
    expect(fake.requests.filter((request) => request.method === "answerCallbackQuery").map((request) => request.params["text"])).toEqual(["Declined."]);
    link.close();
    await link.closed;
    await waitFor(() => !service.linked);
  });

  // proves D-436 (D-300's challenge): a peer that cannot read the challenge, and answers anything else, links nothing,
  // receives no message and its connection ends; while one relay is linked, a second is refused
  it("links only a peer that answers the challenge, and only one at a time", async () => {
    const lines = await new Promise<string[]>((resolve) => {
      const seen: string[] = [];
      const peer = connect(socket);
      peer.setEncoding("utf8");
      peer.on("data", (chunk: string) => {
        seen.push(...chunk.split("\n").filter((line) => line !== ""));
        if (seen.length === 1) peer.write(`${JSON.stringify({ answer: "0".repeat(64) })}\n`);
      });
      peer.on("close", () => resolve(seen));
    });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toHaveProperty("challenge");
    expect(service.linked).toBe(false);
    const link = await linkRelay(socket, () => undefined);
    await waitFor(() => service.linked);
    await expect(linkRelay(socket, () => undefined)).rejects.toThrow(/refused or ended/);
    link.close();
  });

  // proves D-302, D-436: a message made while no relay is linked is not kept back to be sent later outside the budget:
  // it is counted, and its item waits in the queue; a relay linked afterwards receives nothing of it
  it("keeps nothing back while no relay is linked", async () => {
    service.send(parkedPresentation("session-a"));
    expect(service.unlinked).toBe(1);
    const received: RelayMessage[] = [];
    const link = await linkRelay(socket, (message) => received.push(message));
    await waitFor(() => service.linked);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received).toEqual([]);
    link.close();
  });
});

describe("D-286: the relay reads its token only from a file root owns and only its own user can read", () => {
  const ROOT_PASSWD = "root:x:0:0::/root:/bin/sh\njuno-runner:x:1001:1001::/home/juno-runner:/bin/sh\njuno-agent:x:1002:1002::/home/juno-agent:/bin/sh\njuno-relay:x:1003:1003::/nonexistent:/usr/sbin/nologin\n";
  const ROOT_GROUP = "root:x:0:\njuno-runner:x:1001:\njuno-agent:x:1002:\njuno-relay:x:1003:\n";
  const io = (facts: Partial<{ uid: number; gid: number; mode: number; file: boolean; link: boolean }>, self: Partial<TokenFileIo> = {}): TokenFileIo => ({
    stat: () => ({ uid: 0, gid: 1003, mode: 0o640, file: true, link: false, ...facts }),
    uid: 1003,
    gid: 1003,
    passwd: ROOT_PASSWD,
    group: ROOT_GROUP,
    ...self,
  });

  // proves D-286: root's file, mode 0640 in the relay's own private group (or 0600), is read
  it("accepts root's file readable only by the relay's own private group", () => {
    expect(tokenFileRefusals("/etc/juno/telegram.token", io({}))).toEqual([]);
    expect(tokenFileRefusals("/etc/juno/telegram.token", io({ mode: 0o600 }))).toEqual([]);
  });

  // proves D-286: every other file is refused before the token is read: not root's, a link, readable by others, writable
  // by the group, in a group shared with anyone else, or read by the relay running as juno-runner or juno-agent
  it("refuses every other file, and a relay running as juno-runner or juno-agent", () => {
    const cases: [string, TokenFileIo][] = [
      ["not root's", io({ uid: 1003 })],
      ["a link", io({ link: true, file: false })],
      ["readable by others", io({ mode: 0o644 })],
      ["writable by its group", io({ mode: 0o660 })],
      ["in another group", io({ gid: 1001 })],
      ["a group with members", io({}, { group: ROOT_GROUP.replace("juno-relay:x:1003:", "juno-relay:x:1003:juno-runner") })],
      ["a group that is another user's primary group", io({}, { passwd: `${ROOT_PASSWD}other:x:1004:1003::/:/bin/sh\n` })],
      ["run as juno-runner", io({ gid: 1001 }, { uid: 1001, gid: 1001 })],
      ["run as juno-agent", io({ gid: 1002 }, { uid: 1002, gid: 1002 })],
    ];
    for (const [what, given] of cases) expect(tokenFileRefusals("/etc/juno/telegram.token", given).length, what).toBeGreaterThan(0);
  });

  // proves D-286: the relay command refuses to start, connecting to nothing and reading no token, when the file is refused
  it("refuses to start on a refused token file", async () => {
    const said: string[] = [];
    const code = await runTelegramRelayCli(["--socket", socket, "--token-file", join(dir, "token"), "--chat", String(CHAT)], { out: (text) => said.push(text), err: (text) => said.push(text), tokenFile: io({ mode: 0o644 }) });
    expect(code).toBe(1);
    expect(said.join("")).toMatch(/refused: the token file .* must be writable by root alone/);
    expect(service.linked).toBe(false);
  });
});
