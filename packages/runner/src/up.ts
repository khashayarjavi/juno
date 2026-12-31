import { defineParameter } from "../../config/src/index.js";
import { commandText, serviceLogCommand } from "../../journal/src/index.js";

/**
 * `juno up` (Phase 1 Increment 1.11 item 2; D-569): JUNO's service is up, or is started and waited for, so the
 * operator never meets a JUNO that fails to answer. It prints "starting JUNO… (N s)" while it waits.
 */

/**
 * D-569: how long `juno up` waits for a cold service to answer. Sized per D-471 from the operator's machine: a cold
 * start (the distribution booting, systemd, then the service reading its anchors and checking its engines) took about
 * 60 s to answer on 2026-12-20; × 3, as the other hang guards sized from one measurement (D-560), is 180 s.
 */
export const SERVICE_COLD_START_SECONDS = defineParameter({
  id: "service.cold_start_seconds",
  type: "integer",
  range: { min: 30, max: 3_600 },
  default: 180,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How long `juno up`, and JUNO when it opens, wait for JUNO's service to answer after a cold start before they say it did not.",
});
/** D-789: how often a start is looked for: a tenth of a second adds at most that much to the start. */
export const SERVICE_UP_POLL_MS = defineParameter({
  id: "service.up_poll_ms",
  type: "integer",
  range: { min: 20, max: 1_000 },
  default: 100,
  unit: "milliseconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How often `juno up`, and JUNO when it opens, ask whether JUNO's service answers yet.",
});
export const UP_PARAMETERS = Object.freeze([SERVICE_COLD_START_SECONDS, SERVICE_UP_POLL_MS]);

export type UpIo = {
  /** Whether the service answers on its Service API socket now. */
  answers(): Promise<boolean>;
  /** Starts JUNO's service; 0 once it was started. */
  start(): Promise<number>;
  /** What the service said last, once it has ended instead of starting; null while it may still answer, or where the system keeps it. */
  gaveUp?(): string | null;
  /** Whether the service that answers there is on its way out: a new one is started only once it is gone (D-790). */
  ending?(): Promise<boolean>;
  /** How many times `tick` resolves in a second; one where it is not said. */
  readonly perSecond?: number;
  /** Resolves after a second's `perSecond`th part; the clock JUNO waits on (replaced in tests, which never wait on time, D-465). */
  tick(): Promise<void>;
  readonly seconds: number;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

/** THE words `juno up` shows while it waits (the plan's "starting JUNO… (N s)"). */
export function startingLine(seconds: number): string {
  return `starting JUNO… (${String(seconds)} s)`;
}

const USAGE = "usage: juno up\n";

/** Runs `juno up`; 0 once the service answers, 1 when it did not within `service.cold_start_seconds`. */
export async function runUp(args: readonly string[], io: UpIo): Promise<number> {
  if (args.length > 0) {
    io.err(USAGE);
    return 2;
  }
  if (await io.answers()) return 0;
  const perSecond = io.perSecond ?? 1;
  const last = io.seconds * perSecond;
  // One that is still ending holds the journal: a new one could not open it.
  for (let waited = 0; waited < last && (await io.ending?.()) === true; waited += 1) await io.tick();
  const started = await io.start();
  if (started !== 0) io.err(`juno up: JUNO's service was not started (${String(started)}); waiting for it anyway\n`);
  for (let waited = 1; waited <= last; waited += 1) {
    await io.tick();
    if (waited % perSecond === 0) io.out(`\r${startingLine(waited / perSecond)}`);
    if (await io.answers()) {
      io.out("\n");
      return 0;
    }
    const said = io.gaveUp?.() ?? null;
    if (said !== null) {
      io.err(`\njuno up: JUNO's service did not start. It said:\n${said}\n`);
      return 1;
    }
  }
  io.out("\n");
  io.err(`juno up: JUNO's service did not answer within ${String(io.seconds)} s (the parameter service.cold_start_seconds). ${commandText(serviceLogCommand())} says why, and \`juno doctor\` checks every piece.\n`);
  return 1;
}
