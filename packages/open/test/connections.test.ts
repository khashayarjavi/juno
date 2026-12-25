import { describe, expect, it } from "vitest";
import { sharedSources } from "../../../test/support/shared-sources.js";

/**
 * The only two files of engine open that send a request (D-073, D-757), but for the doctor's own (`reach.ts`, held by its
 * test). These checks are stricter than D-073's one-host guard (packages/runner/test/groq.test.ts), which leaves the
 * files to them; they live in the engine's own package so they go with it when it is removed (R1, D-509).
 */
describe("engine open's connections (D-073, D-757)", () => {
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
