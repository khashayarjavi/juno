import { EventEmitter } from "node:events";
import { type Duplex, PassThrough } from "node:stream";
import type { AgentLaunch, AgentLauncher, AgentProcess } from "../../platform/src/index.js";
import { IsolationError } from "../../platform/src/index.js";

/**
 * A recording agent launcher (D-511; in the engine package's own code since Phase 1 Increment 1.8, D-549, for the
 * conformance worlds the service runs when it registers an engine): it records every launch the engine asks for and
 * answers a stand-in process that runs nothing, so the suite proves what the engines ask the launcher for. Only the rootless jobs start real processes
 * as the agent account (test/rootless/engine-isolation.test.ts). `refuse`: every launch is refused, as the real one
 * refuses a process that runs as the service's account.
 */
export class RecordingLauncher implements AgentLauncher {
  readonly account = 4242;
  readonly boxed: boolean;
  readonly holds: boolean;
  readonly launches: AgentLaunch[] = [];
  readonly processes: StandInProcess[] = [];
  refuse: string | null = null;

  /** `boxed`: it is told what a box may use, as the launcher of a system's own box is (3A.5). */
  constructor(options: { readonly boxed?: boolean; readonly holds?: boolean } = {}) {
    this.boxed = options.boxed ?? false;
    this.holds = options.holds ?? true;
  }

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
  /** The stand-in runs nothing: gone once it exited; a test may give another. */
  gone: Promise<void> = new Promise((resolve) => this.once("exit", () => resolve()));
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  /** Every signal the engine sent, in order. */
  readonly signals: NodeJS.Signals[] = [];

  /** Nothing of a stand-in listens. */
  reach(): Duplex {
    return new PassThrough().destroy(new Error("a stand-in serves nothing"));
  }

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

  /** The program ends by itself. */
  exit(code: number): void {
    this.#exit(code, null);
  }

  #exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.emit("exit", code, signal);
  }
}

