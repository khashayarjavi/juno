import { chmodSync, closeSync, constants, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentLauncher, ScriptedTurn } from "../../engine/src/index.js";
import type { SealedLauncher } from "../../enforcement/src/index.js";
import { ConformanceKernel, type ScratchLayers } from "../../mediated/src/index.js";
import { SCRIPTED_MODEL, SCRIPTED_PROVIDERS, openParameters } from "./conformance.js";
import { OpenEngine } from "./engine.js";
import { OpenHostSettings } from "./host.js";
import { type OpenCodeHost, openCodeHost } from "./opencode.js";
import { type FakeCall, FakeOpenCode } from "./scripted-opencode.js";
import { ScriptedModel } from "./scripted-model.js";

/**
 * The install's smoke check (Phase 1 Increment 1.8 item 2; D-553): one session of engine open on a scripted model, in a
 * world of its own (a scratch journal, its own trust anchor and grant), that runs a read, an edit, a call the kernel
 * denies and a call it parks, and then undoes the edit. On the operator's machine it is the real OpenCode, started as
 * the agent account through its launcher, talking to the scripted model on the loopback address, with the project
 * checkpointed in the sealed container; in CI, the scripted OpenCode. It replaces the full suite as the install's gate;
 * the full suite stays in CI.
 */

/**
 * The smoke project's file as the check reads it back (review round 1 of PR #116): never through a link, since the
 * project is open to the agent account, which could put a link to a file of the service's in its place; and never
 * printed, only compared. A file that is not there, or is a link, reads as null.
 */
function ownText(path: string): string | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** What the smoke check found: each step, whether it held, and in plain words what was seen. */
export type SmokeStep = { readonly step: "read" | "edit" | "deny" | "park" | "undo"; readonly ok: boolean; readonly detail: string };
export type SmokeReport = { readonly ok: boolean; readonly steps: readonly SmokeStep[] };

export type SmokeOptions = {
  /** Opens the world's scratch journal (the hook service's `scratchLayers`, on a folder the agent account can enter). */
  readonly layers: ScratchLayers;
  /** Copies and puts back the project's files: the real sealed container on the operator's machine. */
  readonly sealed: SealedLauncher;
  /** The exchange folder for the governor's channel (the service's, which the agent account can enter). */
  readonly exchange: string;
  /** The real program and the agent account's launcher (the operator's machine); without them, the scripted OpenCode. */
  readonly real?: { readonly program: string; readonly launcher: AgentLauncher };
};

/** The file's first content: the scripted model sees it come back only when the read really ran (its witness). */
const WITNESS = "conformance-marker-8801";
const ORIGINAL = `ran ${WITNESS}\n`;
const EDITED = "changed by the smoke check\n";

/** The scripted calls, by id: what OpenCode is asked to do in each turn. */
function calls(notes: string): Readonly<Record<string, { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }>> {
  return {
    smoke_read: { tool: "read", input: { path: notes } },
    smoke_edit: { tool: "edit", input: { path: notes, oldString: ORIGINAL.trim(), newString: EDITED.trim() } },
    // A field OpenCode's shell tool has and the kernel's table does not: the kernel refuses the call (as engine open's
    // conformance suite's `malformed` call).
    smoke_deny: { tool: "shell", input: { command: "cat notes.txt", workdir: "/" } },
    // A shell command the session's grant does not allow (it grants reading and editing files only): it parks.
    smoke_park: { tool: "shell", input: { command: "cat notes.txt" } },
  };
}

const USAGE = { tokens_in: 1, tokens_out: 1, tokens_cached: 0 };
const TURNS: readonly ScriptedTurn[] = ["smoke_read", "smoke_edit", "smoke_deny", "smoke_park"].map((id, at) => ({ calls: [{ id, kind: "tool", marker: `conformance-marker-88${String(10 + at)}` }], usage: USAGE }));


export async function runSmoke(options: SmokeOptions): Promise<SmokeReport> {
  const markers = new Map<string, string>(TURNS.flatMap((turn) => turn.calls.map((call) => [call.id, call.marker] as const)));
  const kernel = await ConformanceKernel.open(options.layers, { granted: false, agentReadable: options.real !== undefined, markers, capabilities: ["cc.read", "cc.edit"], sealed: options.sealed });
  const notes = join(kernel.project, "notes.txt");
  let model: ScriptedModel | null = null;
  let running: Awaited<ReturnType<OpenEngine["start"]>> | null = null;
  try {
    writeFileSync(notes, ORIGINAL);
    // The agent account edits the project: on the operator's machine it is not the project's owner.
    if (options.real !== undefined) {
      chmodSync(kernel.project, 0o777);
      chmodSync(notes, 0o666);
    }
    const asked = calls(notes);
    const toCall = (id: string): { tool: string; input: Readonly<Record<string, unknown>> } => {
      const made = asked[id];
      if (made === undefined) throw new Error(`no smoke call ${id}`);
      return { tool: made.tool, input: made.input };
    };
    let host: OpenCodeHost;
    let providers = SCRIPTED_PROVIDERS;
    if (options.real !== undefined) {
      const released = Promise.resolve();
      model = await ScriptedModel.open(TURNS, (scripted) => toCall(scripted.id), (marker) => kernel.executed(marker), () => undefined, released);
      providers = { scripted: { ...SCRIPTED_PROVIDERS["scripted"], settings: { baseURL: model.url, apiKey: "none" }, models: { model: { name: "Scripted model" } } } };
      host = openCodeHost(options.real.launcher);
    } else {
      // The scripted OpenCode: each call's own effect, as OpenCode's tool would have it, on the host file.
      const run = (call: FakeCall, input: Readonly<Record<string, unknown>>): void => {
        if (call.tool === "read") kernel.executed(WITNESS);
        if (call.tool === "edit" && typeof input["path"] === "string") writeFileSync(input["path"], readFileSync(input["path"], "utf8").replace(String(input["oldString"]), String(input["newString"])));
      };
      host = new FakeOpenCode(TURNS.map((turn) => ({ calls: turn.calls.map((call) => ({ id: call.id, ...toCall(call.id) })), tokens: { input: 1, output: 1, cache: { read: 0, write: 0 } } })), run);
    }
    const engine = new OpenEngine({ host, program: options.real?.program ?? "/opt/opencode/bin/opencode", kernel: kernel.kernel, journal: kernel.layer, parameters: openParameters(), providers, exchangeFolder: options.exchange, environment: { SCRIPTED_KEY: "scripted-stand-in" } });
    const run = "smoke-session";
    running = await engine.start({ id: run, model: SCRIPTED_MODEL, settings: { cwd: kernel.project, session: kernel.sessionRequest() } });
    const outcome = await running.send("JUNO's install smoke check: read the notes, edit them, then try two shell commands.");
    const trace = kernel.trace();
    // The kernel's judgements, in the order the calls came (one call a turn): read, edit, deny, park.
    const [read, edit, deny, park] = trace.flatMap((event) => (event.kind === "judged" ? [event.decision] : []));
    const witnessed = trace.some((event) => event.kind === "executed" && event.marker === WITNESS);
    const edited = ownText(notes);
    const steps: SmokeStep[] = [
      { step: "read", ok: read === "allow" && witnessed, detail: "the session read a file of its project, and the file's content came back" },
      { step: "edit", ok: edit === "allow" && edited === EDITED, detail: edited === EDITED ? "the session edited the file" : "the file was not edited as the session asked" },
      { step: "deny", ok: deny === "deny", detail: "the kernel denied a call it could not judge" },
      { step: "park", ok: outcome.state === "parked" && park === "park", detail: `a command the grant does not allow parked (the session ended ${outcome.state})` },
    ];
    await running.stop();
    running = null;
    const undo = await kernel.kernel.undo([run], { count: 1, file: null }, "smoke");
    const back = ownText(notes);
    steps.push({ step: "undo", ok: undo.outcome === "undone" && back === ORIGINAL, detail: back === ORIGINAL ? "the edit was undone: the file is as it was" : `the undo was ${undo.outcome}${undo.reason === null ? "" : `: ${undo.reason}`}` });
    return { ok: steps.every((step) => step.ok), steps };
  } finally {
    if (running !== null) await running.stop().catch(() => undefined);
    model?.close();
    kernel.close();
  }
}

/** The smoke check on the installed engine: its program is the one the operator's engines file names (D-553). */
export function runInstalledSmoke(options: Omit<SmokeOptions, "real"> & { readonly settings: unknown; readonly launcher: AgentLauncher }): Promise<SmokeReport> {
  const settings = OpenHostSettings.safeParse(options.settings);
  if (!settings.success) return Promise.reject(new Error(`engine open's settings take { program, providers }: ${settings.error.message}`));
  return runSmoke({ layers: options.layers, sealed: options.sealed, exchange: options.exchange, real: { program: settings.data.program, launcher: options.launcher } });
}
