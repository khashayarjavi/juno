import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PhoneDesk, type PhoneMessage, type Presentation, Surfaces, planOfRecord, shownStatus } from "../../enforcement/src/index.js";
import type { Runner } from "../src/runner.js";
import { type Harness, harness, request, turn } from "./helpers.js";

/**
 * Slice 2 Increment 5 (D-287, D-294, D-302, D-311, D-435) in JUNO's own loop: the phone's "decline" fails the one task
 * its token names, as TTL expiry does (§6.4): the task's plan is then to fail, and resume fails it, asking the model
 * nothing; it does so even after the console has decided its item (the task ran again and parked again) within the hour.
 */

const CHAT = 4242;
const USER = 777;
let h: Harness;
let updates: number;
beforeEach(async () => {
  h = await harness();
  updates = 0;
});
afterEach(() => {
  h.cleanup();
});

/** A provider turn that fails: the task parks `routing_unavailable`, a park resume may follow. */
const unavailable = (): never => {
  throw new Error("provider down");
};
const admitted = async (runner: Runner): Promise<void> => {
  const result = await runner.admit(request());
  if (!result.admitted) throw new Error(`not admitted: ${JSON.stringify(result.failures)}`);
};
const lastPark = (): number => h.entries("task-1").filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
const presentationOf = (parkSeq: number, now: number): Presentation => ({
  kind: "individual",
  slot: "normal",
  at: now,
  items: [{ id: `task-1#${String(parkSeq)}`, reason: "routing_unavailable", informational: false, status: shownStatus(planOfRecord(h.layer, "task-1", now), false) }],
});
const press = (desk: PhoneDesk, message: PhoneMessage | null, action: 0 | 1, now: number) => {
  updates += 1;
  const data = message?.buttons[0]?.[action]?.data ?? "";
  return desk.answer({ update_id: updates, callback_query: { id: `q${String(updates)}`, from: { id: USER }, message: { chat: { id: CHAT } }, data } }, now);
};

describe("D-294, D-311: the phone's decline in JUNO's own loop", () => {
  // proves D-294, D-311, §6.4: "decline" fails exactly the one task its token names: its plan is to fail, `declined`;
  // resume then fails it, asking the model nothing more; "keep parked" before it changed nothing
  it("fails the one task its token names, asking the model nothing", async () => {
    const { runner, provider } = h.runner([unavailable, turn([]), turn([])]);
    await admitted(runner);
    expect((await runner.run("task-1")).state).toBe("parked");
    const desk = new PhoneDesk(h.layer, new Surfaces(h.layer), { chatId: CHAT, userId: USER, principal: "operator" });
    const now = h.now.value.getTime();
    const message = desk.message(presentationOf(lastPark(), now), now);
    expect(message?.buttons).toHaveLength(1);
    expect(press(desk, message, 0, now).outcome).toBe("kept");
    expect(runner.task("task-1")?.state).toBe("parked");
    expect(press(desk, message, 1, now).outcome).toBe("declined");
    expect(planOfRecord(h.layer, "task-1", now)).toMatchObject({ kind: "fail", reason: "declined" });
    const asked = provider.requests.length;
    expect(await runner.resume("task-1")).toMatchObject({ state: "failed", reason: "declined" });
    expect(provider.requests.length).toBe(asked);
  });

  // proves D-311 (D-302 as amended): a "decline" used within its hour after the console decided its item (the task
  // resumed, ran, and parked again under a new item) still fails the one task its token names, and nothing else
  it("still fails the task after the console decided its item, within the hour", async () => {
    const { runner, provider } = h.runner([unavailable, unavailable, turn([])]);
    await admitted(runner);
    expect((await runner.run("task-1")).state).toBe("parked");
    const desk = new PhoneDesk(h.layer, new Surfaces(h.layer), { chatId: CHAT, userId: USER, principal: "operator" });
    const sentAt = h.now.value.getTime();
    const first = lastPark();
    const message = desk.message(presentationOf(first, sentAt), sentAt);
    // The console resumes it: the task runs again and parks again, under a new item.
    expect((await runner.resume("task-1")).state).toBe("parked");
    expect(lastPark()).toBeGreaterThan(first);
    h.now.value = new Date(sentAt + 30 * 60 * 1000);
    expect(press(desk, message, 1, h.now.value.getTime()).outcome).toBe("declined");
    const asked = provider.requests.length;
    expect(await runner.resume("task-1")).toMatchObject({ state: "failed", reason: "declined" });
    expect(provider.requests.length).toBe(asked);
  });

  // proves D-311: a "decline" whose task has already ended changes nothing: no stop is written into its record
  it("changes nothing for a task that has already ended", async () => {
    const { runner } = h.runner([unavailable, turn([])]);
    await admitted(runner);
    await runner.run("task-1");
    const desk = new PhoneDesk(h.layer, new Surfaces(h.layer), { chatId: CHAT, userId: USER, principal: "operator" });
    const now = h.now.value.getTime();
    const message = desk.message(presentationOf(lastPark(), now), now);
    expect((await runner.resume("task-1")).state).toBe("complete_unverified");
    const before = h.entries("task-1").length;
    expect(press(desk, message, 1, now).outcome).toBe("already_ended");
    expect(h.entries("task-1")).toHaveLength(before);
  });
});
