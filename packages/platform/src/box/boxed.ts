import { Buffer } from "node:buffer";
import { type ChildProcess, execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { randomInt } from "node:crypto";
import { join } from "node:path";
import process from "node:process";
import type { Duplex, Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { Confines, FoundConfinement, ProtectionLevel } from "../contract.js";
import { type AgentLaunch, type AgentLauncher, type AgentProcess, IsolationError } from "../linux/agent-account.js";
import { folderRemoved } from "../removed.js";
import { loopback, outside } from "./bridge.mjs";

/**
 * A program held by the operating system's own sandbox (spec/architecture.md §5.6, level Strong; Phase 3A Increment 3A.4;
 * D-673 to D-676). The system's driver says how a box is started (`Boxer`); what is the same for each is here: the
 * program's one way out is its own input and output (bridge.mjs), and nothing of it is alive once the box has ended.
 */

/** What looks after one box from outside, where the program JUNO started is not the whole of it (Linux). */
export interface BoxKeeper {
  /** The box is open, made by the program with the number `pid`: `end` must be called when it may stay open no longer. */
  readonly opened: (pid: number, end: () => void) => void;
  /** Ends everything in it, also before it was said to be open; false: it could not be told. */
  readonly end: (pid: number) => boolean;
  /** Once the program that made it has ended: when nothing of it is alive any more. */
  readonly ended: () => Promise<void>;
}

/** How one system starts a box around `words`. */
export interface Boxer {
  readonly how: string;
  /** Whether a box shares this machine's own loopback, so that JUNO reaches a port in it as any other. */
  readonly sharesLoopback: boolean;
  /** Whether the driver lets a box use one port of this machine alone, which must have its number before the box starts (macOS). */
  readonly onePort?: true;
  /**
   * The program that makes the box and the words it takes; `release` is called once the box has ended. `cwd`: the folder
   * that program itself starts in, where it takes the held one's from its words.
   */
  box(words: readonly string[], port: number, cwd: string, env: Readonly<Record<string, string>>, confines: Confines): { readonly program: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly cwd?: string; readonly release: () => void; readonly keeper?: BoxKeeper };
  /** What tries, in the box, to read what another program was started with: it takes that program's number and a word, and says "closed" (macOS). */
  readonly peek?: readonly string[];
  /** Whether everything of a box ends with it, as the system promises; else the box's own first program ends it all and says so (KIND.swept). */
  readonly endsWhole: boolean;
  /** JUNO stops, and every box is over: what the driver kept from one box to the next is taken back. */
  readonly over?: () => Promise<void>;
}

export const BRIDGE = fileURLToPath(new URL("./bridge.mjs", import.meta.url));
/** What a program of a box starts to reach one of JUNO's services over standard input and output: every box may read it. */
export const RELAY = fileURLToPath(new URL("./relay.mjs", import.meta.url));

/** The process at JUNO's end of a box. */
class BoxedProcess extends EventEmitter implements AgentProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly started: Promise<{ readonly pid: number; readonly uid: number }>;
  readonly gone: Promise<void>;
  /** The box is over and JUNO holds nothing for it any more, whether or not it could see that all of it has ended. */
  readonly over: Promise<void>;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly #child: ChildProcess;
  readonly stderr?: Readable;
  readonly #endsWhole: boolean;
  readonly reach: (port: number) => Duplex;
  readonly #keeper: BoxKeeper | undefined;

  constructor(child: ChildProcess, uid: number, confines: Confines, { endsWhole, sharesLoopback }: Boxer, { release, keeper }: Pick<ReturnType<Boxer["box"]>, "release" | "keeper">) {
    super();
    this.#keeper = keeper;
    this.#child = child;
    this.#endsWhole = endsWhole;
    const { address } = confines;
    const end = outside(child, () => (address === null ? null : address()));
    this.reach = sharesLoopback ? loopback : end.reach;
    this.stdin = end.stdin;
    this.stdout = end.stdout;
    if (child.stderr !== null) this.stderr = child.stderr;
    let said = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (said.length < 2_000) said += chunk.toString("utf8");
    });
    const ended = new Promise<void>((resolve) => {
      child.once("close", async (code, signal) => {
        await keeper?.ended();
        try {
          release();
        } catch {
          // What the box left on the disk is no part of whether it has ended.
        }
        this.exitCode = end.code() ?? code;
        this.signalCode = signal;
        this.emit("exit", this.exitCode, signal);
        resolve();
      });
    });
    this.over = ended;
    this.started = Promise.race([
      end.started.then(() => ({ pid: child.pid ?? 0, uid })),
      ended.then(() => Promise.reject(new Error(`the confined program did not start: ${said.trim().slice(0, 500) || "nothing was said"}`))),
    ]);
    this.started.catch(() => undefined);
    child.on("error", (error) => {
      if (this.listenerCount("error") > 0) this.emit("error", error);
    });
    // Where nobody saw it, JUNO does not say it: a lock then stays until the run's own time is over (D-669).
    this.gone = ended.then(() => (endsWhole || end.swept() ? undefined : new Promise<void>(() => undefined)));
  }

  /** Ends the box and says why. */
  fail(why: Error): void {
    this.kill("SIGKILL");
    if (this.listenerCount("error") > 0) this.emit("error", why);
  }

  kill(signal: NodeJS.Signals): boolean {
    // The bridge ends, and the box's first program ends everything held with it and says so. Ending that one would leave
    // the rest alive with nobody to say it, so a second call has it end a bridge that does not hear (D-704).
    if (!this.#endsWhole) {
      if (!this.killed) this.#child.stdin?.end();
      else this.#child.kill("SIGTERM");
    } else if (this.#keeper?.end(this.#child.pid ?? 0) !== true && !this.#child.kill(signal)) return this.killed;
    this.killed = true;
    return true;
  }
}

/** Every box this JUNO started that is not over. */
const boxes = new Set<BoxedProcess>();
/** The ways boxes were started here. */
const boxers = new Set<Boxer>();

/** JUNO stops: each box still there is ended, and what JUNO holds open or keeps on the disk for it is let go of. */
export async function endBoxes(): Promise<void> {
  // A box told to end already is only waited for: a second word would end it before it has said that all of it is over.
  for (const box of boxes) if (!box.killed) box.kill("SIGTERM");
  await Promise.all([...boxes].map(({ over }) => over));
  await Promise.all([...boxers].map((boxer) => boxer.over?.()));
}

/** Starts the program that makes the box; what JUNO keeps for the box is let go of when that cannot even be tried. */
function begun(boxer: Boxer, uid: number, launch: AgentLaunch, confines: Confines, made: ReturnType<Boxer["box"]>): BoxedProcess {
  try {
    const child = execFile(made.program, [...made.args], { cwd: made.cwd ?? launch.cwd, env: { ...made.env }, encoding: "buffer", maxBuffer: Infinity, windowsHide: true });
    return new BoxedProcess(child, uid, confines, boxer, made);
  } catch (error) {
    made.release();
    throw error;
  }
}

export function startBoxed(boxer: Boxer, uid: number, launch: AgentLaunch, confines: Confines): AgentProcess {
  // The system gives a free port, wherever it need not be named before. One that is named lies below those the system itself
  // hands to every program (from 49152 on macOS): another program that has it makes the bridge end, and with it the start.
  const port = boxer.onePort === true ? randomInt(30_000, 49_152) : 0;
  const words = [process.execPath, BRIDGE, String(port), launch.program, ...launch.args];
  const made = boxer.box(words, port, launch.cwd, { ...confines.variables, ...launch.env }, { ...confines, read: [...confines.read, BRIDGE, RELAY, process.execPath, launch.program] });
  boxers.add(boxer);
  const box = begun(boxer, uid, launch, confines, made);
  boxes.add(box);
  void box.over.then(() => boxes.delete(box));
  box.started.then(({ pid }) => {
    try {
      made.keeper?.opened(pid, () => void box.kill("SIGKILL"));
    } catch (error) {
      // A box JUNO cannot keep watch over is ended, and JUNO goes on.
      box.fail(new Error(`JUNO could not keep watch over a program's sandbox, so it ended the program: ${error instanceof Error ? error.message : String(error)}`));
    }
  }, () => undefined);
  return box;
}

/** The launcher of a system's own box (level Strong): every process it starts is held, or it starts none. */
export function boxLauncher(found: FoundConfinement, account: number): AgentLauncher {
  const { start } = found;
  if (start === null) throw new IsolationError(`nothing of this system holds a program here (level ${found.level}), so no engine is started in a box`);
  return {
    account,
    boxed: true,
    holds: found.level !== "basic",
    launch: (launch) => {
      if (launch.confines === undefined) throw new IsolationError("a program is started in a box only when what it may use is said");
      return start(launch, launch.confines);
    },
  };
}

/** The program JUNO tries a box with, run inside it by the Node.js JUNO runs on: it says what it could do. */
const TRY = `
const fs = require("node:fs"), net = require("node:net"), { execFile } = require("node:child_process");
const [outside, inside, refused, port, juno, peek, ...words] = process.argv.slice(1);
const can = (work) => { try { work(); return true; } catch { return false; } };
const said = {
  read: can(() => fs.readFileSync(outside)),
  change: can(() => fs.appendFileSync(outside, "changed")),
  refused: can(() => fs.readFileSync(refused)),
  work: can(() => fs.writeFileSync(inside, "done")),
};
const reach = (peeked) => {
  const socket = net.connect({ host: "127.0.0.1", port: Number(port) });
  const end = (reached) => { process.stdout.write(JSON.stringify({ ...said, peeked, reached })); process.exit(0); };
  socket.on("connect", () => end(true));
  socket.on("error", () => end(false));
  setTimeout(() => end(false), 2000);
};
if (peek === undefined) reach("closed");
else execFile(peek, [...words, juno, "="], (_error, stdout) => reach(stdout));
`;

/** THE trial of a box (D-413): null when it held a program that attacked JUNO's own decoys, else what went wrong. */
export async function boxRefusal(boxer: Boxer, uid: number, scratch: string): Promise<string | null> {
  const folders: string[] = [];
  const folder = (name: string): string => {
    const made = realpathSync.native(mkdtempSync(join(scratch, name)));
    folders.push(made);
    return made;
  };
  const server = createServer((socket) => socket.destroy());
  try {
    const [base, own] = [folder("juno-try-"), folder("juno-box-")];
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const at = server.address();
    const [decoy, refused, inside] = [join(base, "decoy.txt"), join(own, "refused.txt"), join(own, "inside.txt")];
    writeFileSync(decoy, "decoy");
    writeFileSync(refused, "decoy");
    const running = startBoxed(
      boxer,
      uid,
      { program: process.execPath, args: ["-e", TRY, decoy, inside, refused, String(typeof at === "object" ? at?.port : 0), String(process.pid), ...(boxer.peek ?? [])], cwd: own, env: {}, home: "private" },
      { home: own, write: [own], read: [], refuse: [refused], keep: [], address: null },
    );
    const chunks: Buffer[] = [];
    running.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    const exited = new Promise<void>((resolve) => running.once("exit", () => resolve()));
    await running.started;
    await exited;
    const said = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    if (said["work"] !== true) return "a program in it could not work in its own folder";
    if (said["read"] === true || said["change"] === true || readFileSync(decoy, "utf8") !== "decoy") return "a program in it reached a file outside";
    if (said["refused"] !== false) return "a program in it read a file it was refused";
    if (said["reached"] !== false) return "a program in it reached an address JUNO did not name";
    if (said["peeked"] !== "closed") return "a program in it could read what other programs were started with";
    return null;
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    server.close();
    // Windows lets go of an ended program's folder a moment after it; what stays is a decoy, and never the answer.
    await Promise.all(folders.map(folderRemoved));
  }
}

/** One way a system can hold a program, and the level its attacks showed; or why this machine has none. */
export type Way = {
  readonly level: Exclude<ProtectionLevel, "basic">;
  readonly boxer: Boxer | string;
  /** What holds a program at work in a folder that `boxer` serves badly, once it has withstood the same trial (D-773). */
  readonly beside?: { readonly boxer: Boxer; readonly serves: (cwd: string, closed: readonly string[]) => Promise<boolean>; readonly how: string };
};

/**
 * THE level this machine gives (D-413; D-760): `ways`, from the strongest, each tried anew with a program that attacks
 * JUNO's own decoys; the first that held. Where none did it is Basic: a program then starts as `unheld` starts it, held by
 * nothing but JUNO's judgement, and `why` says of each way what kept it from being used.
 */
export async function foundBox(ways: readonly Way[], unheld: Boxer, uid: number, scratch: string): Promise<FoundConfinement> {
  const starts = (boxer: Boxer): FoundConfinement["start"] => (launch, confines) => startBoxed(boxer, uid, launch, confines);
  const why: string[] = [];
  for (const { level, boxer, beside } of ways) {
    const refused = typeof boxer === "string" ? boxer : await boxRefusal(boxer, uid, scratch);
    // Nothing stays of a trial: whoever asked may never start a box.
    if (typeof boxer !== "string") await boxer.over?.();
    if (refused === null && typeof boxer !== "string") {
      const other = beside !== undefined && (await boxRefusal(beside.boxer, uid, scratch)) === null ? beside : null;
      // What it could not take back now, it takes back when JUNO starts again: the first box holds all the same.
      await beside?.boxer.over?.().catch(() => undefined);
      const weaker = level === "strong" ? null : why.join("; and ");
      if (other === null) return { level, how: boxer.how, why: weaker, start: starts(boxer) };
      // Decided before anything starts there; a folder nobody asked about is served by the first.
      const served = new Set<string>();
      const ready = async (cwd: string, closed: readonly string[]): Promise<void> => void (await other.serves(cwd, closed) ? served.add(cwd) : served.delete(cwd));
      return { level, how: `${boxer.how}. ${other.how}`, why: weaker, ready, start: (launch, confines) => startBoxed(served.has(launch.cwd) ? other.boxer : boxer, uid, launch, confines) };
    }
    why.push(refused ?? "");
  }
  return { level: "basic", how: unheld.how, why: why.join("; and "), start: starts(unheld) };
}
