import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sshsigSign } from "../../enforcement/src/index.js";
import { TEST_OPERATOR_KEY } from "../../enforcement/test/index.js";
import { type EngineHostModule, standInBoxes } from "../../mediated/src/index.js";
import { HostingWorld } from "../../runner/test/index.js";
import type { ProviderView, ServiceClient } from "../../service/src/index.js";
import { ENGINE_PARAMETERS, hostEngine } from "../src/host.js";
import { LiveProviders, ProviderStore, type ReachFetch, ScriptedProvider, StandInLauncher, readPresets } from "../src/index.js";

/**
 * The director's order of 2026-12-26, point 6 (D-799): any number of keys for each provider, each with a name he gives;
 * the one in use changes at his word alone and holds from the next question; he sees which is in use and which reached
 * its limit; no more of a key than its last four characters is ever shown. The real service on a scripted provider.
 */

/** Hang guard (D-471), as `live-keys.test.ts` sizes one start of the service (run 51744105945: 37 s; 3 times, rounded). */
const ONE_START = 120_000;

/** Stand-ins, no real key's form, their last four characters apart. */
const WORK = "stand-in-key-WORK-7c1d90aaW0RK";
const HOME = "stand-in-key-HOME-5e33b1f0H0ME";

let world: HostingWorld;
let provider: ScriptedProvider;
let answers: string[];

beforeEach(() => {
  world = new HostingWorld();
  provider = new ScriptedProvider([]);
  answers = [];
  writeFileSync(join(world.dir, "state", "providers", "providers.jsonc"), JSON.stringify({ schema: 1, providers: {}, keys: {} }), { mode: 0o600 });
  writeFileSync(join(world.dir, "state", "models.jsonc"), JSON.stringify({ schema: 1, models: {} }), { mode: 0o600 });
});
afterEach(async () => {
  await world.close();
});

const groq: ReachFetch = (_url, headers) => {
  const key = (headers["authorization"] ?? "").replace("Bearer ", "");
  return Promise.resolve([WORK, HOME].includes(key) ? { status: 200, body: JSON.stringify({ data: [{ id: "model-a" }] }) } : { status: 401, body: `invalid key ${key}` });
};

async function serving(drive: (client: ServiceClient) => Promise<void>): Promise<void> {
  const launcher = new StandInLauncher(() => ({ prints: "" }));
  const module: EngineHostModule = { ENGINE_PARAMETERS, hostEngine: (context) => hostEngine({ ...context, launcher, boxes: standInBoxes }, groq, provider.send) };
  const file = world.enginesFile({ open: { providers: join(world.dir, "state", "providers", "providers.jsonc") } });
  expect(await world.serving(file, drive, () => Promise.resolve(module), ["--models", join(world.dir, "state", "models.jsonc")]), world.said.join("")).toBe(0);
}

async function ask(client: ServiceClient, op: string, args: Record<string, unknown> = {}): Promise<{ readonly ok: boolean; readonly result: Record<string, unknown>; readonly error: string }> {
  const answer = await client.request(op, args);
  answers.push(JSON.stringify(answer));
  return { ok: answer["ok"] === true, result: (answer["result"] ?? {}) as Record<string, unknown>, error: String((answer["error"] as { message?: string } | undefined)?.message ?? "") };
}

/** Groq with the first key, one model, and a conversation on it. */
async function begun(client: ServiceClient): Promise<string> {
  await HostingWorld.registered(client);
  const offered = await ask(client, "providers.offer", { provider: "groq", key: WORK });
  expect((await ask(client, "providers.add", { offer: offered.result["offer"], models: ["model-a"] })).error).toBe("");
  mkdirSync(join(world.dir, "work", "shop"));
  const draft = (await ask(client, "grants.draft", { name: "shop", path: join(world.dir, "work", "shop"), trust: "build" })).result;
  const signature = sshsigSign(new Uint8Array(Buffer.from(String(draft["signing_bytes"]), "base64")), TEST_OPERATOR_KEY);
  expect((await ask(client, "grants.sign", { draft: draft["draft"], signature })).ok).toBe(true);
  return String((await ask(client, "sessions.create", { project: "shop", engine: "open", model: "groq/model-a" })).result["id"]);
}

const groqKeys = async (client: ServiceClient): Promise<ProviderView["keys"]> => ((await ask(client, "providers.list")).result["providers"] as ProviderView[]).find(({ name }) => name === "groq")?.keys ?? [];
const sent = (): string => (provider.asked.at(-1)?.headers["authorization"] ?? "").replace("Bearer ", "");
const turn = async (client: ServiceClient, session: string, text: string): Promise<string> => String((await ask(client, "sessions.send", { session, text })).result["state"]);
const keyFiles = (): string[] => readdirSync(join(world.dir, "state", "providers", "keys")).sort();

describe("several keys for a provider (point 6; D-799)", () => {
  // proves: a second key is kept under his name and changes nothing until he chooses it; then the same conversation's
  // next question goes with it; the choice and the names are there after a restart
  it("keeps a second key, and uses it from the next question once he says so", async () => {
    let session = "";
    await serving(async (client) => {
      session = await begun(client);
      expect(await turn(client, session, "hello")).toBe("ended");
      expect(sent()).toBe(WORK);
      expect((await ask(client, "providers.key_add", { provider: "groq", name: "Home", key: HOME })).error).toBe("");
      expect(await groqKeys(client)).toEqual([{ id: 1, name: "1", end: "W0RK", using: true, limit: null }, { id: 2, name: "Home", end: "H0ME", using: false, limit: null }]);
      expect(await turn(client, session, "still the first")).toBe("ended");
      expect(sent()).toBe(WORK);
      expect((await ask(client, "providers.key_use", { provider: "groq", id: 2 })).error).toBe("");
      expect(await turn(client, session, "now the second")).toBe("ended");
      expect(sent()).toBe(HOME);
      // The conversation went on: the question holds what was said under the first key.
      expect(JSON.stringify(provider.asked.at(-1)?.body["messages"])).toContain("hello");
      expect((await ask(client, "providers.key_rename", { provider: "groq", id: 1, name: "Work" })).error).toBe("");
    });
    await serving(async (client) => {
      await HostingWorld.registered(client);
      expect((await groqKeys(client)).map(({ name, using }) => [name, using])).toEqual([["Work", false], ["Home", true]]);
    });
  }, 2 * ONE_START);

  // proves: the key that reached its limit is marked, and only it; JUNO asks with no other by itself; an answer clears it
  it("marks the key that reached its limit, and never changes keys by itself", async () => {
    await serving(async (client) => {
      const session = await begun(client);
      await ask(client, "providers.key_add", { provider: "groq", name: "Home", key: HOME });
      const before = provider.asked.length;
      provider.refuse({ status: 429, says: "rate limit reached", headers: { "retry-after": "86400" } });
      expect(await turn(client, session, "too much")).not.toBe("ended");
      expect(provider.asked.slice(before).map(({ headers }) => headers["authorization"])).toEqual([`Bearer ${WORK}`]);
      const [first, second] = await groqKeys(client);
      expect([first?.using, typeof first?.limit, second?.using, second?.limit]).toEqual([true, "string", false, null]);
      await ask(client, "providers.key_use", { provider: "groq", id: 2 });
      expect((await groqKeys(client)).map(({ limit }) => limit === null)).toEqual([false, true]);
      await ask(client, "providers.key_use", { provider: "groq", id: 1 });
      expect(await turn(client, session, "again")).toBe("ended");
      expect((await groqKeys(client)).map(({ limit }) => limit)).toEqual([null, null]);
    });
  }, ONE_START);

  // proves: a list of models opened before he chose another key saves over neither key (#200's review); a key typed as a
  // name is refused, since a name is shown whole
  it("overwrites no key when he chooses another while its models are listed", async () => {
    await serving(async (client) => {
      const session = await begun(client);
      await ask(client, "providers.key_add", { provider: "groq", name: "Home", key: HOME });
      const offered = await ask(client, "providers.offer", { provider: "groq" });
      await ask(client, "providers.key_use", { provider: "groq", id: 2 });
      expect((await ask(client, "providers.add", { offer: offered.result["offer"], models: ["model-a"] })).error).toBe("");
      expect(["groq.key", "groq.2.key"].map((file) => readFileSync(join(world.dir, "state", "providers", "keys", file), "utf8").trim())).toEqual([WORK, HOME]);
      expect(await turn(client, session, "hello")).toBe("ended");
      expect(sent()).toBe(HOME);
      expect((await ask(client, "providers.key_rename", { provider: "groq", id: 1, name: WORK })).error).toBe("nothing was saved: that name holds a key; give it a name of your own");
    });
  }, ONE_START);

  // proves: at most the last four characters of any key are in any answer; the keys stand in their own files alone; the
  // one in use cannot be deleted; a refused or repeated key saves nothing; removing the provider removes every key
  it("shows no more than four characters, and deletes what it is told to", async () => {
    await serving(async (client) => {
      await begun(client);
      expect((await ask(client, "providers.key_add", { provider: "groq", name: "Bad", key: "stand-in-key-refused-000000" })).error).toBe("nothing was saved: Groq: it refused your key (HTTP 401)");
      expect((await ask(client, "providers.key_add", { provider: "groq", name: "Twice", key: WORK })).error).toBe("nothing was saved: you have that key already");
      expect(keyFiles()).toEqual(["groq.key"]);
      expect((await ask(client, "providers.key_add", { provider: "groq", name: "Home", key: HOME })).error).toBe("");
      expect((await ask(client, "providers.key_add", { provider: "groq", name: "Home", key: WORK })).error).toBe("nothing was saved: you have a key with that name already");
      expect(keyFiles()).toEqual(["groq.2.key", "groq.key"]);
      expect((await ask(client, "providers.key_remove", { provider: "groq", id: 1 })).error).toMatch(/that key is in use/);
      await ask(client, "providers.key_use", { provider: "groq", id: 2 });
      expect((await ask(client, "providers.key_remove", { provider: "groq", id: 1 })).error).toBe("");
      expect(keyFiles()).toEqual(["groq.2.key"]);
      await ask(client, "providers.key_add", { provider: "groq", name: "Work", key: WORK });
      await groqKeys(client);
      for (const key of [WORK, HOME]) {
        for (const answer of answers) expect(answer).not.toContain(key.slice(-5));
        expect(readFileSync(join(world.dir, "state", "providers", "providers.jsonc"), "utf8")).not.toContain(key);
      }
      expect((await ask(client, "providers.remove", { provider: "groq" })).error).toBe("");
      expect(keyFiles()).toEqual([]);
    });
  }, ONE_START);
});

describe("a list of models held while the provider changes (#200's review)", () => {
  // proves D-781 across two windows: a list made with the kept key, saved after the provider moved to another address with
  // another key, saves nothing, so that key is never sent to the old address
  it("sends no key to an address it was not given for", async () => {
    const { join: at } = await import("node:path");
    const folder = at(world.dir, "state");
    const asked: string[] = [];
    let held: Promise<void> = Promise.resolve();
    const call: ReachFetch = async (url, headers) => {
      asked.push(`${new URL(url).origin} ${headers["authorization"] ?? ""}`);
      // The first window's list is slow: it comes back after the second window's change.
      if (new URL(url).origin === "https://a.example") await held;
      return { status: 200, body: JSON.stringify({ data: [{ id: "model-a" }] }) };
    };
    const live = new LiveProviders({ store: new ProviderStore({ providers: at(folder, "providers", "providers.jsonc"), keys: at(folder, "providers", "keys"), models: at(folder, "models.jsonc") }), presets: readPresets(), call, ceiling: "internal", pictureModels: "", trial: () => Promise.resolve({ ok: true, detail: "", kind: null, status: null }), offerMs: 1_000, now: () => 0, changed: () => undefined });
    const first = await live.custom({ title: "Mine", address: "https://a.example/v1", key: WORK });
    live.add(first.offer, ["model-a"]);
    let release = (): void => undefined;
    held = new Promise<void>((resolve) => (release = resolve));
    const slow = live.offer(first.provider, null);
    const moved = await live.custom({ provider: first.provider, title: "Mine", address: "https://b.example/v1", key: HOME });
    live.add(moved.offer, ["model-a"]);
    release();
    const stale = await slow;
    expect(() => live.add(stale.offer, ["model-a"])).toThrow(/changed meanwhile/);
    expect(asked.filter((each) => each.split(" ")[0] === "https://a.example" && each.includes(HOME))).toEqual([]);
  });
});
