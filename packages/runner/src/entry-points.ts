import { isHostPath } from "../../contracts/src/index.js";
import { probeContainerRuntime, runtimeRefusal, type ServiceName, systemHostIo } from "../../enforcement/src/index.js";
import { McpGateway } from "../../mediated/src/index.js";
import { runGatewayCli } from "../../mediated/src/index.js";
import { GatewayService, ToolDoorService } from "../../mediated/src/index.js";
import { HookService } from "../../mediated/src/index.js";
import { ConsoleService } from "../../mediated/src/index.js";
import { ServiceApiServer } from "../../service/src/index.js";
import { runConsoleCli, systemConsoleIo } from "../../mediated/src/index.js";
import { PhoneService } from "../../mediated/src/index.js";
import { runTelegramRelayCli } from "../../mediated/src/index.js";
import { HookAdmissionService } from "../../mediated/src/index.js";
import { runHookAdmitCli, runHookServeCli, systemHookServeIo } from "../../mediated/src/index.js";
import { runHookInstallCli } from "../../mediated/src/index.js";
import { MediatedSessions } from "../../mediated/src/index.js";
import { engineHosting } from "./engines.js";
import { extensionsHosting, runExtensionsCommand } from "./extensions.js";
import { runApprovalCli } from "./approval-cli.js";
import { runGrantCli } from "./grant-cli.js";
import { runProjectCli } from "./project-cli.js";
import { runAppCommand, runAppHost } from "./app-host.js";
import { runDoctorCommand, runProvider, runSmokeCommand, runUpCommand } from "./optional-commands.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { operatorSettings, settableParameters } from "./settings.js";
import { platform } from "../../platform/src/index.js";
import { runClaudeLoginCli, runHeldClaudeLoginCli } from "./claude-login.js";
import { runInstallCli } from "./install.js";
import { runMoveCommand, runSetupCommand, runUninstallCommand, runUpdateCommand } from "./own-commands.js";
import { runOwnService, systemOwnServiceIo } from "./own-service.js";
import { runTerminalApp } from "./terminal-app.js";
import { runJournalCli } from "./journal-cli.js";
import { runCheckpointCli } from "./restore.js";
import { runRunnerMain } from "./runner-main.js";
import { Runner } from "./runner.js";

/**
 * THE registry of JUNO's entry points (operator ruling D-193; DECISIONS.md D-194): every `juno` command, every program
 * of its own, and every class other code constructs to start a service or admit a session. The `juno` command dispatches
 * only from it (juno.ts), and the entry-point test (test/evidence/entry-points.test.ts) enumerates it: every entry that
 * starts a service must refuse whatever the shared start-up check refuses, and every entry that admits a session must
 * admit it, pass its calls and journal through the shared session layer. The test also reads the source tree and fails
 * on any entry point, journal writer, service or session class this registry does not list.
 *
 * Adding a service or a session mode means adding it here; there is no other way in.
 */

export type EntryPoint = {
  /** A stable name, used by the test. */
  readonly id: string;
  /** `command`: a `juno` subcommand; `program`: an executable file of its own; `class`: constructed by other code. */
  readonly kind: "command" | "program" | "class";
  /** The repo-relative source file that defines it (for a program: its implementation). */
  readonly module: string;
  /** For a program: the executable file itself, which only calls the implementation. */
  readonly program?: string;
  /** For a command, its words (`["hook", "serve"]`); for a program or class, its exported name. */
  readonly name: string | readonly string[];
  /** The service it starts or belongs to; null for one that starts none. */
  readonly service: ServiceName | null;
  /** Whether it admits sessions (and so passes their calls). */
  readonly admits: boolean;
  /** For an entry that starts no service: why, in plain words. */
  readonly why?: string;
  /** Whether it writes the journal other than through a session layer (an operator action recorded in it), and why. */
  readonly operatorJournalWrite?: string;
  /** What implements it: the function a command or program runs, or the class. */
  readonly implementation: unknown;
  /** For a command: how the `juno` command runs it with the real process's input and output. */
  readonly run?: (args: readonly string[]) => Promise<number>;
};

const out = (text: string): void => {
  process.stdout.write(text);
};
const err = (text: string): void => {
  process.stderr.write(text);
};

async function runtimeCheck(args: readonly string[]): Promise<number> {
  if (args[0] !== "check") {
    err(USAGE);
    return 2;
  }
  // D-149: the operator's check (STATE.md Part E) that the container runtime enforces the workload's limits.
  const runtime = await probeContainerRuntime();
  const refusal = runtimeRefusal(runtime);
  out(`${JSON.stringify({ ...runtime, enforces_limits: refusal === null, ...(refusal === null ? {} : { refusal }) }, null, 2)}\n`);
  return refusal === null ? 0 : 1;
}

/**
 * `juno hook serve`, with the engines the operator's engines file names (Phase 1 Increment 1.8; D-549) and the packages'
 * store (Phase 2 Increment 2.1): the optional parts are loaded before the service starts, so their parameters join its
 * registry; the service registers each engine at its start.
 */
async function runHookServe(args: readonly string[]): Promise<number> {
  const named = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    const value = at >= 0 ? args[at + 1] : undefined;
    return value !== undefined && isHostPath(value) ? value : undefined;
  };
  const file = named("--engines");
  let hosting: Awaited<ReturnType<typeof engineHosting>> | null = null;
  try {
    if (file !== undefined) hosting = await engineHosting(file);
  } catch (error: unknown) {
    err(`juno hook serve: refused:\n  - ${error instanceof Error ? error.message : String(error)} (D-549)\n`);
    return 1;
  }
  let extensions: Awaited<ReturnType<typeof extensionsHosting>> | null = null;
  try {
    if (named("--extensions") !== undefined) extensions = await extensionsHosting(undefined, file === undefined ? {} : { engines: file });
  } catch (error: unknown) {
    err(`juno hook serve: refused:\n  - ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  return runHookServeCli(args, {
    ...systemHookServeIo(),
    hostedParameters: settableParameters({ engines: hosting?.parameters ?? [], extensions: extensions?.parameters ?? [] }),
    ...(hosting === null ? {} : { engines: hosting.engines }),
    ...(extensions === null ? {} : { extensions: extensions.extensions }),
  });
}

export const ENTRY_POINTS: readonly EntryPoint[] = [
  // `juno` commands.
  { id: "grant", kind: "command", module: "packages/runner/src/grant-cli.ts", name: ["grant"], service: null, admits: false, why: "signs or verifies a grant file; opens no journal, serves nothing, admits no session", implementation: runGrantCli, run: (args) => runGrantCli(args) },
  // Phase 1 Increment 1.3 (D-524), 1.11 item 1 (D-568): projects and their grants, through the Service API.
  { id: "project", kind: "command", module: "packages/runner/src/project-cli.ts", name: ["project"], service: null, admits: false, why: "a thin client of the Service API: it prints the grant the service drafted from a trust level for the Windows command to show and sign, and hands the signature it brings back to the service to verify; it runs no ssh-add or ssh-keygen; it brings a project's git bundle in from Windows on its standard input (only once the project's grant is signed, leaving nothing named like a secret), and writes a bundle of a project's commits to its standard output for the Windows app (D-574, D-575); opens no journal, serves nothing, admits no session", implementation: runProjectCli, run: (args) => runProjectCli(args) },
  // The director's ruling of 2026-12-22 (D-584): how the operator approves.
  { id: "approval", kind: "command", module: "packages/runner/src/approval-cli.ts", name: ["approval"], service: null, admits: false, why: "says how the operator approves: the setting approval.method in his settings file, and the method JUNO Setup set up last, for him and for JUNO Setup; reads files only, opens no journal, serves nothing, admits no session", implementation: runApprovalCli, run: (args) => runApprovalCli(args) },
  // Phase 1 Increment 1.5 (D-535): the terminal app, `juno` with no command (or `juno tui`), a thin client of the Service API.
  { id: "tui", kind: "command", module: "packages/runner/src/terminal-app.ts", name: ["tui"], service: null, admits: false, why: "the terminal app: a thin client of the Service API that shows a project's sessions and sends the operator's input; loads the optional packages/tui by name; opens no journal, serves nothing, admits no session", implementation: runTerminalApp, run: (args) => runTerminalApp(args) },
  // Phase 1 Increment 1.12 item 1 (D-576): the JUNO shortcut's WSL side.
  { id: "app", kind: "command", module: "packages/runner/src/app-host.ts", name: ["app"], service: null, admits: false, why: "the JUNO shortcut's WSL side: opens the terminal app (a thin client of the Service API) on the last project or the list, and carries what the operator asks of Windows there (add, send back, renew, trust) to the Windows app, and the result back, through files in the service account's settings (D-591); opens no journal, serves nothing, admits no session", implementation: runAppHost, run: (args) => runAppCommand(args) },
  { id: "journal", kind: "command", module: "packages/runner/src/journal-cli.ts", name: ["journal"], service: null, admits: false, why: "reads and verifies a journal, and summarises a verified one (report); writes nothing", implementation: runJournalCli, run: (args) => runJournalCli(args) },
  {
    id: "checkpoint",
    kind: "command",
    module: "packages/runner/src/restore.ts",
    name: ["checkpoint"],
    service: null,
    admits: false,
    why: "the operator lists a task's checkpoints, or restores one while no runner or service writes the journal (it holds the journal's lock; the host form runs as the runner, never root); serves nothing, admits no session",
    operatorJournalWrite: "§2.2.2: restoring a checkpoint is an operator action recorded in the journal, with the operator as actor (D-138, D-221)",
    implementation: runCheckpointCli,
    run: (args) => runCheckpointCli(args),
  },
  { id: "provider", kind: "command", module: "packages/runner/src/optional-commands.ts", name: ["provider"], service: null, admits: false, why: "adds, lists or removes engine open's providers: it keeps a provider's key in a file of the service's account and names it in the providers file and the model catalogue (D-551); opens no journal, serves nothing, admits no session", implementation: runProvider, run: (args) => runProvider(args) },
  { id: "smoke", kind: "command", module: "packages/runner/src/optional-commands.ts", name: ["smoke"], service: null, admits: false, why: "the install's smoke check (D-553): asks the running service which engines it registered, then runs one session of engine open in a world of its own (a scratch journal, opened by the hook service's registered `scratchLayers`), with its own trust anchor and grant; opens none of the operator's state, serves nothing, admits nothing to the service", implementation: runSmokeCommand, run: (args) => runSmokeCommand(args) },
  { id: "install", kind: "command", module: "packages/runner/src/install.ts", name: ["install"], service: null, admits: false, why: "sets up or upgrades JUNO on the operator's machine, as root (D-552): accounts, folders, code, OpenCode, the agent launcher and the service's unit, keeping the journal, keys and grants; it opens no journal, serves nothing and admits nothing, and its last step runs `juno smoke` as the service's account", implementation: runInstallCli, run: (args) => runInstallCli(args) },
  { id: "doctor", kind: "command", module: "packages/runner/src/optional-commands.ts", name: ["doctor"], service: null, admits: false, why: "checks every real piece JUNO runs on, in order, and prints OK or the problem and its fix (D-564): it reads files, asks the running service over its Service API, starts OpenCode's `--version` and Claude Code's `auth status` as the agent account through its launcher, runs one sealed container on a scratch folder, and verifies the journal read-only; it opens no journal for writing, serves nothing and admits nothing", implementation: runDoctorCommand, run: (args) => runDoctorCommand(args) },
  { id: "up", kind: "command", module: "packages/runner/src/optional-commands.ts", name: ["up"], service: null, admits: false, why: "JUNO's service answers, or is started (as juno-runner's own user service) and waited for, printing how long it has waited (D-569); with --logon it records that the Windows logon task ran; it opens no journal, serves nothing and admits nothing", implementation: runUpCommand, run: (args) => runUpCommand(args) },
  // Phase 3A Increment 3A.7 (D-731): the service where JUNO is installed for one person; `run` is `juno hook serve` on that installation's places.
  { id: "service", kind: "command", module: "packages/runner/src/own-service.ts", name: ["service"], service: null, admits: false, why: "starts, stops and shows JUNO's service where no service manager keeps it (D-731): `run` hands its arguments to the registered `juno hook serve`, which runs the shared start-up check; nothing else here opens a journal, serves or admits", implementation: runOwnService, run: (args) => runOwnService(args, systemOwnServiceIo(runHookServe)) },
  // Phase 3A Increment 3A.7 (D-733, D-734): an installation for one person is set up, brought up to date and taken away.
  { id: "setup", kind: "command", module: "packages/runner/src/own-commands.ts", name: ["setup"], service: null, admits: false, why: "sets JUNO up for one person, or puts a newer JUNO in place (D-733): it copies JUNO's programs, writes missing settings, makes the approval key, and starts the registered `juno service`; it opens no journal, serves nothing and admits nothing", implementation: runSetupCommand, run: (args) => runSetupCommand(args) },
  { id: "update", kind: "command", module: "packages/runner/src/own-commands.ts", name: ["update"], service: null, admits: false, why: "fetches a newer JUNO beside the one that runs (D-734); `juno setup --update`, from that newer JUNO, puts it in place; it opens no journal, serves nothing and admits nothing", implementation: runUpdateCommand, run: (args) => runUpdateCommand(args) },
  { id: "uninstall", kind: "command", module: "packages/runner/src/own-commands.ts", name: ["uninstall"], service: null, admits: false, why: "stops an installation for one person and takes it away, with or without its history as he says (D-733); it opens no journal, serves nothing and admits nothing", implementation: runUninstallCommand, run: (args) => runUninstallCommand(args) },
  { id: "move", kind: "command", module: "packages/runner/src/own-commands.ts", name: ["move"], service: null, admits: false, why: "brings over what an earlier JUNO on this computer holds, and takes that one away when he says so (D-736); it asks the running service for each change, opens no journal, serves nothing and admits nothing", implementation: runMoveCommand, run: (args) => runMoveCommand(args) },
  { id: "claude-login", kind: "command", module: "packages/runner/src/claude-login.ts", name: ["claude-login"], service: null, admits: false, why: "signs Claude Code in as the agent account, run with sudo (D-563): it replaces itself with `runuser` running Claude Code's own `auth login` as that account, with the home the agent launcher starts Claude Code with; it opens no journal, serves nothing and admits nothing", implementation: runClaudeLoginCli, run: (args) => (platform().accounts.separate ? Promise.resolve(runClaudeLoginCli(args)) : runHeldClaudeLoginCli(args)) },
  { id: "runtime", kind: "command", module: "packages/runner/src/entry-points.ts", name: ["runtime"], service: null, admits: false, why: "reports whether the container runtime enforces the workload's limits (D-149)", implementation: runtimeCheck, run: runtimeCheck },
  { id: "hook", kind: "command", module: "packages/mediated/src/install.ts", name: ["hook"], service: null, admits: false, why: "installs or checks Claude Code's root-owned managed settings (D-143, D-173, D-190); serves nothing, admits no session", implementation: runHookInstallCli, run: (args) => runHookInstallCli(args, out, err) },
  { id: "extensions", kind: "command", module: "packages/runner/src/extensions.ts", name: ["extensions"], service: null, admits: false, why: "puts a folder or zip file the operator picked on Windows, given on its standard input, in the inbox of the packages' store, for the service to judge and install; it installs and runs nothing, opens no journal, serves nothing, admits no session", implementation: runExtensionsCommand, run: (args) => runExtensionsCommand(args, () => operatorSettings({ config: INSTALL_LAYOUT.operatorConfig, engines: INSTALL_LAYOUT.engines })) },
  { id: "hook.serve", kind: "command", module: "packages/mediated/src/hook-serve.ts", name: ["hook", "serve"], service: "hook", admits: true, implementation: runHookServeCli, run: (args) => runHookServe(args.slice(1)) },
  { id: "hook.admit", kind: "command", module: "packages/mediated/src/hook-serve.ts", name: ["hook", "admit"], service: null, admits: false, why: "asks the running hook service, over its runner-only socket, to admit a session file; the service reads the file and admits it through its shared session layer (D-196)", implementation: runHookAdmitCli, run: (args) => runHookAdmitCli(args.slice(1), { out, err }) },
  { id: "console", kind: "command", module: "packages/mediated/src/console-cli.ts", name: ["console"], service: null, admits: false, why: "the supervisory console: a terminal program that connects to the running service's console socket, proves the runner's uid and reads through the service's journal read interface; opens no journal, serves nothing, admits no session (D-276, D-300)", implementation: runConsoleCli, run: (args) => runConsoleCli(args, systemConsoleIo()) },
  { id: "telegram.relay", kind: "command", module: "packages/mediated/src/relay-link.ts", name: ["telegram", "relay"], service: null, admits: false, why: "the Telegram relay: run as its own user, it reads the bot token, links to the service's phone socket past its challenge, and carries messages out and updates in; it decides nothing, opens no journal and admits no session (D-286, D-435, D-436)", implementation: runTelegramRelayCli, run: (args) => runTelegramRelayCli(args.slice(1), { out, err }) },
  { id: "gateway", kind: "command", module: "packages/mediated/src/gateway-cli.ts", name: ["gateway"], service: null, admits: false, why: "retired (D-457): the gateway is a mode of `juno hook serve`, the one service on the one journal; this command starts nothing, opens nothing and says how to start the gateway mode (exit 2)", implementation: runGatewayCli, run: (args) => runGatewayCli(args, { err }) },
  // Programs of their own.
  { id: "runner.process", kind: "program", module: "packages/runner/src/runner-main.ts", program: "packages/runner/src/main.ts", name: "runRunnerMain", service: "runner", admits: false, implementation: runRunnerMain },
  { id: "juno", kind: "program", module: "packages/runner/src/entry-points.ts", program: "packages/runner/src/juno.ts", name: "dispatch", service: null, admits: false, why: "the `juno` command: it runs only the commands in this registry", implementation: dispatch },
  { id: "juno-build-check", kind: "program", module: "packages/runner/src/build-check.ts", program: "packages/runner/src/juno-build-check.ts", name: "main", service: null, admits: false, why: "checks that this copy of JUNO is a finished build before the hook service's unit starts JUNO itself; reads files only, holds no state (D-244)", implementation: null },
  { id: "juno-hook", kind: "program", module: "packages/mediated/src/hook-client.ts", program: "packages/mediated/src/juno-hook.ts", name: "main", service: null, admits: false, why: "Claude Code's hook client: relays one hook call to the hook service's socket and fails closed; holds no state (D-142)", implementation: null },
  { id: "juno-mcp", kind: "program", module: "packages/mediated/src/mcp-shim.ts", program: "packages/mediated/src/juno-mcp.ts", name: "main", service: null, admits: false, why: "Claude Code's MCP shim: relays lines to the gateway's socket and fails closed; holds no state (D-188)", implementation: null },
  { id: "juno-anchor-ssh", kind: "program", module: "packages/journal/src/anchor-ssh.ts", program: "packages/journal/src/juno-anchor-ssh.ts", name: "main", service: null, admits: false, why: "git's SSH program for the pinned anchor repository: runs ssh with the pinned host key and push key and nothing of the runner's own SSH settings; holds no state (D-208)", implementation: null },
  { id: "juno-undo-copy", kind: "program", module: "packages/enforcement/src/workspace-own.ts", program: "packages/enforcement/src/workspace-run.ts", name: "runWorkspaceCopy", service: null, admits: false, why: "keeps and puts back a project's files for one request of the service, in that project's folder only; holds no state and never opens the journal (D-684)", implementation: null },
  // Classes that start a service or admit sessions.
  { id: "class.Runner", kind: "class", module: "packages/runner/src/runner.ts", name: "Runner", service: "runner", admits: true, implementation: Runner },
  { id: "class.MediatedSessions", kind: "class", module: "packages/mediated/src/session.ts", name: "MediatedSessions", service: "hook", admits: true, implementation: MediatedSessions },
  { id: "class.HookAdmissionService", kind: "class", module: "packages/mediated/src/hook-admission.ts", name: "HookAdmissionService", service: "hook", admits: true, implementation: HookAdmissionService },
  { id: "class.HookService", kind: "class", module: "packages/mediated/src/hook-service.ts", name: "HookService", service: "hook", admits: false, implementation: HookService },
  { id: "class.PhoneService", kind: "class", module: "packages/mediated/src/phone-service.ts", name: "PhoneService", service: "hook", admits: false, implementation: PhoneService },
  { id: "class.ConsoleService", kind: "class", module: "packages/mediated/src/console-service.ts", name: "ConsoleService", service: "hook", admits: false, implementation: ConsoleService },
  // Phase 1 Increment 1.2 (D-518): the Service API, hosted by the one service on its layer and journal.
  { id: "class.ServiceApiServer", kind: "class", module: "packages/service/src/server.ts", name: "ServiceApiServer", service: "hook", admits: false, implementation: ServiceApiServer },
  // D-457: the gateway mode, hosted by the one service on its layer and journal.
  { id: "class.McpGateway", kind: "class", module: "packages/mediated/src/gateway.ts", name: "McpGateway", service: "hook", admits: true, implementation: McpGateway },
  { id: "class.ToolDoorService", kind: "class", module: "packages/mediated/src/tool-door.ts", name: "ToolDoorService", service: "hook", admits: false, implementation: ToolDoorService },
  { id: "class.GatewayService", kind: "class", module: "packages/mediated/src/gateway-service.ts", name: "GatewayService", service: "hook", admits: false, implementation: GatewayService },
];

const USAGE = "usage: juno [--api <socket>] [--config <file>] (the terminal app) | juno grant sign|verify ... | juno project draft|sign|list|levels|receive|export ... (add, trust and renew: the JUNO app on Windows) | juno journal check|report ... | juno checkpoint restore ... | juno hook install ... | juno hook check ... | juno hook serve ... | juno hook admit ... | juno console --control ... | juno runtime check | juno up | juno service start|stop|restart|status|log | juno setup | juno update | juno uninstall | juno doctor | juno approval | juno app open|wait|answer | sudo juno claude-login\n";

/** The `juno` command: runs the registered command its first word names, or prints the usage (exit 2). */
export async function dispatch(argv: readonly string[]): Promise<number> {
  // D-535: `juno` alone, or with the terminal app's flags only, opens the terminal app.
  if (argv.length === 0 || argv[0]?.startsWith("--") === true) return runTerminalApp(argv);
  // The registered command whose words begin the arguments, the longest first (`hook serve` before `hook`).
  const matches = ENTRY_POINTS.filter((candidate): candidate is EntryPoint & { name: readonly string[] } => candidate.kind === "command" && Array.isArray(candidate.name) && candidate.name.every((part, index) => argv[index] === part));
  const entry = matches.sort((a, b) => b.name.length - a.name.length)[0];
  if (entry?.run === undefined) {
    err(USAGE);
    return 2;
  }
  return entry.run(argv.slice(1));
}

/** The host as the real process sees it, for the programs (re-exported so juno.ts imports this registry only). */
export { systemHostIo };
