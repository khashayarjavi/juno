import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { listRecords } from "../../journal/src/index.js";
import { sshsigSign } from "../../enforcement/src/index.js";
import { TEST_OPERATOR_KEY } from "../../enforcement/test/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import type { ServiceClient } from "../../service/src/index.js";
import { journalReport } from "../src/journal-report.js";
import { commandText } from "./command-text.js";
import { HostingWorld } from "./engine-hosting.js";

/**
 * Phase 1 Increment 1.9 item 1 (D-556): the phase's acceptance, end to end, as the operator will work. The real
 * `juno hook serve` with its Service API hosts one engine (from its package, on its scripted program and scripted model,
 * D-002), registered only with the report its conformance suite made at the start; a client speaks to it only through
 * the Service API, as the terminal app does. In order:
 *   1. a project is added at trust level `build`: its grant drafted by the service and signed with the operator's key;
 *   2. one session reads a file, searches the project, edits the file and runs the project's test command; a call the
 *      kernel cannot judge is denied; a command the `build` allowlist does not hold parks, with the remedy naming the
 *      level that allows it;
 *   3. the operator signs the project's grant at that level and resumes the park with it: the command runs;
 *   4. the edit is undone; the model is switched;
 *   5. the service is stopped mid-session and started again on the same journal; the session is listed, resumed, and
 *      works on, on the switched model;
 *   6. the whole journal verifies: every record's chain, every record against the anchors the services wrote.
 * Each engine's package runs it on its own scripted program (packages/open/test/acceptance.test.ts,
 * packages/claude-sdk/test/acceptance.test.ts), so the proof goes with the engine (R1).
 */

/** One model turn of the script, in the engine-neutral terms each engine's package maps to its own tool calls. */
export type AcceptanceStep =
  | { readonly kind: "read"; readonly path: string }
  | { readonly kind: "search"; readonly pattern: string; readonly path: string }
  | { readonly kind: "edit"; readonly path: string; readonly from: string; readonly to: string }
  | { readonly kind: "command"; readonly command: string }
  /** A call the kernel cannot judge (a field its tool table does not have): denied. */
  | { readonly kind: "malformed"; readonly command: string }
  /** A call of a tool server's tool, by the name JUNO offers it under (Phase 2 Increment 2.4). */
  | { readonly kind: "tool"; readonly tool: string; readonly input: Readonly<Record<string, unknown>> }
  /** A turn with no call: the model answers in words, and the input's work ends. */
  | { readonly kind: "answer"; readonly text: string };

/** What the engine's scripted program actually ran, in order (its own witness, never the kernel's word). */
export type AcceptanceRan = { readonly kind: AcceptanceStep["kind"]; readonly detail: string };

/** One engine, hosted on its scripted program, as its package gives it to the acceptance run. */
export type AcceptanceEngine = {
  /** The engine's name, as the engines file and the Service API name it. */
  readonly name: string;
  /** The model the session is created on. */
  readonly model: string;
  /** The model catalogue's entries the run needs (`<engine>/<model>` → entry), beside the shipped ones. */
  readonly catalogue: Readonly<Record<string, unknown>>;
  /** The engine's section of the engines file. */
  readonly settings: unknown;
  /**
   * The engine's package, hosting the engine on its scripted program, which plays `steps` in order across every run of
   * every service start, and reports each call it ran to `ran`.
   */
  readonly module: (steps: readonly AcceptanceStep[], ran: (what: AcceptanceRan) => void) => EngineHostModule;
  /** Switches the session's model through the Service API; answers the session that goes on (the same one, or a handoff's). */
  readonly switchModel: (client: ServiceClient, session: string) => Promise<string>;
  /** The model each model request was made on, in order, as the scripted program saw it. */
  readonly modelsAsked: () => readonly string[];
  /** The model the switch chose, as `modelsAsked` names it. */
  readonly switchedTo: string;
};

/** The extra trust level the run's trust-levels file adds: `build`, and one more command (D-519: levels are data). */
export const EXTRA_LEVEL = "build-e2e";
export const EXTRA_COMMAND = "npm run e2e";

const NOTES = "notes.txt";
const ORIGINAL = "TODO: make the tests pass\n";
const EDITED = "DONE: the tests pass\n";

export async function ok<T = Record<string, unknown>>(client: ServiceClient, op: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await client.request(op, args);
  if (answer["ok"] !== true) throw new Error(`${op} failed: ${JSON.stringify(answer["error"])}`);
  return answer["result"] as T;
}

type View = { readonly id: string; readonly state: string; readonly reason: string | null; readonly model: string; readonly runs: readonly string[]; readonly park: { readonly target: { readonly value: string } | null } | null };
type Draft = { readonly draft: string; readonly signing_bytes: string };
type Note = { readonly seq: number; readonly note: { readonly type: string; readonly event?: { readonly type: string; readonly tool?: string; readonly decision?: string } } };

/** The operator signs a drafted grant over exactly the bytes the service handed out (as `juno project` does through ssh-agent). */
export async function signProject(client: ServiceClient, args: Record<string, unknown>): Promise<{ readonly project: { readonly id: string; readonly grant: { readonly grant: { readonly id: string } } } }> {
  const draft = await ok<Draft>(client, "grants.draft", args);
  const signature = sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY);
  return ok(client, "grants.sign", { draft: draft.draft, signature });
}

/** The kernel's decisions on a session's tool calls, in order, as its record holds them (`<capability>:<decision>`; a call refused before it named one, by its tool). */
export async function decisions(client: ServiceClient, session: string): Promise<string[]> {
  const notes = (await ok<{ entries: Note[] }>(client, "sessions.history", { session })).entries;
  return notes.flatMap(({ note }) => (note.type === "service_event" && note.event?.type === "tool_decision" ? [`${String(note.event.tool)}:${String(note.event.decision)}`] : []));
}

/** Runs Phase 1's acceptance on `engine` in a world of its own; every expectation names the step it proves. */
export async function runAcceptance(engine: AcceptanceEngine): Promise<void> {
  const world = new HostingWorld();
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const notes = join(project, NOTES);
    writeFileSync(notes, ORIGINAL);
    // The project's own commands, for a program that really runs them (Phase 2 Increment 2.9 item 2).
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "app", private: true, scripts: { test: "node --version", e2e: "node --version" } }));
    const levels = join(world.dir, "etc", "trust-levels.jsonc");
    writeFileSync(levels, `// The operator's own trust levels: the shipped ones, and one more (D-519).\n${JSON.stringify({ schema: 1, levels: { [EXTRA_LEVEL]: { extends: "build", says: "Also run the end-to-end tests.", commands: [EXTRA_COMMAND] } } })}\n`);
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, `// The operator's model catalogue.\n${JSON.stringify({ schema: 1, models: engine.catalogue })}\n`);
    const extra = ["--trust-levels", levels, "--models", models];
    const steps: AcceptanceStep[] = [
      // The first input: read, search, edit, the test command, a malformed call, a command the allowlist lacks.
      { kind: "read", path: notes },
      { kind: "search", pattern: "TODO", path: project },
      { kind: "edit", path: notes, from: ORIGINAL.trim(), to: EDITED.trim() },
      { kind: "command", command: "npm test" },
      { kind: "malformed", command: "npm test" },
      { kind: "command", command: EXTRA_COMMAND },
      // After the operator's grant and resume: the command again, then the answer.
      { kind: "command", command: EXTRA_COMMAND },
      { kind: "answer", text: "The tests pass, end to end too." },
      // The second input, after the undo and the switch: a read, then the answer.
      { kind: "read", path: notes },
      { kind: "answer", text: "The notes say what they said." },
      // The third input, after the service's restart and the resume: a read, then the answer.
      { kind: "read", path: notes },
      { kind: "answer", text: "Still here after the restart." },
    ];
    const ran: AcceptanceRan[] = [];
    const module = engine.module(steps, (what) => ran.push(what));
    const modules = (name: string): Promise<EngineHostModule | null> => Promise.resolve(name === engine.name ? module : null);
    const enginesFile = world.enginesFile({ [engine.name]: engine.settings });
    let session = "";
    let projectId = "";

    // The first start: steps 1 to 4.
    expect(await world.serving(enginesFile, async (client) => {
      // The engine is registered with the report its conformance suite made at this start (architecture §4.1).
      expect(await HostingWorld.registered(client), world.said.join("")).toEqual([engine.name]);

      // Step 1 (plan 1.9; 1.3 items 1 and 2): the project at trust level `build`, its grant signed by the operator.
      const added = await signProject(client, { name: "app", path: project, trust: "build" });
      projectId = added.project.id;
      const firstGrant = added.project.grant.grant.id;
      expect(await ok(client, "projects.show", { project: projectId })).toMatchObject({ project: { trust: "build" } });

      // Step 2: one input; the session reads, searches, edits, runs the test command, is denied one call and parks.
      const created = await ok<View>(client, "sessions.create", { project: projectId, engine: engine.name, model: engine.model });
      session = created.id;
      const parked = await ok<View>(client, "sessions.send", { session, text: "Make the tests pass, then run the end-to-end tests." });
      expect(parked.state, JSON.stringify(parked)).toBe("parked");
      expect(parked.park?.target?.value).toBe(EXTRA_COMMAND);
      expect(await decisions(client, session)).toEqual(["cc.read:allow", "cc.grep:allow", "cc.edit:allow", "cc.bash.fixed:allow", "Bash:deny", "cc.bash.fixed:park"]);
      expect(readFileSync(notes, "utf8")).toBe(EDITED);
      expect(ran.map((what) => what.kind)).toEqual(["read", "search", "edit", "command"]);
      // What ran is the command the kernel judged, rebuilt from its program and argv (D-152, D-521).
      expect(ran[3]?.detail).toBe(commandText("npm", "/usr/bin/npm", "test"));
      // The park's remedy, from the service (1.3 item 4): the level that allows the command.
      const queue = await ok<{ session: string; remedy: string | null }[]>(client, "queue.list");
      expect(queue).toEqual([expect.objectContaining({ session, remedy: expect.stringContaining(`trust level "${EXTRA_LEVEL}"`) as unknown })]);

      // Step 3: the operator signs the project's grant at that level, and resumes the park with it: the command runs.
      const widened = await signProject(client, { project: projectId, trust: EXTRA_LEVEL });
      const secondGrant = widened.project.grant.grant.id;
      expect(secondGrant).not.toBe(firstGrant);
      const resumed = await ok<View>(client, "queue.decide", { session, decision: "resume", grants: [secondGrant] });
      expect(resumed.state, JSON.stringify(resumed)).toBe("ended");
      expect((await decisions(client, session)).slice(6)).toEqual(["cc.bash.fixed:allow"]);
      expect(ran.at(-1)).toEqual({ kind: "command", detail: commandText("npm", "/usr/bin/npm", "run", "e2e") });

      // Step 4: the edit is undone (1.7): the file is as it was.
      expect(await ok(client, "sessions.undo", { session })).toMatchObject({ outcome: "undone" });
      expect(readFileSync(notes, "utf8")).toBe(ORIGINAL);
      // The model is switched (1.6), and the session works on.
      session = await engine.switchModel(client, session);
      const after = await ok<View>(client, "sessions.send", { session, text: "What do the notes say now?" });
      expect(after.state, JSON.stringify(after)).toBe("ended");
    }, modules, extra), world.said.join("")).toBe(0);

    // Step 5: the service started again on the same journal (a restart mid-session): the session is listed, resumed,
    // and works on, on the switched model.
    const before = engine.modelsAsked().length;
    expect(await world.serving(enginesFile, async (client) => {
      expect(await HostingWorld.registered(client), world.said.join("")).toEqual([engine.name]);
      const listed = await ok<View[]>(client, "sessions.list", { project: projectId });
      expect(listed.map((view) => view.id)).toContain(session);
      const back = await ok<View>(client, "sessions.resume", { session });
      expect(back.state, JSON.stringify(back)).toBe("ready");
      const last = await ok<View>(client, "sessions.send", { session, text: "Are you still there?" });
      expect(last.state, JSON.stringify(last)).toBe("ended");
      expect((await decisions(client, session)).at(-1)).toBe("cc.read:allow");
    }, modules, extra), world.said.join("")).toBe(0);
    expect(engine.modelsAsked().slice(before).length).toBeGreaterThan(0);
    expect(new Set(engine.modelsAsked().slice(before))).toEqual(new Set([engine.switchedTo]));
    expect(ran.map((what) => what.kind)).toEqual(["read", "search", "edit", "command", "command", "read", "read"]);

    // Step 6: the whole journal verifies: every record's chain, and every record against the anchors (spec §3.4).
    const journal = join(world.dir, "state", "journal");
    expect(listRecords(journal).filter((record) => !record.verdict.ok)).toEqual([]);
    const report = journalReport(journal, (digest) => [...world.anchors.stored.entries()].filter(([path]) => path.startsWith(`${digest}/`)).map(([, anchor]) => ({ ...anchor })), world.journalKey.publicKey, "not_checked");
    expect(report.ok, JSON.stringify(report).slice(0, 2000)).toBe(true);
  } finally {
    await world.close();
  }
}
