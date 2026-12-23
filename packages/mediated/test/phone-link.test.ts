import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { HAS_GROUPS } from "../../../test/support/programs.js";
import { createServer } from "node:net";
import { platform } from "../../platform/src/index.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Presentation, type SessionLayer, type SessionLimits, planOfRecord, shownStatus } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { accountInGroup } from "../../platform/src/index.js";
import { ConsoleService } from "../src/console-service.js";
import { PHONE_CHALLENGE_PREFIX, PhoneService } from "../src/phone-service.js";
import { type TokenFileIo, challengeSecret, linkRelay, relayMessageOf, runTelegramRelayCli, tokenFileRefusals } from "../src/relay-link.js";
import { type RelayMessage, TelegramRelay } from "../src/telegram-relay.js";
import { FakeTelegram } from "./fake-telegram.js";
import { Happening, NEVER } from "../../../test/support/events.js";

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

/** D-465: each time the service says the relay's link ended (its own report), the event a test waits on. */
let linkEnded: Happening;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-phone-link-"));
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  chmodSync(join(dir, "sock"), 0o700);
  socket = join(dir, "sock", "phone.sock");
  now = Date.parse("2026-12-08T09:00:00.000Z");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], state: [{ what: "the phone socket", path: socket, kind: "socket" }], clock: () => new Date(now) });
  linkEnded = new Happening();
  service = new PhoneService(layer, { console: new ConsoleService(layer), chatId: CHAT, userId: USER, principal: "alireza", group: process.getgid?.() ?? 0, now: () => now, challengeTimeoutMs: 2_000, challengeTimer: NEVER, said: (line) => {
    if (line === "the Telegram relay's link ended") linkEnded.mark();
  } });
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

describe.runIf(HAS_GROUPS)("D-435, D-436: the service decides, the relay carries, over the phone link", () => {
  // proves D-435, D-436, D-306: a relay that proves itself is linked; a digest the queue presents reaches Telegram through
  // it with its buttons; a press of "decline" comes back through the relay to the service's desk, which ends that one
  // session's admission, and the relay answers the press with the desk's words
  it("carries a message out and a press back, end to end", async () => {
    const relay = new TelegramRelay({ api, token: fake.token, chatId: CHAT, now: () => now, sleep: (ms) => { now += ms; return Promise.resolve(); }, pollSeconds: 0, requestMs: 5_000 });
    const received: RelayMessage[] = [];
    const carried = new Happening();
    const link = await linkRelay(socket, (message) => {
      received.push(message);
      carried.mark();
    });
    // The link resolves only once the service has said it is linked (D-436), so it is linked now.
    expect(service.linked).toBe(true);
    service.send(parkedPresentation("session-a"));
    await carried.reached(1);
    for (const message of received) relay.deliver(message);
    await relay.flush();
    const keyboard = (fake.sent()[0]?.params["reply_markup"] as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard;
    fake.pressButton(keyboard[0]?.[1]?.callback_data ?? "", CHAT, USER);
    await relay.poll((update) => link.ask(update));
    expect(layer.session("session-a")?.stopped).toBe("declined");
    expect(fake.requests.filter((request) => request.method === "answerCallbackQuery").map((request) => request.params["text"])).toEqual(["Declined."]);
    link.close();
    await link.closed;
    await linkEnded.reached(1);
    expect(service.linked).toBe(false);
  });

  // proves D-436 (D-300's challenge): a peer that cannot read the challenge, and answers anything else, links nothing,
  // receives no message and its connection ends; while one relay is linked, a second is refused
  it("links only a peer that answers the challenge, and only one at a time", async () => {
    const lines = await new Promise<string[]>((resolve) => {
      const seen: string[] = [];
      const peer = platform().channels.connect(socket);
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
    expect(service.linked).toBe(true);
    await expect(linkRelay(socket, () => undefined)).rejects.toThrow(/refused or ended/);
    link.close();
  });

  // proves D-438: an update too large for the link's line is not handed over: the link stays up, and the next update is
  // handed over and answered as before
  it("drops an oversized update and keeps the link", async () => {
    const link = await linkRelay(socket, () => undefined);
    expect(service.linked).toBe(true);
    expect(await link.ask({ update_id: 1, message: { text: "x".repeat(70 * 1024) } })).toBeNull();
    expect(service.linked).toBe(true);
    expect(await link.ask({ update_id: 2, message: { text: "hello" } })).toBeNull();
    expect(service.linked).toBe(true);
    link.close();
  });

  // proves D-302, D-436: a message made while no relay is linked is not kept back to be sent later outside the budget:
  // it is counted, and its item waits in the queue; a relay linked afterwards receives nothing of it
  it("keeps nothing back while no relay is linked", async () => {
    service.send(parkedPresentation("session-a"));
    expect(service.unlinked).toBe(1);
    const received: RelayMessage[] = [];
    const link = await linkRelay(socket, (message) => received.push(message));
    expect(service.linked).toBe(true);
    // D-465: a round trip on the same link is the barrier: anything the service had to send would have come before its
    // answer, since the link carries lines in order.
    expect(await link.ask({ update_id: 1, message: { text: "hello" } })).toBeNull();
    expect(received).toEqual([]);
    link.close();
  });
});

describe("D-286: the relay reads its token only from a file root owns and only its own user can read", () => {
  // The accounts JUNO and its AIs run as on this system: one of their own each, or the person's.
  const { runner, agent } = platform().places;
  const ROOT_PASSWD = `root:x:0:0::/root:/bin/sh\n${runner}:x:1001:1001::/home/juno-runner:/bin/sh\n${agent}:x:1002:1002::/home/juno-agent:/bin/sh\njuno-relay:x:1003:1003::/nonexistent:/usr/sbin/nologin\n`;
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
  it.runIf(HAS_GROUPS)("refuses every other file, and a relay running as juno-runner or juno-agent", () => {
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
      ["run as root", io({ gid: 0 }, { uid: 0, gid: 0 })],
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

describe.runIf(HAS_GROUPS)("D-286, D-437: the relay hands no file but a challenge to the service", () => {
  // proves D-286, D-437 (review round 1 of PR #81, F1): whoever is at the phone socket's end (juno-runner) cannot make the
  // relay, which can read the bot token, read a file of its choosing and send it back. A challenge naming the token file,
  // a file elsewhere, a link to it carrying the challenge's name, a path that climbs out, or a file of another size or
  // content is no challenge: the relay answers nothing and the link fails
  it("answers only a challenge file as the service makes it, and sends nothing else", async () => {
    const tokenFile = join(dir, "telegram.token");
    const token = `${String(123456789)}:${"A".repeat(35)}`;
    writeFileSync(tokenFile, token);
    const beside = (name: string): string => join(dir, "sock", name);
    symlinkSync(tokenFile, beside(`${PHONE_CHALLENGE_PREFIX}link`));
    writeFileSync(beside(`${PHONE_CHALLENGE_PREFIX}short`), "abc");
    writeFileSync(beside(`${PHONE_CHALLENGE_PREFIX}notHex`), "z".repeat(64));
    writeFileSync(beside("other-name"), "a".repeat(64));
    writeFileSync(beside(`${PHONE_CHALLENGE_PREFIX}good`), "a".repeat(64));
    const fakeSocket = join(dir, "sock", "standin.sock");
    for (const named of [tokenFile, beside(`${PHONE_CHALLENGE_PREFIX}link`), beside(`${PHONE_CHALLENGE_PREFIX}short`), beside(`${PHONE_CHALLENGE_PREFIX}notHex`), beside("other-name"), join(dir, "sock", "..", "telegram.token"), `${join(dir, "sock")}/../sock/${PHONE_CHALLENGE_PREFIX}good`, 42]) {
      expect(challengeSecret(fakeSocket, named), String(named)).toBeNull();
    }
    expect(challengeSecret(fakeSocket, beside(`${PHONE_CHALLENGE_PREFIX}good`))).toBe("a".repeat(64));
    // A stand-in service (as juno-runner could run one at the socket) names the token file: the relay answers nothing.
    const heard: string[] = [];
    const peerClosed = new Happening();
    const standin = createServer((peer) => {
      peer.setEncoding("utf8");
      peer.on("data", (chunk: string) => heard.push(chunk));
      peer.on("close", () => peerClosed.mark());
      peer.write(`${JSON.stringify({ challenge: tokenFile })}\n`);
    });
    await platform().channels.listen(standin, fakeSocket, 0o600);
    try {
      await expect(linkRelay(fakeSocket, () => undefined)).rejects.toThrow(/answered nothing/);
      // D-465: the stand-in sees the relay's end of the connection close: everything the relay wrote came before it.
      await peerClosed.reached(1);
      expect(heard.join("")).not.toContain(token);
      expect(heard).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => standin.close(() => resolve()));
    }
  });
});

describe("D-436, D-437: juno-agent is never in the link's group", () => {
  // proves D-437: the phone service refuses a link group holding juno-agent, as a member or as its primary group
  it("finds juno-agent in a group as a member or by its primary group", () => {
    const passwd = "juno-agent:x:1002:1002::/home/juno-agent:/bin/sh\njuno-relay:x:1003:1003::/:/usr/sbin/nologin\n";
    expect(accountInGroup("juno-agent", 1500, "juno-phone:x:1500:juno-relay,juno-runner\n", passwd)).toBe(false);
    expect(accountInGroup("juno-agent", 1500, "juno-phone:x:1500:juno-relay,juno-agent\n", passwd)).toBe(true);
    expect(accountInGroup("juno-agent", 1002, "juno-agent:x:1002:\n", passwd)).toBe(true);
  });
});

describe("D-440: the relay takes only a message shaped as the desk makes one", () => {
  // proves D-440: a line from the service that is not a well-shaped message (no text, too long, a button with data that
  // is not a token's characters) is dropped, never sent and never thrown on
  it("drops a malformed message", () => {
    expect(relayMessageOf({ text: "JUNO: ok.", buttons: [[{ text: "keep parked 1", data: "A".repeat(32) }]] })).not.toBeNull();
    for (const bad of [null, "text", { text: "" }, { text: "x".repeat(4097), buttons: [] }, { text: "x", buttons: [[{ text: "b", data: "has space" }]] }, { text: "x", buttons: [[]] }, { text: "x", buttons: [[{ text: "", data: "a" }]] }, { text: "x" }]) {
      expect(relayMessageOf(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
