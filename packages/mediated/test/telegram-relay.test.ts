import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PhoneDesk, type Presentation, type SessionLayer, type SessionLimits, Surfaces, planOfRecord, shownStatus } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { RELAY_RETRIES, TELEGRAM_API, TELEGRAM_UPDATE_KEEP_MS, TelegramRelay, relayOrigin } from "../src/telegram-relay.js";
import { FAKE_RENUMBER_AFTER_MS, FakeTelegram } from "./fake-telegram.js";

/**
 * Slice 2 Increment 5 (D-286, D-302, D-434, D-435): the Telegram relay against the fake Telegram server, with a per-run
 * throwaway token. No test makes a real Telegram call.
 */

const CHAT = 4242;
const USER = 777;
const LIMITS: SessionLimits = { rejection_limit: 3, ttl: 3_600_000, budget: { tokens: 1, currency: 1, wall_clock_ms: 3_600_000, turns: 10 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" };
const CLASS = { sensitivity: "internal" as const, integrity: "operator" as const };

let dir: string;
let now: number;
let fake: FakeTelegram;
let api: string;
const clock = (): number => now;
const sleep = (ms: number): Promise<void> => {
  now += ms;
  return Promise.resolve();
};
const relay = (): TelegramRelay => new TelegramRelay({ api, token: fake.token, chatId: CHAT, now: clock, sleep, pollSeconds: 0, requestMs: 5_000 });
const message = (text: string) => ({ text, buttons: [] });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-relay-"));
  now = Date.parse("2026-12-08T09:00:00.000Z");
  fake = new FakeTelegram(clock);
  api = await fake.start();
});
afterEach(async () => {
  await fake.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("D-286, D-434: the relay long-polls, uses three methods, and reaches only its configured origin", () => {
  // proves D-286: the relay receives by `getUpdates` and never calls `setWebhook`; it uses only the three methods D-434
  // names
  it("calls getUpdates, sendMessage and answerCallbackQuery only, never setWebhook", async () => {
    const r = relay();
    r.deliver(message("JUNO digest: 0 listed."));
    await r.flush();
    fake.pressButton("x".repeat(32), CHAT, USER);
    await r.poll(() => ({ callback_query_id: "q", text: "Not accepted." }));
    await r.poll(() => null);
    expect(new Set(fake.requests.map((request) => request.method))).toEqual(new Set(["sendMessage", "getUpdates", "answerCallbackQuery"]));
    expect(fake.requests.some((request) => request.method === "setWebhook")).toBe(false);
    // Long polling: each getUpdates names the offset after the last update seen, and the update kinds the desk refuses too.
    const polls = fake.requests.filter((request) => request.method === "getUpdates");
    expect(polls.map((request) => request.params["offset"])).toEqual([0, 2]);
    expect(polls[0]?.params["allowed_updates"]).toEqual(["message", "edited_message", "callback_query"]);
  });

  // proves D-437: a failed poll (here, a token the server refuses) waits before the next; the relay never polls in a loop
  it("waits after a failed poll", async () => {
    const r = new TelegramRelay({ api, token: `${fake.token.split(":")[0] ?? "1"}:${"B".repeat(35)}`, chatId: CHAT, now: clock, sleep, pollSeconds: 0, requestMs: 5_000 });
    const before = now;
    expect(await r.poll(() => null)).toBe(0);
    expect(now - before).toBeGreaterThanOrEqual(5000);
  });

  // proves D-286 (the network guard's runtime half): the relay reaches the Bot API over HTTPS, or a loopback address over
  // HTTP, and nothing else; an origin with a path, a user or a query is refused
  it("refuses any origin but HTTPS or loopback HTTP", () => {
    // The Bot API's host is named in the relay's file alone (D-073's guard, extended): this test builds it from there.
    const host = new URL(TELEGRAM_API).host;
    expect(relayOrigin(TELEGRAM_API)).toBe(TELEGRAM_API);
    expect(relayOrigin(api)).toBe(api);
    for (const bad of [`http://${host}`, "https://collector.example.net", `https://${host}.example.net`, `https://${host}:8443`, "http://10.0.0.1:8081", `https://user:pw@${host}`, `${TELEGRAM_API}/bot`, `${TELEGRAM_API}?x=1`, "ftp://127.0.0.1", "not a url"]) {
      expect(() => relayOrigin(bad), bad).toThrow(/origin/);
    }
  });

  // proves D-286: the relay's source opens no listening socket: no server, no listen, no net or http module
  it("listens on no socket", () => {
    const source = readFileSync(new URL("../src/telegram-relay.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/createServer|\.listen\(|from "node:(net|http|https|dgram|tls)"/);
    // D-440: nor does the relay command's own module, which may only connect to the service's socket.
    const link = readFileSync(new URL("../src/relay-link.ts", import.meta.url), "utf8");
    expect(link).not.toMatch(/createServer|\.listen\(|from "node:(http|https|dgram|tls)"/);
    expect(link.match(/import \{[^}]*\} from "node:net";/g)).toEqual(['import { type Socket } from "node:net";']);
    expect(link.match(/channels\.\w+/g)).toEqual(["channels.connect"]);
  });
});

describe("The FAQ, D-302: at most one message a second; a failed delivery retried at most 3 times within the hour", () => {
  // proves the FAQ's limit: whatever waits, the relay never sends two messages to the chat less than a second apart
  it("sends at most one message a second", async () => {
    const r = relay();
    for (let index = 0; index < 5; index += 1) r.deliver(message(`JUNO: ${String(index)}.`));
    await r.flush();
    const times = fake.sent().map((request) => request.at);
    expect(times).toHaveLength(5);
    for (let index = 1; index < times.length; index += 1) expect((times[index] ?? 0) - (times[index - 1] ?? 0)).toBeGreaterThanOrEqual(1000);
  });

  // proves D-302: a 429 answer (waiting at least its retry_after) or a dropped connection is a failure to deliver: the
  // same message is sent again, and is delivered once; it is never a reason to send more
  it("resends the same message after a 429 or a dropped connection, waiting at least retry_after", async () => {
    const r = relay();
    fake.sendFailures.push(5, "drop");
    r.deliver(message("JUNO: one."));
    await r.flush();
    const tries = fake.sent();
    expect(tries.map((request) => request.params["text"])).toEqual(["JUNO: one.", "JUNO: one.", "JUNO: one."]);
    expect((tries[1]?.at ?? 0) - (tries[0]?.at ?? 0)).toBeGreaterThanOrEqual(5000);
    expect(r.dropped).toBe(0);
    expect(r.waiting).toBe(0);
  });

  // proves D-302: a message is retried at most 3 times; then it is dropped by the relay (its item waits in the queue,
  // visible at the console), and the next message is still sent
  it("drops a message after 3 retries, and goes on", async () => {
    const r = relay();
    fake.sendFailures.push(1, 1, 1, 1);
    r.deliver(message("JUNO: lost."));
    r.deliver(message("JUNO: next."));
    await r.flush();
    expect(fake.sent().filter((request) => request.params["text"] === "JUNO: lost.")).toHaveLength(1 + RELAY_RETRIES);
    expect(fake.sent().at(-1)?.params["text"]).toBe("JUNO: next.");
    expect(r.dropped).toBe(1);
  });

  // proves D-302: retries end within an hour of the first try: a retry_after that would pass the hour drops the message
  it("never retries past the hour", async () => {
    const r = relay();
    fake.sendFailures.push(3599, 10);
    r.deliver(message("JUNO: late."));
    await r.flush();
    expect(fake.sent()).toHaveLength(2);
    expect(r.dropped).toBe(1);
  });
});

describe("D-435: the relay carries, the desk decides", () => {
  // proves D-435, D-306, D-308: a message the desk made reaches the fake server with its buttons as tokens; a press of
  // "decline" comes back through the relay, unread, to the desk, which ends that one session's admission; the relay
  // answers the press with the desk's own words; the bot token appears nowhere in the journal
  it("delivers the desk's message and carries a press back to it", async () => {
    const layer: SessionLayer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], clock: () => new Date(now) });
    try {
      const desk = new PhoneDesk(layer, new Surfaces(layer), { chatId: CHAT, userId: USER, principal: "alireza" });
      layer.admit("session-a", LIMITS, { dataClass: CLASS, actor: "test", payload: { mode: "hook", admitted_at: new Date(now).toISOString(), task: { ttl: 3_600_000 } } });
      const seq = layer.append("session-a", "park", CLASS, { mode: "hook", answer: "deny", reason: "scope_violation", overridable: true }, { actor: "test" });
      const presentation: Presentation = { kind: "digest", slot: "reserved", at: now, items: [{ id: `session-a#${String(seq)}`, reason: "scope_violation", informational: true, status: shownStatus(planOfRecord(layer, "session-a", now), true) }], waiting: 0 };
      const made = desk.message(presentation, now);
      if (made === null) throw new Error("no message");
      const r = relay();
      r.deliver(made);
      await r.flush();
      const sent = fake.sent()[0]?.params;
      expect(sent?.["chat_id"]).toBe(CHAT);
      expect(sent?.["text"]).toBe("JUNO digest: 1 listed.\n1. task session-a: parked (scope_violation), informational");
      expect(sent?.["parse_mode"]).toBeUndefined();
      const keyboard = (sent?.["reply_markup"] as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard;
      expect(keyboard.map((row) => row.map((button) => button.text))).toEqual([["keep parked 1", "decline 1"]]);
      fake.pressButton(keyboard[0]?.[1]?.callback_data ?? "", CHAT, USER);
      await r.poll((update) => desk.answer(update, now).answer);
      expect(layer.session("session-a")?.stopped).toBe("declined");
      expect(fake.requests.filter((request) => request.method === "answerCallbackQuery").map((request) => request.params["text"])).toEqual(["Declined."]);
      // The token is in no journal file.
      const files = (root: string): string[] => readdirSync(root).flatMap((name) => (statSync(join(root, name)).isDirectory() ? files(join(root, name)) : [join(root, name)]));
      for (const file of files(layer.root)) expect(readFileSync(file, "utf8"), file).not.toContain(fake.token);
    } finally {
      await layer.close();
    }
  });
});

describe("D-441: a press is answered after Telegram restarts its update numbering, with no relay restart", () => {
  const HOUR = 60 * 60 * 1000;
  for (const kept of ["polling all week", "asleep all week"] as const) {
    // proves D-441 (Increment 9): after a quiet week Telegram numbers the next update at random, below the relay's
    // offset; the relay, polling throughout or waking from a week asleep, fetches that update and answers it (the old
    // offset would have confirmed it unseen)
    it(`answers a renumbered press (${kept})`, async () => {
      await fake.stop();
      fake = new FakeTelegram(clock, 1_000_000);
      api = await fake.start();
      const r = relay();
      const seen: number[] = [];
      const handle = (update: unknown): { callback_query_id: string; text: string } => {
        const u = update as { update_id: number; callback_query: { id: string } };
        seen.push(u.update_id);
        return { callback_query_id: u.callback_query.id, text: "Not accepted." };
      };
      fake.pressButton("a".repeat(32), CHAT, USER);
      expect(await r.poll(handle)).toBe(1);
      expect(seen).toEqual([1_000_000]);
      // A week and more with nothing: polled hourly, or not at all.
      const end = now + FAKE_RENUMBER_AFTER_MS + HOUR;
      if (kept === "polling all week") while (now < end) {
        now += HOUR;
        expect(await r.poll(handle)).toBe(0);
      }
      else now = end;
      const renumbered = fake.pressButton("b".repeat(32), CHAT, USER);
      expect(renumbered).toBeLessThan(1_000_000);
      expect(await r.poll(handle)).toBe(1);
      expect(seen).toEqual([1_000_000, renumbered]);
      expect(fake.requests.filter((request) => request.method === "answerCallbackQuery")).toHaveLength(2);
      // And the next poll confirms it: it is not handed over twice.
      expect(await r.poll(handle)).toBe(0);
    });
  }

  // proves D-441: the offset is kept while updates are within Telegram's 24 hours, so nothing confirmed comes back
  it("keeps its offset within the 24 hours", async () => {
    const r = relay();
    fake.pressButton("a".repeat(32), CHAT, USER);
    await r.poll(() => null);
    now += TELEGRAM_UPDATE_KEEP_MS - 1;
    await r.poll(() => null);
    now += 2;
    await r.poll(() => null);
    const offsets = fake.requests.filter((request) => request.method === "getUpdates").map((request) => request.params["offset"]);
    expect(offsets).toEqual([0, 2, 0]);
  });
});
