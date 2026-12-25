import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { type Server, createServer } from "node:https";
import { type AddressInfo, BlockList } from "node:net";
import { duplexPair } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ToolServer } from "../src/tool-server.js";
import { pageFetcher } from "../src/web.js";

/** Phase 3A Increment 3A.9 (D-757 item 3): the real page reader, against a real server with TLS on this machine. */

const der = (tag: number, ...parts: readonly Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const { length } = body;
  return Buffer.concat([Buffer.from(length < 128 ? [tag, length] : length < 256 ? [tag, 0x81, length] : [tag, 0x82, length >> 8, length & 255]), body]);
};
/** A certificate this run makes for itself, for this machine's own names: no key ever lies in the repository. */
function ownCertificate(): { readonly key: string; readonly cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const oid = (...bytes: readonly number[]): Buffer => der(6, Buffer.from(bytes));
  const how = der(0x30, oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2));
  const name = der(0x30, der(0x31, der(0x30, oid(0x55, 4, 3), der(12, Buffer.from("a test of JUNO")))));
  const time = (text: string): Buffer => der(0x18, Buffer.from(text));
  const names = der(0x30, oid(0x55, 0x1d, 0x11), der(4, der(0x30, der(0x82, Buffer.from("localhost")), der(0x87, Buffer.from([127, 0, 0, 1])))));
  const said = der(0x30, der(0xa0, der(2, Buffer.from([2]))), der(2, Buffer.from([1])), how, name, der(0x30, time("20200101000000Z"), time("20900101000000Z")), name, publicKey.export({ type: "spki", format: "der" }), der(0xa3, der(0x30, names)));
  const whole = der(0x30, said, how, der(3, Buffer.from([0]), sign("sha256", said, createPrivateKey(privateKey.export({ type: "pkcs8", format: "pem" })))));
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), cert: `-----BEGIN CERTIFICATE-----\n${whole.toString("base64")}\n-----END CERTIFICATE-----\n` };
}

const { key, cert } = ownCertificate();
const limits = { bytes: 1_000, seconds: 60, signal: new AbortController().signal };
const asked: string[] = [];
let server: Server;
let port: number;

beforeAll(async () => {
  server = createServer({ key, cert }, (request, response) => {
    asked.push(request.url ?? "");
    if (request.url === "/on") response.writeHead(302, { location: "/elsewhere" }).end();
    else if (request.url === "/other") response.writeHead(101, { connection: "upgrade", upgrade: "other" }).end();
    else response.writeHead(200, { "content-type": "text/plain" }).end("a page of this machine");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  ({ port } = server.address() as AddressInfo);
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

describe("3A.9: a page is read from the internet, and from nowhere nearer (D-757 item 3)", () => {
  // proves D-757 item 3: no address of this machine is connected to, by its number or by a name that leads there
  it("connects to nothing on this computer or its own network", async () => {
    asked.length = 0;
    for (const host of ["127.0.0.1", "localhost", "[::1]", "[::ffff:127.0.0.1]"]) await expect(pageFetcher(undefined, cert)(`https://${host}:${String(port)}/`, limits), host).rejects.toThrow(/an address of this computer or its own network/);
    expect(asked).toEqual([]);
  });

  // proves the test above: where the network is allowed, the very same addresses answer; a server nobody signed for does not
  it("reads what it may, and only from who the address names", async () => {
    const free = new BlockList();
    for (const host of ["127.0.0.1", "localhost"]) expect(await pageFetcher(free, cert)(`https://${host}:${String(port)}/`, limits)).toMatchObject({ status: 200, moved: null, bytes: Buffer.from("a page of this machine") });
    await expect(pageFetcher(free)(`https://localhost:${String(port)}/`, limits)).rejects.toThrow(/certificate/);
    await expect(pageFetcher(free, cert)(`http://localhost:${String(port)}/`, limits)).rejects.toThrow(/https/);
  });

  // proves D-757 item 3: the kernel judged one address, so an address it leads on to is told, and not asked
  it("follows no page to another address", async () => {
    asked.length = 0;
    expect(await pageFetcher(new BlockList(), cert)(`https://localhost:${String(port)}/on`, limits)).toMatchObject({ status: 302, moved: `https://localhost:${String(port)}/elsewhere` });
    expect(asked).toEqual(["/on"]);
  });

  // proves D-757 item 3: a server that turns to another protocol ends the read, so a stop never waits for it
  it("ends where a server gives no answer but another protocol", async () => {
    await expect(pageFetcher(new BlockList(), cert)(`https://localhost:${String(port)}/other`, limits)).rejects.toThrow(/without an answer/);
  });
});

describe("3A.9: a stop waits for no tool server (D-757 item 5)", () => {
  it("ends a call the server never answers, and tells the server", async () => {
    const [ours, theirs] = duplexPair();
    const said: { method?: string; params?: unknown }[] = [];
    const cancelled = new Promise<void>((resolve) => {
      theirs.on("data", (bytes: Buffer) => {
        for (const line of bytes.toString("utf8").trim().split("\n")) {
          const message = JSON.parse(line) as { id?: number; method?: string; params?: unknown };
          said.push(message);
          if (message.method === "notifications/cancelled") resolve();
          if (message.method === "initialize") theirs.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} })}\n`);
          if (message.method === "tools/list") theirs.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "slow", inputSchema: {} }] } })}\n`);
        }
      });
    });
    const tools = await ToolServer.open("own", ours);
    const stop = new AbortController();
    const call = tools.call("mcp__own__slow", {}, stop.signal);
    stop.abort();
    await expect(call).rejects.toThrow("stopped");
    await cancelled;
    expect(said.at(-1)).toMatchObject({ method: "notifications/cancelled", params: { requestId: 3 } });
    tools.close();
  });
});
