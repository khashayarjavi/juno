import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { AgentLaunch, AgentLauncher, AgentProcess } from "../src/index.js";
import { IsolationError, agentAccountLauncher } from "../src/index.js";

/**
 * A test's agent launcher (D-511): it records every launch the engine asks for and answers a stand-in process that runs
 * nothing, so the unit suite proves what the engines ask the launcher for. Only the rootless jobs start real processes
 * as the agent account (test/rootless/engine-isolation.test.ts). `refuse`: every launch is refused, as the real one
 * refuses a process that runs as the service's account.
 */
export class RecordingLauncher implements AgentLauncher {
  readonly account = 4242;
  readonly launches: AgentLaunch[] = [];
  readonly processes: StandInProcess[] = [];
  refuse: string | null = null;

  launch(spec: AgentLaunch): AgentProcess {
    this.launches.push(spec);
    const started = new StandInProcess(this.refuse, this.account);
    this.processes.push(started);
    return started;
  }
}

export class StandInProcess extends EventEmitter implements AgentProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly started: Promise<{ readonly pid: number; readonly uid: number }>;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  /** Every signal the engine sent, in order. */
  readonly signals: NodeJS.Signals[] = [];

  constructor(refusal: string | null, uid: number) {
    super();
    this.started = refusal === null ? Promise.resolve({ pid: 4242, uid }) : Promise.reject(new IsolationError(refusal));
    this.started.catch(() => undefined);
    if (refusal !== null) {
      queueMicrotask(() => {
        this.exitCode = 1;
        this.stdout.end();
        if (this.listenerCount("error") > 0) this.emit("error", new IsolationError(refusal));
        this.emit("exit", 1, null);
      });
    }
    // Standard input closed: the stand-in exits, as Claude Code does.
    this.stdin.on("finish", () => this.#exit(0, null));
  }

  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    this.killed = true;
    this.#exit(null, signal);
    return true;
  }

  #exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.emit("exit", code, signal);
  }
}

/**
 * The real agent account's launcher, as the environment names it (the rootless jobs, set by
 * scripts/rootless/run-verify.sh, and the operator's proofs): `JUNO_AGENT_LAUNCHER_SOCKET`, the launcher's socket, and
 * `JUNO_AGENT_UID`, the agent account's uid. Throws when either is missing: a proof never runs without isolation.
 */
export function agentLauncherFromEnvironment(environment: Readonly<Record<string, string | undefined>> = process.env): AgentLauncher {
  const socket = environment["JUNO_AGENT_LAUNCHER_SOCKET"];
  const account = environment["JUNO_AGENT_UID"];
  if (socket === undefined || account === undefined || !/^\d+$/.test(account)) throw new Error("set JUNO_AGENT_LAUNCHER_SOCKET and JUNO_AGENT_UID: engines start only as the agent account (R2, D-511)");
  return agentAccountLauncher({ socket, account: Number(account) });
}

/**
 * The service's exchange folder the environment names (`JUNO_ENGINE_EXCHANGE`): the service's, its group the agent
 * account's, mode 2750 (D-511). Throws when it is missing.
 */
export function exchangeFromEnvironment(environment: Readonly<Record<string, string | undefined>> = process.env): string {
  const folder = environment["JUNO_ENGINE_EXCHANGE"];
  if (folder === undefined || !folder.startsWith("/")) throw new Error("set JUNO_ENGINE_EXCHANGE to the service's exchange folder (D-511)");
  return folder;
}
