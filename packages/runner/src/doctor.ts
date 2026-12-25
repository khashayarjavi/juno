import { join } from "node:path";
import { defineParameter } from "../../config/src/index.js";
import { JOURNAL_KEY_PUBLIC_FILE, commandText, serviceCommand, serviceLogCommand } from "../../journal/src/index.js";
import { type TaskReport, approvalWords } from "../../service/src/index.js";
import type { FoundConfinement } from "../../platform/src/index.js";
import type { ApprovalState } from "./approval-cli.js";
import type { EnginesFile } from "./engines.js";
import { INSTALL_LAYOUT } from "./layout.js";

/**
 * `juno doctor` (Phase 1 Increment 1.10 item 2; D-564): one command that checks every real piece JUNO runs on, in order.
 * Each check prints OK, or the exact problem and the one command that fixes it, in plain words. It changes nothing: it
 * reads, tries the system's sandbox on decoys, and asks the running service. A sign-in or a key alone proves nothing
 * (Phase 2 Increment 2.9 item 3; D-667), so the checks of Claude and of the provider keys are OK only when the engine then
 * did one real task in the running service, with his own model: a file read, edited, and the edit undone, in a scratch
 * folder. `--problems` leaves the real tasks out.
 *
 * The checks, in order: (1) what holds the AIs' programs; (2) the service; (3) OpenCode; (4) the program that keeps and
 * undoes files; (5) Claude; (6) each configured provider key's reachability; (7) the journal and its anchors; (8) how he
 * approves. A later check that depends on an earlier one says so instead of running.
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

/** Where the anchors are kept, here alone or also off this computer (kernel spec 0.7.1); and how many the public repository lacks, since when (P3A-R7): JUNO works on either way. */
function copiesText(copies: { readonly uncopied: number; readonly since: string | null } | null | undefined): string {
  if (copies === undefined) return "";
  if (copies === null) return "; the anchors are kept on this computer only";
  if (copies.uncopied === 0) return "; a copy of every anchor is in your public repository too";
  return `; ${String(copies.uncopied)} anchor(s) not yet copied to your public repository, the oldest from ${copies.since ?? "an unknown time"}: JUNO copies them when it can reach it, and works meanwhile`;
}

/**
 * One check's answer: OK with what it found, or the problem and the one command (or step) that fixes it. `absent` marks
 * an engine the operator has not set up, which therefore had no real task to do.
 */
export type Verdict = ({ readonly ok: true; readonly says: string } | { readonly ok: false; readonly problem: string; readonly fix: string }) & { readonly absent?: true };

/** An engine's real task as the running service answers it; `set_up` false: the engine has no model yet. */
export type EngineTask = { readonly set_up: false } | ({ readonly set_up: true } & TaskReport);

/** One provider key's reachability, as engine open's package judges it (never the key itself). */
export type ProviderReach = { readonly name: string; readonly ok: boolean; readonly detail: string };

/** Everything the doctor reads or asks, so each check is shown on a stand-in machine in tests. */
export type DoctorIo = {
  /** Whether a program or file is there. */
  exists(path: string): boolean;
  enginesFile(): EnginesFile;
  /** OpenCode's pinned version in this copy of JUNO, or null when engine open is not part of it (R1). */
  openCodePin(): string | null;
  /** The engines the running service registered; throws when it does not answer. */
  service(): Promise<readonly string[]>;
  /** One run of the program that keeps and undoes files, on a scratch folder; null when it worked, or the reason. */
  sealed(): Promise<string | null>;
  /** Each configured provider key's reachability; null when engine open is not part of this copy. */
  providers(): Promise<readonly ProviderReach[] | null>;
  /** The live journal verified against its anchors (`juno journal report`'s verification), within the anchor window. */
  journal(paths: { readonly journal: string; readonly anchors: string; readonly key: string }): Promise<JournalVerdict>;
  /** How the operator approves (D-586): the setting, and the method JUNO Setup set up last. */
  approval(): Promise<ApprovalState>;
  /** What holds the AIs' programs on this computer (P3A-R2). */
  confinement(): Promise<FoundConfinement>;
  /** Whether Claude is signed in, in the box its work runs in (D-712). */
  signedIn(): Promise<boolean>;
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

/** The program engine claude-sdk starts (Claude Code) and its SDK, as the engines file names them; null when not set up. */
function claudeSettings(file: EnginesFile): { readonly sdk: string; readonly program: string } | null {
  const settings = file.engines["claude-sdk"] as { readonly sdk?: unknown; readonly program?: unknown } | undefined;
  return typeof settings?.sdk === "string" && typeof settings.program === "string" ? { sdk: settings.sdk, program: settings.program } : null;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What puts most of what can be wrong right. */
const AGAIN = "`juno setup`, which keeps everything you have";

/** What a run of the doctor covers: every check, every check without the real tasks, or only what the real tasks need. */
export type DoctorScope = "all" | "quick" | "tasks";

/** The two checks that end in a real task, by the names JUNO Setup knows them by. */
const HOLDS_CHECK = "What holds your AIs";
const CLAUDE_CHECK = "Claude";
const KEYS_CHECK = "Your provider keys";
const SERVICE_CHECK = "JUNO's service";
const TASK_CHECKS: ReadonlySet<string> = new Set([CLAUDE_CHECK, KEYS_CHECK]);
/** What the two depend on. */
const TASK_NEEDS: ReadonlySet<string> = new Set([...TASK_CHECKS, HOLDS_CHECK, SERVICE_CHECK]);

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
      verdict = { ok: false, problem: message(error), fix: AGAIN };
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

  // 1. What holds the AIs' programs, found by trying it (P3A-R2), and the engines file.
  let file: EnginesFile | null = null;
  await check(HOLDS_CHECK, async () => {
    file = io.enginesFile();
    const held = await io.confinement();
    return held.level === "strong" ? { ok: true, says: `level Strong: ${held.how}` } : { ok: false, problem: `nothing here holds an AI's program, so JUNO starts none (level Basic${held.why === null ? "" : `: ${held.why}`})`, fix: AGAIN };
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

  // 3. OpenCode, at the version this JUNO brings.
  await check("OpenCode", () => {
    const pin = io.openCodePin();
    if (pin === null) return { ok: true, says: "engine open is not part of this copy of JUNO, so there is no OpenCode to check" };
    const program = (file?.engines["open"] as { readonly program?: unknown } | undefined)?.program;
    return typeof program === "string" && io.exists(program) ? { ok: true, says: `OpenCode ${pin} is in place` } : { ok: false, problem: "OpenCode is not where the engines file says", fix: AGAIN };
  });

  // 4. The program JUNO keeps and undoes files with (P3A-R4, D-684).
  await check("The program that keeps and undoes your files", async () => {
    const refused = await io.sealed();
    return refused === null ? { ok: true, says: "it kept a scratch folder" } : { ok: false, problem: `it did not run: ${refused}`, fix: AGAIN };
  });

  // 5. Claude: its programs, its sign-in, and a real task.
  await check(CLAUDE_CHECK, async () => {
    const settings = file === null ? null : claudeSettings(file);
    if (settings === null) return { ok: true, says: "not set up; `juno setup` adds it when you want it", absent: true };
    if (![settings.sdk, settings.program].every((path) => io.exists(path))) return { ok: false, problem: "Claude's programs are not where the engines file says", fix: AGAIN };
    return (await io.signedIn()) ? proven("claude-sdk", "Claude Code is signed in") : { ok: false, problem: "Claude Code is not signed in", fix: "`juno claude-login`, and follow what it asks" };
  });

  // 6. Each configured provider key: its provider's address answers it.
  await check(KEYS_CHECK, async () => {
    const reached = await io.providers();
    if (reached === null) return { ok: true, says: "engine open is not part of this copy of JUNO, so it has no providers", absent: true };
    if (reached.length === 0) return { ok: true, says: "no provider keys are configured yet (`/keys` in JUNO adds one)", absent: true };
    const failed = reached.filter((provider) => !provider.ok);
    if (failed.length > 0) return { ok: false, problem: failed.map((provider) => `${provider.name}: ${provider.detail}`).join("; "), fix: `for a refused key, type \`/keys\` in JUNO and replace it; for an address that does not answer, check this machine's internet connection` };
    return proven("open", reached.map((provider) => `${provider.name}: ${provider.detail}`).join("; "));
  });

  // 7. The journal, verified against its anchors.
  await check("The journal and its anchors", async () => {
    const found = await io.journal({ journal: L.journal, anchors: L.anchors, key: join(L.journalKey, JOURNAL_KEY_PUBLIC_FILE) });
    // D-570: entries waiting for their anchor within the window are normal; only a real mismatch says to stop.
    if (found.kind === "verified") return { ok: true, says: `${found.waiting === 0 ? "every record verifies, and agrees with its anchors" : `every record verifies and agrees with its anchors; ${String(found.waiting)} entries waiting for their anchor; normal`}${copiesText(found.copies)}` };
    if (found.kind === "overdue") return { ok: false, problem: `the journal verifies, but ${found.why}`, fix: `make sure this PC's disk is not full; ${commandText(serviceLogCommand())} shows why anchoring fails. nothing written so far contradicts its anchors, and JUNO anchors the rest once it can` };
    return { ok: false, problem: `the journal does not verify: ${found.why}`, fix: `stop using JUNO and send the agent what ${commandText(JOURNAL_REPORT)} prints` };
  });
  // 8. How the operator approves (the director's ruling of 2026-12-22; D-586).
  await check("How you approve", async () => {
    const { setting, now } = await io.approval();
    if (now === null || now === "other") return { ok: false, problem: "this JUNO has no approval key, so you cannot approve anything", fix: AGAIN };
    const differs = setting !== "auto" && setting !== now;
    return { ok: true, says: `with ${approvalWords(now)}${differs ? `; your setting asks for ${setting}: \`juno setup\` switches` : ""}` };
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
