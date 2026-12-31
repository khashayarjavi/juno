import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { expect } from "vitest";
import { LIVENESS_PIPE, listRecords } from "../../journal/src/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import type { ServiceClient } from "../../service/src/index.js";
import { journalReport } from "../src/journal-report.js";
import { type AcceptanceEngine, type AcceptanceStep, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";

/**
 * The director's point 4 (D-794 to D-796), end to end on one engine: the real service, its API, the kernel, the engine
 * and the disk. He deletes a conversation; not one of its words is left in any file of JUNO's, the journal verifies, the
 * service starts again on it, and his other conversation and his project's files are as they were.
 */

/** Words that stand nowhere else: each is looked for, byte for byte, in every file JUNO keeps. */
const ASKED = "ZEBRAQUARTZ asked";
const ANSWERED = "WALRUSLANTERN answered";
const NAMED = "PELICANCOMPASS name";
const ATTACHED = "OCELOTBAROMETER attached";
const BEFORE = "IBISCHIMNEY before the change";
const AFTER = "NARWHALSADDLE after the change";
const OTHERS = "HERONTEAPOT the other one";

/** Which of `words` stand in a file under `dir`, but under `not`. */
function standing(dirs: readonly string[], not: string, words: readonly string[]): string[] {
  const found = new Set<string>();
  for (const entry of dirs.flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true }))) {
    const path = join(entry.parentPath, entry.name);
    // The service holds its liveness pipe while it serves, and Windows lets nobody else open it; no word is in a pipe.
    if (!entry.isFile() || entry.name === LIVENESS_PIPE || path.startsWith(`${not}${sep}`)) continue;
    const bytes = readFileSync(path);
    for (const word of words) {
      // As text, and as the base64 a payload may carry it in.
      if (bytes.includes(word) || bytes.includes(Buffer.from(word).toString("base64").slice(0, -4))) found.add(word);
    }
  }
  return [...found].sort();
}

type View = { readonly id: string; readonly state: string; readonly title: string | null };

/**
 * `elsewhere`: folders outside the world where the engine's program keeps records of its own. `remains`: where the engine
 * cannot reach its program's records, what JUNO says of them after each deletion (never silence).
 */
export async function runDeleteAcceptance(engine: AcceptanceEngine, elsewhere: readonly string[] = [], remains: string | null = null): Promise<void> {
  const world = new HostingWorld();
  const kept = [world.dir, ...elsewhere];
  try {
    const work = join(world.dir, "work");
    const project = join(work, "app");
    mkdirSync(project, { recursive: true });
    const notes = join(project, "notes.txt");
    writeFileSync(notes, `${BEFORE}\n`);
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, `// The operator's model catalogue.\n${JSON.stringify({ schema: 1, models: engine.catalogue })}\n`);
    const steps: AcceptanceStep[] = [
      { kind: "read", path: notes },
      { kind: "edit", path: notes, from: BEFORE, to: AFTER },
      { kind: "answer", text: ANSWERED },
      { kind: "answer", text: "Noted, the other." },
      { kind: "read", path: notes },
      { kind: "answer", text: "Still the other." },
    ];
    const module = engine.module(steps, () => undefined);
    const modules = (name: string): Promise<EngineHostModule | null> => Promise.resolve(name === engine.name ? module : null);
    const enginesFile = world.enginesFile({ [engine.name]: engine.settings });
    const extra = ["--models", models];
    const journal = join(world.dir, "state", "journal");
    const verifies = (): void => {
      expect(listRecords(journal).filter((record) => !record.verdict.ok)).toEqual([]);
      const report = journalReport(journal, (digest) => [...world.anchors.stored.entries()].filter(([path]) => path.startsWith(`${digest}/`)).map(([, anchor]) => ({ ...anchor })), world.journalKey.publicKey, "not_checked");
      expect(report.ok, JSON.stringify(report).slice(0, 2000)).toBe(true);
    };
    const left = remains === null ? [] : [expect.stringContaining(remains) as unknown];
    const all = [ASKED, ANSWERED, NAMED, ATTACHED, BEFORE, AFTER];
    let projectId = "";
    let deleted = "";
    let other = "";
    const refused = async (client: ServiceClient, op: string, args: Record<string, unknown>): Promise<string> => JSON.stringify((await client.request(op, args))["error"] ?? "not refused");

    expect(await world.serving(enginesFile, async (client) => {
      expect(await HostingWorld.registered(client), world.said.join("")).toEqual([engine.name]);
      projectId = (await signProject(client, { name: "app", path: project, trust: "build" })).project.id;
      const session = async (): Promise<string> => (await ok<View>(client, "sessions.create", { project: projectId, engine: engine.name, model: engine.model })).id;
      deleted = await session();
      const bytes = Buffer.from(`${ATTACHED}\n`);
      const { file } = await ok<{ file: string }>(client, "attachments.start", { project: projectId, name: "a.txt", size: bytes.length });
      await ok(client, "attachments.add", { file, data: bytes.toString("base64") });
      await ok(client, "attachments.finish", { file });
      const ended = await ok<View>(client, "sessions.send", { session: deleted, text: ASKED, files: [file] });
      expect(ended.state, JSON.stringify(ended)).toBe("ended");
      expect(readFileSync(notes, "utf8")).toBe(`${AFTER}\n`);
      expect(await ok(client, "sessions.rename", { session: deleted, title: NAMED })).toMatchObject({ title: NAMED });
      other = await session();
      expect((await ok<View>(client, "sessions.send", { session: other, text: OTHERS })).state).toBe("ended");
      // Every word is on the disk now, so the looking finds what it looks for. (His project's own file is not JUNO's.)
      expect(standing(kept, work, [...all, OTHERS])).toEqual([...all, OTHERS].sort());

      expect(await ok(client, "sessions.delete", { sessions: [deleted] })).toEqual({ deleted: [deleted], left });
      expect(standing(kept, work, all)).toEqual([]);
      expect(standing(kept, work, [OTHERS])).toEqual([OTHERS]);
      // His project's files are his: the change stays, and nothing of the conversation can undo it now.
      expect(readFileSync(notes, "utf8")).toBe(`${AFTER}\n`);
      expect((await ok<View[]>(client, "sessions.list", { project: projectId })).map(({ id }) => id)).toEqual([other]);
      for (const [op, args] of [["sessions.show", { session: deleted }], ["sessions.history", { session: deleted }], ["sessions.undo", { session: deleted }], ["sessions.send", { session: deleted, text: "there?" }]] as const) expect(await refused(client, op, args)).toContain("not_found");
    }, modules, extra), world.said.join("")).toBe(0);
    expect(standing(kept, work, all)).toEqual([]);
    verifies();

    // The service starts again on the journal whose payloads are partly gone, and the other conversation goes on.
    expect(await world.serving(enginesFile, async (client) => {
      expect(await HostingWorld.registered(client), world.said.join("")).toEqual([engine.name]);
      expect((await ok<View[]>(client, "sessions.list")).map(({ id }) => id)).toEqual([other]);
      await ok(client, "sessions.resume", { session: other });
      expect((await ok<View>(client, "sessions.send", { session: other, text: "and now?" })).state).toBe("ended");
      // All of a project.
      expect(await ok(client, "sessions.delete", { project: projectId })).toEqual({ deleted: [other], left });
      expect(await ok(client, "sessions.list")).toEqual([]);
      expect(standing(kept, work, [OTHERS, ...all])).toEqual([]);
    }, modules, extra), world.said.join("")).toBe(0);
    verifies();
  } finally {
    await world.close();
  }
}
