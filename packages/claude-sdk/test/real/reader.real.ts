import { mkdirSync } from "node:fs";
import { createServer } from "node:https";
import { type AddressInfo, BlockList, connect } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { beforeAll, describe, expect, it } from "vitest";
import { ownCertificate } from "../../../engine/test/index.js";
import { type FetchPage, type PageReader, pageFetcher } from "../../../engine/src/index.js";
import type { EngineHostContext, EngineHostModule } from "../../../mediated/src/index.js";
import { platform } from "../../../platform/src/index.js";
import { sshsigSign } from "../../../enforcement/src/index.js";
import { TEST_OPERATOR_KEY } from "../../../enforcement/test/index.js";
import { HostingWorld, decisions, ok, realMachine, signProject } from "../../../runner/test/index.js";
import { CLAUDE_SDK_PROVIDER, ENGINE_PARAMETERS, hostEngine } from "../../src/index.js";
import { MessagesServer, type ModelRequest, textOf } from "./messages-server.js";

/**
 * The director's order of 2026-12-26, point 5 (D-798), with the real Claude Code: it is offered JUNO's page reader, the
 * address it asks for is held for the operator as any web address is, and once allowed the real Blood Browser reads it
 * in a box of its own. The model is scripted (D-002). The reader is an optional package, so it is loaded by name.
 */
const given = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set: run this through scripts/rootless/real-programs.sh`);
  return value;
};
const READER = "../../../reader/src/index.js";
const URL_READ = "https://page.test/";
type Reader = {
  readonly bloodDriver: (options: Record<string, unknown>, unavailable: string | null, say: (key: string) => string) => unknown;
  readonly bloodProgram: () => unknown;
  readonly pageReader: (options: Record<string, unknown>) => PageReader;
};
const reader = (await import(READER).catch(() => null)) as Reader | null;

beforeAll(() => realMachine());

// A box of the system's own holds the browser; where JUNO has accounts of its own there is none, and no reader.
describe.skipIf(platform().accounts.separate || reader === null || reader.bloodProgram() === null)("point 5: the page reader with the real Claude Code (D-798)", () => {
  it("holds the address for him as any web address, then reads the page with its script run", async () => {
    if (reader === null) return;
    const { key, cert } = ownCertificate(["page.test"]);
    const page = createServer({ key, cert }, (_request, response) => void response.writeHead(200, { "content-type": "text/html" }).end("<h1>before</h1><script>document.querySelector('h1').textContent='the script ran'</script>"));
    await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve));
    const { port } = page.address() as AddressInfo;
    const free = new BlockList();
    const own = pageFetcher(free, cert);
    const fetch: FetchPage = (url, limits) => own(url.replace("https://page.test/", `https://localhost:${String(port)}/`), limits);
    const call = { call: { name: "mcp__juno_reader__ReadPage", input: { urls: [URL_READ] } } };
    const server = await MessagesServer.open(Number(given("JUNO_REAL_MODEL_PORT")), [call, call, { text: "It says the script ran." }]);
    const requests: ModelRequest[] = [];
    server.onRequest = (request) => void requests.push(request);
    const world = new HostingWorld();
    const settings = { sdk: given("JUNO_REAL_CLAUDE_SDK"), program: given("JUNO_REAL_CLAUDE"), ...(process.env["JUNO_REAL_CLAUDE_HOME"] === undefined ? {} : { home: process.env["JUNO_REAL_CLAUDE_HOME"] }) };
    const module: EngineHostModule = {
      ENGINE_PARAMETERS,
      hostEngine: (context: EngineHostContext) => {
        const { launcher } = context;
        const driver = reader.bloodDriver({ launcher, boxes: context.boxes, parameters: context.parameters, door: { own: free, services: { "page.test": () => connect(port, "127.0.0.1") } }, more: ["--insecure"] }, null, (word) => word);
        const atItsAddress: EngineHostContext["launcher"] = { account: launcher.account, boxed: true, holds: launcher.holds, launch: (launch) => {
          const { confines } = launch;
          return confines?.address == null ? launcher.launch(launch) : launcher.launch({ ...launch, env: { ...launch.env, ANTHROPIC_BASE_URL: "JUNO_ADDRESS" }, confines: { ...confines, address: server.inFrontOf(confines.address) } });
        } };
        return hostEngine({ ...context, launcher: atItsAddress, reader: reader.pageReader({ driver, parameters: context.parameters, fetch }) });
      },
    };
    try {
      const project = join(world.dir, "work", "app");
      mkdirSync(project, { recursive: true });
      expect(await world.serving(world.enginesFile({ "claude-sdk": settings }), async (client) => {
        await signProject(client, { name: "app", path: project, trust: "build" });
        const { id: session } = await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: "claude-sdk", model: CLAUDE_SDK_PROVIDER });
        expect(await ok(client, "sessions.send", { session, text: "What does the page say?" }), world.said.join("")).toMatchObject({ state: "parked" });
        expect(await ok(client, "sessions.show", { session })).toMatchObject({ fix: { what: "address", value: URL_READ, once: true } });
        const draft = await ok<{ draft: string; signing_bytes: string; grant: { id: string } }>(client, "tools.draft_call", { session });
        await ok(client, "grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
        expect(await ok(client, "queue.decide", { session, decision: "resume", grants: [draft.grant.id] }), world.said.join("")).toMatchObject({ state: "ended" });
        expect((await decisions(client, session)).filter((each) => each.startsWith("cc.webfetch"))).toEqual(["cc.webfetch:park", "cc.webfetch:allow"]);
        expect(textOf(requests.at(-1)?.messages.at(-1)?.content), world.said.join("")).toContain("the script ran");
      }, () => Promise.resolve(module)), world.said.join("")).toBe(0);
    } finally {
      server.close();
      await world.close();
      await new Promise((resolve) => page.close(resolve));
    }
  }, 300_000);
});
