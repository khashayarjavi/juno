import { chmodSync, closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";
import type { Engine, EngineEvent, EngineSession } from "../../engine/src/index.js";
import type { SealedLauncher, SessionLayer } from "../../enforcement/src/index.js";
import type { TaskReport } from "../../service/src/index.js";
import { ConformanceKernel, type ScratchLayers } from "./conformance-kernel.js";
import type { HostedCalls } from "./hosted-calls.js";
import type { MediatedSessions } from "./session.js";

/**
 * The real task (Phase 2 Increment 2.9 item 3; D-667): one small piece of real work on an engine the operator has set up,
 * with his own model, sign-in or key: read a file, edit it, and undo the edit. It runs in the running service, on the
 * real program started as the agent account, and beside a guest hook where one is installed, because that is where every
 * tool call failed on the operator's PC while every check said OK. What it works on is a world of its own: a scratch
 * folder, journal, trust anchor and grant (reads and edits of that one folder), so it touches no project of his, needs no
 * approval, and gives no session any authority. A sign-in, a listed model or an answer in words is no proof.
 */

export const REAL_TASK_FILE = new URL("../prompts/real-task.jsonc", import.meta.url);

const Words = z.strictObject({
  schema: z.literal(1),
  file: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  ask: z.string().min(1),
  steps: z.strictObject({ read: z.string(), edit: z.string(), undo: z.string() }),
  passed: z.string(),
  problems: z.strictObject({ denied: z.string(), slow: z.string(), stopped: z.string(), read: z.string(), edit: z.string(), undo: z.string() }),
});

function readWords(): z.output<typeof Words> {
  const read = parseJsonc(readFileSync(REAL_TASK_FILE, "utf8"));
  if (!read.ok) throw new Error(`the words of the real task do not read: ${read.reason}`);
  return Words.parse(read.value);
}

/** What the scratch grant allows: reading and changing files of the scratch folder, however a model goes about it. */
const CAPABILITIES = ["cc.read", "cc.glob", "cc.grep", "cc.write", "cc.edit", "cc.patch"] as const;
const FILE = "notes.txt";

/**
 * The scratch project's file as a check reads it back (review round 1 of PR #116): never through a link, since the
 * project is open to the agent account, which could put a link to a file of the service's in its place; and never
 * printed, only compared. What is not there, or is a link or no file
 * (a pipe would hold the service up), reads as null.
 */
export function ownText(path: string): string | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    return fstatSync(fd).isFile() ? readFileSync(fd, "utf8") : null;
  } finally {
    closeSync(fd);
  }
}

export type RealTaskOptions = {
  /** The engine as the operator set it up, on the scratch world's kernel and journal. */
  readonly engineOn: (kernel: MediatedSessions, journal: SessionLayer) => Engine;
  readonly model: string;
  /** Scratch journals in a folder the agent account may enter. */
  readonly layers: ScratchLayers;
  readonly sealed: SealedLauncher;
  /** The running service's hosted conversations: its hook answers a guest hook for this one too. */
  readonly hosted: HostedCalls;
  readonly seconds: number;
};

/** Why a call did not run, when one did not: the first the engine reports, whichever guard decided. */
function denial(events: readonly EngineEvent[]): { readonly tool: string; readonly why: string } | null {
  for (const event of events) {
    if (event.type === "tool_blocked") return { tool: event.tool, why: event.reason };
    if (event.type === "tool_decision" && event.decision !== "allow") return { tool: event.tool, why: event.reason ?? "it gave no reason" };
  }
  return null;
}

/** Sends the task, at most `seconds`; null when the time was up and the session was told to stop. */
async function sent(running: EngineSession, ask: string, seconds: number): Promise<Awaited<ReturnType<EngineSession["send"]>> | null> {
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    void running.stop().catch(() => undefined);
  }, seconds * 1000);
  try {
    const outcome = await running.send(ask);
    return late ? null : outcome;
  } finally {
    clearTimeout(timer);
  }
}

export async function runRealTask(options: RealTaskOptions): Promise<TaskReport> {
  const words = readWords();
  const kernel = await ConformanceKernel.open(options.layers, { granted: false, agentReadable: true, markers: new Map(), capabilities: CAPABILITIES, sealed: options.sealed, hosted: options.hosted });
  const { model } = options;
  const say = (text: string, values: Readonly<Record<string, string | number>> = {}): string => text.replace(/\{([a-z]+)\}/g, (whole, name: string) => String({ model, file: FILE, from: words.from, to: words.to, ...values }[name] ?? whole));
  const report = (steps: TaskReport["steps"], problem: string | null): TaskReport => ({ ok: problem === null, model, steps, says: problem ?? say(words.passed, { steps: `${words.steps.read}, ${words.steps.edit} and ${words.steps.undo}` }) });
  let running: EngineSession | null = null;
  try {
    const file = join(kernel.project, FILE);
    writeFileSync(file, words.file);
    // The agent account works on the project, which it does not own.
    chmodSync(kernel.project, 0o777);
    chmodSync(file, 0o666);
    const run = `check-${randomBytes(6).toString("hex")}`;
    running = await options.engineOn(kernel.kernel, kernel.layer).start({ id: run, model, settings: { cwd: kernel.project, session: kernel.sessionRequest() } });
    const outcome = await sent(running, say(words.ask), options.seconds);
    const events = running.events();
    // A result is recorded by the tool's name in mode C's table, whichever engine made the call.
    const read = events.some((event) => event.type === "tool_result" && event.tool === "Read");
    const edited = ownText(file) === words.file.replace(words.from, words.to);
    await running.stop().catch(() => undefined);
    running = null;
    const steps = { read, edit: edited, undo: false };
    if (!read || !edited) {
      if (outcome === null) return report(steps, say(words.problems.slow, { seconds: options.seconds }));
      const denied = denial(events);
      if (denied !== null) return report(steps, say(words.problems.denied, denied));
      if (outcome.state !== "ended") return report(steps, say(words.problems.stopped, { why: outcome.reason ?? outcome.state }));
      return report(steps, say(read ? words.problems.edit : words.problems.read));
    }
    const undone = await kernel.kernel.undo([run], { count: kernel.kernel.changes([run]).length, file: null }, "check");
    steps.undo = undone.outcome === "undone" && ownText(file) === words.file;
    return report(steps, steps.undo ? null : say(words.problems.undo, { why: undone.reason ?? "the file did not come back as it was" }));
  } finally {
    await running?.stop().catch(() => undefined);
    kernel.close();
  }
}
