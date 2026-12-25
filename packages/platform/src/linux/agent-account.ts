import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { type Socket, connect } from "node:net";
import { type Duplex, PassThrough, type Readable, Writable } from "node:stream";
import type { Confines } from "../contract.js";
import { FRAME, FrameReader, frame } from "./agent-launcher.mjs";

/**
 * Engines never run as the service's account (director ruling R2, D-507; Phase 1 Increment 1.1; D-511). Every engine's
 * agent process (Claude Code under the SDK, a command of engine open), and so every command it runs, is started by the agent
 * account's launcher (`agent-launcher.mjs`), running as that account: the service asks it over its Unix socket, and
 * this side checks, from the system's own record of the process (`/proc/<pid>/status`), that the process runs as the
 * agent account and not as the service's. A process that does not is killed and the engine refused at start.
 */

/** What the service asks the launcher to start. */
export type AgentLaunch = {
  /** The absolute path of the program: one the launcher's own configuration lists. */
  readonly program: string;
  readonly args: readonly string[];
  /** The absolute working folder. */
  readonly cwd: string;
  /** Variables set on top of the agent account's own environment. Never a secret the agent account could reuse (R2). */
  readonly env: Readonly<Record<string, string>>;
  /** Variables of the agent account's own environment the program must not get. */
  readonly remove?: readonly string[];
  /** `account`: the agent account's own home (its Claude Code sign-in); `private`: a fresh one, removed at the end. */
  readonly home: "account" | "private";
  /** What it may use where the system's own box holds it (`AgentLauncher.boxed`); the accounts' launcher needs none. */
  readonly confines?: Confines;
};

/** The process the launcher started, as the Claude Agent SDK's `SpawnedProcess` reads one (sdk.d.ts 0.3.346). */
export interface AgentProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  /** What it, or what holds it, says as an error, where the launcher hands that on. */
  readonly stderr?: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal: NodeJS.Signals): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: "error", listener: (error: Error) => void): void;
  off(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  off(event: "error", listener: (error: Error) => void): void;
  /** Resolves once the process is known to run as the agent account; rejects when it was refused or failed to start. */
  readonly started: Promise<{ readonly pid: number; readonly uid: number }>;
  /**
   * Resolves once nothing the launch started is alive, so nothing of it can change a file any more (D-669). While that
   * is not known, and when it never will be (the launcher was lost), it stays unresolved.
   */
  readonly gone: Promise<void>;
  /** A connection to `port` of this machine as the process sees it, where it, or a program it started, listens. */
  reach(port: number): Duplex;
}

/** Starts agent processes. The engines take one; only `agentAccountLauncher` makes one outside a test. */
export interface AgentLauncher {
  /** The agent account's uid. */
  readonly account: number;
  /** Whether it starts each process in a box of the system's own: then every launch says what the box may use, and `JUNO_ADDRESS` in it is the one way out. */
  readonly boxed: boolean;
  /** Whether anything but JUNO's judgement keeps a process from what it may not have. At level Basic nothing does (spec/architecture.md §5.6): an engine then keeps the program's own file tools from the secret files itself. */
  readonly holds: boolean;
  /** The one program of its list through which it starts any other, where it starts a list alone: that program's path, then the other's words. */
  readonly through?: string;
  launch(spec: AgentLaunch): AgentProcess;
}

export class IsolationError extends Error {
  override readonly name = "IsolationError";
}

/** The real, effective, saved and file-system uids of a process, from `/proc/<pid>/status`; null when it is gone. */
export function processUids(pid: number, proc = "/proc"): readonly number[] | null {
  let status: string;
  try {
    status = readFileSync(`${proc}/${String(pid)}/status`, "utf8");
  } catch {
    return null;
  }
  const line = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/m.exec(status);
  return line === null ? null : line.slice(1, 5).map(Number);
}

/**
 * THE judgement of whether a started process may serve as an engine's agent process (D-413): every uid it holds is the
 * agent account's, and that account is neither the service's nor root. Answers null when it may, or the reason it may
 * not.
 */
export function isolationRefusal(uids: readonly number[] | null, account: number, service: number): string | null {
  if (account === service) return `the agent account (uid ${String(account)}) is the service's own account, so no engine is started (R2)`;
  if (account === 0) return "the agent account is root, so no engine is started (R2)";
  if (uids === null) return "the engine's process could not be found to check its account, so it is refused (R2)";
  if (uids.includes(service)) return `the engine's process runs as the service's account (uid ${String(service)}), so it is refused (R2)`;
  if (!uids.every((uid) => uid === account)) return `the engine's process runs as uid ${uids.join("/")}, not the agent account (uid ${String(account)}), so it is refused (R2)`;
  return null;
}

/**
 * The launcher on the agent account's side: `socket`, the launcher's socket; `account`, the agent account's uid. Refuses
 * at once when the account is the service's own or root.
 */
export function agentAccountLauncher(options: { readonly socket: string; readonly account: number }): AgentLauncher {
  const service = typeof process.getuid === "function" ? process.getuid() : -1;
  if (!Number.isInteger(options.account) || options.account < 0) throw new IsolationError(`the agent account is a uid, not ${String(options.account)}`);
  const refusal = isolationRefusal([options.account], options.account, service);
  if (refusal !== null) throw new IsolationError(refusal);
  return {
    account: options.account,
    boxed: false,
    holds: true,
    through: "/usr/bin/env",
    launch: (spec) => new LaunchedProcess(open(options.socket), spec, (pid) => isolationRefusal(processUids(pid), options.account, service)),
  };
}

/** The launcher's Unix socket: a path, never a host or a port. */
function open(socketPath: string): Socket {
  return connect(socketPath);
}

/** A process started by the launcher, reached over its connection (`agent-launcher.mjs`'s wire protocol). */
export class LaunchedProcess extends EventEmitter implements AgentProcess {
  readonly stdin: Writable;
  readonly stdout = new PassThrough();
  readonly started: Promise<{ readonly pid: number; readonly uid: number }>;
  readonly gone: Promise<void>;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly #socket: Socket;
  readonly #reader = new FrameReader();
  /** Frames for the launcher, held until the process is known to run as the agent account. */
  #held: Buffer[] | null = [];
  #ended = false;
  #resolve: (value: { readonly pid: number; readonly uid: number }) => void = () => undefined;
  #reject: (error: Error) => void = () => undefined;
  #gone: () => void = () => undefined;

  /** `judge` answers null when the started process may serve, or why not. */
  constructor(socket: Socket, spec: AgentLaunch, judge: (pid: number) => string | null) {
    super();
    this.#socket = socket;
    this.started = new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    this.gone = new Promise((resolve) => (this.#gone = resolve));
    // A refusal is reported through `started`, `error` and `exit`; whoever waits on none of them is not left with an
    // unhandled rejection.
    this.started.catch(() => undefined);
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        this.#send(frame(FRAME.input, chunk));
        done();
      },
      final: (done) => {
        this.#send(frame(FRAME.close));
        done();
      },
    });
    this.stdin.on("error", () => undefined);
    socket.on("error", (error) => this.#end(1, null, new IsolationError(`the agent launcher could not be reached: ${error.message}`)));
    socket.on("close", () => this.#end(1, null, new IsolationError("the agent launcher closed the connection before the process exited")));
    socket.on("data", (chunk: Buffer) => {
      let frames: { readonly type: string; readonly payload: Buffer }[];
      try {
        frames = this.#reader.push(chunk);
      } catch (error: unknown) {
        socket.destroy();
        this.#end(1, null, new IsolationError(`the agent launcher sent a frame that cannot be read: ${error instanceof Error ? error.message : String(error)}`));
        return;
      }
      for (const { type, payload } of frames) this.#receive(type, payload, judge);
    });
    socket.write(frame(FRAME.launch, JSON.stringify({ program: spec.program, args: [...spec.args], cwd: spec.cwd, env: { ...spec.env }, ...(spec.remove === undefined ? {} : { remove: [...spec.remove] }), home: spec.home })));
  }

  kill(signal: NodeJS.Signals): boolean {
    if (this.#ended) return false;
    this.killed = true;
    this.#send(frame(FRAME.kill, signal));
    return true;
  }

  reach(port: number): Duplex {
    return connect({ host: "127.0.0.1", port });
  }

  #send(bytes: Buffer): void {
    if (this.#ended) return;
    if (this.#held !== null) this.#held.push(bytes);
    else this.#socket.write(bytes);
  }

  #receive(type: string, payload: Buffer, judge: (pid: number) => string | null): void {
    if (type === FRAME.gone) this.#gone();
    if (this.#ended) return;
    if (type === FRAME.started) {
      const started = parseStarted(payload);
      const refusal = started === null ? "the agent launcher reported a start that cannot be read, so the engine is refused (R2)" : judge(started.pid);
      if (started === null || refusal !== null) {
        // The process is never used: it is killed, and the connection closed, before any input reaches it.
        this.#socket.end(frame(FRAME.kill, "SIGKILL"));
        this.#end(1, null, new IsolationError(refusal ?? "refused"));
        return;
      }
      const held = this.#held ?? [];
      this.#held = null;
      for (const bytes of held) this.#socket.write(bytes);
      this.#resolve(started);
    } else if (type === FRAME.output) {
      if (this.#held === null) this.stdout.write(payload);
    } else if (type === FRAME.exit) {
      const exit = parseExit(payload);
      this.#end(exit.code, exit.signal, null);
      // What is left is the launcher's word that nothing is: it keeps no program that only wants to exit waiting.
      this.#socket.unref();
    } else if (type === FRAME.refused) {
      // Refused before anything started: nothing is left of it.
      if (this.#held !== null) this.#gone();
      this.#end(1, null, new IsolationError(`the agent launcher refused: ${parseReason(payload)}`));
    }
  }

  #end(code: number | null, signal: NodeJS.Signals | null, error: Error | null): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#held = null;
    this.exitCode = code;
    this.signalCode = signal;
    if (error !== null) this.#socket.destroy();
    this.stdout.end();
    if (error !== null) {
      this.#reject(error);
      if (this.listenerCount("error") > 0) this.emit("error", error);
    } else this.#reject(new IsolationError("the engine's process exited"));
    this.emit("exit", code, signal);
  }
}

function parseJson(payload: Buffer): unknown {
  try {
    return JSON.parse(payload.toString("utf8")) as unknown;
  } catch {
    return null;
  }
}

function parseStarted(payload: Buffer): { readonly pid: number; readonly uid: number } | null {
  const value = parseJson(payload);
  if (typeof value !== "object" || value === null) return null;
  const pid = "pid" in value ? value.pid : undefined;
  const uid = "uid" in value ? value.uid : undefined;
  return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && typeof uid === "number" ? { pid, uid } : null;
}

function parseExit(payload: Buffer): { readonly code: number | null; readonly signal: NodeJS.Signals | null } {
  const value = parseJson(payload);
  const code = typeof value === "object" && value !== null && "code" in value && typeof value.code === "number" ? value.code : null;
  const signal = typeof value === "object" && value !== null && "signal" in value && typeof value.signal === "string" ? (value.signal as NodeJS.Signals) : null;
  return { code, signal };
}

function parseReason(payload: Buffer): string {
  const value = parseJson(payload);
  return typeof value === "object" && value !== null && "reason" in value && typeof value.reason === "string" ? value.reason : "no reason given";
}
