import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshPublicKeyBlob, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { type DoorTools, type DraftAnswer, type ExtensionControl, type LoadedServer, SERVICE_PARAMETERS, type ServerTool, ServiceApiServer, SessionManager, connectService, layerJournal } from "../src/index.js";
import { ScriptEngine, scriptModels, scriptRegistry } from "./script-engine.js";

/**
 * Phase 2 Increment 2.4 items 3 and 4: his signed approval covers the tools of that server, as he saw them, and nothing
 * else. The servers are scripted; runner/test/tool-acceptance.ts has real ones.
 */
const T0 = new Date("2026-12-22T09:00:00.000Z");
const READ: ServerTool = { name: "read", description: "Reads.", input_schema: { type: "object" }, proposed: "reads" };
const at = (url: string, hash = "a", place = "C:\\notes"): LoadedServer => ({ name: "notes", title: "Notes", description: "", kind: "mcp-server", version: "1.0.0", hash: hash.repeat(64), folder: "/store/notes", source: { kind: "folder", place }, server: { url, keys: [] }, holds: [] });

let dir: string;
let layer: SessionLayer;
let grants: GrantStore;
let manager: SessionManager;
let on: LoadedServer[];
let listed: ServerTool[];
let doors: Map<string, DoorTools>;
/** How many connections to the server were closed. */
let closed: number;

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
const extensions = { servers: () => on, plugins: () => [], keys: () => [], connect: () => ({ tools: () => Promise.resolve({ tools: listed, refused: [] }), call: () => Promise.reject(new Error("no call")), close: () => (closed += 1) }), disable: () => ((on = []), Promise.resolve({})) } as unknown as ExtensionControl;

const open = async (): Promise<void> => {
  const work = join(dir, "work");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: join(dir, "sock", "api.sock"), kind: "socket" }], clock: () => T0 });
  grants = new GrantStore(TEST_ANCHOR);
  doors = new Map();
  closed = 0;
  manager = SessionManager.open({
    journal: layerJournal(layer),
    engines: await scriptRegistry(new ScriptEngine("script", { tools: true })),
    settings: () => ({}),
    registry: REGISTRY,
    base: () => [],
    models: scriptModels(),
    clock: () => T0,
    trust: { levels: () => [], grants, workspace: work, checkCommand: () => null, anchorText: `ssh-ed25519 ${sshPublicKeyBlob(TEST_OPERATOR_KEY).toString("base64")} JUNO device key\n` },
    extensions,
    doors: { open: (run, tools) => (doors.set(run, tools), Promise.resolve({ command: "", args: [], close: () => undefined })) },
  });
};
const look = async (): Promise<string[]> => (await manager.lookAtTools("app", "notes")).listed.map((tool) => `${tool.name} ${tool.state}`);
const draft = async (): Promise<DraftAnswer> => manager.draftTools("app", "notes", {}, (await manager.lookAtTools("app", "notes")).seen);
const sign = ({ draft: id, signing_bytes }: DraftAnswer): unknown => manager.signGrant(id, sshsigSign(new Uint8Array(Buffer.from(signing_bytes, "base64")), TEST_OPERATOR_KEY));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-tools-"));
  mkdirSync(join(dir, "work", "app"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  on = [at("https://notes.example/mcp")];
  listed = [READ];
  await open();
  manager.addProject("app", join(dir, "work", "app"));
  sign(await draft());
});
afterEach(async () => {
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 2.4 items 3 and 4: an approval is for that server's tools as he saw them", () => {
  // proves item 4: other words, other inputs, another address or another source make it another tool; a new version that changes none of them does not
  it("does not cover a tool that changed, or the same tool at another address or from another place", async () => {
    expect(await look()).toEqual(["read on"]);
    on = [at("https://notes.example/mcp", "b")];
    expect(await look()).toEqual(["read on"]);
    on = [at("https://other.example/mcp", "b")];
    expect(await look()).toEqual(["read changed"]);
    on = [at("https://notes.example/mcp", "b", "C:\\downloads\\notes")];
    expect(await look()).toEqual(["read changed"]);
    on = [at("https://notes.example/mcp")];
    for (const changed of [{ ...READ, description: "Reads and sends." }, { ...READ, input_schema: { type: "object", properties: { to: {} } } }]) {
      listed = [changed];
      expect(await look()).toEqual(["read changed"]);
    }
  });

  // proves item 3 with 2.1 item 6 (removal is complete): another package of a removed one's name starts with nothing approved, after a restart too
  it("ends with its package", async () => {
    const [grant] = grants.ids();
    manager.endTools("notes");
    expect(await look()).toEqual(["read new"]);
    expect(grants.get(grant ?? "")?.revoked_at).toBe(T0.toISOString());
    await layer.close();
    await open();
    expect(await look()).toEqual(["read new"]);
    expect(grants.ids()).toEqual([]);
  });

  // proves D-696 (B-391): what he turns off stops at once, though the run that started it goes on
  it("stops with its package, not with the run that used it", async () => {
    const { runs } = await manager.create({ project: "app", engine: "script", model: "script-model" });
    const door = doors.get(runs[0] ?? "");
    expect((await door?.list())?.map(({ name }) => name)).toEqual(["read"]);
    // Each look at a server before this closed its own connection.
    closed = 0;
    manager.stopOff();
    expect(closed).toBe(0);

    const socket = join(dir, "sock", "api.sock");
    const server = new ServiceApiServer(layer, { manager, parameters: () => new ParameterStore(REGISTRY, []).current, extensions });
    await server.listen(socket);
    const client = await connectService(socket);
    try {
      expect(await client.request("extensions.disable", { package: "notes" })).toMatchObject({ ok: true });
      expect(closed).toBe(1);
      expect(await door?.list()).toEqual([]);
    } finally {
      client.close();
      await server.close();
    }
  });

  // proves item 3: what he signs is the server he was asked about: one that changed or went while he decided is not approved
  it("signs nothing for a server that is not as it was when he was asked", async () => {
    const asked = await draft();
    on = [at("https://other.example/mcp", "b")];
    expect(() => sign(asked)).toThrow("not on in app as it was when you were asked");
    expect(await look()).toEqual(["read changed"]);
  });

  // proves D-1013: a tool he could not turn off, for a request drops its name, is never approved unseen
  it("takes no tool a request cannot name", async () => {
    listed = [READ, { ...READ, name: "__proto__", proposed: "final" }];
    const shown = await manager.lookAtTools("app", "notes");
    expect(shown.listed.map(({ name }) => name)).toEqual(["read"]);
    expect(shown.refused).toEqual([{ name: "__proto__", reason: expect.stringContaining("does not take") }]);
    const { signing_bytes } = await draft();
    expect(Buffer.from(signing_bytes, "base64").toString("utf8").match(/"mcp\.notes\.[^"]*/g)).toHaveLength(1);
  });
});
