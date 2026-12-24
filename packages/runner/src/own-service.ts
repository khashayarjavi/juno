import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { EffectiveParameters, ParameterRegistry, defineParameter } from "../../config/src/index.js";
import { commandText, serviceCommand } from "../../journal/src/index.js";
import { runMachineProgram, startMachineProgram } from "../../mediated/src/index.js";
import { type PlatformPlaces, platform } from "../../platform/src/index.js";
import { connectService } from "../../service/src/index.js";
import { INSTALL_LAYOUT } from "./layout.js";

/**
 * `juno service run|start|stop|restart|status|log` (Phase 3A Increment 3A.7; D-731): JUNO's service where JUNO is
 * installed for one person, with no account and no service manager of its own. The first window that needs it starts it;
 * it goes on when that window closes, and ends when it is asked to, or with the person's session on the computer.
 *
 * Where JUNO has its own accounts the system's service manager keeps the service, and these commands say so.
 */

/** Sized per D-471: a stop takes back what is running and waits for its boxes, at worst about 20 s on GitHub's Windows machine; × 6. */
export const SERVICE_STOP_SECONDS = defineParameter({
  id: "service.stop_seconds",
  type: "integer",
  range: { min: 10, max: 3_600 },
  default: 120,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How long `juno service stop` waits for JUNO's service to end before it says it did not.",
});
export const SERVICE_LOG_LINES = defineParameter({
  id: "service.log_lines",
  type: "integer",
  range: { min: 1, max: 10_000 },
  default: 40,
  unit: "lines",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How many of the last lines of JUNO's service `juno service log` prints.",
});
export const OWN_SERVICE_PARAMETERS = Object.freeze([SERVICE_STOP_SECONDS, SERVICE_LOG_LINES]);

/** THE arguments JUNO's service is started with where it is installed for one person: `juno hook serve`'s, from the system's own places. */
export function ownServiceArguments(at: PlatformPlaces): readonly string[] {
  const kept = [at.etc, at.code, dirname(at.node), at.openCodePrefix, dirname(at.exchange), dirname(at.terminalSettings)];
  return [
    "--socket", at.hookSocket, "--control", at.admitSocket, "--api", at.apiSocket,
    "--journal", at.journal, "--journal-key", at.journalKey, "--anchors", at.anchors, "--anchor", at.operatorKey, "--anchor-pin", at.anchorPin,
    "--workspace", at.workspace, "--checkpoints", at.checkpoints, "--extensions", at.extensions,
    "--engines", at.engines, "--models", at.models, "--config", at.operatorConfig,
    ...kept.flatMap((path) => ["--protect", path]),
  ];
}

/** Where the service writes what it says; the file of the start before it is kept beside it. */
export const ownServiceLog = (at: PlatformPlaces): string => join(at.state, "service.log");

/** The last `lines` lines of what a service said into `log`. */
export const lastWords = (log: string, lines: number): string => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n").slice(-lines).join("\n") : "(nothing)");

/** The folders the service needs, made as the person's alone when one is missing. What is there is never changed. */
export function makeOwnFolders(at: PlatformPlaces): void {
  for (const path of [at.etc, at.state, at.grants, at.checkpoints, at.providerKeys, at.hookFolder, at.workspace, at.exchange, at.agentHomes, at.agentHome, at.extensions, dirname(at.terminalSettings)]) mkdirSync(path, { recursive: true, mode: 0o700 });
}

export type OwnServiceIo = {
  /** Whether JUNO has no account of its own here, so that this command keeps the service. */
  readonly own: boolean;
  readonly places: PlatformPlaces;
  answers(): Promise<boolean>;
  /** Asks the running service to stop; the number of its process, or null when none answers. */
  askToStop(): Promise<number | null>;
  isRunning(pid: number): boolean;
  /** Starts `juno service run --background`; its number, or why it could not. */
  launch(): Promise<{ readonly pid: number } | { readonly why: string }>;
  /** `juno hook serve` itself, in this process. */
  serve(args: readonly string[]): Promise<number>;
  /** From now on, everything this process says goes to `file`. */
  sayTo(file: string): void;
  tick(): Promise<void>;
  readonly stopSeconds: number;
  readonly logLines: number;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

const USAGE = "usage: juno service run|start|stop|restart|status|log\n";

export async function runOwnService(args: readonly string[], io: OwnServiceIo): Promise<number> {
  const [verb, option, ...more] = args;
  const background = verb === "run" && option === "--background";
  if (verb === undefined || more.length > 0 || (option !== undefined && !background) || !["run", "start", "stop", "restart", "status", "log"].includes(verb)) {
    io.err(USAGE);
    return 2;
  }
  if (!io.own) {
    io.err(`juno service: this JUNO's service is kept by the system: ${commandText(serviceCommand(verb === "run" || verb === "log" ? "status" : (verb as "start")))}\n`);
    return 2;
  }
  const log = ownServiceLog(io.places);
  switch (verb) {
    case "run": {
      makeOwnFolders(io.places);
      if (background) {
        if (existsSync(log)) platform().files.replace(log, `${log}.before`);
        io.sayTo(log);
      }
      return io.serve(ownServiceArguments(io.places));
    }
    case "start":
      return start(io);
    case "stop":
      return (await stop(io)) ? 0 : 1;
    case "restart":
      return (await stop(io)) ? start(io) : 1;
    case "status": {
      const up = await io.answers();
      io.out(up ? "JUNO's service is running.\n" : "JUNO's service is not running. JUNO starts it when you open it.\n");
      return up ? 0 : 1;
    }
    default:
      if (!existsSync(log)) {
        io.err("juno service log: the service has said nothing yet\n");
        return 1;
      }
      io.out(`${lastWords(log, io.logLines)}\n`);
      return 0;
  }
}

async function start(io: OwnServiceIo): Promise<number> {
  if (await io.answers()) return 0;
  const launched = await io.launch();
  if ("pid" in launched) return 0;
  io.err(`juno service start: it could not be started: ${launched.why}\n`);
  return 1;
}

/** Whether the service has ended. */
async function stop(io: OwnServiceIo): Promise<boolean> {
  const pid = await io.askToStop();
  if (pid === null) return true;
  for (let waited = 0; io.isRunning(pid); waited += 1) {
    if (waited >= io.stopSeconds) {
      io.err(`juno service stop: it is still stopping after ${String(io.stopSeconds)} s (the parameter service.stop_seconds)\n`);
      return false;
    }
    await io.tick();
  }
  return true;
}

/** Starts `juno <words>` so that it goes on when this process ends: its number, or why it could not be started. */
export async function inBackground(words: readonly string[]): Promise<{ readonly pid: number } | { readonly why: string }> {
  const { argv: [program = "", ...argv], through } = platform().service.background([process.execPath, fileURLToPath(new URL("./juno.js", import.meta.url)), ...words]);
  if (through === null) return startMachineProgram(program, argv);
  const { stdout, stderr } = await runMachineProgram(program, argv);
  return /^[1-9][0-9]*$/.test(stdout) ? { pid: Number(stdout) } : { why: stderr.trim() };
}

/** The running service's answer to `op`, or null when none answers. */
async function asked(op: string): Promise<Record<string, unknown> | null> {
  try {
    const client = await connectService(INSTALL_LAYOUT.apiSocket);
    try {
      return await client.request(op);
    } finally {
      client.close();
    }
  } catch {
    return null;
  }
}

/** Everything this process says from now on, and what ends it, in one file: nobody reads a background program's output. */
function sayTo(file: string): void {
  const held = openSync(file, "a", 0o600);
  const say = (chunk: string | Uint8Array): boolean => {
    writeSync(held, typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    return true;
  };
  process.stdout.write = say;
  process.stderr.write = say;
  process.on("uncaughtExceptionMonitor", (error) => say(`${error.stack ?? error.message}\n`));
  process.once("exit", () => {
    closeSync(held);
  });
}

export function systemOwnServiceIo(serve: OwnServiceIo["serve"]): OwnServiceIo {
  const parameters = EffectiveParameters.defaults(new ParameterRegistry(OWN_SERVICE_PARAMETERS));
  return {
    own: !platform().accounts.separate,
    places: INSTALL_LAYOUT,
    answers: async () => (await asked("engines.list"))?.["ok"] === true,
    askToStop: async () => (await asked("service.stop").then((answer) => (answer?.["result"] as { pid?: number } | undefined)?.pid)) ?? null,
    isRunning: (pid) => platform().processes.isRunning(pid) !== false,
    launch: () => inBackground(["service", "run", "--background"]),
    serve,
    sayTo,
    tick: () => new Promise((resolve) => setTimeout(resolve, 1_000)),
    stopSeconds: parameters.read(SERVICE_STOP_SECONDS),
    logLines: parameters.read(SERVICE_LOG_LINES),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  };
}
