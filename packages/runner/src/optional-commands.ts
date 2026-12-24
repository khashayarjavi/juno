import { isHostPath } from "../../contracts/src/index.js";
import { platform, temporaryFolder } from "../../platform/src/index.js";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import process from "node:process";
import { join } from "node:path";
import { EffectiveParameters, ParameterRegistry } from "../../config/src/index.js";
import { agentAccountLauncher, readLauncherConfig } from "../../engine/src/index.js";
import type { AgentLauncher } from "../../engine/src/index.js";
import { DEFAULT_ANCHOR_INTERVAL_MS, type SealedLauncher, SealedWorkspace, dockerSealedLauncher, programSealedLauncher, parseAnchorInterval, systemHostIo } from "../../enforcement/src/index.js";
import { type ScratchLayers, scratchLayers } from "../../mediated/src/index.js";
import { connectService } from "../../service/src/index.js";
import { HOOK_SERVICE_UNIT, commandText, serviceCommand, serviceLogCommand } from "../../journal/src/index.js";
import { DOCTOR_ANCHOR_WAIT_INTERVALS, DOCTOR_CHECK_SECONDS, DOCTOR_PARAMETERS, DOCTOR_TASK_SECONDS, type DoctorIo, type EngineTask, type JournalVerdict, type ProviderReach, runDoctor } from "./doctor.js";
import { approvalState } from "./approval-cli.js";
import { heldClaudeSignedIn } from "./claude-login.js";
import { readEnginesFile } from "./engines.js";
import { ownCode, readOpenCodePin, systemInstallIo } from "./install.js";
import { liveJournalVerdict } from "./journal-cli.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { installedUndoRunsIn, operatorSettings } from "./settings.js";
import { lastWords, ownServiceLog, systemOwnServiceIo } from "./own-service.js";
import { type KeepUpRecord, SERVICE_COLD_START_SECONDS, UP_PARAMETERS, type UpIo, runUp } from "./up.js";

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
  readonly providerReach: (providersPath: string, call: (url: string, headers: Readonly<Record<string, string>>) => Promise<{ readonly status: number }>) => Promise<readonly ProviderReach[]>;
  readonly machineReachFetch: (url: string, headers: Readonly<Record<string, string>>) => Promise<{ readonly status: number }>;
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
  if (owner === undefined || (platform().accounts.separate && owner !== platform().accounts.self.started)) {
    err(`juno provider: refused: run it as ${INSTALL_LAYOUT.runner}, the account JUNO's service runs as (in the JUNO command prompt, juno-prompt.cmd on Windows, which opens as that account), so that only the service can read your key\n`);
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
    if (value === undefined || !isHostPath(value)) return (err(SMOKE_USAGE), 2);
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
  if (file.launcher === undefined) {
    say(false, "the engines file names no launcher, so no AI program starts from this command");
    return 1;
  }
  const report = await open.runInstalledSmoke({
    layers: scratchLayers({ folder: temporaryFolder(), host: systemHostIo() }),
    sealed: await installedLauncher(),
    exchange: file.exchange,
    settings: file.engines["open"],
    launcher: agentAccountLauncher(file.launcher),
  });
  for (const step of report.steps) say(step.ok, `${step.step}: ${step.detail}`);
  out(`juno smoke: ${report.ok ? "PASSED" : "FAILED"} in ${String(Math.round((Date.now() - started) / 1000))} s\n`);
  return report.ok ? 0 : 1;
}

/** What this install keeps and undoes files with (D-684): the container beside separate accounts, else JUNO's own program. */
const installedLauncher = async (): Promise<SealedLauncher> => ((await installedUndoRunsIn(INSTALL_LAYOUT.workspace)) === "program" ? programSealedLauncher() : dockerSealedLauncher({ rootless: true }));

/** The doctor's sealed check (D-564): one sealed container keeps a scratch folder of one file, as an undo's checkpoint does. */
async function sealedOnce(): Promise<string | null> {
  const dir = mkdtempSync(join(temporaryFolder(), "juno-doctor-"));
  try {
    mkdirSync(join(dir, "project"));
    writeFileSync(join(dir, "project", "a.txt"), "juno doctor\n");
    const kept = await new SealedWorkspace(dir, await installedLauncher()).checkpoint("/work/project");
    if (!kept.ok) return kept.reason;
    return kept.snapshot.manifest.some((entry) => entry.path.endsWith("a.txt")) ? null : "it ran, but did not keep the scratch file";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The anchor schedule's window for the doctor's journal check (D-570): the running service's anchoring interval, read
 * from its own unit's `--anchor-interval` (the service's default when the unit names none) by the service's own parser,
 * times `doctor.anchor_wait_intervals`.
 */
export function anchorWindowMs(unitText: string | null, intervals: number): number {
  const named = unitText === null ? undefined : /--anchor-interval\s+(\S+)/.exec(unitText)?.[1];
  return (parseAnchorInterval(named) ?? DEFAULT_ANCHOR_INTERVAL_MS) * intervals;
}

/**
 * The doctor's own parameters as the operator set them (D-670). A settings file JUNO refuses, or cannot read, leaves the
 * doctor its defaults: it must run to say so (its check of how the operator approves reads the same file).
 */
export async function doctorParameters(paths: { readonly config: string; readonly engines: string }): Promise<EffectiveParameters> {
  try {
    return await operatorSettings(paths);
  } catch {
    return EffectiveParameters.defaults(new ParameterRegistry(DOCTOR_PARAMETERS));
  }
}

/** The doctor's journal check (D-564, D-570): the live journal against its anchors, within the anchor window. */
function journalVerdict(paths: { readonly journal: string; readonly anchors: string; readonly key: string }, intervals: number): Promise<JournalVerdict> {
  const unit = existsSync(INSTALL_LAYOUT.serviceUnit) ? readFileSync(INSTALL_LAYOUT.serviceUnit, "utf8") : null;
  return liveJournalVerdict(paths, { now: new Date(), windowMs: anchorWindowMs(unit, intervals) });
}

/** The machine as `juno doctor` reads it (D-564), with the doctor's own parameters. */
export function systemDoctorIo(parameters: EffectiveParameters): DoctorIo {
  const machine = systemInstallIo();
  return {
    uid: platform().accounts.self.started,
    account: (name) => machine.account(name),
    owned: (path) => machine.owned(path),
    isSocket: (path) => lstatSync(path, { throwIfNoEntry: false })?.isSocket() === true,
    launcherConfig: () => readLauncherConfig(INSTALL_LAYOUT.launcherConfig),
    enginesFile: () => readEnginesFile(INSTALL_LAYOUT.engines),
    openCodePin: () => readOpenCodePin(ownCode()),
    service: async () => {
      const client = await connectService(INSTALL_LAYOUT.apiSocket);
      try {
        const listed = await client.request("engines.list");
        if (listed["ok"] !== true) throw new Error("it refused to list its engines");
        return (listed["result"] as { name: string }[]).map((engine) => engine.name);
      } finally {
        client.close();
      }
    },
    launcher: (socket, account) => agentAccountLauncher({ socket, account }),
    sealed: sealedOnce,
    providers: async () => {
      const open = await loadOpen();
      if (open === null) return null;
      const settings = readEnginesFile(INSTALL_LAYOUT.engines).engines["open"] as { readonly providers?: unknown } | undefined;
      const path = typeof settings?.providers === "string" ? settings.providers : INSTALL_LAYOUT.providers;
      return existsSync(path) ? open.providerReach(path, open.machineReachFetch) : [];
    },
    journal: (paths) => journalVerdict(paths, parameters.read(DOCTOR_ANCHOR_WAIT_INTERVALS)),
    keepUp: () => {
      const runner = machine.account(INSTALL_LAYOUT.runner);
      let record: KeepUpRecord | null = null;
      try {
        const parsed = JSON.parse(readFileSync(INSTALL_LAYOUT.keepUp, "utf8")) as Partial<KeepUpRecord>;
        if (typeof parsed.logon_at === "string" && typeof parsed.idle_timeout === "string") record = { logon_at: parsed.logon_at, idle_timeout: parsed.idle_timeout };
      } catch {
        record = null;
      }
      return {
        linger: existsSync(join("/var/lib/systemd/linger", INSTALL_LAYOUT.runner)),
        enabled: runner !== null && existsSync(join(runner.home, ".config", "systemd", "user", "default.target.wants", HOOK_SERVICE_UNIT)),
        record,
      };
    },
    approval: () => approvalState(),
    own: platform().accounts.separate ? null : { confinement: () => platform().confinement.find(join(INSTALL_LAYOUT.code, "parts"), temporaryFolder()), signedIn: () => heldClaudeSignedIn() },
    within: (work, seconds) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          resolve(null);
        }, seconds * 1000);
        work.then(
          (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          (error: unknown) => {
            clearTimeout(timer);
            reject(error instanceof Error ? error : new Error(String(error)));
          },
        );
      }),
    seconds: parameters.read(DOCTOR_CHECK_SECONDS),
    task: async (engine, seconds) => {
      const client = await connectService(INSTALL_LAYOUT.apiSocket);
      try {
        const answer = await client.request("engines.check", { engine, seconds });
        if (answer["ok"] !== true) throw new Error((answer["error"] as { message?: string } | undefined)?.message ?? "JUNO's service refused to try a real task");
        return answer["result"] as EngineTask;
      } finally {
        client.close();
      }
    },
    taskSeconds: parameters.read(DOCTOR_TASK_SECONDS),
    out,
  };
}

/** `juno doctor` (D-564): every real piece JUNO runs on, checked in order, in plain words. */
export async function runDoctorCommand(args: readonly string[]): Promise<number> {
  return runDoctor(args, systemDoctorIo(await doctorParameters({ config: INSTALL_LAYOUT.operatorConfig, engines: INSTALL_LAYOUT.engines })));
}

/** The machine as `juno up` reads it (D-569): the service's socket, juno-runner's own service manager, a one-second tick. */
export function systemUpIo(): UpIo {
  const uid = platform().accounts.self.started;
  // Where JUNO has no account of its own, no service manager keeps its service: this window starts it (D-731).
  const own = platform().accounts.separate ? null : systemOwnServiceIo(() => Promise.resolve(1));
  let started: number | null = null;
  return {
    ...(own === null ? {} : { gaveUp: () => (started === null || own.isRunning(started) ? null : lastWords(ownServiceLog(own.places), own.logLines)) }),
    answers: async () => {
      try {
        const client = await connectService(INSTALL_LAYOUT.apiSocket);
        try {
          return (await client.request("engines.list"))["ok"] === true;
        } finally {
          client.close();
        }
      } catch {
        return false;
      }
    },
    start: async () => {
      if (own !== null) {
        const launched = await own.launch();
        if ("pid" in launched) started = launched.pid;
        else err(`juno up: ${launched.why}\n`);
        return "pid" in launched ? 0 : 1;
      }
      // `systemctl --user start juno-hook.service`, the installer's own service manager program (one fact, the layout's).
      const argv = serviceCommand("start").slice(1);
      // wsl.exe gives juno-runner no session environment: name its own runtime folder and bus, as the installer does.
      const result = await systemInstallIo().run("/usr/bin/env", [`XDG_RUNTIME_DIR=/run/user/${String(uid)}`, `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${String(uid)}/bus`, INSTALL_LAYOUT.serviceManager, ...argv]);
      return result.code;
    },
    tick: () =>
      new Promise((resolve) => {
        setTimeout(resolve, 1_000);
      }),
    record: (value) => {
      writeFileSync(INSTALL_LAYOUT.keepUp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    },
    now: () => new Date(),
    seconds: EffectiveParameters.defaults(new ParameterRegistry(UP_PARAMETERS)).read(SERVICE_COLD_START_SECONDS),
    out,
    err: (text) => process.stderr.write(text),
  };
}

/** `juno up` (D-569): the service answers, or is started and waited for. */
export function runUpCommand(args: readonly string[]): Promise<number> {
  return runUp(args, systemUpIo());
}

