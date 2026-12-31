import { describe, expect, it } from "vitest";
import { sharedSources } from "../../../test/support/shared-sources.js";

/**
 * The one file that reads a page from JUNO's own process, for engine open's web reading and the page reader (D-073,
 * D-757, D-798). Stricter than the one-host guard (packages/runner/test/groq.test.ts), which leaves the file to this.
 */
describe("JUNO's page fetcher (D-073, D-757)", () => {
  // proves D-073 with D-757 and D-798: a page is read over TLS alone, never from this machine or its own network, whatever name leads there
  it("reads a page of the internet and nothing nearer", () => {
    const source = sharedSources().get("packages/engine/src/web-fetch.ts") ?? "";
    // That it holds is tried on a real server (packages/open/test/web.test.ts); this keeps a second way out from appearing.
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
