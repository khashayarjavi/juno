import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import { fixedCommandRefusal } from "../../mediated/src/index.js";
import { ROUTER_PARAMETERS, readModelCatalogue } from "../../router/src/index.js";
import { type AgentDefinition, type EntryView, type ExtensionControl, type LoadedAgent, type LoadedDocument, type LoadedPackage, SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, type ServiceNote, SessionManager, entryView, layerJournal, readTrustLevels, sessionRecord } from "../src/index.js";
import { roomFor, takenBy } from "../src/documents.js";
import { earlierWork } from "../src/records.js";
import { ScriptEngine, scriptRegistry } from "./script-engine.js";

/**
 * Phase 2 Increment 2.6 item 2 at the session manager, with a scripted system and the scripted engine. A real system is in
 * packages/extensions/test/systems.test.ts, and whole sessions in packages/runner/test/system-acceptance.ts.
 */

const HASH = "a".repeat(64);
const FILE = "rules.md";
const PATH = join("/store", "kept", HASH, "files", FILE);
/** 30,000 bytes: 10,000 tokens at the shipped 3 bytes a token; with braces and marks a template could trip on. */
const TEXT = `Rules {title} $& {list}\r\n${"x".repeat(29_960)}\nThe last line.\n`;
const document = (over: Partial<LoadedDocument> = {}): LoadedDocument => ({ system: "studio", name: "rules", title: "Rules", description: "How it all works.", version: "2.1.0", hash: HASH, file: PATH, bytes: 30_000, ...over });
const packed = (name: string, kind: LoadedPackage["kind"], system?: string): LoadedPackage => ({ name, title: name, description: "", kind, version: "1.0.0", hash: HASH, folder: join("/store", name), ...(system === undefined ? {} : { system }) });
const agent = (name: string, over: Partial<AgentDefinition>, system?: string): LoadedAgent => ({ ...packed(name, "agent", system), agent: { role: "Works", prompt: "Work.", prefers: null, tools: null, skills: null, parameters: {}, ...over } });

let dir: string;
let layer: SessionLayer;
let engine: ScriptEngine;
let manager: SessionManager;
let documents: LoadedDocument[];
let agents: LoadedAgent[];
let values: Record<string, unknown>;

const extensions = {
  loaded: () => [packed("draft", "skill", "studio"), packed("alone", "skill"), ...agents],
  agents: () => agents,
  servers: () => [],
  plugins: () => [],
  documents: () => documents,
  documentText: (_project: string, { hash }: LoadedDocument) => (documents.some((one) => one.hash === hash) ? TEXT : null),
  skillAt: (_project: string, path: string) => (path === PATH ? { ok: true, skill: "studio", version: "2.1.0", hash: HASH, file: FILE, document: "rules" } : null),
} as unknown as ExtensionControl;

const listed = (context?: number): Record<string, unknown> => ({ says: "A scripted model.", ceiling: "internal", ...(context === undefined ? {} : { context }) });
const CATALOGUE = readModelCatalogue([{ source: "the test's catalogue", text: JSON.stringify({ schema: 1, models: { "script/big": listed(100_000), "script/small": listed(20_000), "script/unsaid": listed(), "script/huge": listed(900_000), "script/secretive": { ...listed(900_000), ceiling: "public" } } }) }]);

const notes = (id: string): ServiceNote[] => layerJournal(layer).read(sessionRecord(id)).map(({ note }) => note);
const outcomes = (id: string): string[] => notes(id).flatMap((note) => (note.type === "service_document" ? [note.outcome] : []));
const views = (id: string): EntryView[] => layerJournal(layer).read(sessionRecord(id)).flatMap((entry) => entryView(entry, 60) ?? []);
const session = async (model: string, over: Record<string, unknown> = {}): Promise<{ id: string; run: string }> => {
  const { id, runs } = await manager.create({ project: "app", engine: "script", model, ...over });
  return { id, run: runs[0] ?? "" };
};
const opens = `open ${HASH} ${FILE}`;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-service-documents-"));
  mkdirSync(join(dir, "work", "app"), { recursive: true });
  [documents, agents, values] = [[document()], [], {}];
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [join(dir, "work")], state: [] });
  engine = new ScriptEngine("script", { models: ["big", "small", "unsaid", "huge", "secretive"], switchable: true, instructed: true });
  manager = SessionManager.open({ journal: layerJournal(layer), engines: await scriptRegistry(engine), settings: () => ({}), registry: new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]), base: () => [{ layer: "operator", source: "the test", values }], models: () => CATALOGUE, trust: { levels: () => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]), grants: new GrantStore(TEST_ANCHOR), workspace: join(dir, "work"), checkCommand: fixedCommandRefusal }, extensions });
  const draft = manager.draftGrant({ name: "app", path: join(dir, "work", "app"), trust: "edit" });
  manager.signGrant(draft.draft, sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY));
});
afterEach(async () => {
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 2.6 item 2 with Increment 2.5: what a run read, once JUNO had it go on", () => {
  // proves that a refusal of JUNO's own follow-up never makes a run that read something count as one that read nothing
  it("counts a run whose follow-up was refused as one that worked", () => {
    const notes = [{ type: "service_run", run: "s1-r1" }, { type: "service_input", text: "read it" }, { type: "service_outcome", state: "ended" }, { type: "service_continued", run: "s1-r1", text: "go on" }, { type: "service_outcome", state: "refused" }];
    expect(earlierWork(notes.map((note, seq) => ({ seq, note })) as never).runs).toEqual([{ run: "s1-r1", admitted: true }]);
  });
});

describe("Increment 2.6 item 2: a reference document in a session", () => {
  // proves item 2: named at the start and not loaded; once used, the whole of it is there, to the character, for the rest
  // of the run, and the model is asked to go on without the operator doing anything
  it("is loaded when it is used, whole, and never at the start", async () => {
    const { id, run } = await session("big");
    await manager.send(id, "hello");
    expect(engine.told[0]).toContain(`- Rules 2.1.0: How it all works. File: ${PATH}`);
    expect(engine.told[0]).not.toContain("The last line.");
    expect(manager.skillRead(run, PATH)).toEqual({ ok: true, skill: "studio", version: "2.1.0", hash: HASH, file: FILE, sensitivity: "internal" });

    const after = await manager.send(id, opens);
    expect(after.state).toBe("ended");
    expect(engine.sent).toEqual(["hello", opens, "JUNO put the whole of Rules 2.1.0 in your instructions. Go on with what you were asked."]);
    expect(engine.told[2]).toContain(TEXT);
    expect(outcomes(id)).toEqual(["opened", "given"]);
    expect(manager.skillRead(run, PATH)).toEqual({ ok: false, reason: "you have the whole of Rules in your instructions already; read it there" });
    await manager.send(id, "go on");
    expect(engine.told[3]).toContain(TEXT);
    expect(views(id).filter(({ kind }) => kind === "document")).toMatchObject([{ outcome: "opened" }, { outcome: "given", title: "Rules", model: "script/big", need: 30_010, context: 100_000 }]);
  });

  // proves item 2: a new run has read nothing, so it is given nothing until it uses the document again
  it("is not in a new run until it is used there", async () => {
    const { id } = await session("big");
    await manager.send(id, opens);
    await manager.stop(id);
    await manager.resume(id, []);
    await manager.send(id, "hello");
    expect(engine.told.at(-1)).not.toContain("The last line.");
  });

  // proves item 2: "if it does not fit, JUNO says so and names a model where it does", before any of it is read; a model
  // whose size is not known, and one that may not have the project's data, are not named
  it("does not fit a small model: nothing of it is read, and the models it fits are named", async () => {
    const { id, run } = await session("small");
    const refusal = manager.skillRead(run, PATH);
    expect(refusal).toMatchObject({ ok: false, reason: expect.stringMatching(/^Rules 2\.1\.0 was not given to you, not even in part: it needs about 30000 tokens.*script\/small takes 20000\. It fits these models: script\/big, script\/unsaid, script\/huge\./) as unknown });
    expect(views(id).filter(({ kind }) => kind === "document")).toMatchObject([{ outcome: "no_room", need: 30_000, context: 20_000, fits: ["script/big", "script/unsaid", "script/huge"] }]);
    values = { "router.model.unlisted_context": 1_024, "service.documents.working_tokens": 95_000 };
    expect(manager.skillRead(run, PATH)).toMatchObject({ reason: expect.stringContaining("It fits these models: script/huge.") as unknown });
    values = { "router.model.unlisted_context": 1_024, "service.documents.working_tokens": 950_000 };
    expect(manager.skillRead(run, PATH)).toMatchObject({ reason: expect.stringContaining("It fits none of the models this project may use.") as unknown });
  });

  // proves item 2: what the turn itself used counts, so a document that no longer fits when it is given is not given at all
  it("is checked again when it is given", async () => {
    const { id } = await session("big");
    await manager.send(id, `${opens} 80000`);
    expect(outcomes(id)).toEqual(["opened", "taken_back"]);
    // The model may have read some lines as it asked, so neither it nor he is told that it read nothing.
    expect(engine.sent.at(-1)).toMatch(/does not fit any more: it needs about 110000 tokens.*You may have seen some of its lines.*do not work from them/);
    expect(engine.sent.at(-1)).not.toContain("not even in part");
    expect(engine.told.at(-1)).not.toContain("The last line.");
  });

  // proves item 2: a document in use stays whole, so a model with no room for it does not take the session on
  it("refuses a switch to a model it does not fit, while it is in use", async () => {
    const { id } = await session("big");
    await manager.send(id, opens);
    await expect(manager.switchModel(id, { model: "small" })).rejects.toThrow(/Rules is in use here and does not fit script\/small/);
    expect((await manager.switchModel(id, { model: "huge" })).model).toBe("huge");
    const other = await session("big");
    expect((await manager.switchModel(other.id, { model: "small" })).model).toBe("small");
  });

  // proves P2-R1 and items 2 and 4: turned off, or upgraded, the text is gone from the next input on, and that is said
  it("leaves the instructions when its system is turned off", async () => {
    const { id, run } = await session("big");
    await manager.send(id, opens);
    documents = [];
    await manager.send(id, "go on");
    expect(engine.told.at(-1)).not.toContain("The last line.");
    expect(engine.told.at(-1)).toContain("Rules is no longer on in this project as it was");
    expect(outcomes(id).at(-1)).toBe("dropped");
    expect(manager.skillRead(run, PATH)).toMatchObject({ ok: false });
  });

  // proves item 1 with Increment 2.3: an agent that names its skills gets the documents of the systems they come from only
  it("is an agent's when its system brings the agent or a skill it works with", async () => {
    agents = [agent("writer", { skills: ["alone"] }, "studio"), agent("helper", { skills: ["draft"] }), agent("lone", { skills: ["alone"] })];
    const told: boolean[] = [];
    for (const name of ["writer", "helper", "lone"]) {
      const { id, run } = await session("big", { agent: name });
      await manager.send(id, "hello");
      told.push(engine.told.at(-1)?.includes("- Rules 2.1.0") === true && manager.skillRead(run, PATH)?.ok === true);
    }
    expect(told).toEqual([true, true, false]);
  });
});

describe("Increment 2.6 item 2: the rule whether it fits (documents.ts)", () => {
  // proves D-413: one rule, at its edge; a document given after the last answer counts beside it, one before it does not twice
  it("counts what is there, what is wanted and the room for work", () => {
    const base = { used: 0, counted: 0, since: 0, wanted: 300, bytesPerToken: 3, working: 50 };
    expect(roomFor({ ...base, context: 150 })).toEqual({ need: 150, context: 150, fits: true });
    expect(roomFor({ ...base, context: 149 }).fits).toBe(false);
    expect(roomFor({ ...base, used: 40, counted: 300, since: 30, context: 1 }).need).toBe(100 + 10 + 100 + 50);
  });

  it("reads what a run holds from its record", () => {
    const note = (outcome: "opened" | "given", name: string): ServiceNote => ({ type: "service_document", run: "r1", system: "studio", name, title: name, version: "1.0.0", hash: HASH, bytes: 30, outcome, model: "m", need: 0, context: 0, fits: [] });
    const usage = (tokens: number): ServiceNote => ({ type: "service_event", event: { type: "usage", tokens_in: tokens, tokens_out: 1, tokens_cached: 2 } });
    const run: ServiceNote = { type: "service_run", run: "r1", cause: "created", refused: null };
    const entries = [run, usage(5), note("given", "one"), usage(90), note("given", "two"), note("opened", "three")].map((each, seq) => ({ seq, note: each }));
    expect(takenBy(entries)).toEqual({ used: 93, counted: 30, since: 30 });
    expect(takenBy([...entries, { seq: 9, note: run }])).toEqual({ used: 0, counted: 0, since: 0 });
  });
});
