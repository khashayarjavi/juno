import { join } from "node:path";
import { defineParameter } from "../../config/src/index.js";
import { type AgentLauncher, type LauncherConfig, accountHome } from "../../engine/src/index.js";
import { JOURNAL_KEY_PUBLIC_FILE, commandText, launcherServiceCommand, serviceCommand, serviceLogCommand } from "../../journal/src/index.js";
import { type TaskReport, approvalWords } from "../../service/src/index.js";
import type { FoundConfinement } from "../../platform/src/index.js";
import type { ApprovalState } from "./approval-cli.js";
import type { EnginesFile } from "./engines.js";
import { INSTALL_LAYOUT } from "./layout.js";
import type { KeepUpRecord } from "./up.js";

/**
 * `juno doctor` (Phase 1 Increment 1.10 item 2; D-564): one command that checks every real piece JUNO runs on, in order,
 * run by the operator in the JUNO command prompt (juno-prompt.cmd, as the service's account). Each check prints OK, or the exact problem and
 * the one command that fixes it, in plain words. It changes nothing: it reads, asks the running service, and starts
 * two programs as the agent account through the launcher (OpenCode's `--version`, Claude Code's `auth status`), as the
 * engines do. A sign-in or a key alone proves nothing (Phase 2 Increment 2.9 item 3; D-667), so checks 6 and 7 are OK
 * only when the engine then did one real task in the running service, with his own model: a file read, edited, and the
 * edit undone, in a scratch folder. `--problems`, which the JUNO shortcut runs at each start, leaves the real tasks out.
 *
 * The checks, in order: (1) the accounts and their isolation; (2) the service; (3) OpenCode's pinned version, through
 * the agent launcher; (4) the sealed container; (5) the Claude Agent SDK's path; (6) Claude Code's sign-in as the agent
 * account, through the launcher with the home the engine uses; (7) each configured provider key's reachability; (8) the
 * journal and its anchors; (9) JUNO stays up; (10) how the operator approves. A later check that depends on an earlier one says so instead of running.
 */

/** D-564: how long one check may take before the doctor says it did not answer (a program that hangs, a slow network). */
export const DOCTOR_CHECK_SECONDS = defineParameter({
  id: "doctor.check_seconds",
  type: "integer",
  range: { min: 5, max: 3_600 },
  default: 120,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How long `juno doctor` waits for one check (a program started as the agent account, a provider's address, the journal's verification) before it reports that the check did not answer.",
});
/**
 * Increment 1.11 item 3 (D-570): the anchor schedule's window, in anchoring intervals: how long a running service's
 * journal entries may wait for their anchor before the doctor reports that the service is not anchoring.
 */
export const DOCTOR_ANCHOR_WAIT_INTERVALS = defineParameter({
  id: "doctor.anchor_wait_intervals",
  type: "integer",
  range: { min: 1, max: 60 },
  default: 2,
  unit: "anchoring intervals",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How many of the service's anchoring intervals a journal entry may wait for its anchor before `juno doctor` reports that the service is not anchoring.",
});
/** Phase 2 Increment 2.9 item 3 (D-667): how long an engine's one real task may take. */
export const DOCTOR_TASK_SECONDS = defineParameter({
  id: "doctor.task_seconds",
  type: "integer",
  range: { min: 30, max: 3_600 },
  default: 300,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How long one real task (a file read, edited, and the edit undone) may take on each engine you have set up, when `juno doctor` or JUNO Setup asks for it, before JUNO stops it and reports that it did not finish.",
});
export const DOCTOR_PARAMETERS = Object.freeze([DOCTOR_CHECK_SECONDS, DOCTOR_ANCHOR_WAIT_INTERVALS, DOCTOR_TASK_SECONDS]);

/**
 * What the doctor's journal check found (D-570): every record verifies and agrees with its anchors, with `waiting`
 * entries still within the anchor schedule's window; entries waiting longer (`overdue`: the service is not anchoring);
 * or a real disagreement (`mismatch`), the only one that says to stop using JUNO.
 */
export type JournalVerdict =
  | {
      readonly kind: "verified";
      readonly waiting: number;
      /** P3A-R7: anchors not in the copy of the public repository yet, the oldest made at `since`; null when there is no copy. */
      readonly copies?: { readonly uncopied: number; readonly since: string | null } | null;
    }
  | { readonly kind: "overdue" | "mismatch"; readonly why: string };

const L = INSTALL_LAYOUT;

/** What the doctor adds of the copies in the public repository (P3A-R7): how many it lacks and since when; JUNO works on either way. */
function copiesText(copies: { readonly uncopied: number; readonly since: string | null } | null | undefined): string {
  if (copies === undefined || copies === null || copies.uncopied === 0) return "";
  return `; ${String(copies.uncopied)} anchor(s) not yet copied to your public repository, the oldest from ${copies.since ?? "an unknown time"}: JUNO copies them when it can reach it, and works meanwhile`;
}

/**
 * One check's answer: OK with what it found, or the problem and the one command (or step) that fixes it. `absent` marks
 * an engine the operator has not set up, which therefore had no real task to do.
 */
export type Verdict = ({ readonly ok: true; readonly says: string } | { readonly ok: false; readonly problem: string; readonly fix: string }) & { readonly absent?: true };

/** An engine's real task as the running service answers it; `set_up` false: the engine has no model yet. */
export type EngineTask = { readonly set_up: false } | ({ readonly set_up: true } & TaskReport);

/** What a program the launcher started did: its exit, what it printed (kept to the doctor), and the account it ran as. */
export type AgentRun = { readonly code: number | null; readonly output: string; readonly uid: number };

/** One provider key's reachability, as engine open's package judges it (never the key itself). */
export type ProviderReach = { readonly name: string; readonly ok: boolean; readonly detail: string };

/** Everything the doctor reads or asks, so each check is shown on a stand-in machine in tests. */
export type DoctorIo = {
  readonly uid: number;
  account(name: string): { readonly uid: number; readonly home: string } | null;
  /** A file's owner and mode (following links), or null when it is not there. */
  owned(path: string): { readonly uid: number; readonly mode: number } | null;
  isSocket(path: string): boolean;
  launcherConfig(): LauncherConfig;
  enginesFile(): EnginesFile;
  /** OpenCode's pinned version in this copy of JUNO, or null when engine open is not part of it (R1). */
  openCodePin(): string | null;
  /** The engines the running service registered; throws when it does not answer. */
  service(): Promise<readonly string[]>;
  /** The agent account's launcher, as the engines reach it; throws when isolation refuses it. */
  launcher(socket: string, account: number): AgentLauncher;
  /** One sealed container run on a scratch folder; null when it worked, or the reason. */
  sealed(): Promise<string | null>;
  /** Each configured provider key's reachability; null when engine open is not part of this copy. */
  providers(): Promise<readonly ProviderReach[] | null>;
  /** The live journal verified against its anchors (`juno journal report`'s verification), within the anchor window. */
  journal(paths: { readonly journal: string; readonly anchors: string; readonly key: string }): Promise<JournalVerdict>;
  /**
   * What keeps JUNO up while the operator is logged in to Windows (D-569): juno-runner's user services run without a
   * login (linger), JUNO's service starts with them (enabled), and what the Windows logon task last recorded.
   */
  keepUp(): { readonly linger: boolean; readonly enabled: boolean; readonly record: KeepUpRecord | null };
  /** How the operator approves (D-586): the setting, and the method JUNO Setup set up last. */
  approval(): Promise<ApprovalState>;
  /** Where JUNO is installed for one person (D-733): what holds the AIs' programs, and Claude's sign-in there. Null: JUNO has accounts of its own. */
  readonly own: { confinement(): Promise<FoundConfinement>; signedIn(): Promise<boolean> } | null;
  /** Waits for `work`, at most `seconds`; null when it did not finish in time. */
  within<T>(work: Promise<T>, seconds: number): Promise<T | null>;
  readonly seconds: number;
  /** One real task on an engine, by the running service, for at most `seconds` (D-667). */
  task(engine: string, seconds: number): Promise<EngineTask>;
  readonly taskSeconds: number;
  readonly out: (text: string) => void;
};

/** The operator's own check of the journal (`juno journal report`), on the install's journal, anchors and key. */
const JOURNAL_REPORT: readonly string[] = ["juno", "journal", "report", "--journal", L.journal, "--anchors", L.anchors, "--key", join(L.journalKey, JOURNAL_KEY_PUBLIC_FILE)];

const REINSTALL = "`sudo juno install` (from your admin account; docs/operator-install.md)";

/** Runs one program as the agent account through the launcher, and collects what it printed and how it ended. */
export function runAsAgent(launcher: AgentLauncher, program: string, args: readonly string[], home: "account" | "private"): Promise<AgentRun> {
  const started = launcher.launch({ program, args, cwd: "/", env: {}, home });
  started.stdin.end();
  const chunks: Buffer[] = [];
  started.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  const ended = new Promise<number | null>((resolve, reject) => {
    started.once("exit", (code) => {
      resolve(code);
    });
    started.once("error", reject);
  });
  // A program that was refused fails `started`, which is what is waited for; its end is then nobody's to wait for.
  ended.catch(() => undefined);
  return started.started.then(async ({ uid }) => ({ code: await ended, output: Buffer.concat(chunks).toString("utf8"), uid }));
}

/** The program engine claude-sdk starts (Claude Code) and its SDK, as the engines file names them; null when not set up. */
function claudeSettings(file: EnginesFile): { readonly sdk: string; readonly program: string } | null {
  const settings = file.engines["claude-sdk"] as { readonly sdk?: unknown; readonly program?: unknown } | undefined;
  return typeof settings?.sdk === "string" && typeof settings.program === "string" ? { sdk: settings.sdk, program: settings.program } : null;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What an installation for one person does about most of what can be wrong with it. */
const AGAIN = "`juno setup`, which keeps everything you have";

/** What a run of the doctor covers: every check, every check without the real tasks, or only what the real tasks need. */
export type DoctorScope = "all" | "quick" | "tasks";

/** The two checks that end in a real task, by the names JUNO Setup knows them by. */
const CLAUDE_CHECK = "Claude Code's sign-in as the agent account";
const KEYS_CHECK = "Your provider keys";
const SERVICE_CHECK = "JUNO's service";
const OWN_CLAUDE_CHECK = "Claude";
const TASK_CHECKS: ReadonlySet<string> = new Set([CLAUDE_CHECK, OWN_CLAUDE_CHECK, KEYS_CHECK]);
/** What the two depend on. */
const TASK_NEEDS: ReadonlySet<string> = new Set([...TASK_CHECKS, "The accounts and their isolation", "What holds your AIs", SERVICE_CHECK, "The Claude Agent SDK"]);

/** THE checks of `juno doctor`, in their order (D-564). Answers each check's name and verdict. */
export async function doctorChecks(io: DoctorIo, scope: DoctorScope = "all"): Promise<readonly { readonly name: string; readonly verdict: Verdict }[]> {
  const results: { name: string; verdict: Verdict }[] = [];
  const check = async (name: string, run: () => Promise<Verdict> | Verdict): Promise<Verdict> => {
    let verdict: Verdict;
    if (scope === "tasks" && !TASK_NEEDS.has(name)) return { ok: true, says: "not part of this run" };
    // A check that ends in a real task has the task's own time besides (the service stops a task that takes longer).
    const seconds = io.seconds + (scope !== "quick" && TASK_CHECKS.has(name) ? io.taskSeconds : 0);
    try {
      const answered = await io.within(Promise.resolve().then(run), seconds);
      verdict = answered ?? { ok: false, problem: `the check did not answer within ${String(seconds)} s (the parameter doctor.check_seconds)`, fix: `run \`juno doctor\` again; if it repeats, ${commandText(serviceLogCommand())} shows what JUNO's service last did` };
    } catch (error: unknown) {
      verdict = { ok: false, problem: message(error), fix: io.own === null ? REINSTALL : AGAIN };
    }
    results.push({ name, verdict });
    return verdict;
  };

  /** The end of an engine's check (D-667): what was found counts as OK only once the engine did a real task. */
  const proven = async (engine: string, found: string): Promise<Verdict> => {
    if (scope === "quick") return { ok: true, says: `${found}; \`juno doctor\` proves it with a real task` };
    if (!service.ok) return { ok: false, problem: `${found}, but nothing real was tried: JUNO's service does not answer (check 2)`, fix: "fix check 2 first" };
    const task = await io.task(engine, io.taskSeconds);
    if (!task.set_up) return { ok: true, says: `${found}; no model is set up yet`, absent: true };
    if (task.ok) return { ok: true, says: `${found}; ${task.says}` };
    return { ok: false, problem: `${found}, but ${task.says}`, fix: `do what the reason says, then run \`juno doctor\` again; if it repeats, ${commandText(serviceLogCommand())} shows what JUNO's service did` };
  };

  const { own } = io;
  // 1. The accounts and their isolation: who runs this, the agent account and its home, the launcher and its socket.
  let launcher: AgentLauncher | null = null;
  let file: EnginesFile | null = null;
  const accounts = await check(own === null ? "The accounts and their isolation" : "What holds your AIs", async () => {
    if (own !== null) {
      file = io.enginesFile();
      const held = await own.confinement();
      return held.level === "strong" ? { ok: true, says: `level Strong: ${held.how}` } : { ok: false, problem: `nothing here holds an AI's program, so JUNO starts none (level Basic${held.why === null ? "" : `: ${held.why}`})`, fix: AGAIN };
    }
    const runner = io.account(L.runner);
    const agent = io.account(L.agent);
    if (runner === null || agent === null) return { ok: false, problem: `the account ${runner === null ? L.runner : L.agent} is missing`, fix: REINSTALL };
    if (io.uid !== runner.uid) return { ok: false, problem: `this is not ${L.runner}, the account JUNO's service runs as, so the doctor cannot ask what the service can`, fix: "open the JUNO command prompt (double-click juno-prompt.cmd on Windows; it opens as that account), then type `juno doctor`" };
    if (agent.home !== L.agentHome) return { ok: false, problem: `the agent account's home is ${agent.home}, not ${L.agentHome}, where Claude Code's sign-in is kept`, fix: `\`sudo usermod --home ${L.agentHome} --move-home ${L.agent}\`, then ${REINSTALL}` };
    const config = io.launcherConfig();
    const home = accountHome(config, () => {
      throw new Error(`the launcher's configuration ${L.launcherConfig} names no account_home, so Claude Code would not find its sign-in`);
    });
    if (home !== L.agentHome) return { ok: false, problem: `the launcher starts Claude Code with the home ${home}, not ${L.agentHome}`, fix: REINSTALL };
    file = io.enginesFile();
    if (file.launcher === undefined) return { ok: false, problem: `the engines file names no launcher for ${L.agent}, so no AI program starts`, fix: REINSTALL };
    if (file.launcher.account !== agent.uid) return { ok: false, problem: `the engines file names uid ${String(file.launcher.account)} as the agent account, but ${L.agent} is uid ${String(agent.uid)}`, fix: REINSTALL };
    if (!io.isSocket(file.launcher.socket)) return { ok: false, problem: `the agent launcher is not running (no socket at ${file.launcher.socket})`, fix: `${commandText(launcherServiceCommand("restart"))} (from your admin account)` };
    launcher = io.launcher(file.launcher.socket, file.launcher.account);
    return { ok: true, says: `${L.runner} runs JUNO's service; every AI program runs as ${L.agent} (uid ${String(agent.uid)}, home ${L.agentHome}), started by its launcher` };
  });

  // 2. The service: it answers on its Service API socket, with the engines it registered.
  const service = await check(SERVICE_CHECK, async () => {
    let engines: readonly string[];
    try {
      engines = await io.service();
    } catch (error: unknown) {
      return { ok: false, problem: `JUNO's service does not answer on ${L.apiSocket}: ${message(error)}`, fix: `${commandText(serviceCommand("restart"))}; if it still does not answer, ${commandText(serviceLogCommand())} says why` };
    }
    return { ok: true, says: `running, with the engines ${engines.length === 0 ? "(none)" : engines.join(", ")}` };
  });

  // 3. OpenCode at its pinned version, started through the agent launcher as the agent account.
  await check(own === null ? "OpenCode, through the agent launcher" : "OpenCode", async () => {
    const pin = io.openCodePin();
    if (pin === null) return { ok: true, says: "engine open is not part of this copy of JUNO, so there is no OpenCode to check" };
    if (own !== null) {
      const program = (file?.engines["open"] as { readonly program?: unknown } | undefined)?.program;
      return typeof program === "string" && io.owned(program) !== null ? { ok: true, says: `OpenCode ${pin} is in place` } : { ok: false, problem: "OpenCode is not where the engines file says", fix: AGAIN };
    }
    if (!accounts.ok || launcher === null || file === null) return { ok: false, problem: "not checked: the agent launcher is not reachable (check 1)", fix: "fix check 1 first" };
    const settings = file.engines["open"] as { readonly program?: unknown } | undefined;
    if (typeof settings?.program !== "string") return { ok: false, problem: `engine open is not in the engines file ${L.engines}`, fix: REINSTALL };
    const ran = await runAsAgent(launcher, settings.program, ["--version"], "private");
    if (ran.code !== 0 || !ran.output.includes(pin)) return { ok: false, problem: `OpenCode at ${settings.program} is not version ${pin}${ran.code === 0 ? "" : ` (it exited ${String(ran.code)})`}`, fix: `${REINSTALL}, which installs OpenCode ${pin}` };
    return { ok: true, says: `OpenCode ${pin}, started as the agent account (uid ${String(ran.uid)})` };
  });

  // 4. The sealed container JUNO keeps and undoes files in (rootless Docker, no network, D-228).
  await check(own === null ? "The sealed container" : "The program that keeps and undoes your files", async () => {
    const refused = await io.sealed();
    if (own !== null) return refused === null ? { ok: true, says: "it kept a scratch folder" } : { ok: false, problem: `it did not run: ${refused}`, fix: AGAIN };
    return refused === null ? { ok: true, says: "a sealed container ran and kept a scratch folder" } : { ok: false, problem: `the sealed container did not run: ${refused}`, fix: `${REINSTALL}, which sets up rootless Docker for ${L.runner} and builds the sealed image` };
  });

  // 5. The Claude Agent SDK's path: the SDK and Claude Code, root's and writable by nobody else, in the launcher's list.
  let claude: { readonly sdk: string; readonly program: string } | null = null;
  if (own !== null) {
    await check(OWN_CLAUDE_CHECK, async () => {
      const settings = file === null ? null : claudeSettings(file);
      if (settings === null) return { ok: true, says: "not set up; `juno setup` adds it when you want it", absent: true };
      if ([settings.sdk, settings.program].some((path) => io.owned(path) === null)) return { ok: false, problem: "Claude's programs are not where the engines file says", fix: AGAIN };
      return (await own.signedIn()) ? proven("claude-sdk", "Claude Code is signed in") : { ok: false, problem: "Claude Code is not signed in", fix: "`juno claude-login`, and follow what it asks" };
    });
  }
  const sdk = own !== null ? null : await check("The Claude Agent SDK", () => {
    if (file === null) return { ok: false, problem: "not checked: the engines file did not read (check 1)", fix: "fix check 1 first" };
    const settings = claudeSettings(file);
    if (settings === null) return { ok: false, problem: "Claude through the SDK is not set up: the engines file names no SDK and no Claude Code", fix: "install Claude Code and its SDK, then `sudo juno install --claude-sdk <sdk.mjs> --claude <claude>` (docs/operator-install.md, step 3)" };
    for (const path of [settings.sdk, settings.program]) {
      const facts = io.owned(path);
      if (facts === null) return { ok: false, problem: `${path} is not there`, fix: "install it again with sudo, then `sudo juno install --claude-sdk <sdk.mjs> --claude <claude>` (docs/operator-install.md, step 3)" };
      if (facts.uid !== 0 || (facts.mode & 0o022) !== 0) return { ok: false, problem: `${path} is not root's alone: another account could change what JUNO runs`, fix: "install it with sudo (docs/operator-install.md, step 3)" };
    }
    if (!io.launcherConfig().programs.includes(settings.program)) return { ok: false, problem: `the agent launcher does not start ${settings.program}`, fix: `\`sudo juno install --claude-sdk ${settings.sdk} --claude ${settings.program}\`` };
    claude = settings;
    return { ok: true, says: `the SDK ${settings.sdk} and Claude Code ${settings.program}, root's` };
  });

  // 6. Claude Code's sign-in, as the agent account, with exactly the home the engine starts it with.
  if (sdk !== null) await check(CLAUDE_CHECK, async () => {
    if (file !== null && claudeSettings(file) === null) return { ok: false, problem: "not checked: Claude through the SDK is not set up (check 5)", fix: "fix check 5 first", absent: true };
    if (!sdk.ok || claude === null || launcher === null) return { ok: false, problem: "not checked: Claude through the SDK is not set up (check 5)", fix: "fix check 5 first" };
    const ran = await runAsAgent(launcher, (claude as { readonly program: string }).program, ["auth", "status"], "account");
    // What `auth status` prints (the account's details) stays here: only whether it is signed in is shown.
    return ran.code === 0 ? proven("claude-sdk", `Claude Code is signed in as ${L.agent}`) : { ok: false, problem: `Claude Code is not signed in as ${L.agent}`, fix: "`sudo juno claude-login` (from your admin account), and follow what it asks" };
  });

  // 7. Each configured provider key: its provider's address answers it.
  await check(KEYS_CHECK, async () => {
    const reached = await io.providers();
    if (reached === null) return { ok: true, says: "engine open is not part of this copy of JUNO, so it has no providers", absent: true };
    if (reached.length === 0) return { ok: true, says: "no provider keys are configured yet (`/keys` in JUNO adds one)", absent: true };
    const failed = reached.filter((provider) => !provider.ok);
    if (failed.length > 0) return { ok: false, problem: failed.map((provider) => `${provider.name}: ${provider.detail}`).join("; "), fix: `for a refused key, type \`/keys\` in JUNO and replace it; for an address that does not answer, check this machine's internet connection` };
    return proven("open", reached.map((provider) => `${provider.name}: ${provider.detail}`).join("; "));
  });

  // 8. The journal, verified against its anchors.
  await check("The journal and its anchors", async () => {
    const found = await io.journal({ journal: L.journal, anchors: L.anchors, key: join(L.journalKey, JOURNAL_KEY_PUBLIC_FILE) });
    // D-570: entries waiting for their anchor within the window are normal; only a real mismatch says to stop.
    if (found.kind === "verified") return { ok: true, says: `${found.waiting === 0 ? "every record verifies, and agrees with its anchors" : `every record verifies and agrees with its anchors; ${String(found.waiting)} entries waiting for their anchor; normal`}${copiesText(found.copies)}` };
    if (found.kind === "overdue") return { ok: false, problem: `the journal verifies, but ${found.why}`, fix: `make sure this PC's disk is not full; ${commandText(serviceLogCommand())} shows why anchoring fails. nothing written so far contradicts its anchors, and JUNO anchors the rest once it can` };
    return { ok: false, problem: `the journal does not verify: ${found.why}`, fix: `stop using JUNO and send the agent what ${commandText(JOURNAL_REPORT)} prints (docs/operator-setup.md, "When something goes wrong")` };
  });
  // 9. JUNO stays up while the operator is logged in to Windows (Increment 1.11 item 2; D-569).
  if (own === null) await check("JUNO stays up while you are logged in to Windows", () => {
    const keep = io.keepUp();
    const setup = `in PowerShell, in %USERPROFILE%\\juno\\scripts\\windows: .\\juno-keepup.cmd (docs/operator-install.md, step 5)`;
    if (!keep.linger) return { ok: false, problem: `${L.runner}'s services do not run without a login, so JUNO's service does not start with WSL`, fix: `\`sudo loginctl enable-linger ${L.runner}\` (from your admin account), or ${REINSTALL}` };
    if (!keep.enabled) return { ok: false, problem: "JUNO's service is not set to start with WSL", fix: REINSTALL };
    if (keep.record === null) return { ok: false, problem: "the Windows logon task that starts JUNO has never run", fix: setup };
    if (keep.record.idle_timeout !== "-1") return { ok: false, problem: `Windows' .wslconfig sets instanceIdleTimeout to ${keep.record.idle_timeout}, so WSL stops JUNO when nothing is open`, fix: setup };
    return { ok: true, says: `started by the Windows logon task at ${keep.record.logon_at}; WSL keeps it running until you log off (instanceIdleTimeout -1)` };
  });
  // 10. How the operator approves (the director's ruling of 2026-12-22; D-586).
  await check("How you approve", async () => {
    const { setting, now } = await io.approval();
    const again = own === null ? "double-click JUNO Setup again on Windows: it makes your approval key and keeps everything you have" : AGAIN;
    if (now === null || now === "other") return { ok: false, problem: "JUNO Setup has not made an approval key on this PC, so you cannot approve anything from the JUNO app", fix: again };
    const differs = setting !== "auto" && setting !== now;
    if (own !== null) return { ok: true, says: `with ${approvalWords(now)}${differs ? `; your setting asks for ${setting}: \`juno setup\` switches` : ""}` };
    return { ok: true, says: `with ${approvalWords(now)}${differs ? `; your setting asks for ${setting}: ${setting === "hello" ? "set up a Windows PIN if this PC has none, then " : ""}run JUNO Setup to switch` : ""}` };
  });
  // 11. The account local tool servers run as (P2-R4; Phase 2 Increment 2.4), by starting one program there.
  if (own === null) await check("The account your tool servers run as", async () => {
    if (file === null) return { ok: false, problem: "not checked: the engines file did not read (check 1)", fix: "fix check 1 first" };
    const { servers } = file as EnginesFile;
    const account = io.account(L.extension);
    if (account === null || servers === undefined) return { ok: false, problem: account === null ? `the account ${L.extension} is missing, so no tool server can run on this PC` : `the engines file names no launcher for ${L.extension}, so no tool server can run on this PC`, fix: REINSTALL };
    if (servers.account !== account.uid || servers.account === (file as EnginesFile).launcher?.account) return { ok: false, problem: `the engines file names uid ${String(servers.account)} for tool servers, but ${L.extension} is uid ${String(account.uid)}`, fix: REINSTALL };
    if (!io.isSocket(servers.socket)) return { ok: false, problem: `the tool servers' launcher is not running (no socket at ${servers.socket})`, fix: `${commandText(launcherServiceCommand("restart", "extension"))} (from your admin account)` };
    const { node } = servers.programs;
    if (node === undefined) return { ok: false, problem: "the engines file names no program to run a tool server with", fix: REINSTALL };
    const ran = await runAsAgent(io.launcher(servers.socket, servers.account), node, ["--version"], "private");
    return ran.code === 0 ? { ok: true, says: `${L.extension} (uid ${String(ran.uid)}): neither JUNO's service nor your AI programs run as it, and it may not enter ${L.workspace}` } : { ok: false, problem: `a program did not run as ${L.extension} (it exited ${String(ran.code)})`, fix: REINSTALL };
  });
  return results;
}

/**
 * `juno doctor`: runs the checks and prints each, in plain words; exit 0 only when every check is OK. With `--problems`
 * (Increment 1.12 item 1, D-577) it prints only the problems, as one JSON line (each check's name, its problem and its
 * fix), for the JUNO shortcut to show in a window; nothing when all is well. With `--tasks` (D-667) it does only the real
 * task of each engine, and prints one JSON line for JUNO Setup: each engine's check, whether it passed (null: the engine
 * is not set up, so there was nothing to try), and what to say.
 */
export async function runDoctor(args: readonly string[], io: DoctorIo): Promise<number> {
  const problemsOnly = args.length === 1 && args[0] === "--problems";
  const tasksOnly = args.length === 1 && args[0] === "--tasks";
  if (args.length > 0 && !problemsOnly && !tasksOnly) {
    io.out("usage: juno doctor [--problems | --tasks]\n");
    return 2;
  }
  const results = await doctorChecks(io, problemsOnly ? "quick" : tasksOnly ? "tasks" : "all");
  if (tasksOnly) {
    const tasks = results.filter(({ name }) => TASK_CHECKS.has(name)).map(({ name, verdict }) => ({ check: name, passed: verdict.absent === true ? null : verdict.ok, says: verdict.ok ? verdict.says : verdict.problem, fix: verdict.ok ? null : verdict.fix }));
    io.out(`${JSON.stringify(tasks)}\n`);
    return tasks.some((task) => task.passed === false) ? 1 : 0;
  }
  if (problemsOnly) {
    const problems = results.flatMap(({ name, verdict }) => (verdict.ok ? [] : [{ check: name, problem: verdict.problem, fix: verdict.fix }]));
    io.out(`${JSON.stringify(problems)}\n`);
    return problems.length === 0 ? 0 : 1;
  }
  results.forEach(({ name, verdict }, index) => {
    io.out(verdict.ok ? `${String(index + 1)}. ${name}: OK. ${verdict.says}.\n` : `${String(index + 1)}. ${name}: PROBLEM. ${verdict.problem}.\n   To fix it: ${verdict.fix}.\n`);
  });
  const problems = results.filter(({ verdict }) => !verdict.ok).length;
  io.out(problems === 0 ? "juno doctor: everything JUNO runs on is in place.\n" : `juno doctor: ${String(problems)} problem${problems === 1 ? "" : "s"} (above). Fix them in order, then run \`juno doctor\` again.\n`);
  return problems === 0 ? 0 : 1;
}
