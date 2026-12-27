import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import type { SessionLayer } from "../../enforcement/src/index.js";
import { ENFORCEMENT_PARAMETERS } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { SERVICE_PARAMETERS, ServiceApiServer, type ServiceClient, SessionManager, connectService, layerJournal } from "../src/index.js";
import { ScriptEngine, scriptModels, scriptRegistry } from "./script-engine.js";

/**
 * Attached files through the Service API (the director's seven points, item 2; D-783), over the real control socket,
 * against the session manager on a test journal and the scripted engine (D-002). Each test names what it proves.
 */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const SECRET = `key = "AKIA${"ABCDEFGHIJKLMNOP"}"\n`;

let dir: string;
let journalDir: string;
let work: string;
let socket: string;
let kept: string;
let layer: SessionLayer;
let engine: ScriptEngine;
let server: ServiceApiServer;
let client: ServiceClient;
let values: Record<string, number>;

async function start(): Promise<void> {
  layer = await openTestLayer("hook", { journal: journalDir, workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  const base = [{ layer: "operator" as const, source: "operator.jsonc", values }];
  const store = new ParameterStore(REGISTRY, base);
  const manager = SessionManager.open({ journal: layerJournal(layer), engines: await scriptRegistry(engine), settings: (name, run) => ({ cwd: run.project.path, engine: name }), registry: REGISTRY, base: () => base, models: scriptModels("confidential", ["blind-model"]), attachments: kept });
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
  client = await connectService(socket);
}

async function stopService(): Promise<void> {
  client.close();
  await server.close();
  await layer.close();
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-files-"));
  journalDir = join(dir, "journal");
  work = join(dir, "work");
  kept = join(dir, "attachments");
  mkdirSync(join(work, "app"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "api.sock");
  engine = new ScriptEngine("script", { models: ["script-model", "blind-model"], conversations: true, files: { sees: { "script-model": true, "blind-model": false } } });
  values = {};
  await start();
});

afterEach(async () => {
  await stopService();
  rmSync(dir, { recursive: true, force: true });
});

async function answer(op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return client.request(op, args);
}

async function ok<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const given = await answer(op, args);
  if (given["ok"] !== true) throw new Error(`${op} failed: ${JSON.stringify(given["error"])}`);
  return given["result"] as T;
}

async function refusal(op: string, args: Record<string, unknown> = {}): Promise<string> {
  const given = await answer(op, args);
  expect(given["ok"], `${op} should be refused`).toBe(false);
  return (given["error"] as { message: string }).message;
}

async function session(model = "script-model"): Promise<string> {
  await answer("projects.add", { name: "app", path: join(work, "app") });
  return (await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model })).id;
}

async function attach(name: string, bytes: Buffer): Promise<{ readonly id: string; readonly secrets: readonly string[] }> {
  const { file, piece_bytes: piece } = await ok<{ file: string; piece_bytes: number }>("attachments.start", { project: "app", name, size: bytes.length });
  for (let at = 0; at < bytes.length; at += piece) await ok("attachments.add", { file, data: bytes.subarray(at, at + piece).toString("base64") });
  return ok("attachments.finish", { file });
}

/** Everything in the journal's folder, as bytes. */
const journalHolds = (words: string): boolean => (readdirSync(journalDir, { recursive: true, withFileTypes: true }) as import("node:fs").Dirent[]).some((entry) => entry.isFile() && readFileSync(join(entry.parentPath, entry.name)).includes(words));

describe("Item 2: he attaches files to a message (D-783)", () => {
  it("takes several files, gives their ids to the engine, and records their names and never their content", async () => {
    const id = await session();
    const notes = await attach("notes.md", Buffer.from("the launch is on Tuesday, zebra-content\n".repeat(20_000)));
    const picture = await attach("shot.png", PNG);
    await ok("sessions.send", { session: id, text: "what do these say?", files: [notes.id, picture.id] });
    expect(engine.carried.at(-1)).toEqual([notes.id, picture.id]);
    const spec = engine.started.at(-1);
    expect(spec?.file?.(notes.id)).toMatchObject({ name: "notes.md", kind: "text", only: null });
    expect(spec?.file?.(notes.id)?.text).toContain("zebra-content");
    expect(spec?.file?.(picture.id)).toMatchObject({ kind: "picture", media: "image/png" });
    expect([...(spec?.file?.(picture.id)?.bytes() ?? [])]).toEqual([...PNG]);
    expect(journalHolds("notes.md")).toBe(true);
    expect(journalHolds("zebra-content")).toBe(false);
  });

  it("starts a conversation with a file alone, and names it after the file", async () => {
    const id = await session();
    const picture = await attach("diagram.png", PNG);
    await ok("sessions.send", { session: id, text: "", files: [picture.id] });
    expect(await ok("sessions.show", { session: id })).toMatchObject({ title: expect.stringContaining("diagram.png") });
  });

  it("gives an engine no file its own conversation does not hold", async () => {
    const id = await session();
    const other = await session();
    const picture = await attach("shot.png", PNG);
    await ok("sessions.send", { session: id, text: "look", files: [picture.id] });
    await ok("sessions.send", { session: other, text: "hello" });
    expect(engine.started.at(-1)?.file?.(picture.id)).toBeNull();
  });

  it("keeps a file across a restart, and removes one that was never sent", async () => {
    const id = await session();
    const sent = await attach("kept.txt", Buffer.from("kept words"));
    const dropped = await attach("never.txt", Buffer.from("never sent"));
    await ok("sessions.send", { session: id, text: "read", files: [sent.id] });
    await stopService();
    await start();
    expect(readdirSync(kept)).toEqual([sent.id]);
    expect(dropped.id).not.toBe(sent.id);
    await ok("sessions.resume", { session: id });
    await ok("sessions.send", { session: id, text: "again" });
    expect(engine.started.at(-1)?.file?.(sent.id)).toMatchObject({ text: "kept words" });
  });

  it("asks before a file with a secret goes, and then sends it to that provider alone", async () => {
    const id = await session();
    const file = await attach("config.txt", Buffer.from(SECRET));
    expect(file.secrets.length).toBeGreaterThan(0);
    expect(await refusal("sessions.send", { session: id, text: "use it", files: [file.id] })).toMatch(/seems to hold a password or a key/);
    expect(engine.carried).toEqual([]);
    await ok("sessions.send", { session: id, text: "use it", files: [file.id], secrets: [file.id] });
    expect(engine.started.at(-1)?.file?.(file.id)).toMatchObject({ only: "script" });
  });

  it("says before it sends that a model does not see pictures", async () => {
    const id = await session("blind-model");
    const picture = await attach("shot.png", PNG);
    expect(await refusal("sessions.send", { session: id, text: "look", files: [picture.id] })).toMatch(/blind-model does not see pictures/);
    expect(engine.carried).toEqual([]);
    const models = await ok<{ model: string; files?: boolean; sees?: boolean | null }[]>("models.list");
    expect(models.map(({ model, files, sees }) => [model, files, sees])).toContainEqual(["blind-model", true, false]);
  });

  it("says its limits in words", async () => {
    await stopService();
    values = { "service.attachments.file_bytes": 4096, "service.attachments.most": 1 };
    await start();
    const id = await session();
    expect(await refusal("attachments.start", { project: "app", name: "big.bin", size: 5000 })).toMatch(/big\.bin is 5 KB, and JUNO takes a file of at most 4 KB/);
    const one = await attach("a.txt", Buffer.from("a"));
    const two = await attach("b.txt", Buffer.from("b"));
    expect(await refusal("sessions.send", { session: id, text: "both", files: [one.id, two.id] })).toMatch(/at most 1 files/);
  });

  it("refuses a kind it cannot read, and keeps nothing of it", async () => {
    await session();
    const before = readdirSync(kept);
    await expect(attach("thing.bin", Buffer.from([0, 1, 2, 0, 255, 254, 0]))).rejects.toThrow(/not a kind JUNO reads/);
    expect(readdirSync(kept)).toEqual(before);
  });
});

describe("what may hold a secret is asked about (D-783)", () => {
  /** A PDF of one page that shows `lines`, one below the other; with none, one that is damaged. */
  const paper = (lines: readonly string[]): Buffer => {
    if (lines.length === 0) return Buffer.from("%PDF-1.4 nothing");
    const content = `BT /F1 4 Tf 6 TL 2 190 Td ${lines.map((line) => `(${line}) Tj T*`).join(" ")} ET`;
    const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 200]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>", `<</Length ${String(content.length)}>>\nstream\n${content}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
    let out = "%PDF-1.4\n";
    const offsets = objects.map((object, index) => {
      const at = out.length;
      out += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
      return at;
    });
    const table = out.length;
    out += `xref\n0 6\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${String(table)}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
  };

  // proves D-783: a PDF goes whole, so all of its words are looked through, not only the part given as text
  it("finds a secret past the part of a PDF's text that is kept", async () => {
    await stopService();
    values = { "service.attachments.text_bytes": 1024 };
    await start();
    await answer("projects.add", { name: "app", path: join(work, "app") });
    const file = await attach("long.pdf", paper([...Array<string>(20).fill("word ".repeat(20)), `AKIA${"ABCDEFGHIJKLMNOP"}`]));
    expect(file.secrets).not.toEqual([]);
  });

  // proves D-783: where JUNO cannot read a file that still goes, it says so and asks
  it("asks about a PDF it could not read, and keeps a long name's ending", async () => {
    await answer("projects.add", { name: "app", path: join(work, "app") });
    expect((await attach("broken.pdf", paper([]))).secrets).toEqual([expect.stringContaining("could not check")]);
    const long = (await attach(`${"n".repeat(300)}.env`, Buffer.from("A=1\n"))) as { readonly name?: string; readonly secrets: readonly string[] };
    expect(long.name?.endsWith(".env")).toBe(true);
    expect(long.secrets).not.toEqual([]);
  });
});
