import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EffectiveParameters, ParameterRegistry } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, openTestLayer } from "../../enforcement/test/index.js";
import { EngineRegistry } from "../../engine/src/index.js";
import { fixedCommandRefusal } from "../../mediated/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { type PackageView, SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, type ServiceClient, ServiceApiServer, SessionManager, connectService, layerJournal, readTrustLevels } from "../../service/src/index.js";
import { EXTENSIONS_PARAMETERS, hostExtensions, packZip, runExtensionsCli } from "../src/index.js";
import { DEFAULTS, fixture, secret } from "./support.js";

/** Phase 2 Increment 2.1 item 5: the life cycle over the real Service API, on a real journal and across a restart. */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS, ...EXTENSIONS_PARAMETERS]);

let dir: string;
let root: string;
let layer: SessionLayer;
let server: ServiceApiServer;
let client: ServiceClient;

/** The service on the journal's folder, as a start of `juno hook serve` makes it. */
async function start(): Promise<void> {
  const socket = join(dir, "sock", "api.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [join(dir, "work")], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  const parameters = EffectiveParameters.defaults(REGISTRY);
  const manager = SessionManager.open({
    journal: layerJournal(layer),
    engines: new EngineRegistry(),
    settings: () => ({}),
    registry: REGISTRY,
    base: () => [],
    trust: { levels: () => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]), grants: new GrantStore(TEST_ANCHOR), workspace: join(dir, "work"), checkCommand: fixedCommandRefusal },
  });
  server = new ServiceApiServer(layer, { manager, parameters: () => parameters, extensions: hostExtensions({ keys: `${root}-keys`, local: null, root, journal: layerJournal(layer), parameters: () => parameters, base: () => [], secret }) });
  await server.listen(socket);
  client = await connectService(socket);
}

async function stop(): Promise<void> {
  client.close();
  await server.close();
  await layer.close();
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-ext-service-"));
  root = join(dir, "store");
  mkdirSync(join(dir, "work"));
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  await start();
});

afterEach(async () => {
  // The store's folders are read-only, so only JUNO's own removal clears them.
  for (const { name } of (await ask<{ packages: PackageView[] }>("extensions.list")).packages) await ask("extensions.remove", { package: name });
  await stop();
  rmSync(dir, { recursive: true, force: true });
});

async function ask<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await client.request(op, args);
  if (answer["ok"] !== true) throw new Error(JSON.stringify(answer["error"]));
  return answer["result"] as T;
}

/** Puts a package in as the Windows app does, then installs it as the app does. */
async function install(kind: string, version: "v1" | "v2"): Promise<{ outcome: string; package: PackageView }> {
  let said = "";
  await runExtensionsCli(["receive", "--kind", "folder", "--place", "C:\\mine"], { root, parameters: DEFAULTS, stdin: Readable.from([packZip(fixture(kind, version))]), out: (text) => (said += text), err: (text) => (said += text) });
  return ask("extensions.install", { upload: (JSON.parse(said) as { upload: string }).upload });
}

describe("Increment 2.1: extensions.* on the Service API (item 5)", () => {
  // proves items 5 and 6: install, show, enable, upgrade, back, disable, remove, each over the API; what is installed
  // and where it is on comes back from the journal after a restart; removal leaves no file of it
  it("keeps the whole life cycle, across a restart of the service", async () => {
    const { package: first } = await install("skill", "v1");
    expect(await ask("extensions.enable", { package: first.name, hash: first.hash })).toMatchObject({ on: { everywhere: true } });
    const upgrade = await install("skill", "v2");
    expect(upgrade.outcome).toBe("waiting");
    const before = await ask("extensions.list");
    await stop();
    await start();
    expect(await ask("extensions.list")).toEqual(before);
    await ask("extensions.decide", { package: first.name, hash: upgrade.package.waiting?.hash, decision: "accept" });
    expect(await ask("extensions.back", { package: first.name })).toMatchObject({ hash: first.hash, version: first.version });
    expect(await ask("extensions.disable", { package: first.name })).toMatchObject({ on: { anywhere: false } });
    await ask("extensions.remove", { package: first.name });
    expect(await ask("extensions.list")).toEqual({ available: true, packages: [] });
    expect(readdirSync(join(root, "kept"))).toEqual([]);
  });

  // proves item 5: he turns on the version he saw: another hash is refused, with the reason, and nothing is turned on
  it("refuses to turn on a version that is not the one named", async () => {
    const { package: view } = await install("plugin", "v1");
    const refused = await client.request("extensions.enable", { package: view.name, hash: "0".repeat(64) });
    expect(refused["ok"]).toBe(false);
    expect(await ask("extensions.show", { package: view.name })).toMatchObject({ on: { anywhere: false } });
  });

  // proves item 3: a package whose stored content changed is said to be damaged, also after a restart, and not loaded
  it("tells him when a stored package is not what was installed", async () => {
    const { package: view } = await install("skill", "v1");
    const file = join(root, "kept", view.hash, "files", "SKILL.md");
    chmodSync(file, 0o644);
    appendFileSync(file, "added later\n");
    await stop();
    await start();
    const shown = await ask<PackageView>("extensions.show", { package: view.name });
    expect(shown.damaged).not.toBeNull();
  });
});
