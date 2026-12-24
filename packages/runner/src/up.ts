import { defineParameter } from "../../config/src/index.js";
import { HOOK_SERVICE_UNIT, commandText, serviceLogCommand } from "../../journal/src/index.js";

/**
 * `juno up` (Phase 1 Increment 1.11 item 2; D-569): JUNO's service is up, or is started and waited for, so the
 * operator never meets a JUNO that fails to answer.
 *
 *   juno up                                  waits for the service, starting it when it is down; prints
 *                                            "starting JUNO… (N s)" while it waits (juno.cmd runs this first)
 *   juno up --logon --idle-timeout <value>   the same, run by the Windows logon task (juno-up.ps1): it also records
 *                                            that the task ran, and the distribution's idle timeout it read in
 *                                            Windows' .wslconfig, for `juno doctor` to check
 *
 * Run as juno-runner (wsl.exe -u juno-runner): it starts only that account's own user service, through the service
 * manager as an argument list, and never anything as root.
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
  doc: "How long juno.cmd (through `juno up`) waits for JUNO's service to answer after a cold start before it says it did not.",
});
export const UP_PARAMETERS = Object.freeze([SERVICE_COLD_START_SECONDS]);

/** What the Windows logon task recorded (D-569): when it last ran, and the idle timeout it read in .wslconfig. */
export type KeepUpRecord = { readonly logon_at: string; readonly idle_timeout: string };

export type UpIo = {
  /** Whether the service answers on its Service API socket now. */
  answers(): Promise<boolean>;
  /** Asks the service manager to start JUNO's service (`systemctl --user start juno-hook.service`); its exit code. */
  start(): Promise<number>;
  /** What the service said last, once it has ended instead of starting; null while it may still answer, or where the system keeps it. */
  gaveUp?(): string | null;
  /** Resolves after one second; the clock JUNO waits on (replaced in tests, which never wait on time, D-465). */
  tick(): Promise<void>;
  /** Writes the logon task's record. */
  record(value: KeepUpRecord): void;
  now(): Date;
  readonly seconds: number;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

/** THE words `juno up` shows while it waits (the plan's "starting JUNO… (N s)"). */
export function startingLine(seconds: number): string {
  return `starting JUNO… (${String(seconds)} s)`;
}

const USAGE = "usage: juno up [--logon --idle-timeout <value>]\n";

/** Runs `juno up`; 0 once the service answers, 1 when it did not within `service.cold_start_seconds`. */
export async function runUp(args: readonly string[], io: UpIo): Promise<number> {
  const logon = args[0] === "--logon";
  if (!(args.length === 0 || (logon && args.length === 3 && args[1] === "--idle-timeout" && /^-?[0-9]{1,12}$|^\(none\)$/.test(args[2] ?? "")))) {
    io.err(USAGE);
    return 2;
  }
  if (logon) io.record({ logon_at: io.now().toISOString(), idle_timeout: args[2] ?? "" });
  if (await io.answers()) return 0;
  const started = await io.start();
  if (started !== 0) io.err(`juno up: the service manager did not start ${HOOK_SERVICE_UNIT} (exit ${String(started)}); waiting for it anyway\n`);
  for (let waited = 1; waited <= io.seconds; waited += 1) {
    await io.tick();
    io.out(`\r${startingLine(waited)}`);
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
  io.err(`juno up: JUNO's service did not answer within ${String(io.seconds)} s (the parameter service.cold_start_seconds). In the JUNO command prompt, ${commandText(serviceLogCommand())} says why, and \`juno doctor\` checks every piece.\n`);
  return 1;
}
