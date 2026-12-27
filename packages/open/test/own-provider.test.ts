import { createServer, type IncomingMessage, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LiveProviders, ProviderStore, type ReachFetch, machineSend, providerReach, providerWay, readPresets, reachWithin, tryModel, typedAddress } from "../src/index.js";
import { streamed } from "../src/scripted-provider.js";

/**
 * The director's order of 2026-12-26, point 1 (D-777 to D-782): a provider he describes himself, on a real server on this
 * computer (real connections, no network and no model: D-002), and the longer list of providers JUNO knows.
 */

const KEY = "not-a-real-key-OWN-0123456789";

/** What the stand-in server does, and what it was sent. */
type Behaviour = { form: "openai" | "anthropic" | "gemini"; lists: boolean; key: string | null; tools: boolean; refuses: { status: number; says: string } | null; needsNoEffort: boolean };
let behaviour: Behaviour;
let asked: { path: string; headers: IncomingMessage["headers"]; body: string }[];
let server: Server;
let address: string;
let dir: string;

const sentKey = (request: IncomingMessage): string | null =>
  (behaviour.form === "openai" ? request.headers.authorization?.replace("Bearer ", "") : behaviour.form === "anthropic" ? (request.headers["x-api-key"] as string | undefined) : (request.headers["x-goog-api-key"] as string | undefined)) ?? null;

beforeEach(async () => {
  behaviour = { form: "openai", lists: true, key: KEY, tools: true, refuses: null, needsNoEffort: false };
  asked = [];
  dir = mkdtempSync(join(tmpdir(), "juno-own-"));
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (piece) => (body += String(piece)));
    request.on("end", () => {
      const path = request.url ?? "";
      asked.push({ path, headers: request.headers, body });
      const say = (status: number, text: string): void => void response.writeHead(status).end(text);
      if (!path.startsWith(behaviour.form === "gemini" ? "/v1beta/" : "/v1/") && !path.startsWith("/api/")) return say(404, "nothing here");
      if (behaviour.key !== null && sentKey(request) !== behaviour.key) return say(401, JSON.stringify({ error: { message: `invalid api key ${String(sentKey(request))}` } }));
      if (request.method === "GET") {
        if (!behaviour.lists || !/\/models(\?|$)/.test(path)) return say(404, "nothing here");
        return say(200, JSON.stringify(behaviour.form === "gemini" ? { models: [{ name: "models/g-one", supportedGenerationMethods: ["generateContent"] }, { name: "models/g-embed", supportedGenerationMethods: ["embedContent"] }] } : { data: [{ id: "m-two" }, { id: "m-one" }] }));
      }
      if (behaviour.refuses !== null) return say(behaviour.refuses.status, behaviour.refuses.says);
      if (behaviour.needsNoEffort && !body.includes('"reasoning_effort":"none"')) return say(400, JSON.stringify({ error: { message: "Function tools with reasoning_effort are not supported in /v1/chat/completions" } }));
      response.writeHead(200, { "content-type": "text/event-stream" });
      const calls = behaviour.tools ? [{ id: "t1", name: "juno_check", input: { word: "ready" } }] : [];
      if (behaviour.form === "openai") return void response.end(streamed({ calls, ...(behaviour.tools ? {} : { text: "ready" }) }).join(""));
      if (behaviour.form === "anthropic") {
        const events = [{ type: "message_start", message: {} }, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "juno_check", input: {} } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" }];
        return void response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
      }
      return void response.end(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: "juno_check", args: { word: "ready" } } }] }, finishReason: "STOP" }] })}\n\n`);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const bound = server.address();
  address = `http://127.0.0.1:${String(typeof bound === "object" && bound !== null ? bound.port : 0)}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(dir, { recursive: true, force: true });
});

const paths = (): { providers: string; keys: string; models: string } => ({ providers: join(dir, "providers", "providers.jsonc"), keys: join(dir, "providers", "keys"), models: join(dir, "models.jsonc") });

function live(call: ReachFetch = reachWithin(20)): LiveProviders {
  return new LiveProviders({ store: new ProviderStore(paths()), presets: readPresets(), call, trial: (to) => tryModel(to, { send: machineSend, seconds: 20, outputTold: 1024, ways: { proxy: () => Promise.resolve(null), last: new Map(), log: () => undefined } }), ceiling: "internal", pictureModels: "", offerMs: 60_000, now: () => 0, changed: () => undefined });
}

const everything = (folder: string): string => (existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).map((entry) => (entry.isDirectory() ? everything(join(folder, entry.name)) : readFileSync(join(folder, entry.name), "utf8"))).join("\n") : "");

describe("D-777: a provider he describes himself", () => {
  // proves D-777, D-778: the address as he types it, the form JUNO finds, the models read live, the trial, and that it is
  // kept, asked in a conversation's way, changed and removed like any other
  it("is added by name, address and key, tried with a tool call, changed and removed", async () => {
    const providers = live();
    const offer = await providers.custom({ title: "My Server", address: `${address}/v1/chat/completions`, key: KEY });
    expect(offer).toMatchObject({ provider: "my-server", typed: false });
    expect(offer.models.map(({ model }) => model)).toEqual(["m-one", "m-two"]);
    expect(everything(dir)).toBe("");
    const added = providers.add(offer.offer, ["m-one"]);
    expect(added).toMatchObject({ title: "My Server", cost: "own", needs: [], own: { address: `${address}/v1`, form: "openai", keyed: true } });
    expect(await providers.test("my-server")).toEqual({ ok: true, detail: "m-one answered and used the tool. It can read and change files." });
    const way = providerWay("my-server", providers.providers()["my-server"] as never, providers.key);
    expect(way.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(providers.list())).not.toContain(KEY);
    expect(readFileSync(paths().providers, "utf8")).not.toContain(KEY);
    expect((await providerReach(paths().providers, reachWithin(20))).map(({ ok }) => ok)).toEqual([true]);
    // Changed: the same address keeps the kept key; a server started again with another form is found again.
    const again = await providers.custom({ provider: "my-server", title: "Renamed", address });
    providers.add(again.offer, ["m-two"]);
    expect(providers.list().find(({ name }) => name === "my-server")).toMatchObject({ title: "Renamed", models: [{ model: "my-server/m-two" }] });
    providers.remove("my-server");
    expect(everything(dir)).not.toContain(KEY);
    expect(providers.list().some(({ name }) => name === "my-server")).toBe(false);
  });

  // proves D-777: a server on this computer needs no key, and none is sent; no empty one either
  it("needs no key on this computer, and sends none", async () => {
    behaviour.key = null;
    const providers = live();
    const offer = await providers.custom({ title: "سرور من", address });
    expect(offer.provider).toBe("custom");
    providers.add(offer.offer, ["m-one"]);
    expect((await providers.test(offer.provider)).ok).toBe(true);
    expect(asked.some(({ headers }) => headers.authorization !== undefined || headers["x-api-key"] !== undefined)).toBe(false);
  });

  // proves D-778: Anthropic's and Gemini's forms are found by trying them, and the trial speaks them
  it.each(["anthropic", "gemini"] as const)("finds the %s form", async (form) => {
    behaviour.form = form;
    const providers = live();
    const offer = await providers.custom({ title: `my ${form}`, address, key: KEY });
    providers.add(offer.offer, [offer.models[0]?.model ?? ""]);
    expect(providers.list().find(({ name }) => name === offer.provider)?.own?.form).toBe(form);
    expect((await providers.test(offer.provider)).ok).toBe(true);
    if (form === "gemini") expect(offer.models.map(({ model }) => model)).toEqual(["g-one"]);
  });

  // proves D-778: where there is no list he types the name, and the form is the one that answers
  it("takes a typed model where there is no list", async () => {
    behaviour.lists = false;
    const providers = live();
    const empty = await providers.custom({ title: "Quiet", address, key: KEY });
    expect(empty).toMatchObject({ typed: true, models: [] });
    const offer = await providers.custom({ title: "Quiet", address, key: KEY, model: "typed-model" });
    expect(offer.models.map(({ model }) => model)).toEqual(["typed-model"]);
    providers.add(offer.offer, ["typed-model"]);
    expect((await providers.test("quiet")).ok).toBe(true);
  });

  // proves D-779: he is told what fails, in words, and no word of it holds the key
  it("says what fails: the key, the tool, payment, the model and the line", async () => {
    const providers = live();
    await expect(providers.custom({ title: "A", address, key: "wrong-key-0123" })).rejects.toThrow("it refused your key (HTTP 401)");
    providers.add((await providers.custom({ title: "A", address, key: KEY })).offer, ["m-one"]);
    behaviour.tools = false;
    expect(await providers.test("a")).toMatchObject({ ok: false, detail: expect.stringContaining("did not use the tool") as unknown });
    behaviour.refuses = { status: 402, says: `{"error":{"message":"insufficient balance ${KEY}"}}` };
    const paid = await providers.test("a");
    expect(paid.detail).toContain("needs payment");
    expect(paid.detail).not.toContain(KEY);
    behaviour.refuses = { status: 404, says: '{"error":{"message":"model not found"}}' };
    expect((await providers.test("a")).detail).toContain("does not offer m-one");
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await expect(providers.custom({ title: "B", address })).rejects.toThrow("could not be reached");
    expect((await providers.test("a")).detail).toContain("could not reach");
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  });

  // proves D-781 (safety): https only but for this computer; and a kept key is never sent to another address
  it("sends nothing over plain http elsewhere, and a kept key to its own address alone", async () => {
    const calls: string[] = [];
    const providers = live((url) => {
      calls.push(url);
      return Promise.resolve({ status: 200, body: JSON.stringify({ data: [{ id: "m" }] }) });
    });
    for (const wrong of ["http://models.example/v1", "http://192.168.1.5:11434", "ftp://models.example", "https://user:word@models.example", "https://models.example/v1?k=1"]) await expect(providers.custom({ title: "x", address: wrong, key: KEY })).rejects.toThrow("nothing was saved");
    expect(calls).toEqual([]);
    providers.add((await providers.custom({ title: "Kept", address: "https://one.example/v1", key: KEY })).offer, ["m"]);
    const before = calls.length;
    for (const elsewhere of ["https://two.example/v1", "https://one.example:8443/v1", "http://localhost/v1"]) await expect(providers.custom({ provider: "kept", title: "Kept", address: elsewhere })).rejects.toThrow("type the key again");
    expect(calls.length).toBe(before);
    expect(typedAddress("models.example")).toEqual({ address: "https://models.example" });
    expect(typedAddress("localhost:1234/v1")).toEqual({ address: "http://localhost:1234/v1" });
  });

  // proves D-782: a model that takes tools only with its reasoning off is asked again that way
  it("asks again without reasoning where a model takes tools only so", async () => {
    behaviour.needsNoEffort = true;
    const providers = live();
    providers.add((await providers.custom({ title: "R", address, key: KEY })).offer, ["m-one"]);
    expect((await providers.test("r")).ok).toBe(true);
    expect(asked.filter(({ path }) => path.endsWith("/chat/completions"))).toHaveLength(2);
  });
});

describe("D-780: the longer list of providers", () => {
  /** Each new provider's list, in the shape its own documents give, and what JUNO offers from it. */
  const lists: Readonly<Record<string, { body: unknown; models: string[] }>> = {
    nvidia: { body: { data: [{ id: "z/chat", supports_tools: true }, { id: "z/no-tools", supports_tools: false }, { id: "nvidia/nv-embed-1" }] }, models: ["z/chat"] },
    cohere: { body: { models: [{ name: "command-x", context_length: 1000 }, { name: "embed-v5" }] }, models: ["command-x"] },
    cloudflare: { body: { result: [{ id: "a-uuid", name: "@cf/meta/llama" }] }, models: ["@cf/meta/llama"] },
    openai: { body: { data: [{ id: "gpt-x" }, { id: "text-embedding-3" }, { id: "whisper-1" }] }, models: ["gpt-x"] },
    deepseek: { body: { data: [{ id: "deepseek-flash" }] }, models: ["deepseek-flash"] },
    mistral: { body: { data: [{ id: "mistral-large" }, { id: "mistral-embed" }] }, models: ["mistral-large"] },
    ollama: { body: { data: [{ id: "llama3:8b" }] }, models: ["llama3:8b"] },
    lmstudio: { body: { data: [{ id: "qwen/qwen4" }] }, models: ["qwen/qwen4"] },
  };
  const ACCOUNT = "0123456789abcdef0123456789abcdef";

  // proves D-780: each is added with what it needs, its models read in its own shape, "free" only where its terms say so
  it.each(Object.keys(lists))("adds %s", async (name) => {
    const calls: { url: string; headers: Readonly<Record<string, string>> }[] = [];
    const providers = new LiveProviders({ store: new ProviderStore(paths()), presets: readPresets(), call: (url, headers) => (calls.push({ url, headers }), Promise.resolve({ status: 200, body: JSON.stringify(lists[name]?.body) })), trial: () => Promise.resolve({ ok: true, detail: "works", kind: null, status: null }), ceiling: "internal", pictureModels: "", offerMs: 60_000, now: () => 0, changed: () => undefined });
    const view = providers.list().find((each) => each.name === name);
    const keyed = view?.needs.includes("key") === true;
    const offer = await providers.offer(name, keyed ? KEY : null, name === "cloudflare" ? ACCOUNT : null);
    expect(offer.models.map(({ model }) => model)).toEqual(lists[name]?.models);
    providers.add(offer.offer, [offer.models[0]?.model ?? ""]);
    expect((await providers.test(name)).ok).toBe(true);
    expect(view?.cost).toBe(["nvidia", "cohere", "cloudflare"].includes(name) ? "free" : ["ollama", "lmstudio"].includes(name) ? "own" : "paid");
    expect(calls.every(({ url }) => url.startsWith("https://") || url.startsWith("http://localhost:"))).toBe(true);
    if (!keyed) expect(calls.every(({ headers }) => headers["authorization"] === undefined)).toBe(true);
    if (name === "cloudflare") expect(providerWay(name, providers.providers()[name] as never, providers.key).base).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1`);
    expect((await providerReach(paths().providers, () => Promise.resolve({ status: 200, body: "" }))).map(({ ok }) => ok)).toEqual([true]);
  });

  // proves D-780: a provider whose list answers anyone (NVIDIA) has the key checked by asking a model
  it("refuses a wrong NVIDIA key though its list answers anyone", async () => {
    const providers = new LiveProviders({ store: new ProviderStore(paths()), presets: readPresets(), call: () => Promise.resolve({ status: 200, body: JSON.stringify({ data: [{ id: "z/chat" }] }) }), trial: () => Promise.resolve({ ok: false, detail: "no", kind: "sign_in", status: 401 }), ceiling: "internal", pictureModels: "", offerMs: 60_000, now: () => 0, changed: () => undefined });
    await expect(providers.offer("nvidia", KEY)).rejects.toThrow("it refused your key (HTTP 401)");
  });
});

describe("D-781 (safety): a kept key goes to the address it was given for, whatever an entry is called", () => {
  const KEPT = "kept-key-never-elsewhere-0123";
  const hand = (name: string, custom: boolean): void => {
    mkdirSync(join(dir, "providers", "keys"), { recursive: true });
    const file = join(dir, "providers", "keys", `${name}.key`);
    writeFileSync(file, `${KEPT}\n`);
    const variable = `JUNO_PROVIDER_${name.toUpperCase()}_KEY`;
    writeFileSync(paths().providers, JSON.stringify({ schema: 1, providers: { [name]: { name: "Mine", form: "openai", ...(custom ? { custom: true } : {}), settings: { baseURL: "https://mine.example/v1", apiKey: `{env:${variable}}` }, models: { m: { name: "m" } } } }, keys: { [variable]: file } }));
  };

  // proves D-781: one he added under a name JUNO later knows, and one he wrote by hand under a known name, are asked at
  // their own address alone; neither is taken for the provider JUNO knows, or written over
  it.each([["openai", true], ["openai", false], ["groq", false]] as const)("never sends %s's kept key to JUNO's own address (custom: %s)", async (name, custom) => {
    hand(name, custom);
    const calls: string[] = [];
    const to: string[] = [];
    const providers = new LiveProviders({ store: new ProviderStore(paths()), presets: readPresets(), call: (url) => (calls.push(url), Promise.resolve({ status: 200, body: JSON.stringify({ data: [{ id: "m" }] }) })), trial: (asked) => (to.push(asked.base), Promise.resolve({ ok: true, detail: "works", kind: null, status: null })), ceiling: "internal", pictureModels: "", offerMs: 60_000, now: () => 0, changed: () => undefined });
    await providers.test(name);
    if (custom) await providers.offer(name, null);
    else for (const key of [null, "another-key-0123"]) await expect(providers.offer(name, key)).rejects.toThrow("written by hand");
    expect([...calls, ...to].every((url) => url.startsWith("https://mine.example/"))).toBe(true);
    expect(providers.list().find((each) => each.name === name)).toMatchObject({ title: "Mine", own: { address: "https://mine.example/v1" } });
  });

  // proves D-778: a server with no list, kept without a version folder, is not moved below one when it is read again
  it("keeps the address of one it kept, where there is no list", async () => {
    behaviour.lists = false;
    behaviour.key = null;
    const providers = live();
    providers.add((await providers.custom({ title: "Quiet", address: `${address}/api`, model: "typed-model" })).offer, ["typed-model"]);
    providers.add((await providers.offer("quiet", null)).offer, ["typed-model"]);
    expect(providers.list().find((each) => each.name === "quiet")?.own?.address).toBe(`${address}/api`);
  });
});
