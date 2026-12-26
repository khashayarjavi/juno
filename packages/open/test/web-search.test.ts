import { afterEach, describe, expect, it } from "vitest";
import { ONE_WAY, type Ways } from "../src/ask.js";
import { type Clock, machineClock } from "../src/clock.js";
import { LoopWorld } from "../src/loop-conformance.js";
import type { Send } from "../src/send.js";
import { type SearchService, hostOf, readSearchServices, searchWeb } from "../src/web-search.js";
import { testLayers } from "./layers.js";

/** The operator's store needs a web search for every model (D-771): each service's own form, and who gets the words. */
const services = readSearchServices();
const [parallel, exa] = services as [SearchService, SearchService];
const hosts = services.map(hostOf);
const LIMIT = { connectSeconds: 15, seconds: 30, checkSeconds: 15, bytes: 1_000_000 };
const text = (words: string): AsyncIterable<Uint8Array> => (async function* () { yield await Promise.resolve(Buffer.from(words)); })();
const event = (result: unknown): string => `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result })}\n\n`;
type Reply = { readonly status?: number; readonly type?: string; readonly says?: string; readonly fails?: string };
type Sent = { readonly url: string; readonly body: { readonly params: { readonly name: string; readonly arguments: Record<string, unknown> } }; readonly headers: Readonly<Record<string, string>>; readonly proxied: boolean };

async function search(replies: readonly Reply[], more: { readonly order?: string; readonly allowed?: readonly string[]; readonly ways?: Ways; readonly clock?: Clock; readonly send?: Send; readonly bytes?: number } = {}) {
  const sent: Sent[] = [];
  const told: string[] = [];
  const send: Send = (url, { body, headers, line }) => {
    const { status = 200, type = "text/event-stream", says = "", fails } = replies[sent.length] ?? { fails: "nothing is scripted" };
    sent.push({ url, body: JSON.parse(body) as Sent["body"], headers, proxied: line?.proxy != null });
    return fails === undefined ? Promise.resolve({ status, headers: { "content-type": type }, body: text(says) }) : Promise.reject(new Error(fails));
  };
  const answer = await searchWeb("a page about shoes", (more.order ?? "parallel exa").split(" "), more.allowed ?? hosts, { ...LIMIT, bytes: more.bytes ?? LIMIT.bytes }, { services, send: more.send ?? send, ways: more.ways ?? ONE_WAY, clock: more.clock ?? machineClock, session: "0-1-2" }, new AbortController().signal, ({ id }) => told.push(id)).catch((error: unknown) => (error as Error).message);
  return { answer, sent, told };
}
const PAGES = { content: [{ type: "text", text: JSON.stringify({ search_id: "s", results: [{ url: "https://shoes.example/a", title: "Shoes", publish_date: "2026-01-02", excerpts: ["Red ones.", "Blue ones."] }, { url: "https://shoes.example/b", title: null, excerpts: [] }] }) }] };

const worlds: LoopWorld[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.close();
});

describe("a web search for a model whose provider has none (D-771)", () => {
  // proves D-771: the first service gets the words, in its own form, with no key and nothing that names him; its pages
  // come back with their addresses, whether it answers as a stream or as JSON
  it("asks the first service in its own form, and shows the pages it found", async () => {
    const streamed = await search([{ says: event(PAGES) }]);
    expect(streamed.answer).toBe("Shoes\nhttps://shoes.example/a\n2026-01-02\nRed ones.\nBlue ones.\n\n---\n\nhttps://shoes.example/b\nhttps://shoes.example/b");
    expect(streamed.sent).toEqual([{ url: parallel.url, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "web_search", arguments: { objective: "a page about shoes", search_queries: ["a page about shoes"], session_id: "0-1-2" } } }, headers: { accept: "application/json, text/event-stream", "user-agent": "JUNO" }, proxied: false }]);
    expect(streamed.told).toEqual(["parallel"]);
    expect((await search([{ type: "application/json; charset=utf-8", says: JSON.stringify({ jsonrpc: "2.0", id: 1, result: PAGES }) }])).answer).toBe(streamed.answer);
    const other = await search([{ says: event({ content: [{ type: "text", text: "Title: Shoes\nURL: https://shoes.example/a" }] }) }], { order: "exa" });
    expect(other).toMatchObject({ answer: "Title: Shoes\nURL: https://shoes.example/a", told: ["exa"], sent: [{ url: exa.url, body: { params: { name: "web_search_exa", arguments: { query: "a page about shoes", objective: "a page about shoes" } } } }] });
  });

  // proves D-771: no word goes to a service his approval does not name; with none named, nothing is sent and he is to be asked
  it("sends nothing to a service his approval does not name", async () => {
    expect(await search([{ says: event(PAGES) }], { allowed: [hostOf(exa)] })).toMatchObject({ told: ["exa"], sent: [{ url: exa.url }] });
    for (const allowed of [[], ["parallel.ai", "ai"]]) {
      const none = await search([], { allowed });
      expect(none).toMatchObject({ sent: [], told: [] });
      expect(none.answer).toContain("names no search service");
    }
  });

  // proves D-771: the next one is asked only where the one before gave no answer, whatever went wrong; and all of it is said
  it("goes on to the next service only when one gives no answer", async () => {
    for (const [reply, why] of [[{ status: 429 }, "its free limit is reached for now"], [{ status: 302 }, "HTTP 302"], [{ fails: "connect ETIMEDOUT" }, "connect ETIMEDOUT"], [{ says: "data: {\"a\n\n" }, "does not read"], [{ says: event({ isError: true, content: [{ type: "text", text: "no more today" }] }) }, "no more today"], [{ says: `data: ${JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -1, message: "bad words" } })}\n\n` }, "bad words"]] as const) {
      expect(await search([reply, { says: event(PAGES) }]), why).toMatchObject({ told: ["parallel", "exa"], answer: expect.stringContaining("https://shoes.example/a") as unknown });
      expect((await search([reply, { status: 500 }])).answer, why).toMatch(new RegExp(`Parallel: .*${why}.*; Exa: HTTP 500`));
    }
    expect((await search([{ says: event(PAGES) }, { status: 500 }], { bytes: 100 })).answer).toContain("its answer is too long");
  });

  // proves D-768 item 4 for a search: where the line fails, the system's proxy is tried, and the way that answered comes first next time
  it("goes through the system's proxy where the straight way fails", async () => {
    const ways: Ways = { proxy: () => Promise.resolve({ HTTPS_PROXY: "http://127.0.0.1:1" }), last: new Map(), log: () => undefined };
    expect((await search([{ fails: "lost" }, { says: event(PAGES) }], { ways })).sent.map(({ proxied }) => proxied)).toEqual([false, true]);
    expect((await search([{ says: event(PAGES) }], { ways })).sent.map(({ proxied }) => proxied)).toEqual([true]);
  });

  // proves D-771: a service that says nothing is given up after `engine.open.page_seconds`
  it("gives a silent service up", async () => {
    const waits: number[] = [];
    const clock: Clock = { now: () => 0, after: (ms, work) => (waits.push(ms), setImmediate(work), () => undefined) };
    const send: Send = (_url, { signal }) => new Promise((_answer, reject) => { signal.addEventListener("abort", () => { reject(new Error("called off")); }, { once: true }); });
    expect((await search([], { clock, send })).answer).toContain("Parallel: no answer in 30 s; Exa: no answer in 30 s");
    expect(waits).toEqual([30_000, 30_000]);
  });

  // proves D-771 on the real kernel: a model of JUNO's own engine searches; what is asked is what the kernel said may be;
  // he sees which service gets the words, once; and an approval that names none lets no word out
  it("searches for a model of JUNO's own engine, and tells him which service gets the words", async () => {
    const asked = async (search: readonly string[]) => {
      const urls: string[] = [];
      const answers = [1, 2].map((n) => ({ calls: [{ id: `call_${String(n)}`, name: "WebSearch", input: { query: "a page about shoes" } }] }));
      const world = await LoopWorld.open({ granted: true, turns: [] }, {
        layers: testLayers, capabilities: ["cc.websearch"], answers: [...answers, { text: "Done." }],
        session: { reach: { commands: [], hosts: [], search }, sources: [{ id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }, { id: "internet", selector: { kind: "internet" }, data_class: { sensitivity: "public", integrity: "untrusted" } }] },
        searchSend: (url) => (urls.push(url), Promise.resolve({ status: 200, headers: { "content-type": "text/event-stream" }, body: text(event({ content: [{ type: "text", text: "Shoes: https://shoes.example/a" }] })) })),
      });
      worlds.push(world);
      expect(await world.session.send("look it up")).toMatchObject({ state: "ended", reason: null });
      const messages = (world.provider.asked.at(-1)?.body["messages"] ?? []) as { role: string; content: string }[];
      return { urls, told: messages.filter(({ role }) => role === "tool").map(({ content }) => content), notices: world.session.events().flatMap((each) => (each.type === "notice" ? [each.text] : [])) };
    };
    const one = await asked([hostOf(exa)]);
    expect(one.urls).toEqual([exa.url, exa.url]);
    expect(one.told).toEqual(Array(2).fill("Shoes: https://shoes.example/a"));
    expect(one.notices).toEqual(["JUNO searches the web with Exa (mcp.exa.ai): it gets the words of each search."]);
    const none = await asked([]);
    expect(none).toMatchObject({ urls: [], notices: [] });
    expect(none.told[0]).toContain("names no search service");
  });
});
