import { modeKept } from "../../../test/support/programs.js";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { type IncomingMessage, createServer } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sshsigSign } from "../../enforcement/src/index.js";
import { TEST_OPERATOR_KEY } from "../../enforcement/test/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import { INSTALL_LAYOUT } from "../../runner/src/index.js";
import { HostingWorld } from "../../runner/test/index.js";
import type { ServiceClient } from "../../service/src/index.js";
import { ENGINE_PARAMETERS, hostEngine, keysFolder } from "../src/host.js";
import { FakeOpenCode, LiveProviders, ProviderGateway, ProviderStore, type ReachFetch, gatewayProviders, gatewayRoutes, listedContexts, needsPayment, offeredModels, readPresets } from "../src/index.js";

/**
 * The director's ruling of 2026-12-22, item 2 (D-594, D-595): API keys live in JUNO. The real service (`juno hook serve`
 * with its Service API and a real journal on disk) hosts engine open as `juno install` sets it up, on the scripted
 * OpenCode (D-002) and a scripted provider.
 */

/** Two keys no other text holds, so that finding either anywhere is a leak. Neither is a real key's form. */
const FIRST = "stand-in-key-FIRST-7c1d90aa";
const SECOND = "stand-in-key-SECOND-5e33b1f0";
const USAGE = { input: 1, output: 1, cache: { read: 0, write: 0 } };

let world: HostingWorld;
let fake: FakeOpenCode;
/** The keys the scripted provider takes, and the models it lists. */
let good: string[];
let models: string[];
/** Everything the service answered, as it came. */
let answers: string[];

beforeEach(() => {
  world = new HostingWorld();
  fake = new FakeOpenCode(Array.from({ length: 12 }, () => ({ calls: [], tokens: USAGE, text: "done" })), () => undefined);
  // The world holds its programs by an account's launcher, on every system: this suite is about keys, not about boxes.
  Object.assign(fake, { boxed: false });
  good = [FIRST];
  models = ["model-a", "model-b", "whisper-large"];
  answers = [];
  // As `juno install` leaves them: no provider, no model.
  writeFileSync(join(world.dir, "state", "providers", "providers.jsonc"), JSON.stringify({ schema: 1, providers: {}, keys: {} }), { mode: 0o600 });
  writeFileSync(join(world.dir, "state", "models.jsonc"), JSON.stringify({ schema: 1, models: {} }), { mode: 0o600 });
});
afterEach(async () => {
  await world.close();
});

const groq: ReachFetch = (url, headers) => {
  const key = (headers["authorization"] ?? "").replace("Bearer ", "");
  if (!url.startsWith("https://api.groq.com/")) return Promise.reject(new Error("not this provider's address"));
  // A provider that repeats what it was sent, as some do: JUNO must not pass it on.
  return Promise.resolve(good.includes(key) ? { status: 200, body: JSON.stringify({ data: models.map((id) => ({ id })) }) } : { status: 401, body: `invalid key ${key}` });
};

/** The service, until `drive` ends. */
async function serving(drive: (client: ServiceClient) => Promise<void>): Promise<void> {
  const module: EngineHostModule = { ENGINE_PARAMETERS, hostEngine: (context) => hostEngine(context, groq, fake) };
  const file = world.enginesFile({ open: { program: resolve("/opt/opencode/bin/opencode"), providers: join(world.dir, "state", "providers", "providers.jsonc") } });
  expect(await world.serving(file, drive, () => Promise.resolve(module), ["--models", join(world.dir, "state", "models.jsonc")]), world.said.join("")).toBe(0);
}

async function ask(client: ServiceClient, op: string, args: Record<string, unknown> = {}): Promise<{ readonly ok: boolean; readonly result: Record<string, unknown>; readonly error: string }> {
  const answer = await client.request(op, args);
  answers.push(JSON.stringify(answer));
  return { ok: answer["ok"] === true, result: (answer["result"] ?? {}) as Record<string, unknown>, error: String((answer["error"] as { message?: string } | undefined)?.message ?? "") };
}

async function project(client: ServiceClient): Promise<string> {
  mkdirSync(join(world.dir, "work", "shop"));
  const draft = (await ask(client, "grants.draft", { name: "shop", path: join(world.dir, "work", "shop"), trust: "build" })).result;
  const signature = sshsigSign(new Uint8Array(Buffer.from(String(draft["signing_bytes"]), "base64")), TEST_OPERATOR_KEY);
  expect((await ask(client, "grants.sign", { draft: draft["draft"], signature })).ok).toBe(true);
  return "shop";
}

/** One turn of a session, which must end well. */
async function turn(client: ServiceClient, session: string, text: string): Promise<void> {
  const ran = await ask(client, "sessions.send", { session, text });
  expect(ran.result["state"], JSON.stringify(ran)).toBe("ended");
}

/** Adds the scripted provider as `/keys` does: the key once, then models from the offer. */
async function add(client: ServiceClient, key: string | null, chosen: string[]): Promise<Record<string, unknown>> {
  const offered = await ask(client, "providers.offer", { provider: "groq", ...(key === null ? {} : { key }) });
  expect(offered.error).toBe("");
  const added = await ask(client, "providers.add", { offer: offered.result["offer"], models: chosen });
  expect(added.error).toBe("");
  return added.result;
}

/** Every file under `folder`, with its bytes. */
function filesUnder(folder: string): { readonly path: string; readonly text: string }[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    // Windows lets nobody open the service's sign of life while it holds it: a file of no bytes.
    .filter((path) => !path.endsWith(".lock.pipe"))
    .map((path) => ({ path, text: readFileSync(path).toString("latin1") }));
}
/** The files that hold a key, in any of the forms a leak would take. */
function holding(key: string): string[] {
  const forms = [key, Buffer.from(key).toString("base64").replace(/=+$/, ""), Buffer.from(key).toString("hex"), encodeURIComponent(key)];
  return filesUnder(world.dir).filter(({ text }) => forms.some((form) => text.includes(form))).map(({ path }) => path.slice(world.dir.length + 1));
}

describe("Increment 2.9 item 5: models that need payment are marked where he picks them (D-663)", () => {
  // proves item 5: gemini-4-carbon, which has no free tier, is marked, and so is gemini-4-argon, which now goes to it (D-703); the free ones and the other providers' are not
  it("marks the models the shipped presets know to have no free use", () => {
    const presets = readPresets();
    const paid = (provider: string, model: string): boolean => needsPayment(presets[provider] ?? raise(provider), model);
    expect(["gemini-4-argon", "gemini-4-carbon", "gemini-4-neon", "gemini-3.1-pro-preview"].map((model) => paid("gemini", model))).toEqual([true, true, true, true]);
    expect(["gemini-4-hydrogen", "gemini-helium", "gemini-3.8-flash", "gemini-3.5-flash-lite"].map((model) => paid("gemini", model))).toEqual([false, false, false, false]);
    expect(paid("groq", "llama-4")).toBe(false);
  });
});
const raise = (name: string): never => {
  throw new Error(`no preset ${name}`);
};

describe("The ruling of 2026-12-22, item 2: API keys live in JUNO (D-594, D-595)", () => {
  // proves item 2: with no key JUNO's service is up and engine open is there; a key the provider refuses says why and
  // saves nothing; a good one gives the provider's live models, without those that do not chat; what he picks is usable
  // at once, in the service that already runs, and its ceiling is internal (D-551)
  it("adds a key and its models while the service runs, and saves nothing after a failed check", async () => {
    await serving(async (client) => {
      expect(await HostingWorld.registered(client)).toEqual(["open"]);
      const before = (await ask(client, "providers.list")).result;
      expect(before["usable"]).toBe(false);
      expect((before["providers"] as { name: string; added: boolean }[]).map(({ name, added }) => [name, added])).toEqual([["openrouter", false], ["groq", false], ["gemini", false]]);
      const files = filesUnder(join(world.dir, "state", "providers"));

      const refused = await ask(client, "providers.offer", { provider: "groq", key: SECOND });
      expect(refused.error).toBe("nothing was saved: Groq: it refused your key (HTTP 401)");
      expect((await ask(client, "providers.offer", { provider: "groq", key: "two words" })).error).toMatch(/^nothing was saved: that does not look like a key/);
      expect((await ask(client, "providers.offer", { provider: "gemini", key: FIRST })).error).toBe("nothing was saved: Google Gemini: its address could not be reached");
      expect((await ask(client, "providers.offer", { provider: "nowhere", key: FIRST })).ok).toBe(false);
      expect((await ask(client, "providers.test", { provider: "groq" })).ok).toBe(false);
      expect(filesUnder(join(world.dir, "state", "providers"))).toEqual(files);

      const offered = await ask(client, "providers.offer", { provider: "groq", key: FIRST });
      expect(offered.result["models"]).toEqual([{ model: "model-a", chosen: false, paid: false }, { model: "model-b", chosen: false, paid: false }]);
      // Checked, not kept: nothing is saved until he has picked.
      expect(filesUnder(join(world.dir, "state", "providers"))).toEqual(files);
      expect((await ask(client, "providers.add", { offer: offered.result["offer"], models: ["whisper-large"] })).error).toMatch(/not one of the models offered/);
      expect((await ask(client, "providers.add", { offer: offered.result["offer"], models: ["model-a"] })).ok).toBe(true);
      const id = await project(client);
      const listed = (await ask(client, "models.list", { project: id })).result as unknown as { engine: string; model: string; ceiling: string; refusal: string | null }[];
      expect(listed.map(({ engine, model, ceiling, refusal }) => [engine, model, ceiling, refusal])).toEqual([["open", "groq/model-a", "internal", null]]);
      expect((await ask(client, "providers.list", { project: id })).result["usable"]).toBe(true);
      expect((await ask(client, "providers.test", { provider: "groq" })).result).toEqual({ ok: true, detail: "its address answered your key" });
      // An offer is used once.
      expect((await ask(client, "providers.add", { offer: offered.result["offer"], models: ["model-b"] })).error).toMatch(/has run out/);
    });
  }, 60_000);

  // proves item 2 (nothing restarted, no running session lost): a session that runs goes on through an added model, a
  // replaced key and a removed provider; a model its OpenCode was started without continues in a new run that carries
  // the conversation on; after a restart what he added is still there
  it("takes effect in the running service without losing a running session", async () => {
    let session = "";
    await serving(async (client) => {
      const id = await project(client);
      await add(client, FIRST, ["model-a"]);
      session = String((await ask(client, "sessions.create", { project: id, engine: "open", model: "groq/model-a" })).result["id"]);
      await turn(client, session, "hello");
      expect(fake.launched).toHaveLength(1);

      // The same key again, one more model.
      await add(client, null, ["model-a", "model-b"]);
      await turn(client, session, "still here");
      expect(fake.launched).toHaveLength(1);
      const switched = await ask(client, "sessions.switch", { session, model: "groq/model-b" });
      expect(switched.error).toBe("");
      const next = String(switched.result["id"]);
      expect(next).not.toBe(session);
      await turn(client, next, "go on");
      expect(fake.launched).toHaveLength(2);
      expect(fake.prompted.at(-1)).toBe("groq/model-b");

      good = [SECOND];
      expect((await ask(client, "providers.test", { provider: "groq" })).result).toEqual({ ok: false, detail: "it refused your key (HTTP 401)" });
      await add(client, SECOND, ["model-a", "model-b"]);
      await turn(client, next, "and on");
      expect(fake.launched).toHaveLength(2);
    });
    await serving(async (client) => {
      const kept = (await ask(client, "providers.list")).result["providers"] as { name: string; models: { model: string }[] }[];
      expect(kept.find(({ name }) => name === "groq")?.models.map(({ model }) => model)).toEqual(["groq/model-a", "groq/model-b"]);
      expect((await ask(client, "providers.remove", { provider: "groq" })).ok).toBe(true);
      expect((await ask(client, "models.list")).result).toEqual([]);
      expect(holding(SECOND)).toEqual([]);
    });
  }, 60_000);

  // proves item 2 (the key never reaches a transcript, the journal, a log, a command line or an AI process): after a
  // whole life of two keys, each is in its own file only (0600, in a 0700 folder) and nowhere else on the disk; not in
  // the journal's bytes, in what the service said, in any answer or transcript of the Service API, nor in what an AI
  // process was started with (its program, arguments, environment and configuration)
  it("lets the key into its own file and nowhere else", async () => {
    await serving(async (client) => {
      const id = await project(client);
      await ask(client, "providers.offer", { provider: "groq", key: SECOND });
      await add(client, FIRST, ["model-a"]);
      const session = String((await ask(client, "sessions.create", { project: id, engine: "open", model: "groq/model-a" })).result["id"]);
      await turn(client, session, "hello");
      await ask(client, "sessions.history", { session });
      await ask(client, "sessions.show", { session });
      await ask(client, "providers.list", { project: id });
      await ask(client, "parameters.effective", { scope: "service" });
      // A request JUNO refuses for its form: the refusal does not repeat it.
      await ask(client, "providers.offer", { provider: "groq", key: FIRST, extra: FIRST });
      await ask(client, "providers.offer", { provider: "groq", key: FIRST.repeat(400) });
      expect(holding(FIRST)).toEqual([join("state", "providers", "keys", "groq.key")]);
      expect(holding(SECOND)).toEqual([]);
    });
    const journal = filesUnder(join(world.dir, "state", "journal"));
    expect(journal.length).toBeGreaterThan(0);
    expect(fake.launched).toHaveLength(1);
    const places: Record<string, string> = { answers: answers.join("\n"), said: world.said.join("\n"), journal: journal.map(({ text }) => text).join("\n"), "the AI process": JSON.stringify(fake.launched), "a command line": process.argv.join(" ") };
    for (const [place, text] of Object.entries(places)) for (const key of [FIRST, SECOND]) expect(text.includes(key), `${place} holds a key`).toBe(false);
    const keys = join(world.dir, "state", "providers", "keys");
    expect(statSync(join(keys, "groq.key")).mode & 0o777).toBe(modeKept(0o600));
    expect(statSync(keys).mode & 0o777).toBe(modeKept(0o700));
  }, 60_000);

  // proves item 2 (existing keys are kept): a key added before this ruling, with `juno provider add` or JUNO Setup, is
  // there in /keys and works, with the operator's own catalogue entries untouched when he adds to it
  it("keeps the keys he already has", async () => {
    world.providersFile();
    good = ["not-a-real-key"];
    models = ["a-model", "model-b"];
    writeFileSync(join(world.dir, "state", "models.jsonc"), JSON.stringify({ schema: 1, models: { "open/groq/a-model": { says: "mine", ceiling: "public", fallback: [] }, "claude-sdk/claude": { says: "mine", ceiling: "internal", fallback: [] } } }), { mode: 0o600 });
    await serving(async (client) => {
      const groqNow = async (): Promise<unknown> => ((await ask(client, "providers.list")).result["providers"] as { name: string; models: unknown }[]).find(({ name }) => name === "groq")?.models;
      expect(await groqNow()).toEqual([{ engine: "open", model: "groq/a-model", ceiling: "public" }]);
      expect((await ask(client, "providers.test", { provider: "groq" })).result["ok"]).toBe(true);
      const offered = await ask(client, "providers.offer", { provider: "groq" });
      expect(offered.result["models"]).toEqual([{ model: "a-model", chosen: true, paid: false }, { model: "model-b", chosen: false, paid: false }]);
      // Choosing models, then replacing the key: the model that stays keeps the stricter ceiling he set, a new one gets the parameter's.
      const both = [{ engine: "open", model: "groq/a-model", ceiling: "public" }, { engine: "open", model: "groq/model-b", ceiling: "internal" }];
      expect((await ask(client, "providers.add", { offer: offered.result["offer"], models: ["a-model", "model-b"] })).result["models"]).toEqual(both);
      good = [FIRST];
      expect((await add(client, FIRST, ["a-model", "model-b"]))["models"]).toEqual(both);
      const catalogue = JSON.parse(readFileSync(join(world.dir, "state", "models.jsonc"), "utf8").replace(/^\/\/.*$/gm, "")) as { models: Record<string, unknown> };
      expect(catalogue.models["open/groq/a-model"]).toEqual({ says: "mine", ceiling: "public", fallback: [] });
      expect(catalogue.models["claude-sdk/claude"]).toEqual({ says: "mine", ceiling: "internal", fallback: [] });
    });
    expect(keysFolder(INSTALL_LAYOUT.providers)).toBe(INSTALL_LAYOUT.providerKeys);
  }, 60_000);
});

describe("D-595: a replaced or removed key, in the sessions that already run", () => {
  // proves D-595: the gateway of a running OpenCode asks for the key on each request: the replaced key serves it at
  // once, and after a removal its requests are refused without reaching the provider
  it("serves the new key at once, and none after a removal", async () => {
    const seen: string[] = [];
    const provider = createServer((request: IncomingMessage, response) => {
      seen.push(request.headers.authorization ?? "");
      response.end("{}");
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", () => resolve()));
    const address = provider.address() as { port: number };
    const state = join(world.dir, "state");
    let now = 0;
    let changed = 0;
    good = [FIRST, SECOND];
    const presets = readPresets();
    const live = new LiveProviders({ store: new ProviderStore({ providers: join(state, "providers", "providers.jsonc"), keys: join(state, "providers", "keys"), models: join(state, "models.jsonc") }), presets, call: groq, ceiling: "internal", offerMs: 1_000, now: () => now, changed: () => (changed += 1) });
    live.add((await live.offer("groq", FIRST)).offer, ["model-a"]);
    const onLoopback = Object.fromEntries(Object.entries(live.providers()).map(([id, entry]) => [id, { ...entry, settings: { ...entry.settings, baseURL: `http://127.0.0.1:${String(address.port)}` } }]));
    const routes = gatewayRoutes(onLoopback, live.key);
    const gateway = await ProviderGateway.open(new Map([...routes].map(([id, routed]) => [id, routed.route])));
    try {
      const { baseURL, apiKey } = gatewayProviders(onLoopback, routes, gateway.address)["groq"]?.settings as { baseURL: string; apiKey: string };
      const call = async (): Promise<number> => (await fetch(`${baseURL}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${apiKey}` }, body: "{}" })).status;
      expect(await call()).toBe(200);
      live.add((await live.offer("groq", SECOND)).offer, ["model-a"]);
      expect(await call()).toBe(200);
      live.remove("groq");
      expect(await call()).toBe(403);
      expect(seen).toEqual([`Bearer ${FIRST}`, `Bearer ${SECOND}`]);
      expect(changed).toBe(3);
      // A checked key waits only so long for its models to be picked, then is forgotten.
      const { offer } = await live.offer("groq", FIRST);
      now = 1_000;
      expect(() => live.add(offer, ["model-a"])).toThrow(/has run out/);
    } finally {
      await gateway.close();
      await new Promise<void>((resolve) => provider.close(() => resolve()));
    }
  });

  // proves item 2 (the provider's live list): each shipped provider's rules on a list of its own form
  it("offers only the models JUNO can use from a provider's live list", () => {
    const { openrouter, gemini } = readPresets() as { openrouter: ReturnType<typeof readPresets>[string]; gemini: ReturnType<typeof readPresets>[string] };
    const priced = (id: string, price: string, tools = true): unknown => ({ id, pricing: { prompt: price, completion: price }, supported_parameters: tools ? ["tools"] : ["seed"] });
    expect(offeredModels("openrouter", openrouter, JSON.stringify({ data: [priced("z/free:free", "0"), priced("a/paid", "0.001"), priced("b/no-tools", "0", false), priced("openrouter/free", "0")] }))).toEqual(["openrouter/free", "z/free:free"]);
    expect(offeredModels("gemini", gemini, JSON.stringify({ data: [{ id: "models/gemini-x-flash" }, { id: "models/gemini-embedding-1" }] }))).toEqual(["gemini-x-flash"]);
    expect(offeredModels("gemini", gemini, "<html>")).toBeNull();
    // Phase 2 Increment 2.6 item 2: how much each takes, where the provider says so; a figure that is none is left out.
    expect(listedContexts(gemini, JSON.stringify({ data: [{ id: "models/a", context_length: 131_072 }, { id: "b", context_window: 8_192 }, { id: "c", context_length: "many" }, { id: "d", context_length: 0 }, { id: "e" }] }))).toEqual({ a: 131_072, b: 8_192 });
  });
});
