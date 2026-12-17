import { statSync } from "node:fs";
import process from "node:process";
import { tmpdir } from "node:os";
import { agentAccountLauncher } from "../../engine/src/index.js";
import type { AgentLauncher } from "../../engine/src/index.js";
import { type SealedLauncher, dockerSealedLauncher, systemHostIo } from "../../enforcement/src/index.js";
import { type ScratchLayers, scratchLayers } from "../../mediated/src/index.js";
import { connectService } from "../../service/src/index.js";
import { commandText, serviceLogCommand } from "../../journal/src/index.js";
import { readEnginesFile } from "./engines.js";
import { INSTALL_LAYOUT } from "./layout.js";

/**
 * The `juno` commands an optional engine package carries (Phase 1 Increment 1.8; D-551, R1): the package is loaded here
 * by name at run time, never imported, so the core builds and runs with it removed, and the command then says so.
 */

/** Engine open's package, loaded by path at run time (R1, architecture §5.3). */
const OPEN_MODULE = "../../open/src/index.js";

type SmokeStep = { readonly step: string; readonly ok: boolean; readonly detail: string };
type OpenCommands = {
  readonly runInstalledSmoke: (options: { readonly layers: ScratchLayers; readonly sealed: SealedLauncher; readonly exchange: string; readonly settings: unknown; readonly launcher: AgentLauncher }) => Promise<{ readonly ok: boolean; readonly steps: readonly SmokeStep[] }>;
  readonly runProviderCli: (args: readonly string[], io: { readonly paths: { readonly providers: string; readonly keys: string; readonly models: string }; readonly readSecret: (prompt: string) => Promise<string>; readonly out: (text: string) => void; readonly err: (text: string) => void }) => Promise<number>;
};

async function loadOpen(): Promise<OpenCommands | null> {
  try {
    return (await import(OPEN_MODULE)) as OpenCommands;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") return null;
    throw error;
  }
}

const out = (text: string): void => {
  process.stdout.write(text);
};
const err = (text: string): void => {
  process.stderr.write(text);
};

/**
 * Reads one line the operator types or pastes, without showing it: on a terminal its echo is off while he types (each
 * key read raw; Enter ends, Backspace takes one back, Ctrl+C gives up); otherwise the first line of what is piped in.
 */
export function readSecretLine(prompt: string): Promise<string> {
  const input = process.stdin;
  err(prompt);
  return new Promise<string>((resolve, reject) => {
    let typed = "";
    const raw = input.isTTY;
    const finish = (error: Error | null): void => {
      input.off("data", onData);
      input.off("end", onEnd);
      if (raw) input.setRawMode(false);
      input.pause();
      err("\n");
      if (error === null) resolve(typed);
      else reject(error);
    };
    const onEnd = (): void => {
      finish(null);
    };
    const onData = (chunk: Buffer): void => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") return finish(null);
        if (char === "\u0003") return finish(new Error("stopped: no key was kept"));
        if (char === "\u007f" || char === "\b") typed = typed.slice(0, -1);
        else typed += char;
      }
    };
    if (raw) input.setRawMode(true);
    input.on("data", onData);
    input.on("end", onEnd);
    input.resume();
  });
}

/** `juno provider ...` (engine open's; D-551): run as the service's account, on the install's files (INSTALL_LAYOUT). */
export async function runProvider(args: readonly string[]): Promise<number> {
  const open = await loadOpen();
  if (open === null) {
    err("juno provider: engine open is not part of this copy of JUNO, so it has no providers (R1)\n");
    return 1;
  }
  // The keys must be the service's own: only its account may write them (never root's, never the agent account's).
  const owner = statSync(INSTALL_LAYOUT.state, { throwIfNoEntry: false })?.uid;
  if (owner === undefined || owner !== process.getuid?.()) {
    err(`juno provider: refused: run it as ${INSTALL_LAYOUT.runner}, the account JUNO's service runs as (in the JUNO terminal, which opens as that account), so that only the service can read your key\n`);
    return 1;
  }
  return open.runProviderCli(args, { paths: { providers: INSTALL_LAYOUT.providers, keys: INSTALL_LAYOUT.providerKeys, models: INSTALL_LAYOUT.models }, readSecret: readSecretLine, out, err });
}

const SMOKE_USAGE = "usage: juno smoke [--api <api.sock>] [--engines <engines.jsonc>]\n";

/**
 * `juno smoke` (Phase 1 Increment 1.8 item 2; D-553): the install's gate, run as the service's account. First the
 * installed service: it answers on its Service API socket and has registered its engines (each with a conformance report
 * made at its start). Then one session of engine open on the real OpenCode, as the agent account, on a scripted model:
 * a read, an edit, a deny and a park, and the edit undone. Exit 0 only when every step held.
 */
export async function runSmokeCommand(args: readonly string[]): Promise<number> {
  let api: string = INSTALL_LAYOUT.apiSocket;
  let enginesPath: string = INSTALL_LAYOUT.engines;
  for (let at = 0; at < args.length; at += 2) {
    const value = args[at + 1];
    if (value === undefined || !value.startsWith("/")) return (err(SMOKE_USAGE), 2);
    if (args[at] === "--api") api = value;
    else if (args[at] === "--engines") enginesPath = value;
    else return (err(SMOKE_USAGE), 2);
  }
  const started = Date.now();
  const say = (ok: boolean, text: string): void => out(`${ok ? "ok  " : "FAIL"}  ${text}\n`);
  let registered: string[];
  try {
    const client = await connectService(api);
    const listed = await client.request("engines.list");
    client.close();
    registered = listed["ok"] === true ? (listed["result"] as { name: string }[]).map((engine) => engine.name) : [];
  } catch (error: unknown) {
    say(false, `JUNO's service does not answer on ${api}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  say(true, `JUNO's service is running, with the engines ${registered.length === 0 ? "(none)" : registered.join(", ")}`);
  const file = readEnginesFile(enginesPath);
  if (!registered.includes("open")) {
    say(false, `engine open (OpenCode) is not registered: ${commandText(serviceLogCommand())} says why`);
    return 1;
  }
  const open = await loadOpen();
  if (open === null) {
    say(false, "engine open is not part of this copy of JUNO (R1)");
    return 1;
  }
  const report = await open.runInstalledSmoke({
    layers: scratchLayers({ folder: tmpdir(), host: systemHostIo() }),
    sealed: dockerSealedLauncher({ rootless: true }),
    exchange: file.exchange,
    settings: file.engines["open"],
    launcher: agentAccountLauncher({ socket: file.launcher.socket, account: file.launcher.account }),
  });
  for (const step of report.steps) say(step.ok, `${step.step}: ${step.detail}`);
  out(`juno smoke: ${report.ok ? "PASSED" : "FAILED"} in ${String(Math.round((Date.now() - started) / 1000))} s\n`);
  return report.ok ? 0 : 1;
}
