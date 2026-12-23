import { type IncomingHttpHeaders, type Server, createServer, request } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { GatewayError, ProviderGateway, gatewayProviders, gatewayRoutes } from "../src/index.js";

/**
 * D-511 (R2; Phase 1 Increment 1.1 item 2): engine open's provider gateway. OpenCode runs as the agent account, so it
 * gets a token in place of each provider key; the gateway, in the service, puts the key back only on a request that
 * carries that provider's token, and passes it to the provider's own address. The provider here is a stand-in on the
 * loopback address that records what it was sent.
 */

type Seen = { readonly method: string; readonly url: string; readonly headers: IncomingHttpHeaders; readonly body: string };
const servers: Server[] = [];
const gateways: ProviderGateway[] = [];

afterEach(async () => {
  for (const gateway of gateways.splice(0)) await gateway.close();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function upstream(): Promise<{ readonly url: string; readonly seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({ method: request.method ?? "", url: request.url ?? "", headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: one\n\n");
      response.end("data: [DONE]\n\n");
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("no address");
  return { url: `http://127.0.0.1:${String(address.port)}/v1`, seen };
}

const KEY = "the-operators-key-stand-in";

describe("D-511: engine open's provider gateway", () => {
  // proves D-511: a provider that names a key goes through the gateway: OpenCode's settings hold the gateway's address
  // and a fresh token, never the key; the provider gets the key in the token's place, on its own address and path
  it("gives OpenCode a token, and the provider the key, on the provider's own address", async () => {
    const provider = await upstream();
    const providers = { live: { package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: provider.url, apiKey: "{env:LIVE_KEY}", headers: { "x-extra": "Bearer {env:LIVE_KEY}" } }, models: { m: {} } }, local: { settings: { baseURL: "http://127.0.0.1:1/v1" }, models: { m: {} } } };
    const routes = gatewayRoutes(providers, (name) => (name === "LIVE_KEY" ? KEY : undefined));
    expect([...routes.keys()]).toEqual(["live"]);
    const gateway = await ProviderGateway.open(new Map([...routes].map(([id, routed]) => [id, routed.route])));
    gateways.push(gateway);
    const given = gatewayProviders(providers, routes, gateway.address);
    expect(given["local"]).toBe(providers.local);
    const settings = given["live"]?.settings as { baseURL: string; apiKey: string; headers: { "x-extra": string } };
    expect(settings.baseURL).toBe(`${gateway.address}/live`);
    expect(settings.apiKey).toMatch(/^juno-gateway-[0-9a-f]{48}$/);
    expect(settings.headers["x-extra"]).toBe(`Bearer ${settings.apiKey}`);
    expect(JSON.stringify(given)).not.toContain(KEY);

    const answer = await fetch(`${settings.baseURL}/chat/completions?x=1`, { method: "POST", headers: { authorization: `Bearer ${settings.apiKey}`, "content-type": "application/json" }, body: JSON.stringify({ model: "m" }) });
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe("data: one\n\ndata: [DONE]\n\n");
    expect(provider.seen).toHaveLength(1);
    expect(provider.seen[0]).toMatchObject({ method: "POST", url: "/v1/chat/completions?x=1", body: JSON.stringify({ model: "m" }) });
    expect(provider.seen[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(provider.seen[0]?.headers)).not.toContain("juno-gateway-");
  });

  // proves D-511: the key is used only for a request that carries the provider's token; any other is refused before
  // anything reaches the provider, and a provider the gateway does not route is unknown
  it("refuses a request without the provider's token, and an unknown provider", async () => {
    const provider = await upstream();
    const routes = gatewayRoutes({ live: { settings: { baseURL: provider.url, apiKey: "{env:LIVE_KEY}" } }, other: { settings: { baseURL: provider.url, apiKey: "{env:OTHER_KEY}" } } }, () => KEY);
    const gateway = await ProviderGateway.open(new Map([...routes].map(([id, routed]) => [id, routed.route])));
    gateways.push(gateway);
    const otherToken = routes.get("other")?.tokens.get("OTHER_KEY") ?? "";
    expect((await fetch(`${gateway.address}/live/chat/completions`, { headers: { authorization: "Bearer guessed" } })).status).toBe(403);
    // Another provider's token is not this provider's.
    expect((await fetch(`${gateway.address}/live/chat/completions`, { headers: { authorization: `Bearer ${otherToken}` } })).status).toBe(403);
    expect((await fetch(`${gateway.address}/nobody/chat/completions`, { headers: { authorization: `Bearer ${otherToken}` } })).status).toBe(404);
    expect(provider.seen).toEqual([]);
  });

  // proves D-701: a request whose address is none is refused, and the gateway goes on: an error thrown there would end JUNO's service
  it("refuses what is no address, and goes on", async () => {
    const provider = await upstream();
    const routes = gatewayRoutes({ live: { settings: { baseURL: provider.url, apiKey: "{env:LIVE_KEY}" } } }, () => KEY);
    const gateway = await ProviderGateway.open(new Map([...routes].map(([id, routed]) => [id, routed.route])));
    gateways.push(gateway);
    const status = (path: string): Promise<number | undefined> =>
      new Promise((resolve, reject) => {
        request(gateway.address, { path, headers: { authorization: `Bearer ${routes.get("live")?.tokens.get("LIVE_KEY") ?? ""}` } }, (answer) => {
          answer.resume();
          resolve(answer.statusCode);
        }).on("error", reject).end();
      });
    expect(await status("//")).toBe(400);
    expect(await status("http://[")).toBe(400);
    expect(await status("/live/models")).toBe(200);
  });

  // proves D-701: an answer that is none ends that request, not JUNO's service
  it("goes on after a provider's answer with no real status", async () => {
    const odd = createNetServer((socket) => void socket.on("error", () => undefined).once("data", () => socket.end("HTTP/1.1 099 odd\r\ncontent-length: 0\r\n\r\n")));
    await new Promise<void>((resolve) => odd.listen(0, "127.0.0.1", () => resolve()));
    try {
      const routes = gatewayRoutes({ live: { settings: { baseURL: `http://127.0.0.1:${String((odd.address() as AddressInfo).port)}/v1`, apiKey: "{env:LIVE_KEY}" } } }, () => KEY);
      const gateway = await ProviderGateway.open(new Map([...routes].map(([id, routed]) => [id, routed.route])));
      gateways.push(gateway);
      const headers = { authorization: `Bearer ${routes.get("live")?.tokens.get("LIVE_KEY") ?? ""}` };
      for (let turn = 0; turn < 2; turn += 1) expect((await fetch(`${gateway.address}/live/models`, { headers })).status).toBe(502);
    } finally {
      await new Promise<void>((resolve) => odd.close(() => resolve()));
    }
  });

  // proves D-511 (fail closed): a provider that names a key and cannot be routed, or whose key is not set, is refused
  it("refuses a provider it cannot route, and a key that is not set", () => {
    expect(() => gatewayRoutes({ p: { settings: { apiKey: "{env:K}" } } }, () => KEY)).toThrow(GatewayError);
    expect(() => gatewayRoutes({ p: { settings: { baseURL: "https://{env:K}.example/v1", apiKey: "{env:K}" } } }, () => KEY)).toThrow(/naming no key/);
    expect(() => gatewayRoutes({ p: { settings: { baseURL: "ftp://example/v1", apiKey: "{env:K}" } } }, () => KEY)).toThrow(/plain http or https/);
    expect(() => gatewayRoutes({ p: { settings: { baseURL: "https://user:pw@example/v1", apiKey: "{env:K}" } } }, () => KEY)).toThrow(/plain http or https/);
    expect(() => gatewayRoutes({ p: { settings: { baseURL: "https://example/v1", apiKey: "{env:K}" } } }, () => undefined)).toThrow(/K is not set/);
  });
});
