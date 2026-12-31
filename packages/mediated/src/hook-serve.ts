import { temporaryFolder } from "../../platform/src/index.js";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { type FoundConfinement, endBoxes, folderRemoved, freeRoom, platform } from "../../platform/src/index.js";
import { z } from "zod";
import { SIDE_EFFECTS, type SideEffect, WorkFolders, isHostPath } from "../../contracts/src/index.js";
import {
  type AnchorReadRetry,
  type Anchoring,
  type AnchoringConfig,
  DEFAULT_ANCHOR_PIN,
  DecisionQueue,
  CheckpointStore,
  ENFORCEMENT_PARAMETERS,
  INTERRUPTION_BUDGET,
  journalParameters,
  type ContainerRuntime,
  GrantStore,
  type HostIo,
  HostPathResolver,
  HostReadView,
  type SealedLauncher,
  SealedWorkspace,
  SessionLayer,
  StartupRefused,
  type StartupSpec,
  anchoringState,
  checkpointRunsIn,
  dockerSealedLauncher,
  programSealedLauncher,
  undoRunsIn,
  checkpointLimits,
  anchoringOf,
  parseAnchorInterval,
  probeContainerRuntime,
  runtimeRefusal,
  signGrant,
  systemHostIo,
} from "../../enforcement/src/index.js";
import { type Anchor, AnchorExistsError, type AnchorSink, anchorPath } from "../../journal/src/index.js";
import { type ScratchLayers, scratchFolders } from "./conformance-kernel.js";
import { type LockStore, openLockStore, sharedLockFolder } from "../../enforcement/src/index.js";
import { projectFolderReader } from "./project-folder.js";
import { ConfigRefusedError, type EffectiveParameters, type LayerInput, type Parameter, ParameterRegistry, ParameterStore, readConfigFile, refusalText, resolveParameters } from "../../config/src/index.js";
import { commandText, displayLine, junoCommand, junoProgramText, operatorPath, operatorText } from "../../journal/src/index.js";
import { type FilesystemIo, caseFoldingRefusals, systemFilesystemIo } from "./filesystem.js";
import { HookAdmissionService, askAdmission, tellRefusedStart } from "./hook-admission.js";
import { McpGateway } from "./gateway.js";
import { GatewaySessionFile } from "./gateway-cli.js";
import { GatewayService } from "./gateway-service.js";
import { type ToolDoorOptions, ToolDoorService } from "./tool-door.js";
import { StdioUpstream } from "./gateway-stdio.js";
import { HookService } from "./hook-service.js";
import { CONSOLE_PRINCIPAL, ConsoleService, type HostedOwnLoop } from "./console-service.js";
import { PhoneService } from "./phone-service.js";
import { EngineRegistry } from "../../engine/src/index.js";
import { type ModelCatalogue, ROUTER_PARAMETERS, loadModelCatalogue } from "../../router/src/index.js";
import type { HostedEngine, ModelsFile } from "./engine-host.js";
import { runRealTask } from "./real-task.js";
import { type EngineTasks, INDEX_RECORD, type ExtensionControl, type ProjectServers, type ProviderControl, type ServiceJournal, SERVICE_API_VERSION, SERVICE_PARAMETERS, ServiceApiServer, SessionManager, type SessionSettings, type TrustLevel, layerJournal, loadTrustLevels, projectsOf } from "../../service/src/index.js";
import { MediatedSessions, PathMap, claudeCodeSideEffects, fixedCommandRefusal } from "./session.js";

/**
 * `juno hook serve` and `juno hook admit` (build plan Increment 6; operator ruling D-180; DECISIONS.md D-196).
 *
 *   juno hook serve --socket <hook.sock> --control <admit.sock> --journal <dir> --anchor <operator.pub>
 *                   --journal-key <dir> --anchors <juno-anchors clone> [--anchor-pin <file>] [--anchor-interval <seconds>]
 *                   --workspace <dir> --checkpoints <dir> [--protect <path> ...] [--gateway <name>]
 *                   [--gateway-session <file> --gateway-socket <path> --gateway-grant <file> [--gateway-grant <file> ...]]
 *   juno hook admit --control <admit.sock> <session file>
 *
 * D-457 (director ruling A, option 1): this is THE one JUNO service. It owns one journal and hosts every mode on it:
 * Claude Code (the hook), the gateway (`--gateway-session`, its own socket, D-188) and JUNO's own loop (D-454). Its
 * parks reach the one decision queue, budget and digest. `juno gateway serve` is retired (it starts nothing). A second
 * start while one holds the journal is refused by the one-writer lock (D-221), and the running service journals it.
 *
 * `serve`, run as the runner, runs THE shared start-up check through `SessionLayer.open` (never root; no state in or
 * overlapping the workspace; nothing anyone else could change; a verified trust anchor; D-194), then refuses a container
 * runtime that would ignore the workloads' limits (D-131) and a workspace D-178 refuses, then serves the hook on its socket (0660, D-173) and an
 * admission socket that only the runner can reach (0600). No session is admitted until the operator asks.
 *
 * `admit`, run as the runner, names one session file. The service reads it itself, refusing it, and every grant file it
 * names, under the shared check's rules (D-196): outside every workspace, changeable by no one but root and the runner.
 * Each grant must carry the operator's signature; then the session is admitted through the shared session layer, or
 * every refusal is printed. Exit 0 admitted / served and stopped, 1 refused, 2 bad usage.
 */


export type HookServeIo = {
  readonly host: HostIo;
  readonly filesystem: FilesystemIo;
  /** The container runtime the runner's workloads would use (D-131); in real use `docker info`. */
  readonly runtime: () => Promise<ContainerRuntime>;
  /** Resolves when the service should stop (SIGINT or SIGTERM in real use). */
  readonly stopped: () => Promise<void>;
  /**
   * Tests only: runs the sealed copy program in place of the container (D-228). Unset in real use, where every
   * checkpoint and every restorability check of the workspace runs in a fresh sealed container on `runtime`'s daemon.
   */
  readonly sealed?: SealedLauncher;
  /** Tests only: the anchoring to use in place of the journal key and clone the flags name (the flags are still judged). */
  readonly anchoring?: Anchoring | ((journalRoot: string) => Anchoring);
  /** How the start retries reading its anchors (tests); the layer's own bound when absent (D-272). */
  readonly anchorReadRetry?: AnchorReadRetry;
  /** Tests only: how often the decision queue takes a step, and when a running step counts as stalled (60 s each in real use; D-323). */
  readonly queueEveryMs?: number;
  readonly queueStallMs?: number;
  /**
   * D-454 (operator ruling): the own loop this service hosts on its own journal, built on the service's layer: what the
   * console asks of it, its daily tick (estate recovery, §9.1 step 4), and its close. Unset: the service hosts none.
   */
  readonly ownLoop?: (layer: SessionLayer, parameters: EffectiveParameters) => HostedOwnLoop;
  /** D-485: the parameters the hosted modules declare (the own loop's), registered with the service's own. */
  readonly hostedParameters?: readonly Parameter[];
  /**
   * Phase 1 Increment 1.2 (D-518): the engines the Service API's sessions run on, registered with their conformance
   * reports, and the settings each engine's run takes. Unset: the API serves with no engine registered.
   */
  readonly engines?: (layer: SessionLayer, parameters: EffectiveParameters, kernel: MediatedSessions, file: string | null, folders: WorkFolders, held: { readonly by: FoundConfinement; /** What a box at work in the project at `path` may read beside it: the packages on there, whose every use the kernel judges. */ readonly read: (path: string) => readonly string[] }, models?: ModelsFile) => HostedEngines | Promise<HostedEngines>;
  /** How the machine holds an AI's program, where a caller looks for it itself (the parts of a test's sandbox lie elsewhere). */
  readonly confinement?: () => Promise<FoundConfinement>;
  /**
   * Phase 2 Increment 2.1: the installed packages, from the store `--extensions` names. Unset, or null when this copy of
   * JUNO has no extensions package: the Service API says it has none.
   */
  readonly extensions?: (host: { readonly root: string; /** Where the tool servers' keys are kept: beside the journal, in the service's own state. */ readonly keys: string; readonly journal: ServiceJournal; readonly parameters: () => EffectiveParameters; readonly base: () => readonly LayerInput[]; /** What holds a program on this machine, which decides how the packages' own run (P3A-R5). */ readonly by: FoundConfinement }) => Promise<ExtensionControl | null>;
  /** Tests only: the program an engine starts to reach its tools, in place of this copy's built `juno-mcp.js`. */
  readonly toolShim?: NonNullable<ToolDoorOptions["shim"]>;
  /** Called once the service listens; tests use it to drive it. */
  readonly ready?: (service: { readonly layer: SessionLayer }) => void;
  /**
   * The clock the service's journal and sessions read (a session's time to live passes on it). The system clock when
   * absent; a test may pass its own, so a session's end comes from the test moving it, never from waiting (D-465).
   */
  readonly clock?: () => Date;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

/**
 * What the hosting program registers for the Service API's sessions (D-518; Phase 1 Increment 1.8, D-549): the engines,
 * each with its conformance report, the settings each engine's run takes, and a line for the operator on each engine the
 * service could not register (it starts without that one).
 */
export type HostedEngines = { readonly registry: EngineRegistry; readonly settings: SessionSettings; readonly notes?: readonly string[]; readonly providers?: ProviderControl; /** The projects' own web servers, where the system's sandbox holds a program (3A.5). */ readonly servers?: ProjectServers; /** The folder the engines share with the service (D-511), where a run's tools are served. */ readonly exchange?: string; /** Each registered engine on another kernel, for its real task (D-667). */ readonly on?: ReadonlyMap<string, HostedEngine["on"]>; /** Runs the proofs of the engines that are listed and not yet proven (D-786), and says which did not pass. */ readonly prove?: (said: (note: string) => void) => Promise<void> };

const SERVE_USAGE = `usage: ${junoProgramText()} hook serve --socket <hook.sock> --control <admit.sock> --journal <dir> --anchor <operator.pub> --journal-key <dir> --anchors <juno-anchors clone> [--anchor-pin <file>] [--anchor-interval <seconds>] --workspace <dir> --checkpoints <dir> [--protect <path> ...] [--gateway <name>] [--console <console.sock>] [--api <api.sock> [--trust-levels <levels.jsonc>] [--models <models.jsonc>] [--engines <engines.jsonc>] [--extensions <dir>]] [--config <operator.jsonc>] [--interruption-budget <messages a day, default 5>] [--locks <dir>] [--phone <phone.sock> --phone-chat <chat id> --phone-user <user id> --phone-group <gid>] [--gateway-session <file> --gateway-socket <path> --gateway-grant <file> [--gateway-grant <file> ...]]\n`;
const ADMIT_USAGE = `usage: ${junoProgramText()} hook admit --control <admit.sock> <session file>\n`;

/** THE service's registry (D-485): every parameter its configuration file may set, with the hosted engines' own. */
export function serviceRegistry(hosted: readonly Parameter[]): ParameterRegistry {
  return new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS, ...hosted]);
}

/** What `juno hook serve` asks the shared start-up check to judge (D-194, D-196). */
export function hookStartupSpec(options: { readonly socket: string; readonly control: string; readonly console?: string; readonly api?: string; readonly phone?: string; readonly gateway?: GatewayMode; readonly journal: string; readonly anchor: string; readonly workspace: string; readonly checkpoints: string; readonly protect: readonly string[]; readonly anchoring: AnchoringConfig; readonly locks: string; readonly config?: string; readonly trustLevels?: string; readonly models?: string; readonly engines?: string; readonly extensions?: string }): StartupSpec {
  return {
    service: "hook",
    journal: options.journal,
    workspaces: [options.workspace],
    state: [
      { what: "the hook socket", path: options.socket, kind: "socket" },
      { what: "the admission socket", path: options.control, kind: "socket" },
      // Slice 2 (D-276): the console's control socket, judged like the admission socket, only when it is asked for.
      ...(options.console === undefined ? [] : [{ what: "the console socket", path: options.console, kind: "socket" as const }]),
      // Phase 1 Increment 1.2 (D-518): the Service API's control socket, judged like the console's, only when asked for.
      ...(options.api === undefined ? [] : [{ what: "the Service API socket", path: options.api, kind: "socket" as const }]),
      // Slice 2 Increment 5 (D-436): the phone link's socket, judged like the console's, only when it is asked for.
      ...(options.phone === undefined ? [] : [{ what: "the phone socket", path: options.phone, kind: "socket" as const }]),
      // D-457: the gateway mode's session file, grant files and socket, judged as `juno gateway serve` judged them (D-191).
      ...(options.gateway === undefined
        ? []
        : [
            { what: "the gateway session file", path: options.gateway.session, kind: "file" as const },
            ...options.gateway.grants.map((path) => ({ what: "the gateway grant file", path, kind: "file" as const })),
            { what: "the gateway socket", path: options.gateway.socket, kind: "socket" as const },
          ]),
      // D-484: the operator's configuration file sets operator-layer parameters, so it is judged like every file of
      // JUNO's state: outside every workspace, changeable by no one but root and the runner.
      ...(options.config === undefined ? [] : [{ what: "the operator's configuration file", path: options.config, kind: "file" as const }]),
      // Phase 1 Increment 1.3 (D-519): the operator's trust levels, judged like his configuration file.
      ...(options.trustLevels === undefined ? [] : [{ what: "the operator's trust levels file", path: options.trustLevels, kind: "file" as const }]),
      // Phase 1 Increment 1.6 (D-540): the operator's model catalogue (each model's data-class ceiling), judged the same way.
      ...(options.models === undefined ? [] : [{ what: "the operator's model catalogue", path: options.models, kind: "file" as const }]),
      // Phase 1 Increment 1.8 (D-549): the engines the service registers, and where each one's program is.
      ...(options.engines === undefined ? [] : [{ what: "the engines file", path: options.engines, kind: "file" as const }]),
      // Phase 2 Increment 2.1: the packages' store, whose content the service loads: changeable by no one but root and the runner.
      ...(options.extensions === undefined ? [] : [{ what: "the packages' store", path: options.extensions, kind: "dir" as const }]),
      { what: "the checkpoint store", path: options.checkpoints, kind: "dir" },
      // Slice 2 Increment 6 (D-289, D-445): the lock table every mode shares, judged like the rest of JUNO's state.
      { what: "the lock folder", path: options.locks, kind: "dir" as const },
      ...anchoringState(options.anchoring),
      ...options.protect.map((path) => ({ what: "protected state", path, kind: "path" as const })),
    ],
    anchor: options.anchor,
  };
}

/** D-457: the gateway mode's flags, all given together or none. */
export type GatewayMode = { readonly session: string; readonly socket: string; readonly grants: readonly string[] };

/** The modes a start of the one service asks for (D-457), as a refused start's journal note names them. */
function modesAsked(options: { readonly console: boolean; readonly phone: boolean; readonly gateway: boolean; readonly ownLoop: boolean }): string[] {
  return ["hook", ...(options.gateway ? ["gateway"] : []), ...(options.ownLoop ? ["own_loop"] : []), ...(options.console ? ["console"] : []), ...(options.phone ? ["phone"] : [])];
}

function refused(io: { readonly err: (text: string) => void }, command: string, refusals: readonly string[]): number {
  // D-247: no refusal names a descriptor path; each is named by the folder the descriptor holds.
  io.err(`juno hook ${command}: refused:\n${refusals.map((line) => `  - ${displayLine(operatorText(line))}`).join("\n")}\n`);
  return 1;
}

/** `juno hook serve`: returns the exit code once stopped, or at once when refused. */
export async function runHookServeCli(args: readonly string[], io: HookServeIo): Promise<number> {
  // D-787: how long each step of this start took, said once it is up, so a slow start names its own step.
  const started: string[] = [];
  const startMark = (step: string): string => `${step} ${String(Math.round(process.uptime() * 1000))}`;
  const single = ["--socket", "--control", "--journal", "--anchor", "--workspace", "--checkpoints", "--journal-key", "--anchors", "--anchor-interval", "--gateway", "--anchor-pin", "--console", "--api", "--trust-levels", "--models", "--engines", "--extensions", "--config", "--interruption-budget", "--phone", "--phone-chat", "--phone-user", "--phone-group", "--locks", "--gateway-session", "--gateway-socket"];
  const options = new Map<string, string>();
  const protect: string[] = [];
  const gatewayGrants: string[] = [];
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index] ?? "";
    const value = args[index + 1];
    if (value === undefined || (name !== "--protect" && name !== "--gateway-grant" && (!single.includes(name) || options.has(name)))) {
      io.err(SERVE_USAGE);
      return 2;
    }
    if (name === "--protect") protect.push(value);
    else if (name === "--gateway-grant") gatewayGrants.push(value);
    else options.set(name, value);
  }
  const [socket, control, journal, anchor, workspace, checkpoints, journalKeyDir, anchorClone] = single.slice(0, 8).map((name) => options.get(name));
  const intervalMs = parseAnchorInterval(options.get("--anchor-interval"));
  const consoleSocket = options.get("--console");
  // D-484, D-485: the service's parameters: its own and its hosted modules', at their defaults, then the operator's
  // configuration file (`--config`) and the interruption budget option (§12, D-317), both at the operator layer.
  const apiSocket = options.get("--api");
  const registry = serviceRegistry(io.hostedParameters ?? []);
  const budgetText = options.get("--interruption-budget");
  const budgetInput: LayerInput | null = budgetText === undefined ? null : { layer: "operator", source: "--interruption-budget", values: { [INTERRUPTION_BUDGET.id]: /^-?[0-9]+$/.test(budgetText) ? Number(budgetText) : budgetText } };
  // An option's value the registry refuses (a whole number from 1 to 99) is bad usage, as before (D-317).
  if (budgetInput !== null) {
    const checked = resolveParameters(registry, [budgetInput]);
    if (!checked.ok) {
      io.err(`${checked.refusals.map(refusalText).join("\n")}\n${SERVE_USAGE}`);
      return 2;
    }
  }
  if (consoleSocket !== undefined && (!isHostPath(consoleSocket) || consoleSocket === socket || consoleSocket === control)) {
    io.err(SERVE_USAGE);
    return 2;
  }
  if (apiSocket !== undefined && (!isHostPath(apiSocket) || [socket, control, consoleSocket, options.get("--phone"), options.get("--gateway-socket")].includes(apiSocket))) {
    io.err(SERVE_USAGE);
    return 2;
  }
  // Slice 2 Increment 5 (D-435, D-436): the phone, all four together or none; ids are integers, the socket absolute.
  const phoneSocket = options.get("--phone");
  const phoneIds = ["--phone-chat", "--phone-user", "--phone-group"].map((name) => options.get(name));
  const phone = phoneSocket === undefined && phoneIds.every((value) => value === undefined) ? null : phoneSocket !== undefined && consoleSocket !== undefined && isHostPath(phoneSocket) && ![socket, control, consoleSocket].includes(phoneSocket) && phoneIds.every((value) => value !== undefined && /^-?[0-9]{1,16}$/.test(value) && Number.isSafeInteger(Number(value))) ? { socket: phoneSocket, chat: Number(phoneIds[0]), user: Number(phoneIds[1]), group: Number(phoneIds[2]) } : undefined;
  if (phone === undefined) {
    io.err(SERVE_USAGE);
    return 2;
  }
  // D-457: the gateway mode, its session file, its socket and at least one grant file together, or none of them; its
  // socket absolute and no other socket of the service.
  const gatewaySession = options.get("--gateway-session");
  const gatewaySocket = options.get("--gateway-socket");
  const gatewayMode: GatewayMode | null | undefined =
    gatewaySession === undefined && gatewaySocket === undefined && gatewayGrants.length === 0
      ? null
      : gatewaySession !== undefined && gatewaySocket !== undefined && gatewayGrants.length > 0 && isHostPath(gatewaySocket) && ![socket, control, consoleSocket, phone?.socket].includes(gatewaySocket)
        ? { session: gatewaySession, socket: gatewaySocket, grants: gatewayGrants }
        : undefined;
  if (gatewayMode === undefined) {
    io.err(SERVE_USAGE);
    return 2;
  }
  if (socket === undefined || control === undefined || journal === undefined || anchor === undefined || workspace === undefined || checkpoints === undefined || journalKeyDir === undefined || anchorClone === undefined || intervalMs === null) {
    io.err(SERVE_USAGE);
    return 2;
  }
  // D-484: a configuration the registry refuses stops the start, naming each field and why (fail closed).
  const configFile = options.get("--config");
  const configInputs: LayerInput[] = [];
  if (configFile !== undefined) {
    const parsed = readConfigFile(configFile, "operator", registry);
    if (!parsed.ok) return refused(io, "serve", parsed.refusals.map((refusal) => `the configuration is refused: ${refusalText(refusal)} (D-484)`));
    configInputs.push(parsed.input);
  }
  // Phase 1 Increment 1.3 (D-519): the trust levels, the shipped file and the operator's over it; refused like his
  // configuration (fail closed), and only with the Service API, the one place grants are drafted.
  const trustFile = options.get("--trust-levels");
  if (trustFile !== undefined && apiSocket === undefined) {
    io.err(SERVE_USAGE);
    return 2;
  }
  let trustLevels: readonly TrustLevel[] = [];
  if (apiSocket !== undefined) {
    try {
      trustLevels = loadTrustLevels(trustFile);
    } catch (error: unknown) {
      return refused(io, "serve", [`the trust levels are refused: ${error instanceof Error ? error.message : String(error)} (D-519)`]);
    }
  }
  // Phase 1 Increment 1.6 (D-540): the model catalogue, the shipped file and the operator's over it; refused like his
  // configuration (fail closed), and only with the Service API, the one place sessions are routed.
  const modelsFile = options.get("--models");
  if (modelsFile !== undefined && apiSocket === undefined) {
    io.err(SERVE_USAGE);
    return 2;
  }
  // Phase 1 Increment 1.8 (D-549): the engines file, read by the program that hosts the engines (`io.engines`); only with
  // the Service API, and only where that program can host them.
  const extensionsDir = options.get("--extensions");
  if (extensionsDir !== undefined && (apiSocket === undefined || io.extensions === undefined || !isHostPath(extensionsDir))) {
    io.err(SERVE_USAGE);
    return 2;
  }
  const enginesFile = options.get("--engines");
  if (enginesFile !== undefined && (apiSocket === undefined || io.engines === undefined)) {
    io.err(SERVE_USAGE);
    return 2;
  }
  let models: ModelCatalogue = new Map();
  if (apiSocket !== undefined) {
    try {
      models = loadModelCatalogue(modelsFile === undefined ? [] : [modelsFile]);
    } catch (error: unknown) {
      return refused(io, "serve", [`the model catalogue is refused: ${error instanceof Error ? error.message : String(error)} (D-540)`]);
    }
  }
  let parameterStore: ParameterStore;
  try {
    parameterStore = new ParameterStore(registry, [...configInputs, ...(budgetInput === null ? [] : [budgetInput])]);
  } catch (error: unknown) {
    if (error instanceof ConfigRefusedError) return refused(io, "serve", error.refusals.map((refusal) => `the configuration is refused: ${refusalText(refusal)} (D-484)`));
    throw error;
  }
  const anchoring: AnchoringConfig = { journalKeyDir, anchorClone, intervalMs, pin: options.get("--anchor-pin") ?? DEFAULT_ANCHOR_PIN };
  // D-131 (plan Increment 6): a runtime that would ignore the workloads' limits stops the service from starting.
  // Phase 3A Increment 3A.3 (D-684): a project in the operator's own folder needs no container, so none is asked for.
  let keeper = io.sealed;
  if (keeper === undefined && undoRunsIn(workspace, checkpointRunsIn(parameterStore.current)) === "program") keeper = programSealedLauncher();
  if (keeper === undefined || io.sealed !== undefined) {
    try {
      const runtime = await io.runtime();
      const why = runtimeRefusal(runtime);
      if (why !== null) return refused(io, "serve", [why]);
      keeper ??= dockerSealedLauncher({ rootless: runtime.rootless });
    } catch (error: unknown) {
      return refused(io, "serve", [`the container runtime could not be checked: ${error instanceof Error ? error.message : String(error)} (D-131)`]);
    }
  }
  const launcher = keeper;
  // Phase 3A Increment 3A.7: its own operator may ask it to stop through the Service API, where no signal reaches it kindly.
  let stopAsked: () => void = () => undefined;
  const asked = new Promise<void>((resolve) => (stopAsked = resolve));
  // D-178 (plan Increment 6): the workspace must be a case-sensitive Linux file system with no folding folder, checked at
  // start as well as at every admission; a workspace JUNO cannot check is refused.
  started.push(startMark("program loaded"));
  const folding = await caseFoldingRefusals([{ what: "the workspace", path: workspace }], io.filesystem);
  if (folding.length > 0) return refused(io, "serve", folding);
  // D-289, D-445: the lock table every mode shares: the one given, else `locks` beside the journal, judged as state.
  const lockFolder = sharedLockFolder(options.get("--locks"), journal);
  // THE shared start-up check, before anything is opened; the two checks above open nothing either (D-193, D-194).
  let layer: SessionLayer;
  try {
    layer = await SessionLayer.open(hookStartupSpec({ socket, control, ...(consoleSocket === undefined ? {} : { console: consoleSocket }), ...(apiSocket === undefined ? {} : { api: apiSocket }), ...(phone === null ? {} : { phone: phone.socket }), ...(gatewayMode === null ? {} : { gateway: gatewayMode }), journal, anchor, workspace, checkpoints, protect, anchoring, locks: lockFolder, ...(configFile === undefined ? {} : { config: configFile }), ...(trustFile === undefined ? {} : { trustLevels: trustFile }), ...(modelsFile === undefined ? {} : { models: modelsFile }), ...(enginesFile === undefined ? {} : { engines: enginesFile }), ...(extensionsDir === undefined ? {} : { extensions: extensionsDir }) }), { host: io.host, lockJournal: true, ...(io.clock === undefined ? {} : { clock: io.clock }), anchoring: io.anchoring ?? ((root, pin) => anchoringOf(anchoring, root, pin, () => parameterStore.current)), ...(io.anchorReadRetry === undefined ? {} : { anchorReadRetry: io.anchorReadRetry }), notice: (line) => io.err(`juno hook: ${displayLine(operatorText(line))}\n`) });
  } catch (error: unknown) {
    const refusals = error instanceof StartupRefused ? error.refusals : [error instanceof Error ? error.message : String(error)];
    // D-457: a start refused because the journal is held (a service already running on it) never opens a second writer
    // (D-221); the service that holds it journals the refusal, asked over its runner-only admission socket.
    if (error instanceof StartupRefused && error.journalInUse) {
      const modes = modesAsked({ console: consoleSocket !== undefined, phone: phone !== null, gateway: gatewayMode !== null, ownLoop: io.ownLoop !== undefined });
      const journalled = await tellRefusedStart(control, modes, refusals.join("; "));
      return refused(io, "serve", [...refusals, journalled === null ? "the running service journalled this refused start (start_refused, D-457)" : `the running service could not journal this refused start: ${journalled} (D-457)`]);
    }
    return refused(io, "serve", refusals);
  }
  started.push(startMark("journal verified"));
  const trust = layer.anchor;
  if (trust === null) { layer.releaseLock(); return refused(io, "serve", ["no verified trust anchor (D-194)"]); }
  // D-486: the effective parameters, journalled at this start and at every change, before anything is served.
  const stopParameterJournal = journalParameters(layer, parameterStore);
  const grants = new GrantStore(trust);
  // D-586: the same protected file the start-up check just verified, read for the names of its keys (their methods).
  const anchorText = io.host.readFile(anchor);
  // D-228: the read view lists names and kinds only, never opening a file; every checkpoint and every judgement of
  // whether one could be restored runs in the sealed context, which reaches the workspace and nothing else.
  // D-559: the checkpoint's bounds as each listing starts: the service's effective parameters.
  const limits = (): ReturnType<typeof checkpointLimits> => checkpointLimits(parameterStore.current);
  // P3A-R3: where JUNO runs as the person it works for, a project stays in the folder they keep it in. Each has its place
  // in the namespace again before anything reads the journal's sessions; one whose folder JUNO no longer takes has none.
  const folders = new WorkFolders(workspace, platform().accounts.separate ? undefined : { refusals: (path) => layer.workspaceRefusals(path), taken: (path) => layer.addWorkspace(path) });
  for (const { id, path } of projectsOf(layerJournal(layer).read(INDEX_RECORD))) if (folders.refusals(id, path).length === 0) folders.place(id, path);
  const view = new HostReadView(folders, limits);
  const gateway = options.get("--gateway");
  let sessions: MediatedSessions;
  let locks: LockStore;
  const sealed = new SealedWorkspace(folders, launcher, limits);
  // Phase 2 Increment 2.2: the session manager, once it is open, says which skills a session has; until then it has none.
  let manager: SessionManager | null = null;
  try {
    // D-289, D-445: the lock table every mode shares; D-457: one instance, for the hook and the gateway mode alike.
    locks = openLockStore(lockFolder, "hook");
    sessions = new MediatedSessions({
      layer,
      grants,
      paths: new PathMap(folders),
      resolver: new HostPathResolver(folders),
      view,
      filesystem: io.filesystem,
      checkpoints: { workspace: sealed, store: new CheckpointStore(checkpoints) },
      parameters: () => parameterStore.current,
      skills: (session, path) => manager?.skillRead(session, path) ?? null,
      serverTool: async (session, tool) => (manager === null ? "JUNO is still starting" : manager.toolRefusal(session, tool)),
      // Phase 2 Increment 2.5: the operator's plugins, asked of the session manager; without one no session is JUNO's own.
      restrict: async ({ session, ...call }) => (manager !== null ? manager.restrict(session, call) : apiSocket === undefined ? null : { outcome: "reject", plugin: "", says: "JUNO is still starting" }),
      held: ({ session, ...call }, says) => manager?.pluginHeld(session, call, says),
      result: ({ session, ...result }) => manager?.toolResult(session, result),
      ...(gateway === undefined ? {} : { gateway: { server: gateway } }),
      locks,
      ...(io.clock === undefined ? {} : { clock: io.clock }),
    });
  } catch (error: unknown) {
    { layer.releaseLock(); return refused(io, "serve", [error instanceof Error ? error.message : String(error)]); }
  }
  // D-457: the gateway mode, on this service's layer, journal, grant store, workspace and lock table: its session file and
  // grant files read under the start-up check's rules, its grants verified by this service's anchor, its session admitted
  // (or, admitted before this start, going on from the journal, D-201) before anything listens.
  let mcpGateway: McpGateway | null = null;
  let gatewayAdmitted: { readonly task_id: string; readonly resumed?: true } | null = null;
  if (gatewayMode !== null) {
    const built = await startGatewayMode(layer, gatewayMode, { grants, loadGrant: (path) => sessions.loadGrant(path), workspace, view, filesystem: io.filesystem, locks, ...(io.clock === undefined ? {} : { clock: io.clock }) });
    if ("refusals" in built) {
      // D-459 (review round 2 note N1): the service stops as any service stops, so what this start journalled (a lock
      // taken over, a repaired write) is anchored now, not left for the next start.
      sessions.close();
      await layer.close().catch(() => []);
      return refused(io, "serve", built.refusals);
    }
    mcpGateway = built.gateway;
    gatewayAdmitted = built.admitted;
  }
  // D-224, D-228: a session admitted before this start keeps a reversible workspace only once the sealed context confirms
  // its checkpoint can still be restored; until then (and if not), its writes there park.
  for (const note of await sessions.confirmReversible()) io.err(`juno hook: ${displayLine(operatorText(note))}\n`);
  // 0660: the runner and the socket folder's group, through which the Claude Code user's hook connects (D-173).
  const hook = new HookService(sessions, { socketMode: 0o660 });
  const admission = new HookAdmissionService(sessions, grants);
  // Slice 2 (D-276, D-300): the console's control socket, the runner's alone; the surfaces it opens read the journal.
  // Slice 2 Increment 2 (§12, D-316): the decision queue reads this journal's parks; it ticks every minute. Until the
  // phone (Increment 5), what it presents reaches the operator through the console's queue view and the journal.
  const sideEffects = claudeCodeSideEffects();
  // Slice 2 Increment 5 (D-435, D-436): the queue presents through the phone, when there is one; the phone's surface is
  // held among the console's (D-299), so the phone is made once the console's service is.
  let phoneService: PhoneService | null = null;
  // D-457: the gateway's socket, 0660 with the socket folder's group, as `juno gateway serve` served it (D-173, D-188).
  const gatewayService = mcpGateway === null ? null : new GatewayService(mcpGateway, { socketMode: 0o660 });
  // D-454: the hosted own loop, on this journal: its parks reach this one queue, its decisions this one console.
  const ownLoop = io.ownLoop?.(layer, parameterStore.current) ?? null;
  const sideEffect = serviceSideEffect({ ownLoop, claudeCode: sideEffects, gateway: mcpGateway });
  const queue = new DecisionQueue(layer, { notifier: { send: (presentation) => phoneService?.send(presentation) }, sideEffect, parameters: parameterStore.current });
  const consoleService = consoleSocket === undefined ? null : new ConsoleService(layer, { queue, sideEffect, ...(ownLoop === null ? {} : { ownLoop: ownLoop.console }) });
  // Phase 1 Increment 1.2 (D-518): the Service API, on this journal: the session manager reads its projects and sessions
  // back (interrupting the runs a stop of the service ended), behind the runner-only control socket (§3.6).
  let apiService: ServiceApiServer | null = null;
  let extensions: ExtensionControl | null = null;
  let packagesOff: string | null = null;
  // D-786: the engines' proofs run once the service listens; nothing but a session's start waits for them.
  let proveEngines: (() => Promise<void>) | null = null;
  if (apiSocket !== undefined) {
    let hosted: HostedEngines;
    // What a held program may read of the packages (B-426): the skills and systems on in the project it works in, as they are now.
    const packagesIn = (path: string): readonly string[] => {
      const project = manager?.projectFor(path) ?? null;
      return project === null ? [] : (extensions?.loaded(project.id) ?? []).flatMap(({ kind, folder }) => (kind === "skill" || kind === "system" ? [folder] : [])).sort();
    };
    // Phase 3A Increment 3A.4: how strongly this machine holds an AI's program, tried at every start; the programs JUNO brings for it lie with its code.
    started.push(startMark("sessions read"));
    const protection = await (io.confinement?.() ?? platform().confinement.find(join(platform().places.code, "parts"), temporaryFolder()));
    started.push(startMark("sandbox tried"));
    try {
      hosted = (await io.engines?.(layer, parameterStore.current, sessions, enginesFile ?? null, folders, { by: protection, read: packagesIn }, ...(modelsFile === undefined ? [] : [{ path: modelsFile, changed: () => void (models = loadModelCatalogue([modelsFile])) }]))) ?? { registry: new EngineRegistry(), settings: () => ({}) };
    } catch (error: unknown) {
      sessions.close();
      await layer.close().catch(() => []);
      return refused(io, "serve", [`the engines could not be hosted: ${error instanceof Error ? error.message : String(error)} (D-549)`]);
    }
    started.push(startMark("engines built"));
    for (const note of hosted.notes ?? []) io.err(`juno hook: ${displayLine(operatorText(note))}\n`);
    let proof: Promise<void> | null = null;
    const prove = hosted.prove;
    if (prove !== undefined) proveEngines = () => (proof ??= prove((note) => io.err(`juno hook: ${displayLine(operatorText(note))}\n`)));
    // The configuration below the project layer, for the sessions and for judging the values a package brings.
    const base = (): readonly LayerInput[] => [...configInputs, ...(budgetInput === null ? [] : [budgetInput])];
    // Phase 2 Increment 2.1: the installed packages. A store that cannot be used leaves the service without packages, and says so.
    if (extensionsDir !== undefined && io.extensions !== undefined) {
      try {
        extensions = await io.extensions({ root: extensionsDir, keys: join(dirname(journal), "tool-keys"), journal: layerJournal(layer), parameters: () => parameterStore.current, base, by: protection });
        if (extensions === null) io.err("juno hook: packages cannot be installed: this copy of JUNO has no extensions part\n");
      } catch (error: unknown) {
        packagesOff = displayLine(operatorText(error instanceof Error ? error.message : String(error)));
        io.err(`juno hook: packages are off until the next start: ${packagesOff}\n`);
      }
    }
    // D-793: copies a deletion left for a quieter moment go now, when nothing is under way.
    try {
      sessions.sweepKept();
    } catch (error: unknown) {
      io.err(`juno hook: copies of deleted files may remain until the next start: ${displayLine(operatorText(error instanceof Error ? error.message : String(error)))}\n`);
    }
    try {
      manager = SessionManager.open({
        journal: layerJournal(layer),
        engines: hosted.registry,
        settings: hosted.settings,
        registry,
        base,
        // Phase 1 Increment 1.3 (D-519, D-520): projects' grants, drafted from the trust levels over this service's
        // workspace, verified by its trust anchor and held in its one grant store; the kernel checks every allowlisted command.
        trust: { levels: () => trustLevels, grants, workspace: folders, checkCommand: fixedCommandRefusal, bring: (run, grant, reach) => void sessions.addGrants(run, [grant], reach), anchorText },
        protection,
        // D-783: the files he attaches, in the service's own folder, which no AI's program opens.
        attachments: join(dirname(journal), "attachments"),
        room: () => ({ free: freeRoom(journal), path: journal }),
        // Phase 1 Increment 1.6 (D-540): the router's model catalogue, read at this start and again when /keys changed it (D-594).
        models: () => models,
        // Phase 1 Increment 1.7 (D-547): the kernel's changes of each engine run (kept before each write and edit, D-546),
        // and the operator's undo of them.
        changes: sessions,
        ...(extensions === null ? {} : { extensions, readFolder: projectFolderReader(sealed) }),
        ...(packagesOff === null ? {} : { packagesOff }),
        sensitivityOf: (run) => sessions.sensitivityOf(run),
        // Phase 2 Increment 2.4: the tool servers' calls, passed on only as the kernel allowed them.
        ...(hosted.exchange === undefined ? {} : { doors: new ToolDoorService(layer, { exchange: hosted.exchange, ...(io.toolShim === undefined ? {} : { shim: io.toolShim }), take: (run, tool, input) => sessions.takeServerCall(run, tool, input) }) }),
        clock: () => new Date(layer.now()),
      });
      void manager.deletions.then((left) => {
        for (const each of left) io.err(`juno hook: ${displayLine(operatorText(each))}\n`);
      });
      // The real task (D-667): its scratch world is in the system's temporary folder, which the agent account may enter.
      const tasks: EngineTasks = (engine, model, seconds) => {
        const engineOn = hosted.on?.get(engine);
        if (engineOn === undefined) return Promise.reject(new Error(`engine ${engine} is not running in JUNO's service`));
        return runRealTask({ engineOn, model, seconds, layers: scratchLayers({ folder: temporaryFolder(), host: io.host }), sealed: launcher, hosted: sessions.hosted });
      };
      apiService = new ServiceApiServer(layer, { manager, parameters: () => parameterStore.current, tasks, stop: stopAsked, ...(proveEngines === null ? {} : { proven: proveEngines }), ...(hosted.providers === undefined ? {} : { providers: hosted.providers }), ...(hosted.servers === undefined ? {} : { servers: hosted.servers }), ...(extensions === null ? {} : { extensions }) });
    } catch (error: unknown) {
      sessions.close();
      await layer.close().catch(() => []);
      return refused(io, "serve", [`the Service API's sessions could not be read back from the journal: ${error instanceof Error ? error.message : String(error)} (D-518)`]);
    }
  }
  if (phone !== null && consoleService !== null) phoneService = new PhoneService(layer, { console: consoleService, chatId: phone.chat, userId: phone.user, principal: CONSOLE_PRINCIPAL, group: phone.group, now: () => layer.now(), said: (line) => io.err(`juno hook: ${line}\n`) });
  try {
    await hook.listen(socket);
    await admission.listen(control);
    if (consoleService !== null && consoleSocket !== undefined) await consoleService.listen(consoleSocket);
    if (phoneService !== null && phone !== null) await phoneService.listen(phone.socket);
    if (gatewayService !== null && gatewayMode !== null) await gatewayService.listen(gatewayMode.socket);
    if (apiService !== null && apiSocket !== undefined) await apiService.listen(apiSocket);
  } catch (error: unknown) {
    await Promise.all([hook.close(), admission.close(), consoleService?.close(), phoneService?.close(), gatewayService?.close(), apiService?.close()]);
    { layer.releaseLock(); return refused(io, "serve", [error instanceof Error ? error.message : String(error)]); }
  }
  started.push(startMark("listening"));
  // §3.4.1 (D-198): every record is anchored at most one interval after it is written, and once more when the service stops.
  layer.startAnchoring();
  // D-323: the queue's steps run beside the hook requests, never ahead of them: in slices that yield, one at a time; a
  // step that fails or stalls is journalled, and the hook goes on answering.
  // D-454, §9.1 step 4: the own loop's daily tick (estate recovery at the day's start), beside the queue's steps.
  const ownLoopTicks = ownLoop === null ? null : setInterval(() => void ownLoop.tick(layer.now()).catch((error: unknown) => io.err(`juno hook: the own loop's daily step failed: ${displayLine(operatorText(error instanceof Error ? error.message : String(error)))}\n`)), io.queueEveryMs ?? 60_000);
  ownLoopTicks?.unref();
  const queueRunner = queue.run({ everyMs: io.queueEveryMs ?? 60_000, stallMs: io.queueStallMs ?? 60_000, now: () => layer.now(), said: (line) => io.err(`juno hook: ${displayLine(operatorText(line))}\n`) });
  // D-243: the lock of a service that was provably no longer running was taken over at this start, and recorded.
  const reclaimed = layer.reclaimedLock;
  if (reclaimed !== null) io.err(`juno hook: the journal's lock was left by a JUNO process that is no longer running (${reclaimed.reason}, process ${String(reclaimed.holder["pid"])}), for example after WSL shut down under it. It was taken over and recorded in the journal (stale_lock_reclaimed), after the journal was checked (D-243).\n`);
  for (const path of layer.clearedSockets) io.err(`juno hook: removed ${displayLine(operatorPath(path))}, a socket file left by a JUNO process that is no longer running (nothing answered on it), so this start could listen there (D-243).\n`);
  // D-206 item 1 (D-207): a torn final write was repaired at this start; say what it cost.
  const recovery = layer.recovery;
  if (recovery !== null) io.err(`juno hook: the journal's last entry was left incomplete (a power loss or a crash in the middle of a write). It was dropped and recorded (recovered_truncation). Every grant used by a session open at that moment is now exhausted and needs a new, newly signed grant: ${recovery.exhausted_grants.length === 0 ? "(none)" : recovery.exhausted_grants.join(", ")} (D-206).\n`);
  // D-201: sessions admitted before this start go on from the journal; they are never admitted again.
  const rebuilt = sessions.rebuilt;
  if (rebuilt.sessions.length > 0) io.out(`juno hook: ${String(rebuilt.sessions.length)} session(s) admitted before this start go on from the journal, with the budget and limits they had (D-201).\n`);
  for (const why of rebuilt.grants) io.err(`juno hook: a grant file could not be read again, so its grant is absent until the service is restarted with the file in place: ${displayLine(operatorText(why))}\n`);
  for (const [id, why] of rebuilt.failed) io.err(`juno hook: ${displayLine(id)} could not be rebuilt from the journal and stays closed: ${displayLine(operatorText(why))}\n`);
  io.out(`juno hook: serving ${socket}; admit a session with: ${commandText(junoCommand(["hook", "admit", "--control", control]), "<session file>")}. Stop with Ctrl+C.\n`);
  if (phone !== null) io.out(`juno hook: the phone's socket is ${phone.socket}; start the Telegram relay, as its own user, with: ${commandText(junoCommand(["telegram", "relay", "--socket", phone.socket, "--token-file", "<token file>", "--chat", String(phone.chat)]))} (D-436).\n`);
  if (gatewayMode !== null && gatewayAdmitted !== null) io.out(gatewayAdmitted.resumed === true ? `juno hook: gateway session ${gatewayAdmitted.task_id} was admitted before this start; it goes on from its journal, with the budget and limits it had (D-201); the gateway serves ${gatewayMode.socket} (D-457).\n` : `juno hook: gateway session ${gatewayAdmitted.task_id} admitted; the gateway serves ${gatewayMode.socket} (D-457).\n`);
  if (apiSocket !== undefined) io.out(`juno hook: the Service API (version ${SERVICE_API_VERSION}) serves ${apiSocket} (D-518).\n`);
  if (consoleSocket !== undefined) io.out(`juno hook: the console's socket is ${consoleSocket}; open the console with: ${commandText(junoCommand(["console", "--control", consoleSocket]))} (D-276).\n`);
  const proving = proveEngines?.() ?? Promise.resolve();
  void proving.then(() => io.out(`juno hook: start times, in ms since this program began: ${[...started, startMark("engines proven")].join(", ")}.\n`));
  io.ready?.({ layer });
  await Promise.race([io.stopped(), asked]);
  // A proof that still runs holds boxes and scratch journals: it ends before they are taken away.
  await proving;
  if (ownLoopTicks !== null) clearInterval(ownLoopTicks);
  await queueRunner.stop();
  ownLoop?.close();
  stopParameterJournal();
  manager?.closeTools();
  await extensions?.close();
  // D-278: every console surface closes when the service stops, journalled before the last anchors.
  await Promise.all([hook.close(), admission.close(), consoleService?.close(), phoneService?.close(), gatewayService?.close(), apiService?.close()]);
  await endBoxes();
  const unanchored = await layer.close();
  if (unanchored.length > 0) {
    io.err(`juno hook: stopped, but ${String(unanchored.length)} journal record(s) could not be anchored (journalled as anchor_failed; §3.4.1).\n`);
    return 1;
  }
  io.out("juno hook: stopped.\n");
  return 0;
}

/**
 * D-457, D-413: a capability's side effect, decided once for the one service, for its queue and its console alike. Every
 * mode is asked (the hosted own loop's registry, Claude Code's, the gateway session's own registry), and the most severe
 * answer wins (D-459, review round 1 F2): a capability id two modes both define (a gateway tool's id is the operator's
 * free choice) is never shown or queued as less than either says. Null when no mode knows it (the queue then treats its
 * park as irreversible, D-316).
 */
export function serviceSideEffect(modes: { readonly ownLoop: { readonly sideEffect: (capability: string) => SideEffect | null } | null; readonly claudeCode: ReadonlyMap<string, SideEffect>; readonly gateway: { readonly sideEffect: (capability: string) => SideEffect | null } | null }): (capability: string) => SideEffect | null {
  return (capability) => {
    const answers = [modes.ownLoop?.sideEffect(capability) ?? null, modes.claudeCode.get(capability) ?? null, modes.gateway?.sideEffect(capability) ?? null].filter((answer): answer is SideEffect => answer !== null);
    return answers.length === 0 ? null : answers.reduce((worst, answer) => (SIDE_EFFECTS.indexOf(answer) > SIDE_EFFECTS.indexOf(worst) ? answer : worst));
  };
}

/**
 * D-457: builds the gateway mode on the one service's layer: reads its session file and grant files under the start-up
 * check's rules (as `juno hook admit` reads a hook session's, D-196), adds each grant to the service's one grant store
 * once its operator signature verifies, and admits the gateway session through the shared session layer. Answers the
 * gateway, or every refusal.
 */
async function startGatewayMode(
  layer: SessionLayer,
  mode: GatewayMode,
  shared: { readonly grants: GrantStore; readonly loadGrant: MediatedSessions["loadGrant"]; readonly workspace: string; readonly view: HostReadView; readonly filesystem: FilesystemIo; readonly locks: LockStore; readonly clock?: () => Date },
): Promise<{ readonly gateway: McpGateway; readonly admitted: { readonly task_id: string; readonly resumed?: true } } | { readonly refusals: readonly string[] }> {
  const refusals = [...layer.fileRefusals("the gateway session file", mode.session), ...mode.grants.flatMap((path) => layer.fileRefusals("the gateway grant file", path))];
  if (refusals.length > 0) return { refusals };
  let file: z.output<typeof GatewaySessionFile>;
  try {
    const parsed = GatewaySessionFile.safeParse(JSON.parse(layer.readFile(mode.session)));
    if (!parsed.success) return { refusals: [`the gateway session file ${mode.session} is not a gateway session: ${parsed.error.message}`] };
    file = parsed.data;
  } catch (error: unknown) {
    return { refusals: [`the gateway session file ${mode.session} cannot be read as JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  // D-413 (review round 1 F1): the one way a grant file joins the service's grant store, the hook mode's own: its
  // signature verified on a store of its own first, and a grant already held (a hook session's, say) not added twice.
  for (const path of mode.grants) {
    const loaded = shared.loadGrant(path);
    if (!loaded.ok) return { refusals: loaded.failures.map((failure) => `the gateway grant file: ${failure}`) };
  }
  const upstream = file.upstream;
  let gateway: McpGateway;
  try {
    gateway = new McpGateway({
      layer,
      // One clock for the whole service: the gateway reads the clock its journal and sessions read (D-413, D-466).
      ...(shared.clock === undefined ? {} : { clock: shared.clock }),
      grants: shared.grants,
      resolver: new HostPathResolver(shared.workspace),
      // D-228: names and kinds only; the read view never opens a file in the workspace.
      view: shared.view,
      filesystem: shared.filesystem,
      upstream: (refusedRequest) => new StdioUpstream(upstream.program, upstream.argv, { env: { ...upstream.env }, refused: refusedRequest }),
      locks: shared.locks,
    });
  } catch (error: unknown) {
    return { refusals: [error instanceof Error ? error.message : String(error)] };
  }
  const admitted = await gateway.admit(file.session);
  if (!admitted.admitted) {
    gateway.close();
    return { refusals: [`the gateway session was not admitted: ${admitted.failures.join("; ")}`] };
  }
  return { gateway, admitted };
}

/** The real process for `juno hook serve`. */
export function systemHookServeIo(): HookServeIo {
  return {
    host: systemHostIo(),
    filesystem: systemFilesystemIo(),
    runtime: probeContainerRuntime,
    stopped: () => new Promise((resolve) => {
      process.once("SIGINT", () => resolve());
      process.once("SIGTERM", () => resolve());
    }),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  };
}

/** `juno hook admit`: asks the running service to admit the session file; prints `admitted` or every refusal. */
export async function runHookAdmitCli(args: readonly string[], io: { readonly out: (text: string) => void; readonly err: (text: string) => void }): Promise<number> {
  const [flag, control, file, ...extra] = args;
  if (flag !== "--control" || control === undefined || file === undefined || extra.length > 0 || !isHostPath(control) || !isHostPath(file)) {
    io.err(ADMIT_USAGE);
    return 2;
  }
  let answer: unknown;
  try {
    answer = await askAdmission(control, file);
  } catch (error: unknown) {
    return refused(io, "admit", [`the hook service at ${control} is not reachable: ${error instanceof Error ? error.message : String(error)}`]);
  }
  const parsed = z.union([z.object({ admitted: z.literal(true), task_id: z.string(), check: z.object({ journal: z.string(), anchors: z.string(), key: z.string() }).optional() }), z.object({ admitted: z.literal(false), failures: z.array(z.string()) })]).safeParse(answer);
  if (!parsed.success) return refused(io, "admit", ["the hook service's answer could not be read"]);
  if (!parsed.data.admitted) return refused(io, "admit", parsed.data.failures);
  const sessionId = parsed.data.task_id.replace(/^session-/, "");
  io.out(`admitted ${parsed.data.task_id}\nStart Claude Code for it with: claude --session-id ${sessionId}\n`);
  const check = parsed.data.check;
  // §3.4.1 (D-198): the line that checks this session's journal against the anchors pushed to juno-anchors.
  // D-247: this copy's own Node and juno.js, never a literal path.
  if (check !== undefined) io.out(`Check its journal with: ${commandText(junoCommand(["journal", "check", "--journal", check.journal, "--anchors", check.anchors, "--key", check.key, parsed.data.task_id]))}\n`);
  return 0;
}

/**
 * A scratch journal's anchors (Phase 1 Increment 1.8; D-549): kept in memory for the life of one conformance world, whose
 * journal is removed with it. Append-only, as every destination is: an anchor at a task and seq already held is refused.
 * Used only by `scratchLayers`, never for the service's own journal (its anchors go to the pinned repository, D-208).
 */
class ScratchAnchorSink implements AnchorSink {
  readonly #held = new Map<string, Anchor>();

  append(anchor: Anchor): Promise<void> {
    const path = anchorPath(anchor.task, anchor.seq);
    if (this.#held.has(path)) return Promise.reject(new AnchorExistsError("an anchor at this seq already exists"));
    this.#held.set(path, { ...anchor });
    return Promise.resolve();
  }

  list(task: string): Promise<unknown[]> {
    return Promise.resolve([...this.#held.entries()].filter(([path]) => path.startsWith(`${task}/`)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, anchor]) => ({ ...anchor })));
  }

  async listMany(tasks: readonly string[]): Promise<Map<string, unknown[]>> {
    const listed = new Map<string, unknown[]>();
    for (const task of tasks) listed.set(task, await this.list(task));
    return listed;
  }
}

/**
 * Phase 1 Increment 1.8 (D-549): the scratch journals the hook service opens, at its start, for its engines' conformance
 * worlds (architecture §4.1: an engine is registered only with a passing report the suite made for it). Each is opened
 * here, by the registered entry `hook.serve`, through THE shared start-up check (`SessionLayer.open`, D-194), under the
 * folder `folder` (the service's own), with a trust anchor and a journal key made for the world alone: nothing of the
 * operator's is in it, and nothing in it reaches the service's journal, grants or anchors. Its anchors are kept in
 * memory and its folder is removed when the world closes.
 */
export function scratchLayers(options: { readonly folder: string; readonly host: HostIo }): ScratchLayers {
  return async ({ agentReadable, clock, checkpoints: kept }) => {
    const dir = mkdtempSync(join(options.folder, "jc-"));
    try {
      const { work } = scratchFolders(dir, agentReadable);
      const checkpoints = kept === true ? join(dir, "checkpoints") : null;
      if (checkpoints !== null) mkdirSync(checkpoints, { mode: 0o700 });
      const operator = generateKeyPairSync("ed25519");
      const journalKey = generateKeyPairSync("ed25519");
      const layer = await SessionLayer.open(
        { service: "hook", journal: join(dir, "journal"), workspaces: [work], state: checkpoints === null ? [] : [{ what: "the checkpoint store", path: checkpoints, kind: "dir" }], anchor: null },
        { host: options.host, clock, journal: { thrownAway: true }, anchoring: { sink: new ScratchAnchorSink(), journalKey: { privateKey: journalKey.privateKey, publicKey: journalKey.publicKey }, intervalMs: 3_600_000 } },
      );
      return {
        dir,
        work,
        layer,
        anchor: operator.publicKey,
        checkpoints,
        sign: (grant) => signGrant(grant, operator.privateKey),
        close: () => {
          void layer.close().catch(() => []).finally(() => void folderRemoved(dir));
        },
      };
    } catch (error: unknown) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  };
}
