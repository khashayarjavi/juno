import { describe, expect, it } from "vitest";
import { parametersWith } from "../../config/test/index.js";
import type { FetchPage, Page, ReaderDone, ReaderHands } from "../../engine/src/index.js";
import { type Asked, DriverFailed, type Got, type PageDriver, READER_PARAMETERS, bloodGot, bloodWords, pageReader, robotsAllow } from "../src/index.js";

/** The director's order of 2026-12-26, point 5 (D-798): JUNO's page reader, with a stand-in browser and a stand-in web. */

const parameters = (set: Readonly<Record<string, unknown>> = {}) => parametersWith(READER_PARAMETERS, { operator: set });
const html = (text = "<h1>x</h1>"): Page => ({ status: 200, type: "text/html; charset=utf-8", bytes: Buffer.from(text), moved: null });

type World = { readonly asked: string[]; readonly judged: [string, Readonly<Record<string, unknown>>][]; readonly written: [string, string][]; readonly driven: Asked[]; readonly paused: number[] };
function world(options: { readonly pages?: Readonly<Record<string, Page>>; readonly refuse?: (tool: string, input: Readonly<Record<string, unknown>>) => boolean; readonly drive?: (asked: Asked) => Got; readonly unavailable?: string; readonly set?: Readonly<Record<string, unknown>> } = {}) {
  const said: World = { asked: [], judged: [], written: [], driven: [], paused: [] };
  const fetch: FetchPage = (url) => {
    said.asked.push(url);
    return Promise.resolve(options.pages?.[url] ?? (url.endsWith("/robots.txt") ? { ...html(""), status: 404 } : html()));
  };
  const driver: PageDriver = { unavailable: options.unavailable ?? null, read: (asked) => Promise.resolve().then(() => {
    said.driven.push(asked);
    return options.drive?.(asked) ?? { url: asked.url, status: 200, text: `read ${asked.url}` };
  }) };
  const reader = pageReader({ driver, parameters: parameters(options.set), fetch, pause: (ms) => Promise.resolve(void said.paused.push(ms)) });
  const hands: ReaderHands = {
    signal: new AbortController().signal,
    path: (given) => `/work/project/${given}`,
    write: (path, content) => said.written.push([path, Buffer.from(content).toString()]),
    judged: (tool, input, work) => {
      said.judged.push([tool, input]);
      return options.refuse?.(tool, input) === true ? Promise.resolve({ text: "denied by the kernel", failed: true }) : work();
    },
  };
  return { said, read: (input: Readonly<Record<string, unknown>>): Promise<ReaderDone> => reader.read(input, hands) };
}

describe("point 5: every address the reader reads passes the kernel first (D-798; NS P4)", () => {
  it("asks THE door for each address, and reads nothing of one it refuses", async () => {
    const { said, read } = world({ refuse: (_tool, input) => input["url"] === "https://b.test/", set: {} });
    const done = await read({ urls: ["https://a.test/", "https://b.test/"] });
    expect(said.judged).toEqual([["WebFetch", { url: "https://a.test/" }], ["WebFetch", { url: "https://b.test/" }]]);
    expect(said.driven.map(({ url }) => url)).toEqual(["https://a.test/"]);
    expect(said.asked.some((url) => new URL(url).origin === "https://b.test")).toBe(false);
    expect(done.text).toContain("denied by the kernel");
    expect(done.failed).toBe(false);
  });

  it("sends the browser only where the address was judged: not over plain http, nor on to another address", async () => {
    const plain = world();
    expect((await plain.read({ urls: ["http://a.test/", "file:///etc/passwd"] })).failed).toBe(true);
    expect([plain.said.judged, plain.said.driven]).toEqual([[], []]);
    const moved = world({ pages: { "https://a.test/": { ...html(), status: 302, moved: "https://evil.test/" } } });
    expect((await moved.read({ urls: ["https://a.test/"] })).text).toContain("https://evil.test/");
    expect(moved.said.driven).toEqual([]);
    const led = world({ drive: () => ({ url: "https://evil.test/", status: 200, text: "what nobody judged" }) });
    const done = await led.read({ urls: ["https://a.test/"] });
    expect(done.failed).toBe(true);
    expect(done.text).not.toContain("what nobody judged");
  });

  it("leaves a site that refuses alone, and what is no web page needs no browser", async () => {
    const { said, read } = world({ pages: { "https://a.test/": { ...html(), status: 403 }, "https://a.test/data.json": { status: 200, type: "application/json", bytes: Buffer.from("{\"a\":1}"), moved: null } } });
    expect((await read({ urls: ["https://a.test/"] })).text).toContain("403");
    expect((await read({ urls: ["https://a.test/data.json"] })).text).toBe("{\"a\":1}");
    expect(said.driven).toEqual([]);
  });

  it("reads several addresses one after another, at a walking pace, within a limit, and by the site's robots rules", async () => {
    const robots: Page = { status: 200, type: "text/plain", bytes: Buffer.from("User-agent: *\nDisallow: /private\n"), moved: null };
    const { said, read } = world({ pages: { "https://a.test/robots.txt": robots }, set: { "web.reader.most_pages": 3, "web.reader.pause_ms": 250 } });
    const done = await read({ urls: ["https://a.test/1", "https://a.test/private/2", "https://a.test/3"] });
    expect(said.driven.map(({ url }) => url)).toEqual(["https://a.test/1", "https://a.test/3"]);
    expect(done.text).toContain("robots rules");
    expect(said.paused).toEqual([250, 250]);
    expect(said.asked.filter((url) => url.endsWith("robots.txt"))).toHaveLength(1);
    const many = await read({ urls: ["https://a.test/1", "https://a.test/2", "https://a.test/3", "https://a.test/4"] });
    expect(many).toMatchObject({ failed: true });
    expect(said.driven).toHaveLength(2);
  });

  it("saves a screenshot or a PDF only as a file the kernel allows", async () => {
    const drive = (asked: Asked): Got => ({ url: asked.url, status: 200, text: "", file: Buffer.from("%PDF") });
    const allowed = world({ drive });
    expect((await allowed.read({ urls: ["https://a.test/"], format: "pdf", save_to: "page.pdf" })).failed).toBe(false);
    expect(allowed.said.judged.map(([tool]) => tool)).toEqual(["WebFetch", "Write"]);
    expect(allowed.said.written).toEqual([["/work/project/page.pdf", "%PDF"]]);
    const readOnly = world({ drive, refuse: (tool) => tool === "Write" });
    expect((await readOnly.read({ urls: ["https://a.test/"], format: "screenshot", save_to: "page.png" })).failed).toBe(true);
    expect(readOnly.said.written).toEqual([]);
    expect((await readOnly.read({ urls: ["https://a.test/"], format: "screenshot" })).failed).toBe(true);
  });

  it("says why where it does not run, and asks nothing", async () => {
    const { said, read } = world({ unavailable: "no such processor" });
    expect((await read({ urls: ["https://a.test/"] })).text).toContain("no such processor");
    expect(said.judged).toEqual([]);
  });

  it("tells a long page in pieces", async () => {
    const { read } = world({ drive: (asked) => ({ url: asked.url, status: 200, text: "a".repeat(1500) }), set: { "web.reader.chars": 1000 } });
    expect((await read({ urls: ["https://a.test/"] })).text).toContain("offset 1000");
    expect((await read({ urls: ["https://a.test/"], offset: 1000 })).text).toBe("a".repeat(500));
  });
});

describe("point 5: what Blood Browser is started with and what it says (D-798)", () => {
  it("goes only through JUNO's way out, under its own name, with no cookie file and no file of this computer", () => {
    const words = bloodWords({ url: "https://a.test/", format: "data", spec: "{\"t\":\"h1\"}", seconds: 30 });
    expect(words.slice(0, 1)).toEqual(["extract"]);
    expect(words[words.indexOf("--proxy") + 1]).toBe("JUNO_ADDRESS");
    expect(words[words.indexOf("--user-agent") + 1]).toMatch(/^JUNO-reader \(blood-browser\//);
    for (const flag of ["--cookie", "--cookie-jar", "--cookie-file", "--insecure", "--no-proxy", "-o"]) expect(words).not.toContain(flag);
    expect(words.at(-1)).toBe("https://a.test/");
  });

  it("reads its answers, and a refusal as a failure", () => {
    expect(bloodGot("links", JSON.stringify({ url: "https://a.test/", status: 200, data: [{ url: "https://a.test/b", text: "B\nb" }] })).text).toBe("- [B b](https://a.test/b)");
    expect(bloodGot("screenshot", JSON.stringify({ url: "https://a.test/", status: 200, base64: Buffer.from("png").toString("base64") })).file).toEqual(Buffer.from("png"));
    expect(() => bloodGot("markdown", JSON.stringify({ error: { code: "dns_failed", message: "no address" } }))).toThrow(DriverFailed);
    expect(() => bloodGot("markdown", "not json")).toThrow(DriverFailed);
  });

  it("follows the group of robots rules that names it, the longest rule first", () => {
    const rules = "User-agent: other\nDisallow: /\n\nUser-agent: *\nDisallow: /a\nAllow: /a/b$\nDisallow: /*.pdf$\n";
    expect([robotsAllow(rules, "juno", "/x"), robotsAllow(rules, "juno", "/a/c"), robotsAllow(rules, "juno", "/a/b"), robotsAllow(rules, "juno", "/d/e.pdf"), robotsAllow(rules, "juno", "/d/e.pdf?x")]).toEqual([true, false, true, false, true]);
    expect(robotsAllow("User-agent: juno\nDisallow: /x\n\nUser-agent: *\nDisallow: /\n", "juno", "/y")).toBe(true);
  });
});
