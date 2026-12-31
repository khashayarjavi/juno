import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, type SessionLayer } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { entriesFile } from "../../journal/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { type ConversationJournal, SERVICE_PARAMETERS, SessionManager, layerJournal, sessionRecord } from "../src/index.js";
import { ScriptEngine, scriptRegistry } from "./script-engine.js";

/** D-793 to D-795: what the service refuses, what one deletion takes with it, and a name of his own. */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);

let dir: string;
let work: string;
let layer: SessionLayer;
let journal: ConversationJournal;
let engine: ScriptEngine;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-delete-"));
  work = join(dir, "work");
  mkdirSync(join(work, "app"), { recursive: true });
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work] });
  journal = layerJournal(layer);
  engine = new ScriptEngine("script", { models: ["script-model", "script-big"] });
});
afterEach(async () => {
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

const manager = async (of: ConversationJournal = journal): Promise<SessionManager> => SessionManager.open({ journal: of, engines: await scriptRegistry(engine), settings: () => ({}), registry: REGISTRY, base: () => [] });
const begun = async (service: SessionManager, text: string): Promise<string> => {
  const { id } = await service.create({ project: "app", engine: "script", model: "script-model" });
  await service.send(id, text);
  return id;
};
const ids = (service: SessionManager): string[] => service.sessions().map(({ id }) => id).sort();

describe("D-793: deleting conversations", () => {
  // proves D-793: nothing is deleted while one of those named works; a conversation is every session it went on as, so
  // naming one of them takes all; D-795: the name he gave goes on with it
  it("refuses while one works, then takes a conversation with all it went on as", async () => {
    const service = await manager();
    service.addProject("app", join(work, "app"));
    const other = await begun(service, "another");
    const first = await begun(service, "the first words");
    service.rename(first, "  Shop floor  \nand a second line");
    const next = await service.switchModel(first, { model: "script-big" });
    expect(next.handoff.from).toBe(first);
    expect(service.detail(next.id).title).toBe("Shop floor");
    expect(() => service.rename(first, "   ")).toThrow(/cannot be empty/);
    await service.send(next.id, "goes on");

    const asked = engine.asked();
    const turn = service.send(next.id, "hold");
    await asked;
    await expect(service.delete({ sessions: [first] })).rejects.toThrow(/still working: Shop floor.*nothing was deleted/);
    expect(ids(service)).toEqual([first, next.id, other].sort());
    engine.release();
    await turn;

    const answer = await service.delete({ sessions: [first] });
    expect({ ...answer, deleted: [...answer.deleted].sort() }).toEqual({ deleted: [first, next.id].sort(), left: [] });
    expect(ids(service)).toEqual([other]);
    expect(layer.erased(sessionRecord(first))).toBe(true);
    expect(layer.erased(sessionRecord(other))).toBe(false);
    expect(journal.erased(first)).toBe(true);
    expect(() => service.session(next.id)).toThrow(/no session/);
  });

  // proves D-793: what was to be deleted is written down first, so a deletion cut short is finished at the next start
  it("finishes at the next start a deletion that was cut short", async () => {
    const service = await manager({ ...journal, erase: () => { throw new Error("the disk went away"); } });
    service.addProject("app", join(work, "app"));
    const id = await begun(service, "ZEBRAQUARTZ");
    await expect(service.delete({ sessions: [id] })).rejects.toThrow("the disk went away");
    expect(ids(service)).toEqual([]);
    expect(journal.erased(id)).toBe(false);
    const again = await manager();
    await again.deletions;
    expect(ids(again)).toEqual([]);
    expect(journal.erased(id)).toBe(true);
  });

  // proves D-793 (PR 194's review): while any record is damaged, nothing is deleted and nothing is written down as deleted
  it("deletes nothing while a record of the journal is damaged", async () => {
    const service = await manager();
    service.addProject("app", join(work, "app"));
    const id = await begun(service, "ZEBRAQUARTZ");
    const other = await begun(service, "another");
    const entries = entriesFile(join(dir, "journal"), sessionRecord(other));
    writeFileSync(entries, readFileSync(entries, "utf8").replace('"seq":0', '"seq":7'));
    await expect(service.delete({ sessions: [id] })).rejects.toThrow(/damaged, so nothing was deleted/);
    expect(ids(service)).toEqual([id, other].sort());
    expect(journal.erased(id)).toBe(false);
  });

  // proves D-793 (PR 194's review): a run that is starting counts as work under way
  it("refuses while a run is starting", async () => {
    const service = await manager();
    service.addProject("app", join(work, "app"));
    const created = service.create({ project: "app", engine: "script", model: "script-model" });
    await expect(service.delete({ project: "app" })).rejects.toThrow(/still working/);
    await created;
    expect((await service.delete({ project: "app" })).deleted).toHaveLength(1);
  });
});
