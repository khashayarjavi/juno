import { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TrajectoryEntry } from "../../contracts/src/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { entriesFile } from "../../journal/src/index.js";
import { PHONE_TOKEN_LIFE_MS, PhoneDesk, type PhoneMessage, type Presentation, type SessionLayer, type SessionLimits, Surfaces, planOfRecord, shownStatus } from "../src/index.js";
import { openTestLayer } from "./layer.js";

/**
 * Slice 2 Increment 5 (D-435): the phone desk, what the service does for the phone. The relay only carries; these tests
 * drive the desk with presentations as the decision queue makes them and with updates as Telegram sends them.
 */

const LIMITS: SessionLimits = { rejection_limit: 3, ttl: 3_600_000, budget: { tokens: 1, currency: 1, wall_clock_ms: 3_600_000, turns: 10 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" };
const CLASS = { sensitivity: "internal" as const, integrity: "operator" as const };
const CHAT = 4242;
const USER = 777;
const T0 = Date.parse("2026-12-08T09:00:00.000Z");

let dir: string;
let now: number;
let layer: SessionLayer;
let surfaces: Surfaces;
let desk: PhoneDesk;
let updates: number;

const open = (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], clock: () => new Date(now) });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-phone-"));
  now = T0;
  updates = 0;
  layer = await open();
  surfaces = new Surfaces(layer);
  desk = new PhoneDesk(layer, surfaces, { chatId: CHAT, userId: USER, principal: "alireza" });
});
afterEach(async () => {
  await layer.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

const payloads = (id: string): Record<string, unknown>[] =>
  readTrajectory(layer.root, id).map((entry) => {
    const blob = readPayload(layer.root, entry.payload_ref);
    return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
  });

/** A hook session parked once; answers the park's queue item id. */
function parked(id: string, park: Record<string, unknown> = { reason: "scope_violation", overridable: true }): string {
  layer.admit(id, LIMITS, { dataClass: CLASS, actor: "test", payload: { mode: "hook", admitted_at: new Date(now).toISOString(), task: { ttl: 3_600_000 } } });
  const seq = layer.append(id, "park", CLASS, { mode: "hook", answer: "deny", ...park }, { actor: "test" });
  return `${id}#${String(seq)}`;
}

/** A presentation as the queue makes it: each item's status from its task's plan, asked now (D-398). */
function presentation(kind: Presentation["kind"], items: readonly string[], extra: Partial<Presentation> = {}): Presentation {
  return {
    kind,
    slot: kind === "digest" ? "reserved" : "normal",
    at: now,
    items: items.map((id) => {
      const record = id.slice(0, id.lastIndexOf("#"));
      const park = payloads(record).find((payload) => payload["reason"] !== undefined && payload["type"] === undefined);
      return { id, reason: (park?.["reason"] ?? null) as never, informational: true, status: shownStatus(planOfRecord(layer, record, now), true) };
    }),
    ...extra,
  };
}

const press = (data: string, override: Record<string, unknown> = {}): Record<string, unknown> => {
  updates += 1;
  return { update_id: updates, callback_query: { id: `q${String(updates)}`, from: { id: USER, is_bot: false }, message: { message_id: 1, chat: { id: CHAT, type: "private" }, date: 0 }, chat_instance: "x", data, ...override } };
};
const token = (message: PhoneMessage | null, row: number, action: "keep" | "decline"): string => {
  const button = message?.buttons[row]?.[action === "keep" ? 0 : 1];
  if (button === undefined) throw new Error("no such button");
  return button.data;
};

describe("D-288: what the phone is sent", () => {
  // proves D-288 (S2-13), property test (D-440: every kind of message): an individual presentation, an escalation, a
  // digest piece and a policy review each hold only counts, park reasons and task ids, with fixed words; never a path, a
  // value, a command or text a model wrote, whatever the parks hold; each line is held to JUNO's own shape
  it("sends counts, park reasons and task ids only, in every kind of message, whatever the parks hold", () => {
    const LINE = /(task [A-Za-z0-9][A-Za-z0-9._:-]*|a task): parked \([a-z_ ]+\), (decision pending|informational|ended|running|status unknown, check the console)/;
    const kinds = ["individual", "escalation", "digest", "policy_review"] as const;
    fc.assert(
      fc.property(fc.constantFrom(...kinds), fc.array(fc.string({ minLength: 4, maxLength: 40 }), { minLength: 1, maxLength: 4 }), (kind, planted) => {
        const items = planted.map((value, index) => parked(`task-p${String(updates++)}-${String(index)}`, { reason: "scope_violation", overridable: true, path: `/home/x/${value}`, command: `rm -rf ${value}`, model_text: value, detail: { value } }));
        const listed = kind === "digest" ? items : kind === "policy_review" ? [] : items.slice(0, 1);
        const extra = kind === "digest" ? { waiting: 3, irreversible_count: 2 } : kind === "policy_review" ? { review: planted[0] ?? "x" } : {};
        const message = desk.message(presentation(kind, listed, extra), now);
        expect(message).not.toBeNull();
        const text = message?.text ?? "";
        for (const value of planted) {
          if (value.trim().length >= 4 && !/^[\w .,:()#-]*$/.test(value)) expect(text, kind).not.toContain(value);
          expect(text, kind).not.toContain(`/home/x/${value}`);
          expect(text, kind).not.toContain("rm -rf");
        }
        const lines = text.split("\n");
        switch (kind) {
          case "individual":
            expect(lines).toHaveLength(1);
            expect(lines[0]).toMatch(new RegExp(`^JUNO: ${LINE.source}\\.$`));
            break;
          case "escalation":
            expect(lines).toHaveLength(1);
            expect(lines[0]).toMatch(new RegExp(`^JUNO, near the end of its time: ${LINE.source}\\.$`));
            break;
          case "digest": {
            const [head, ...rest] = lines;
            expect(head).toMatch(/^JUNO digest: \d+ listed(, \d+ irreversible waiting \(see the console\))?(, \d+ more waiting)?\.$/);
            for (const line of rest) expect(line).toMatch(new RegExp(`^\\d+\\. ${LINE.source}$`));
            break;
          }
          case "policy_review":
            // A review's check is a park reason, or "a check": a planted value never is.
            expect(lines).toEqual([`JUNO: a policy review is due for ${["scope_violation", "integrity_floor", "awaiting_grant"].includes(planted[0] ?? "") ? String(planted[0]) : "a check"}; see the console.`]);
            break;
        }
      }),
      { numRuns: 80 },
    );
    // Hang guard, sized by D-471 (D-510): its work is 80 cases, each journalling up to four parked sessions and the
    // phone's tokens: 3,644 file flushes (fsync) for the 80, counted with strace on 67890e6. Every flush
    // is at least one write on the disk; on the operator's disk shape (D-469: 300 writes a second) that is at least
    // 12.1 s, × about 3 = 36 s, rounded to 40 s. Measured on CI's disk shape (verify-slow-disk, this test's own step):
    // see D-510. vitest's 5 s default was never sized for this work (B-77); this test ran 7.4 s once on CI's full disk.
  }, 40_000);

  // proves D-288: a task id JUNO would not show as it is (any character a task id should not hold) is shown as "a task"
  it("shows an unusual task id as \"a task\"", () => {
    const item = parked("task-ok");
    const message = desk.message({ ...presentation("individual", [item]), items: [{ ...presentation("individual", [item]).items[0], id: "rm -rf /;echo#1" } as never] }, now);
    expect(message?.text).toBe("JUNO: a task: parked (scope_violation), informational.");
  });
});

describe("§8.3, D-287, D-308: which items carry buttons", () => {
  // proves §8.3, D-308: a park that cannot be overridden has no button in any message, and so no token for it exists;
  // an irreversible item in a digest is only counted, with no button; each item listed by id carries its own pair
  it("buttons only items listed by id whose park can be overridden", () => {
    const open1 = parked("task-a");
    const closed = parked("task-b", { reason: "integrity_floor", overridable: false });
    const recorded = parked("task-c", { reason: "scope_violation", overridable: false });
    const message = desk.message(presentation("digest", [open1, closed, recorded], { irreversible_count: 4 }), now);
    expect(message?.buttons).toHaveLength(1);
    expect(message?.buttons[0]?.map((button) => button.text)).toEqual(["keep parked 1", "decline 1"]);
    const minted = payloads(desk.record).filter((payload) => payload["type"] === "phone_token");
    expect(minted.map((payload) => [payload["item"], payload["action"]])).toEqual([[open1, "keep_parked"], [open1, "decline"]]);
    // The tokens are opaque: neither holds the item, the record or the action.
    for (const button of message?.buttons[0] ?? []) {
      expect(button.data).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(Buffer.byteLength(button.data)).toBeLessThanOrEqual(64);
    }
  });

  // proves D-279, D-296: the phone surface the desk answers from is a phone, untrusted, public, with no journal_read
  it("answers from a phone surface: untrusted, public, no journal_read", () => {
    const item = parked("task-a");
    desk.answer(press(token(desk.message(presentation("individual", [item]), now), 0, "keep")), now);
    const surface = surfaces.list().find((candidate) => candidate.kind === "phone");
    expect(surface).toMatchObject({ kind: "phone", integrity_floor: "untrusted", sensitivity_max: "public", journal_read: false });
  });
});

describe("D-311, D-287, D-294, D-306, D-297: the phone's two actions, and no other", () => {
  // proves D-311, D-294: "keep parked" records that the operator saw the item, in its task's record with the phone
  // surface, the token's id and the item, and changes nothing else: the session is not stopped
  it("keep parked: recorded, nothing else changes", () => {
    const item = parked("session-a");
    const before = planOfRecord(layer, "session-a", now);
    const outcome = desk.answer(press(token(desk.message(presentation("individual", [item]), now), 0, "keep")), now);
    expect(outcome).toEqual({ answer: { callback_query_id: "q1", text: "Kept parked. Nothing else changed." }, outcome: "kept" });
    expect(payloads("session-a").at(-1)).toMatchObject({ type: "phone_answer", action: "keep_parked", item, surface: expect.stringMatching(/^surface-/), token: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(layer.stopFor("session-a", null)).toBeNull();
    expect(planOfRecord(layer, "session-a", now)).toEqual(before);
  });

  // proves D-306, D-311, D-418: "decline" of a hook park ends that one session's admission: it is stopped for good, so
  // every later call of it is denied at the gate; another session is untouched
  it("decline: ends that one session's admission, and nothing else", async () => {
    const item = parked("session-a");
    parked("session-b");
    const outcome = desk.answer(press(token(desk.message(presentation("individual", [item]), now), 0, "decline")), now);
    expect(outcome.outcome).toBe("declined");
    expect(payloads("session-a").at(-1)).toMatchObject({ type: "stopped", reason: "declined", action: "decline", item });
    expect(layer.session("session-a")?.stopped).toBe("declined");
    expect(await layer.session("session-a")?.beginCall(CLASS, "test", { tool: "Read" })).toEqual({ ok: false, reason: "stopped", stop: "declined" });
    expect(layer.stopFor("session-b", null)).toBeNull();
    expect(planOfRecord(layer, "session-a", now)).toMatchObject({ kind: "ended", reason: "declined" });
  });

  // proves D-311: a "decline" whose session has already ended changes nothing: no stop is written, and the answer says so
  it("decline of a session already ended changes nothing", () => {
    const item = parked("session-a");
    const message = desk.message(presentation("individual", [item]), now);
    layer.decline("session-a", "test", {});
    const before = payloads("session-a").length;
    expect(desk.answer(press(token(message, 0, "decline")), now).outcome).toBe("already_ended");
    expect(payloads("session-a")).toHaveLength(before);
  });

  // proves D-287, D-311: a token is single use, and the two tokens of one item are separate: a used one is refused and
  // journalled; each refusal acts on nothing
  it("refuses a used token", () => {
    const item = parked("session-a");
    const message = desk.message(presentation("individual", [item]), now);
    const keep = token(message, 0, "keep");
    expect(desk.answer(press(keep), now).outcome).toBe("kept");
    expect(desk.answer(press(keep), now).outcome).toBe("refused:used_token");
    expect(layer.stopFor("session-a", null)).toBeNull();
    expect(payloads(desk.record).filter((payload) => payload["type"] === "phone_refused")).toEqual([expect.objectContaining({ why: "used_token" })]);
  });

  // proves D-297, D-311: a token expires one hour after it was sent, and in no other way: one second before, it acts;
  // at the hour, it is refused; the item's leaving or its task's state never ends it
  it("expires a token one hour after it was sent, and in no other way", () => {
    const item = parked("session-a");
    const message = desk.message(presentation("individual", [item]), now);
    now += PHONE_TOKEN_LIFE_MS - 1;
    expect(desk.answer(press(token(message, 0, "keep")), now).outcome).toBe("kept");
    now += 1;
    expect(desk.answer(press(token(message, 0, "decline")), now).outcome).toBe("refused:expired_token");
    expect(layer.stopFor("session-a", null)).toBeNull();
  });

  // proves D-297, D-437: a clock set back before the token was sent never lengthens its life: such a press is refused
  it("refuses a press timed before its token was sent", () => {
    const item = parked("session-a");
    const message = desk.message(presentation("individual", [item]), now);
    expect(desk.answer(press(token(message, 0, "decline")), now - 1).outcome).toBe("refused:expired_token");
    expect(layer.stopFor("session-a", null)).toBeNull();
  });

  // proves D-287, D-297, D-435: a restart forgets no token, no use and no expiry: a used token stays refused, an unused
  // one still acts within its hour
  it("keeps tokens, uses and expiries across a restart", async () => {
    const item = parked("session-a");
    const message = desk.message(presentation("individual", [item]), now);
    expect(desk.answer(press(token(message, 0, "keep")), now).outcome).toBe("kept");
    await layer.close();
    layer = await open();
    surfaces = new Surfaces(layer);
    desk = new PhoneDesk(layer, surfaces, { chatId: CHAT, userId: USER, principal: "alireza" });
    expect(desk.answer(press(token(message, 0, "keep")), now).outcome).toBe("refused:used_token");
    expect(desk.answer(press(token(message, 0, "decline")), now).outcome).toBe("declined");
  });
});

describe("Invariant 4, D-277, D-287: every update from Telegram is untrusted input", () => {
  // proves invariant 4, D-277, D-287, property test (D-439): random updates of every kind never act, and each is
  // journalled as refused, once, under its own update id, with the fixed reason for its kind:
  //   free text, edited messages, two kinds at once, unknown kinds, junk -> not_a_button
  //   a press from another chat or another user                         -> other_chat_or_user
  //   a press with no sender, or no message                            -> unreadable
  //   data not shaped as a token (any string)                           -> not_a_token (unless it happens to be one)
  //   a forged token, shaped exactly as JUNO's, that JUNO never issued -> unknown_token
  // nothing is stopped or noted in a task's record, and the answer is JUNO's own words, never an echo
  it("never acts on an update that is not a live button press, and journals each refusal with its reason", () => {
    const item = parked("session-a");
    const message = desk.message(presentation("individual", [item]), now);
    const live = token(message, 0, "decline");
    const before = payloads("session-a").length;
    const query = (fields: Record<string, unknown>): Record<string, unknown> => ({ callback_query: { id: "q", from: { id: USER }, message: { chat: { id: CHAT } }, data: live, ...fields } });
    const forged = fc.uint8Array({ minLength: 24, maxLength: 24 }).map((bytes) => Buffer.from(bytes).toString("base64url"));
    const labelled: fc.Arbitrary<{ readonly update: Record<string, unknown>; readonly why: string | ((data: string) => string) }> = fc.oneof(
      fc.string().map((text) => ({ update: { message: { message_id: 1, chat: { id: CHAT }, from: { id: USER }, text } }, why: "not_a_button" })),
      fc.constant({ update: { edited_message: { message_id: 1, chat: { id: CHAT }, text: live } }, why: "not_a_button" }),
      fc.constant({ update: { ...query({}), message: { text: "two kinds" } }, why: "not_a_button" }),
      fc.string({ minLength: 1, maxLength: 12 }).filter((key) => key !== "update_id" && key !== "callback_query").map((key) => ({ update: { [key]: { data: live } }, why: "not_a_button" })),
      fc.integer().filter((id) => id !== USER).map((id) => ({ update: query({ from: { id } }), why: "other_chat_or_user" })),
      fc.integer().filter((id) => id !== CHAT).map((id) => ({ update: query({ message: { chat: { id } } }), why: "other_chat_or_user" })),
      fc.constant({ update: { callback_query: { id: "q", message: { chat: { id: CHAT } }, data: live } }, why: "unreadable" }),
      fc.constant({ update: { callback_query: { id: "q", from: { id: USER }, data: live } }, why: "unreadable" }),
      fc.string({ maxLength: 200 }).map((data) => ({ update: query({ data }), why: (sent: string) => (/^[A-Za-z0-9_-]{32}$/.test(sent) ? "unknown_token" : "not_a_token") })),
      forged.filter((data) => data !== live).map((data) => ({ update: query({ data }), why: "unknown_token" })),
    );
    // What the desk's record gained since the last case: only the bytes appended to its entries file since then, so each
    // case reads what it added and the property's cost stays linear in its runs (D-474; re-reading and re-verifying the
    // whole record per case made it quadratic). The whole chain is verified once after the property, and every entry
    // read here must be the verified chain's own (below), so what each case asserts is unchanged.
    const file = entriesFile(layer.root, desk.record);
    const start = readTrajectory(layer.root, desk.record).length;
    let offset = statSync(file).size;
    const read: TrajectoryEntry[] = [];
    const fresh = (): Record<string, unknown>[] => {
      const size = statSync(file).size;
      const bytes = Buffer.alloc(size - offset);
      const fd = openSync(file, "r");
      try {
        readSync(fd, bytes, 0, bytes.length, offset);
      } finally {
        closeSync(fd);
      }
      offset = size;
      const entries = bytes.toString("utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as TrajectoryEntry);
      read.push(...entries);
      return entries.map((entry) => {
        const blob = readPayload(layer.root, entry.payload_ref);
        return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
      });
    };
    fc.assert(
      fc.property(labelled, ({ update, why }) => {
        updates += 1;
        const result = desk.answer({ update_id: updates, ...update }, now);
        const expected = typeof why === "string" ? why : why(String((update["callback_query"] as Record<string, unknown>)["data"]));
        expect(result.outcome).toBe(`refused:${expected}`);
        if (result.answer !== null) expect(result.answer.text).toBe("Not accepted.");
        // Exactly one refusal journalled for it, under its own update id, with that reason, and nothing it held.
        const added = fresh().filter((payload) => payload["type"] === "phone_refused");
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({ type: "phone_refused", why: expected, update_id: updates });
        for (const key of Object.keys(added[0] ?? {})) expect(["type", "why", "update_id", "kinds"]).toContain(key);
        expect(payloads("session-a")).toHaveLength(before);
        expect(layer.stopFor("session-a", null)).toBeNull();
      }),
      { numRuns: 300 },
    );
    // Every entry the cases read is the verified chain's own, in order, and the chain holds nothing else since (D-474).
    expect(read).toEqual(readTrajectory(layer.root, desk.record).slice(start));
    // An update with no readable id is refused and journalled too, with no id.
    expect(desk.answer({ callback_query: { id: "q", from: { id: USER }, message: { chat: { id: CHAT } }, data: live } }, now).outcome).toBe("refused:unreadable");
    expect(payloads(desk.record).filter((payload) => payload["type"] === "phone_refused").at(-1)).toEqual({ type: "phone_refused", why: "unreadable" });
    // The live token acts once; the same update replayed (D-438: whatever its id, an old one included) is refused, its
    // token used.
    const pressed = press(live);
    expect(desk.answer(pressed, now).outcome).toBe("declined");
    expect(desk.answer(pressed, now).outcome).toBe("refused:used_token");
    expect(desk.answer({ ...pressed, update_id: 1 }, now).outcome).toBe("refused:used_token");
    // Hang guard, sized by D-471 (D-589): its work is 300 cases, each journalling one refusal: 1,575 file flushes (fsync),
    // counted with strace; at 300 writes a second (the operator's disk shape, D-469) that is at least 5.25 s, more than
    // vitest's 5 s default, which was never sized for it (B-157). Slowest of seven runs measured on that shape
    // (verify-slow-disk): 7.655 s, × about 3 = 23 s, rounded up to 25 s.
  }, 25_000);
});
