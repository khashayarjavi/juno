import { z } from "zod";
import {
  type AnchorReadRetry,
  type Anchoring,
  type AnchoringConfig,
  DEFAULT_ANCHOR_PIN,
  DecisionQueue,
  CheckpointStore,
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
  dockerSealedLauncher,
  gitAnchoring,
  parseAnchorInterval,
  probeContainerRuntime,
  runtimeRefusal,
  systemHostIo,
} from "../../enforcement/src/index.js";
import { openLockStore, sharedLockFolder } from "../../enforcement/src/index.js";
import { commandText, displayLine, junoCommand, junoProgramText, operatorPath, operatorText } from "../../journal/src/index.js";
import { type FilesystemIo, caseFoldingRefusals, systemFilesystemIo } from "./filesystem.js";
import { HookAdmissionService, askAdmission } from "./hook-admission.js";
import { HookService } from "./hook-service.js";
import { CONSOLE_PRINCIPAL, ConsoleService, type HostedOwnLoop } from "./console-service.js";
import { PhoneService } from "./phone-service.js";
import { MediatedSessions, PathMap, claudeCodeSideEffects } from "./session.js";

/**
 * `juno hook serve` and `juno hook admit` (build plan Increment 6; operator ruling D-180; DECISIONS.md D-196).
 *
 *   juno hook serve --socket <hook.sock> --control <admit.sock> --journal <dir> --anchor <operator.pub>
 *                   --journal-key <dir> --anchors <juno-anchors clone> [--anchor-pin <file>] [--anchor-interval <seconds>]
 *                   --workspace <dir> --checkpoints <dir> [--protect <path> ...] [--gateway <name>]
 *   juno hook admit --control <admit.sock> <session file>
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
  readonly anchoring?: Anchoring;
  /** How the start retries reading its anchors (tests); the layer's own bound when absent (D-272). */
  readonly anchorReadRetry?: AnchorReadRetry;
  /** Tests only: how often the decision queue takes a step, and when a running step counts as stalled (60 s each in real use; D-323). */
  readonly queueEveryMs?: number;
  readonly queueStallMs?: number;
  /**
   * D-454 (operator ruling): the own loop this service hosts on its own journal, built on the service's layer: what the
   * console asks of it, its daily tick (estate recovery, §9.1 step 4), and its close. Unset: the service hosts none.
   */
  readonly ownLoop?: (layer: SessionLayer) => HostedOwnLoop;
  /** Called once the service listens; tests use it to drive it. */
  readonly ready?: (service: { readonly layer: SessionLayer }) => void;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

const SERVE_USAGE = `usage: ${junoProgramText()} hook serve --socket <hook.sock> --control <admit.sock> --journal <dir> --anchor <operator.pub> --journal-key <dir> --anchors <juno-anchors clone> [--anchor-pin <file>] [--anchor-interval <seconds>] --workspace <dir> --checkpoints <dir> [--protect <path> ...] [--gateway <name>] [--console <console.sock>] [--interruption-budget <messages a day, default 5>] [--locks <dir>] [--phone <phone.sock> --phone-chat <chat id> --phone-user <user id> --phone-group <gid>]\n`;
const ADMIT_USAGE = `usage: ${junoProgramText()} hook admit --control <admit.sock> <session file>\n`;

/** What `juno hook serve` asks the shared start-up check to judge (D-194, D-196). */
export function hookStartupSpec(options: { readonly socket: string; readonly control: string; readonly console?: string; readonly phone?: string; readonly journal: string; readonly anchor: string; readonly workspace: string; readonly checkpoints: string; readonly protect: readonly string[]; readonly anchoring: AnchoringConfig; readonly locks: string }): StartupSpec {
  return {
    service: "hook",
    journal: options.journal,
    workspaces: [options.workspace],
    state: [
      { what: "the hook socket", path: options.socket, kind: "socket" },
      { what: "the admission socket", path: options.control, kind: "socket" },
      // Slice 2 (D-276): the console's control socket, judged like the admission socket, only when it is asked for.
      ...(options.console === undefined ? [] : [{ what: "the console socket", path: options.console, kind: "socket" as const }]),
      // Slice 2 Increment 5 (D-436): the phone link's socket, judged like the console's, only when it is asked for.
      ...(options.phone === undefined ? [] : [{ what: "the phone socket", path: options.phone, kind: "socket" as const }]),
      { what: "the checkpoint store", path: options.checkpoints, kind: "dir" },
      // Slice 2 Increment 6 (D-289, D-445): the lock table every mode shares, judged like the rest of JUNO's state.
      { what: "the lock folder", path: options.locks, kind: "dir" as const },
      ...anchoringState(options.anchoring),
      ...options.protect.map((path) => ({ what: "protected state", path, kind: "path" as const })),
    ],
    anchor: options.anchor,
  };
}

function refused(io: { readonly err: (text: string) => void }, command: string, refusals: readonly string[]): number {
  // D-247: no refusal names a descriptor path; each is named by the folder the descriptor holds.
  io.err(`juno hook ${command}: refused:\n${refusals.map((line) => `  - ${displayLine(operatorText(line))}`).join("\n")}\n`);
  return 1;
}

/** `juno hook serve`: returns the exit code once stopped, or at once when refused. */
export async function runHookServeCli(args: readonly string[], io: HookServeIo): Promise<number> {
  const single = ["--socket", "--control", "--journal", "--anchor", "--workspace", "--checkpoints", "--journal-key", "--anchors", "--anchor-interval", "--gateway", "--anchor-pin", "--console", "--interruption-budget", "--phone", "--phone-chat", "--phone-user", "--phone-group", "--locks"];
  const options = new Map<string, string>();
  const protect: string[] = [];
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index] ?? "";
    const value = args[index + 1];
    if (value === undefined || (name !== "--protect" && (!single.includes(name) || options.has(name)))) {
      io.err(SERVE_USAGE);
      return 2;
    }
    if (name === "--protect") protect.push(value);
    else options.set(name, value);
  }
  const [socket, control, journal, anchor, workspace, checkpoints, journalKeyDir, anchorClone] = single.slice(0, 8).map((name) => options.get(name));
  const intervalMs = parseAnchorInterval(options.get("--anchor-interval"));
  const consoleSocket = options.get("--console");
  // §12: the interruption budget is configurable, a constant never derived (default 5; D-317).
  const budgetText = options.get("--interruption-budget");
  const interruptionBudget = budgetText === undefined ? undefined : /^[1-9][0-9]?$/.test(budgetText) ? Number(budgetText) : null;
  if (interruptionBudget === null) {
    io.err(SERVE_USAGE);
    return 2;
  }
  if (consoleSocket !== undefined && (!consoleSocket.startsWith("/") || consoleSocket === socket || consoleSocket === control)) {
    io.err(SERVE_USAGE);
    return 2;
  }
  // Slice 2 Increment 5 (D-435, D-436): the phone, all four together or none; ids are integers, the socket absolute.
  const phoneSocket = options.get("--phone");
  const phoneIds = ["--phone-chat", "--phone-user", "--phone-group"].map((name) => options.get(name));
  const phone = phoneSocket === undefined && phoneIds.every((value) => value === undefined) ? null : phoneSocket !== undefined && consoleSocket !== undefined && phoneSocket.startsWith("/") && ![socket, control, consoleSocket].includes(phoneSocket) && phoneIds.every((value) => value !== undefined && /^-?[0-9]{1,16}$/.test(value) && Number.isSafeInteger(Number(value))) ? { socket: phoneSocket, chat: Number(phoneIds[0]), user: Number(phoneIds[1]), group: Number(phoneIds[2]) } : undefined;
  if (phone === undefined) {
    io.err(SERVE_USAGE);
    return 2;
  }
  if (socket === undefined || control === undefined || journal === undefined || anchor === undefined || workspace === undefined || checkpoints === undefined || journalKeyDir === undefined || anchorClone === undefined || intervalMs === null) {
    io.err(SERVE_USAGE);
    return 2;
  }
  const anchoring: AnchoringConfig = { journalKeyDir, anchorClone, intervalMs, pin: options.get("--anchor-pin") ?? DEFAULT_ANCHOR_PIN };
  // D-131 (plan Increment 6): a runtime that would ignore the workloads' limits stops the service from starting.
  let rootless: boolean;
  try {
    const runtime = await io.runtime();
    const why = runtimeRefusal(runtime);
    if (why !== null) return refused(io, "serve", [why]);
    rootless = runtime.rootless;
  } catch (error: unknown) {
    return refused(io, "serve", [`the container runtime could not be checked: ${error instanceof Error ? error.message : String(error)} (D-131)`]);
  }
  // D-178 (plan Increment 6): the workspace must be a case-sensitive Linux file system with no folding folder, checked at
  // start as well as at every admission; a workspace JUNO cannot check is refused.
  const folding = await caseFoldingRefusals([{ what: "the workspace", path: workspace }], io.filesystem);
  if (folding.length > 0) return refused(io, "serve", folding);
  // D-289, D-445: the lock table every mode shares: the one given, else `locks` beside the journal, judged as state.
  const lockFolder = sharedLockFolder(options.get("--locks"), journal);
  // THE shared start-up check, before anything is opened; the two checks above open nothing either (D-193, D-194).
  let layer: SessionLayer;
  try {
    layer = await SessionLayer.open(hookStartupSpec({ socket, control, ...(consoleSocket === undefined ? {} : { console: consoleSocket }), ...(phone === null ? {} : { phone: phone.socket }), journal, anchor, workspace, checkpoints, protect, anchoring, locks: lockFolder }), { host: io.host, lockJournal: true, anchoring: io.anchoring ?? ((root, pin) => gitAnchoring(anchoring, root, pin)), ...(io.anchorReadRetry === undefined ? {} : { anchorReadRetry: io.anchorReadRetry }), notice: (line) => io.err(`juno hook: ${displayLine(operatorText(line))}\n`) });
  } catch (error: unknown) {
    return refused(io, "serve", error instanceof StartupRefused ? error.refusals : [error instanceof Error ? error.message : String(error)]);
  }
  const trust = layer.anchor;
  if (trust === null) { layer.releaseLock(); return refused(io, "serve", ["no verified trust anchor (D-194)"]); }
  const grants = new GrantStore(trust);
  // D-228: the read view lists names and kinds only, never opening a file; every checkpoint and every judgement of
  // whether one could be restored runs in the sealed context, which reaches the workspace and nothing else.
  const view = new HostReadView(workspace);
  const gateway = options.get("--gateway");
  let sessions: MediatedSessions;
  try {
    sessions = new MediatedSessions({
      layer,
      grants,
      paths: new PathMap([workspace]),
      resolver: new HostPathResolver(workspace),
      view,
      filesystem: io.filesystem,
      checkpoints: { workspace: new SealedWorkspace(workspace, io.sealed ?? dockerSealedLauncher({ rootless })), store: new CheckpointStore(checkpoints) },
      ...(gateway === undefined ? {} : { gateway: { server: gateway } }),
      // D-289, D-445: the lock table every mode shares.
      locks: openLockStore(lockFolder, "hook"),
    });
  } catch (error: unknown) {
    { layer.releaseLock(); return refused(io, "serve", [error instanceof Error ? error.message : String(error)]); }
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
  // D-454: the hosted own loop, on this journal: its parks reach this one queue, its decisions this one console; a
  // capability's side effect is the own loop's registry's when it has one, else Claude Code's.
  const ownLoop = io.ownLoop?.(layer) ?? null;
  const queue = new DecisionQueue(layer, { notifier: { send: (presentation) => phoneService?.send(presentation) }, sideEffect: (capability) => ownLoop?.sideEffect(capability) ?? sideEffects.get(capability) ?? null, ...(interruptionBudget === undefined ? {} : { budget: interruptionBudget }) });
  const consoleService = consoleSocket === undefined ? null : new ConsoleService(layer, { queue, sideEffect: (capability) => ownLoop?.sideEffect(capability) ?? sideEffects.get(capability) ?? null, ...(ownLoop === null ? {} : { ownLoop: ownLoop.console }) });
  if (phone !== null && consoleService !== null) phoneService = new PhoneService(layer, { console: consoleService, chatId: phone.chat, userId: phone.user, principal: CONSOLE_PRINCIPAL, group: phone.group, now: () => layer.now(), said: (line) => io.err(`juno hook: ${line}\n`) });
  try {
    await hook.listen(socket);
    await admission.listen(control);
    if (consoleService !== null && consoleSocket !== undefined) await consoleService.listen(consoleSocket);
    if (phoneService !== null && phone !== null) await phoneService.listen(phone.socket);
  } catch (error: unknown) {
    await Promise.all([hook.close(), admission.close(), consoleService?.close(), phoneService?.close()]);
    { layer.releaseLock(); return refused(io, "serve", [error instanceof Error ? error.message : String(error)]); }
  }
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
  if (consoleSocket !== undefined) io.out(`juno hook: the console's socket is ${consoleSocket}; open the console with: ${commandText(junoCommand(["console", "--control", consoleSocket]))} (D-276).\n`);
  io.ready?.({ layer });
  await io.stopped();
  if (ownLoopTicks !== null) clearInterval(ownLoopTicks);
  await queueRunner.stop();
  ownLoop?.close();
  // D-278: every console surface closes when the service stops, journalled before the last anchors.
  await Promise.all([hook.close(), admission.close(), consoleService?.close(), phoneService?.close()]);
  const unanchored = await layer.close();
  if (unanchored.length > 0) {
    io.err(`juno hook: stopped, but ${String(unanchored.length)} journal record(s) could not be anchored off the host (journalled as anchor_failed; §3.4.1).\n`);
    return 1;
  }
  io.out("juno hook: stopped.\n");
  return 0;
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
  if (flag !== "--control" || control === undefined || file === undefined || extra.length > 0 || !control.startsWith("/") || !file.startsWith("/")) {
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
