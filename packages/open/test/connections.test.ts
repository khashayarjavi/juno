import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sharedSources } from "../../../test/support/shared-sources.js";

/**
 * D-503: engine open talks to the OpenCode server it started, on the loopback address only (`opencode.ts`), and serves
 * its governor plugin on a Unix socket, or behind JUNO's one address of a box (`governor.ts`; 3A.5). Neither reaches
 * another host. These checks are stricter than
 * D-073's one-host guard (packages/runner/test/groq.test.ts), which leaves these two files to them; they live in the
 * engine's own package so they go with it when it is removed (R1, D-509).
 */
describe("engine open's local connections (D-503)", () => {
  // proves D-503: the OpenCode client starts its server on 127.0.0.1 and asks only the port that server printed, over
  // the connection its launcher makes to that process (`reach`), and makes none itself; the governor channel serves on its
  // socket path only; neither names another host
  it("reaches only the loopback server it started and its own Unix socket", () => {
    const client = sharedSources().get("packages/open/src/opencode.ts") ?? "";
    expect(client).toContain('["serve", "--hostname", "127.0.0.1", "--port", "0"]');
    expect(client).toContain("/listening on http:\\/\\/127\\.0\\.0\\.1:(\\d+)/");
    expect(client.match(/\brequest\(\{/g)).toHaveLength(1);
    expect(client).toMatch(/request\(\{ method, path, headers: .*, createConnection: \(\) => child\.reach\(port\) \}, \(answer\)/);
    expect(client.match(/\bhost\s*:\s*["'`].*?(?=,|$)/gm)).toEqual(["host: `127.0.0.1:${String(port)}`"]);
    expect(client.match(/\breach\([^)]*/g)).toEqual(["reach(port"]);
    expect(client).not.toMatch(/\bfetch\(|https:\/\/|node:https\b|node:net\b|node:tls\b|node:dgram\b|WebSocket|\bimport\(|\b(port|hostname|socketPath)\s*:(?! number\b)/);
    for (const url of client.match(/http:\/\/[^\s"`'\\]*/g) ?? []) expect(url).toMatch(/^http:\/\/(127\.0\.0\.1:)?$/);
    const channel = sharedSources().get("packages/open/src/governor.ts") ?? "";
    expect(channel).not.toMatch(/\bfetch\(|https?:\/\/|node:https\b|node:net\b|node:tls\b|node:dgram\b|WebSocket|\b(port|host|hostname)\s*:/);
    expect(channel.match(/\.listen\([^)]*/g)).toEqual([".listen(server, socketPath, 0o666"]);
  });

  // proves D-503 (review round 1, note 4): the governor plugin, outside every src folder the guard above scans, reaches
  // only JUNO's channel: one request, on its Unix socket path or at the one address JUNO gave the box it runs in, and
  // nothing that names a host or another transport
  it("holds the governor plugin to JUNO's channel", () => {
    const plugin = readFileSync(new URL("../plugin/index.js", import.meta.url), "utf8");
    expect(plugin.match(/\brequest\(/g)).toHaveLength(1);
    expect(plugin).toContain("const { hostname, port } = options.address === undefined ? {} : new URL(options.address);");
    expect(plugin).toContain("request({ ...(options.address === undefined ? { socketPath: options.socket, path } : { hostname, port, path: `/-${path}` })");
    expect(plugin.match(/from "[^"]+"/g)).toEqual(['from "node:buffer"', 'from "node:http"', 'from "node:process"', 'from "node:url"']);
    expect(plugin).not.toMatch(/\bfetch\(|https?:\/\/|node:https\b|node:net\b|node:tls\b|node:dgram\b|node:child_process\b|WebSocket|\b(port|host|hostname)\s*:|\bimport\(/);
  });

  // proves D-549 (Phase 1 Increment 1.8): the scripted model, in the package's code since the install's smoke check runs
  // it on the operator's machine, serves on the loopback address only, at a port the system picks, and reaches nothing
  it("holds the scripted model to the loopback address", () => {
    const model = sharedSources().get("packages/open/src/scripted-model.ts") ?? "";
    expect(model.match(/\.listen\([^,)]*,[^,)]*/g)).toEqual(['.listen(0, "127.0.0.1"']);
    expect(model).not.toMatch(/\bfetch\(|https:\/\/|node:https\b|node:net\b|node:tls\b|node:dgram\b|WebSocket/);
  });

  // proves D-549 (3A.5): the scripted OpenCode, which plays one in a box, listens on the loopback address only, at a port
  // the system picks, and carries what it takes to JUNO's one address, given to it; it reaches nothing itself
  it("holds the scripted OpenCode to the loopback address", () => {
    const played = sharedSources().get("packages/open/src/scripted-opencode.ts") ?? "";
    expect(played.match(/\.listen\([^,)]*,[^,)]*/g)).toEqual(['.listen(0, "127.0.0.1"']);
    expect(played).not.toMatch(/\bfetch\(|https:\/\/|node:https?\b|node:tls\b|node:dgram\b|WebSocket|createConnection|\bconnect\(/);
  });

  // proves D-511: the provider gateway listens on the loopback address only, at a port the system picks, and sends a
  // request only to the address of the route the request names (the operator's provider configuration); it fetches
  // nothing and opens no other kind of connection
  it("holds the provider gateway to the loopback address and the operator's provider addresses", () => {
    const gateway = sharedSources().get("packages/open/src/gateway.ts") ?? "";
    expect(gateway.match(/\.listen\([^,)]*,[^,)]*/g)).toEqual(['.listen(0, "127.0.0.1"']);
    expect(gateway).not.toMatch(/\bfetch\(|node:net\b|node:tls\b|node:dgram\b|WebSocket|\bimport\(/);
    expect(gateway.match(/\bsend\([^,]*/g)).toEqual(["send(upstream"]);
    expect(gateway).toContain("const upstream = new URL(route.upstream.href);");
    for (const url of gateway.match(/https?:\/\/[^\s"`'\\]*/g) ?? []) expect(url).toMatch(/^http:\/\/(127\.0\.0\.1:\$\{String\(bound\.port\)\}|gateway\.invalid)$/);
  });

  // proves D-073 with D-757: the loop's request to a provider goes to the address it is given, once, and follows no redirect
  it("sends to the one address it is given", () => {
    const source = sharedSources().get("packages/open/src/send.ts") ?? "";
    expect(source.match(/\bhttps?Request\b\)?\([^,]*/g)).toEqual(["httpRequest)(target"]);
    expect(source).toContain("const target = new URL(url);");
    expect(source).not.toMatch(/\bfetch\(|https?:\/\/|node:net\b|node:tls\b|node:dgram\b|WebSocket|\bimport\(|\.listen\(|location/);
  });

  // proves D-073 with D-757: a page is read over TLS alone, never from this machine or its own network, whatever name leads there
  it("reads a page of the internet and nothing nearer", () => {
    const source = sharedSources().get("packages/open/src/web.ts") ?? "";
    // That it holds is tried on a real server (web.test.ts); this keeps a second way out from appearing.
    expect(source.match(/\b(?:request|connect|secured)\([^)]*/g)).toEqual(["request(url, options, (answer"]);
    // The one line leads only where the judged lookup says, is used once, and a number in the address is judged as it stands.
    expect(source).toContain('{ method: "GET", signal, agent: false, lookup: judged, ');
    expect(source).toContain("if (isIP(host) !== 0 && isOwn(own, host)) return reject(nearer());");
    expect(source).toContain('else if (found.some(({ address }) => isOwn(own, address))) answer(nearer(), "", 0);');
    expect(source).toContain('if (url?.protocol !== "https:") throw');
    expect(source).toContain("(own: BlockList = OWN_NETWORKS, ca?: string)");
    expect(source).not.toMatch(/\bfetch\(|node:http"|node:tls\b|node:dgram\b|WebSocket|\bimport\(|\.listen\(/);
  });
});
