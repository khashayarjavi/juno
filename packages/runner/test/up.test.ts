import { describe, expect, it } from "vitest";
import { commandText, serviceLogCommand } from "../../journal/src/index.js";
import { type KeepUpRecord, type UpIo, runUp, startingLine } from "../src/up.js";

/**
 * Phase 1 Increment 1.11 item 2 (D-569): `juno up`, which juno.cmd runs before it opens JUNO, starts the service when
 * it is down and waits for it, within `service.cold_start_seconds`, showing "starting JUNO… (N s)". Its clock is a
 * stand-in that advances when asked (D-465: no test waits on time); "the service answers after N ticks" is the event.
 */

type Seen = { out: string; err: string; starts: number; ticks: number; records: KeepUpRecord[] };

function machine(answersAfter: number | null, seconds = 180, startCode = 0): { io: UpIo; seen: Seen } {
  const seen: Seen = { out: "", err: "", starts: 0, ticks: 0, records: [] };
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
    record: (value) => seen.records.push(value),
    now: () => new Date("2026-12-20T08:00:00.000Z"),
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

  // proves item 2: the Windows logon task's run is recorded, with the idle timeout it read, for juno doctor
  it("records the logon task's run and the idle timeout it read", async () => {
    const { io, seen } = machine(0);
    expect(await runUp(["--logon", "--idle-timeout", "-1"], io)).toBe(0);
    expect(seen.records).toEqual([{ logon_at: "2026-12-20T08:00:00.000Z", idle_timeout: "-1" }]);
    expect(await runUp(["--logon", "--idle-timeout", "(none)"], io)).toBe(0);
    expect(await runUp(["--logon"], io)).toBe(2);
    expect(await runUp(["--idle-timeout", "-1"], io)).toBe(2);
    expect(await runUp(["--logon", "--idle-timeout", "$(id)"], io)).toBe(2);
  });
});
