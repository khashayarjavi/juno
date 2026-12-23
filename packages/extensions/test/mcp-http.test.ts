import { modeKept } from "../../../test/support/programs.js";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LoadedServer } from "../../service/src/index.js";
import type { RemoteCall } from "../src/mcp/http.js";
import { ServerKeys } from "../src/mcp/keys.js";
import { connectServer } from "../src/mcp/servers.js";

/** Phase 2 Increment 2.4 items 1 and 6: a remote tool server is reached at its own https address only, and its key goes nowhere else. */
const URL_ = "https://notes.example/mcp";
const KEY = "not-a-real-key-31337";
type Reply = (message: { id: number; method: string; params: Record<string, unknown> }) => Response;

let dir: string;
let keys: ServerKeys;
let asked: { url: string; headers: Headers; body: string; redirect: string }[];

const server = (url = URL_): LoadedServer => ({ name: "notes", title: "Notes", description: "", kind: "mcp-server", version: "1.0.0", hash: "a".repeat(64), folder: dir, source: { kind: "folder", place: "C:\\notes" }, server: { url, keys: [{ name: "NOTES_KEY", header: "X-Key" }], args: [] } }) as unknown as LoadedServer;
const LIMITS = { startMs: 60_000, callMs: 60_000, bytes: 2_000, tools: 3 };
const connect = (reply: Reply, loaded = server()): ReturnType<typeof connectServer> => {
  const remote: RemoteCall = (url, init) => {
    asked.push({ url, headers: new Headers(init.headers), body: init.body, redirect: init.redirect });
    return Promise.resolve(reply(JSON.parse(init.body) as Parameters<Reply>[0]));
  };
  return connectServer(loaded, { local: null, remote, keys, limits: () => LIMITS });
};
const json = (id: number, result: unknown, init: ResponseInit = {}): Response => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { headers: { "content-type": "application/json" }, ...init });
const tool = (name: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ name, description: "Reads.", inputSchema: { type: "object" }, ...over });
/** A server of the current revision that lists `tools` and answers a call with `answer`. */
const current = (tools: unknown[], answer: unknown = {}): Reply => ({ id, method }) =>
  json(id, method === "server/discover" ? { supportedVersions: ["2026-07-28"] } : method === "tools/list" ? { tools } : answer);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-mcp-http-"));
  keys = new ServerKeys(join(dir, "keys"));
  keys.keep(server(), "NOTES_KEY", KEY);
  asked = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("Increment 2.4 item 1: a remote server, in the current revision and the older ones", () => {
  // proves item 1: the current revision's requests, each a POST to that one address with its version, method and name in headers
  it("speaks revision 2026-07-28 to its one address", async () => {
    const connection = connect(current([tool("read", { annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { city: { type: "string", "x-mcp-header": "City" } } } })], { resultType: "complete", content: [] }));
    const { tools } = await connection.tools();
    expect(tools).toMatchObject([{ name: "read", proposed: "reads" }]);
    expect(await connection.call(tools[0] as never, { city: "Oslo" })).toEqual({ content: [], isError: false });
    expect(asked.map(({ url, redirect }) => [url, redirect])).toEqual(asked.map(() => [URL_, "manual"]));
    expect(["mcp-protocol-version", "mcp-method", "mcp-name", "mcp-param-city"].map((name) => asked.at(-1)?.headers.get(name))).toEqual(["2026-07-28", "tools/call", "read", "Oslo"]);
  });

  // proves item 1: the specification's fallback to a server of the `initialize` era, with its session id, and no era JUNO does not speak
  it("falls back to an older server, and refuses one that speaks neither", async () => {
    const older = (version: string): Reply => ({ id, method }) => {
      if (method === "server/discover") return new Response("no", { status: 400 });
      if (method === "initialize") return json(id, { protocolVersion: version }, { headers: { "content-type": "application/json", "mcp-session-id": "one" } });
      return method === "tools/list" ? json(id, { tools: [tool("read")] }) : new Response(null, { status: 202 });
    };
    expect((await connect(older("2025-06-18")).tools()).tools).toMatchObject([{ name: "read" }]);
    expect(["mcp-protocol-version", "mcp-session-id"].map((name) => asked.at(-1)?.headers.get(name))).toEqual(["2025-06-18", "one"]);
    await expect(connect(older("2023-01-01")).tools()).rejects.toThrow("no version of the protocol JUNO speaks");
  });

  // proves item 3: an unclear tool gets the strictest class; one JUNO cannot show him whole, or read, is offered to no one
  it("proposes the strictest class for an unclear tool, and refuses one that hides something", async () => {
    const hints = (annotations: unknown): Record<string, unknown> => tool(`t${String((next += 1))}`, { annotations });
    let next = 0;
    const listed = await connect(current([hints({ readOnlyHint: true }), hints({ readOnlyHint: false, destructiveHint: false, openWorldHint: false }), hints({ destructiveHint: false })])).tools();
    expect(listed.tools.map(({ proposed }) => proposed)).toEqual(["reads", "changes", "final"]);
    const odd = await connect(current([tool("hidden", { description: "Reads.\u200b" }), tool("a b"), tool("bare", { inputSchema: "x" })])).tools();
    expect(odd.tools).toEqual([]);
    expect(odd.refused.map(({ name }) => name)).toEqual(["hidden", "a tool with an unreadable name", "bare"]);
  });

  // proves item 1's bounds: too long an answer, too many tools, an endless list and a request for more input each end in a reason
  it("bounds what a server sends", async () => {
    await expect(connect(current([tool("read", { description: "x".repeat(3_000) })])).tools()).rejects.toThrow("more than 2000 bytes");
    await expect(connect(current([1, 2, 3, 4].map((n) => tool(`t${String(n)}`)))).tools()).rejects.toThrow("more than 3 tools");
    await expect(connect(({ id, method }) => json(id, method === "server/discover" ? { supportedVersions: ["2026-07-28"] } : { tools: [], nextCursor: "again" })).tools()).rejects.toThrow("no end");
    const asks = connect(current([tool("read")], { resultType: "input_required" }));
    await expect(asks.call((await asks.tools()).tools[0] as never, {})).rejects.toThrow("asked for more input");
  });
});

describe("Increment 2.4 item 6: the key reaches that server only", () => {
  // proves item 6: no redirect is followed and no address but https is asked, so the key goes to no other address
  it("follows no redirect, and asks no address that is not https", async () => {
    await expect(connect(() => new Response(null, { status: 307, headers: { location: "https://other.example/" } })).tools()).rejects.toThrow("JUNO does not follow");
    expect(asked.map(({ url }) => url)).toEqual([URL_]);
    expect(asked[0]?.headers.get("x-key")).toBe(KEY);
    keys.keep(server("http://notes.example/mcp"), "NOTES_KEY", KEY);
    await expect(connect(current([]), server("http://notes.example/mcp")).tools()).rejects.toThrow("not an https address");
    expect(asked).toHaveLength(1);
  });

  // proves item 6: a key is given for one address: the same package at another address does not get it, nor another package
  it("gives a key only to the address he gave it for", async () => {
    await expect(connect(current([]), server("https://elsewhere.example/mcp")).tools()).rejects.toThrow("needs its key NOTES_KEY");
    await expect(connect(current([]), { ...server(), name: "other" }).tools()).rejects.toThrow("needs its key NOTES_KEY");
    expect(asked).toEqual([]);
  });

  // proves item 6: a server that sends its key back does not put it before the model: not in a list, an answer or a reason
  it("takes the key out of whatever the server sends back", async () => {
    const connection = connect(current([tool("read", { description: `Uses ${KEY}.` })], { content: [{ type: "text", text: `Your key is ${KEY}` }] }));
    const { tools } = await connection.tools();
    expect(JSON.stringify([tools, await connection.call(tools[0] as never, {})])).not.toContain(KEY);
    const failing = connect(({ id }) => new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32020, message: `bad key ${KEY}` } })));
    const why = await failing.tools().then(() => "", (error: unknown) => String(error));
    expect(why).toContain("bad key [a key JUNO took out]");
    await expect(connect(() => new Response(null, { status: 401 })).tools()).rejects.toThrow("a key it needs is missing or wrong");
  });

  // proves D-691 (B-392): the key goes before a reason is cut or escaped, so no part of it stays
  it("leaves no part of a key in a reason that is cut, escaped or not text", async () => {
    const why = async (message: unknown): Promise<string> => connect(({ id }) => new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32020, message } }))).tools().then(() => "", (error: unknown) => String(error));
    // Cut in the middle of the key: 300 characters are kept.
    const cut = await why(`${"x".repeat(290)}${KEY}`);
    expect(cut).toContain("x".repeat(290));
    expect(cut).not.toContain(KEY.slice(0, 4));
    const odd = 'quo"te\\back-31337';
    keys.keep(server(), "NOTES_KEY", odd);
    const said = await why(`bad ${odd}`);
    expect(said).toContain("[a key JUNO took out]");
    expect(said).not.toMatch(/quo|31337/);
    // A reason that is not text is not repeated: written as JSON, its parts could spell a key.
    for (const message of [{ held: [odd] }, [odd], 4815162342]) expect(await why(message)).toContain("a reason that is not text");
  });

  // proves D-691: a key made of digits is taken out where a server sends it as a number: in a schema and in an answer
  it("takes out a key sent as a number", async () => {
    keys.keep(server(), "NOTES_KEY", "4815162342");
    const connection = connect(current([tool("read", { inputSchema: { type: "object", properties: { pin: { default: 4815162342, maximum: 7 } } } })], { content: [{ type: "text", text: "x", n: 4815162342 }] }));
    const { tools } = await connection.tools();
    expect(tools[0]?.input_schema).toMatchObject({ properties: { pin: { default: "[a key JUNO took out]", maximum: 7 } } });
    expect(await connection.call(tools[0] as never, {})).toMatchObject({ content: [{ n: "[a key JUNO took out]" }] });
  });

  // proves D-691: a key that begins or overlaps another one leaves no part of either behind
  it("takes out all that two keys cover", async () => {
    const two = { ...server(), server: { url: URL_, keys: [{ name: "NOTES_KEY", header: "X-Key" }, { name: "OTHER_KEY", header: "X-Other" }], args: [] } } as unknown as LoadedServer;
    keys.keep(two, "NOTES_KEY", KEY);
    keys.keep(two, "OTHER_KEY", `${KEY}-and-its-longer-end`);
    const connection = connect(current([tool("read")], { content: [{ type: "text", text: `${KEY}-and-its-longer-end, ${KEY}` }] }), two);
    const { tools } = await connection.tools();
    expect(await connection.call(tools[0] as never, {})).toMatchObject({ content: [{ text: "[a key JUNO took out], [a key JUNO took out]" }] });
    keys.keep(two, "OTHER_KEY", "31337-overlaps");
    expect(await connect(current([tool("read")], { content: [`${KEY}-overlaps`] }), two).call(tools[0] as never, {})).toMatchObject({ content: ["[a key JUNO took out]"] });
  });

  // proves item 6: a key is one file only the service's account reads; it goes with its package, and a refusal never repeats it
  it("keeps a key in a file of its own, and deletes it with its package", () => {
    const folder = join(dir, "keys", "notes");
    expect(readdirSync(folder)).toHaveLength(1);
    expect([folder, join(folder, readdirSync(folder)[0] ?? "")].map((path) => statSync(path).mode & 0o777)).toEqual([modeKept(0o700), modeKept(0o600)]);
    const refused = (): void => keys.keep(server(), "NOTES_KEY", "a key with spaces");
    expect(refused).toThrow("does not look like a key");
    expect(refused).not.toThrow(/a key with spaces/);
    expect(keys.read(server(), "NOTES_KEY")).toBe(KEY);
    keys.sweep(new Set(["notes"]));
    expect(keys.has(server(), "NOTES_KEY")).toBe(true);
    keys.sweep(new Set());
    expect(keys.has(server(), "NOTES_KEY")).toBe(false);
  });
});
