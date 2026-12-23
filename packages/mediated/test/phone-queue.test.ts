import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { HAS_GROUPS } from "../../../test/support/programs.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SideEffect } from "../../contracts/src/index.js";
import { DecisionQueue, PHONE_TOKEN_LIFE_MS, type SessionLayer } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { ConsoleService } from "../src/console-service.js";
import { PhoneService } from "../src/phone-service.js";
import { type RelayLink, linkRelay } from "../src/relay-link.js";
import { Happening, NEVER } from "../../../test/support/events.js";
import { type RelayMessage, TelegramRelay } from "../src/telegram-relay.js";
import { FakeTelegram } from "./fake-telegram.js";

/**
 * Slice 2 Increment 5 (§12, D9, D-280, D-295, D-297, D-306, D-308, D-311): the decision queue presenting through the
 * phone, end to end: the queue's notifier is the phone service, whose linked relay sends to the fake Telegram server.
 * The day passes on an injected clock.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-12-01T09:00:00Z");
const CHAT = 4242;
const USER = 777;
const NOTE = { actor: "juno.test" };
const CLS = { sensitivity: "internal", integrity: "derived" } as const;
const EFFECTS: Readonly<Record<string, SideEffect>> = { "cc.read": "read", "cc.write": "write", "x.send": "irreversible" };

let dir: string;
let now: number;
let layer: SessionLayer;
let service: PhoneService;
let queue: DecisionQueue;
let fake: FakeTelegram;
let relay: TelegramRelay;
let link: RelayLink;
let delivered: RelayMessage[];

/** Every message the service has written so far has reached the relay over the link (D-465: counted, not timed). */
let arrived: Happening;
const settle = async (): Promise<void> => {
  await arrived.reached(service.written);
  await relay.flush();
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-phone-queue-"));
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  chmodSync(join(dir, "sock"), 0o700);
  const socket = join(dir, "sock", "phone.sock");
  now = T0;
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], state: [{ what: "the phone socket", path: socket, kind: "socket" }], clock: () => new Date(now) });
  service = new PhoneService(layer, { console: new ConsoleService(layer), chatId: CHAT, userId: USER, principal: "operator", group: process.getgid?.() ?? 0, now: () => now, challengeTimer: NEVER });
  await service.listen(socket);
  queue = new DecisionQueue(layer, { notifier: service, sideEffect: (id) => EFFECTS[id] ?? null, utcOffsetMinutes: 0 });
  fake = new FakeTelegram(() => now);
  const api = await fake.start();
  // The relay's own clock is the test's; its one-a-second gap passes on it too.
  relay = new TelegramRelay({ api, token: fake.token, chatId: CHAT, now: () => now, sleep: () => Promise.resolve(), pollSeconds: 0, requestMs: 5_000 });
  delivered = [];
  arrived = new Happening();
  link = await linkRelay(socket, (message) => {
    delivered.push(message);
    arrived.mark();
    relay.deliver(message);
  });
});
afterEach(async () => {
  link.close();
  await service.close();
  await fake.stop();
  await layer.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

/** A hook session, admitted through the shared layer as the hook service admits one (D-194). */
function admitHook(id: string): string {
  layer.admit(id, { rejection_limit: 3, ttl: 7 * DAY, budget: { tokens: 0, currency: 0, wall_clock_ms: 7 * DAY, turns: 100 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" }, { dataClass: { sensitivity: "internal", integrity: "operator" }, actor: NOTE.actor, payload: { mode: "hook", admitted_at: new Date(now).toISOString(), task: { ttl: 7 * DAY, budget: { tool_calls: 100 } } } });
  return id;
}
function park(id: string, capability: string): string {
  const seq = layer.append(id, "park", CLS, { reason: "scope_violation", capability, overridable: true, mode: "hook", answer: "deny" }, NOTE);
  return `${id}#${String(seq)}`;
}
async function run(span: number, step = 10 * MIN): Promise<void> {
  for (const stop = now + span; now <= stop; now += step) {
    queue.tick(now);
    await settle();
  }
}
/** Runs the day until the queue's first message reaches the phone (the digest, at 18:00). */
async function runUntilSent(step = 10 * MIN): Promise<void> {
  for (const stop = now + DAY; now <= stop && fake.sent().length === 0; now += step) {
    queue.tick(now);
    await settle();
  }
  if (fake.sent().length === 0) throw new Error("nothing was sent in a day");
}
const keyboardOf = (index: number): { text: string; callback_data: string }[][] => ((fake.sent()[index]?.params["reply_markup"] as { inline_keyboard?: { text: string; callback_data: string }[][] } | undefined)?.inline_keyboard ?? []);

describe.runIf(HAS_GROUPS)("§12, D9, D-280, D-295, D-308: a day of parks reaches the phone within the budget", () => {
  // proves §12, D9, D-280, D-295, D-308: a simulated day of 40 hook parks (3 of them irreversible) reaches the fake
  // Telegram server as at most the budget's messages: a digest piece lists at most 10 items, names how many more wait,
  // and never lists an irreversible item (only counts it); every item stays in the queue, visible at the console
  it("sends at most the budget's messages, each digest piece at most 10 items, never an irreversible one", async () => {
    for (let index = 0; index < 40; index += 1) park(admitHook(`session-${String(index)}`), index < 3 ? "x.send" : "cc.write");
    await run(DAY);
    const sent = fake.sent();
    expect(sent.length).toBeGreaterThanOrEqual(1);
    expect(sent.length).toBeLessThanOrEqual(5);
    for (const [index, request] of sent.entries()) {
      const text = String(request.params["text"]);
      const listed = text.split("\n").slice(1);
      expect(listed.length).toBeLessThanOrEqual(10);
      for (const id of ["session-0", "session-1", "session-2"]) expect(text).not.toContain(`task ${id}:`);
      expect(keyboardOf(index).length).toBeLessThanOrEqual(listed.length);
    }
    expect(String(sent[0]?.params["text"])).toMatch(/^JUNO digest: 10 listed, 3 irreversible waiting \(see the console\), \d+ more waiting\.$/m);
    expect(queue.items()).toHaveLength(40);
  });
});

describe.runIf(HAS_GROUPS)("D-311, D-306, D-297: the phone's two buttons and the queue", () => {
  // proves D-311: "keep parked" records that the operator saw the item and changes nothing else: the queue item stays,
  // unaltered, and the session goes on
  it("keep parked leaves the queue item as it was", async () => {
    park(admitHook("session-a"), "cc.write");
    await runUntilSent();
    const before = queue.items();
    const keep = keyboardOf(0)[0]?.[0]?.callback_data ?? "";
    fake.pressButton(keep, CHAT, USER);
    await relay.poll((update) => link.ask(update));
    await run(HOUR);
    expect(queue.items()).toEqual(before);
    expect(layer.session("session-a")?.stopped).toBeNull();
    expect(fake.requests.filter((request) => request.method === "answerCallbackQuery").map((request) => request.params["text"])).toEqual(["Kept parked. Nothing else changed."]);
  });

  // proves D-306, D-311: "decline" of a hook park's item, within the hour, ends that one session's admission; the item
  // then leaves the queue because the session ended, at the queue's next showing, never because of the button
  it("decline ends the session, and its item leaves the queue because the session ended", async () => {
    park(admitHook("session-a"), "cc.write");
    park(admitHook("session-b"), "cc.write");
    await runUntilSent();
    expect(queue.items()).toHaveLength(2);
    const first = /^1\. task (session-[ab]):/m.exec(String(fake.sent()[0]?.params["text"]))?.[1] ?? "";
    const other = first === "session-a" ? "session-b" : "session-a";
    const row = keyboardOf(0).find((buttons) => buttons[0]?.text === "keep parked 1");
    fake.pressButton(row?.[1]?.callback_data ?? "", CHAT, USER);
    await relay.poll((update) => link.ask(update));
    expect(layer.session(first)?.stopped).toBe("declined");
    expect(layer.session(other)?.stopped).toBeNull();
    expect(queue.items()).toHaveLength(2);
    // The console's view shows the ended session's item as ended, changing nothing (D-398); at the queue's next
    // presentation (the next day's digest) it leaves because the session ended (D-311), and the other stays.
    expect(queue.view(now).map((item) => [item.record, item.status.kind])).toEqual(expect.arrayContaining([[first, "ended"], [other, "informational"]]));
    await run(DAY);
    expect(queue.items().map((item) => item.record)).toEqual([other]);
    expect(layer.verifiedRecord(queue.record)?.map(({ payload }) => payload)).toContainEqual(expect.objectContaining({ type: "queue_removed", why: "task_or_session_ended" }));
  });

  // proves D-297, D-311: an unused token expires one hour after it was sent; pressed after, it is refused, and its item
  // stays in the queue, visible at the console
  it("an expired token acts on nothing, and the item stays", async () => {
    park(admitHook("session-a"), "cc.write");
    await runUntilSent();
    const sentAt = fake.sent()[0]?.at ?? 0;
    const decline = keyboardOf(0)[0]?.[1]?.callback_data ?? "";
    now = sentAt + PHONE_TOKEN_LIFE_MS;
    fake.pressButton(decline, CHAT, USER);
    await relay.poll((update) => link.ask(update));
    expect(layer.session("session-a")?.stopped).toBeNull();
    queue.tick(now);
    expect(queue.items()).toHaveLength(1);
    expect(fake.requests.filter((request) => request.method === "answerCallbackQuery").map((request) => request.params["text"])).toEqual(["Not accepted."]);
  });
});
