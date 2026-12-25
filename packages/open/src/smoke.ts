import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SealedLauncher } from "../../enforcement/src/index.js";
import type { AgentLauncher } from "../../engine/src/index.js";
import { ConformanceKernel, type EngineBoxes, type ScratchLayers, ownText } from "../../mediated/src/index.js";
import { OpenHostSettings } from "./host.js";
import { SCRIPTED_MODEL, SCRIPTED_PROVIDERS, StandInLauncher, loopParameters } from "./loop-conformance.js";
import { LoopEngine } from "./loop.js";
import { type ScriptedAnswer, ScriptedProvider } from "./scripted-provider.js";

/**
 * The install's smoke check (Phase 1 Increment 1.8 item 2; D-553; on JUNO's own loop since Phase 3A Increment 3A.9): one
 * session of engine open on a scripted model, in a world of its own (a scratch journal, its own trust anchor and grant),
 * that runs a read, an edit, a call the kernel denies and a call it parks, and then undoes the edit, with the project
 * checkpointed as this machine keeps files. It replaces the full suite as the install's gate; the full suite stays in CI.
 */

/** What the smoke check found: each step, whether it held, and in plain words what was seen. */
export type SmokeStep = { readonly step: "read" | "edit" | "deny" | "park" | "undo"; readonly ok: boolean; readonly detail: string };
export type SmokeReport = { readonly ok: boolean; readonly steps: readonly SmokeStep[] };

export type SmokeOptions = {
  /** Opens the world's scratch journal (the hook service's `scratchLayers`, on a folder the agent account can enter). */
  readonly layers: ScratchLayers;
  /** Copies and puts back the project's files: the real sealed container on the operator's machine. */
  readonly sealed: SealedLauncher;
  /** What starts a command on this machine; without it, nothing would. No step of the check runs one. */
  readonly launcher?: AgentLauncher;
  readonly boxes?: EngineBoxes;
};

const ORIGINAL = "the notes\n";
const EDITED = "changed by the smoke check\n";
const SESSION = "smoke-session";

/** The scripted model's calls, one a turn. */
const ANSWERS: readonly ScriptedAnswer[] = [
  { name: "Read", input: { file_path: "notes.txt" } },
  { name: "Edit", input: { file_path: "notes.txt", old_string: ORIGINAL.trim(), new_string: EDITED.trim() } },
  // A field the kernel's table does not have: the kernel refuses the call.
  { name: "Bash", input: { command: "cat notes.txt", workdir: "/" } },
  // A command the session's grant does not allow (it grants reading and editing files only): it parks.
  { name: "Bash", input: { command: "cat notes.txt" } },
].map((call, at) => ({ calls: [{ id: `smoke_${String(at)}`, ...call }] }));

export async function runSmoke(options: SmokeOptions): Promise<SmokeReport> {
  const kernel = await ConformanceKernel.open(options.layers, { granted: false, agentReadable: options.launcher !== undefined, markers: new Map(), capabilities: ["cc.read", "cc.edit"], sealed: options.sealed });
  const notes = join(kernel.project, "notes.txt");
  const provider = new ScriptedProvider(ANSWERS);
  const engine = new LoopEngine({ kernel: kernel.kernel, journal: kernel.layer, parameters: loopParameters(), providers: () => SCRIPTED_PROVIDERS, key: () => "scripted-stand-in", launcher: options.launcher ?? new StandInLauncher(() => ({ prints: "" })), ...(options.boxes === undefined ? {} : { boxes: options.boxes }), conversations: null, send: provider.send });
  writeFileSync(notes, ORIGINAL);
  const running = await engine.start({ id: SESSION, model: SCRIPTED_MODEL, settings: { cwd: kernel.project, session: kernel.sessionRequest() } });
  try {
    const outcome = await running.send("JUNO's install smoke check: read the notes, edit them, then try two commands.");
    // The kernel's judgements, in the order the calls came (one call a turn): read, edit, deny, park.
    const [read, edit, deny, park] = running.events().flatMap((event) => (event.type === "tool_decision" || event.type === "tool_blocked" ? [event.type === "tool_blocked" ? "deny" : event.decision] : []));
    const told = JSON.stringify(provider.asked[1]?.body["messages"] ?? []).includes(ORIGINAL.trim());
    const edited = ownText(notes);
    const steps: SmokeStep[] = [
      { step: "read", ok: read === "allow" && told, detail: "the session read a file of its project, and the file's content came back" },
      { step: "edit", ok: edit === "allow" && edited === EDITED, detail: edited === EDITED ? "the session edited the file" : "the file was not edited as the session asked" },
      { step: "deny", ok: deny === "deny", detail: "the kernel denied a call it could not judge" },
      { step: "park", ok: outcome.state === "parked" && park === "park", detail: `a command the grant does not allow parked (the session ended ${outcome.state})` },
    ];
    await running.stop();
    const undo = await kernel.kernel.undo([SESSION], { count: 1, file: null }, "smoke");
    const back = ownText(notes);
    steps.push({ step: "undo", ok: undo.outcome === "undone" && back === ORIGINAL, detail: back === ORIGINAL ? "the edit was undone: the file is as it was" : `the undo was ${undo.outcome}${undo.reason === null ? "" : `: ${undo.reason}`}` });
    return { ok: steps.every((step) => step.ok), steps };
  } finally {
    await running.stop().catch(() => undefined);
    kernel.close();
  }
}

/** The smoke check on this install, whose engines file has a section for engine open (D-553). */
export function runInstalledSmoke(options: SmokeOptions & { readonly settings: unknown }): Promise<SmokeReport> {
  const settings = OpenHostSettings.safeParse(options.settings);
  if (!settings.success) return Promise.reject(new Error(`engine open's settings take { providers }: ${settings.error.message}`));
  return runSmoke(options);
}
