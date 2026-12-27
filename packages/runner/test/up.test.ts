import { describe, expect, it } from "vitest";
import { commandText, serviceLogCommand } from "../../journal/src/index.js";
import { type UpIo, runUp, startingLine } from "../src/up.js";

/**
 * Phase 1 Increment 1.11 item 2 (D-569): `juno up` starts the service when
 * it is down and waits for it, within `service.cold_start_seconds`, showing "starting JUNO… (N s)". Its clock is a
 * stand-in that advances when asked (D-465: no test waits on time); "the service answers after N ticks" is the event.
 */

type Seen = { out: string; err: string; starts: number; ticks: number };

function machine(answersAfter: number | null, seconds = 180, startCode = 0): { io: UpIo; seen: Seen } {
  const seen: Seen = { out: "", err: "", starts: 0, ticks: 0 };
  const io: UpIo = {
    answers: () => Promise.resolve(answersAfter !== null && seen.ticks >= answersAfter),
    start: () => {
      seen.starts += 1;
      return Promise.resolve(startCode);
    },
    tick: () => {
      seen.ticks += 1;
      return Promise.resolve();
    },
    seconds,
    out: (text) => (seen.out += text),
    err: (text) => (seen.err += text),
  };
  return { io, seen };
}

describe("Increment 1.11 item 2: juno up starts JUNO when it is down and waits for it (D-569)", () => {
  // proves item 2: a service that answers is left alone: nothing is started and nothing is shown
  it("does nothing when the service already answers", async () => {
    const { io, seen } = machine(0);
    expect(await runUp([], io)).toBe(0);
    expect(seen).toMatchObject({ starts: 0, ticks: 0, out: "" });
  });

  // proves item 2: a service that is down is started once, and the wait shows "starting JUNO… (N s)" each second until
  // it answers (60 ticks: the cold start measured on the operator's machine)
  it("starts a service that is down and shows starting JUNO… (N s) until it answers", async () => {
    const { io, seen } = machine(60);
    expect(await runUp([], io)).toBe(0);
    expect(seen.starts).toBe(1);
    expect(seen.ticks).toBe(60);
    expect(startingLine(60)).toBe("starting JUNO… (60 s)");
    expect(seen.out).toContain("\rstarting JUNO… (1 s)");
    expect(seen.out).toContain("\rstarting JUNO… (60 s)\n");
    expect(seen.err).toBe("");
  });

  // proves item 2 and D-471: past the guard it stops waiting and says how to find out why, instead of hanging
  it("stops at service.cold_start_seconds and says what to run", async () => {
    const { io, seen } = machine(null, 180);
    expect(await runUp([], io)).toBe(1);
    expect(seen.ticks).toBe(180);
    expect(seen.err).toContain("did not answer within 180 s (the parameter service.cold_start_seconds)");
    expect(seen.err).toContain(`${commandText(serviceLogCommand())} says why`);
  });

  // proves the command takes nothing: what an earlier JUNO's logon task passed is refused, and starts nothing
  it("refuses arguments", async () => {
    const { io, seen } = machine(null);
    expect(await runUp(["--logon"], io)).toBe(2);
    expect(seen).toMatchObject({ starts: 0, err: "usage: juno up\n" });
  });
});

describe("point 3: a start wastes no time and meets no service on its way out (D-789, D-790)", () => {
  // proves D-789: the wait is looked at many times a second, and still says whole seconds and keeps its limit
  it("asks often and counts seconds", async () => {
    const { io, seen } = machine(25, 180);
    expect(await runUp([], { ...io, perSecond: 10 })).toBe(0);
    expect(seen.ticks).toBe(25);
    expect(seen.out).toBe("\rstarting JUNO… (1 s)\rstarting JUNO… (2 s)\n");
    const never = machine(null, 3);
    expect(await runUp([], { ...never.io, perSecond: 10 })).toBe(1);
    expect(never.seen.ticks).toBe(30);
  });

  // proves D-790: a new service is started only once the one that is ending is gone, since that one holds the journal
  it("waits for an ending service to be gone before it starts another", async () => {
    const { io, seen } = machine(null, 180);
    let startedAt = -1;
    const code = await runUp([], {
      ...io,
      ending: () => Promise.resolve(seen.ticks < 4),
      start: () => Promise.resolve(void (startedAt = seen.ticks)).then(() => 0),
      answers: () => Promise.resolve(startedAt >= 0 && seen.ticks > startedAt),
    });
    expect([code, startedAt]).toEqual([0, 4]);
  });
});
