import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultsOf } from "../../config/test/index.js";
import type { PageReader } from "../../engine/src/index.js";
import { unsealedLauncher } from "../../enforcement/test/index.js";
import { LoopWorld } from "../src/loop-conformance.js";
import { testLayers } from "./layers.js";

/**
 * The director's order of 2026-12-26, point 5 (D-798): engine `open` offers the page reader, and every address and file
 * of it is a call of its own on the real kernel. The reader here is a stand-in that does what the contract lets it.
 */
// Hang guard (D-471): as loop-tools.test.ts, whose longest test has eight calls; these have at most four.
vi.setConfig({ testTimeout: 20_000 });

const worlds: LoopWorld[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.close();
});

const opened: string[] = [];
const reader: PageReader = {
  unavailable: null,
  tool: { name: "ReadPage", description: "reads", input: { type: "object" } },
  read: async (input, hands) => {
    const parts: string[] = [];
    for (const url of input["urls"] as string[]) {
      const done = await hands.judged("WebFetch", { url }, () => Promise.resolve().then(() => ({ text: `page of ${String(opened.push(url))}`, failed: false })));
      parts.push(done.text);
    }
    if (typeof input["save_to"] === "string") {
      const path = hands.path(input["save_to"]);
      parts.push((await hands.judged("Write", { file_path: path, content: "[a PDF]" }, () => Promise.resolve().then(() => {
        hands.write(path, Buffer.from("%PDF"));
        return { text: "saved", failed: false };
      }))).text);
    }
    return { text: parts.join("\n"), failed: false };
  },
};

async function run(input: Readonly<Record<string, unknown>>, capabilities: readonly string[], addresses: readonly string[] = ["https://a.test/", "https://b.test/"], use: PageReader = reader): Promise<LoopWorld> {
  opened.length = 0;
  const world = await LoopWorld.open({ granted: true, turns: [] }, { layers: testLayers, capabilities, addresses, sealed: unsealedLauncher, reader: use, answers: [{ calls: [{ id: "call_1", name: "ReadPage", input }] }, { text: "done" }] });
  worlds.push(world);
  await world.session.send("read them");
  return world;
}
const told = (world: LoopWorld): readonly string[] => ((world.provider.asked.at(-1)?.body["messages"] ?? []) as { role: string; content: string }[]).filter(({ role }) => role === "tool").map(({ content }) => content);
const decisions = (world: LoopWorld): readonly string[] => world.session.events().flatMap((event) => (event.type === "tool_decision" ? [event.decision] : []));

// The reader itself, which is an optional package, so it is loaded by name (D-798).
const READER = "../../reader/src/index.js";
type Real = { readonly pageReader: (options: Record<string, unknown>) => PageReader; readonly READER_PARAMETERS: readonly never[] };
const real = (await import(READER).catch(() => null)) as Real | null;

describe("point 5: the page reader on engine open goes through the kernel (D-798; architecture §4.1)", () => {
  it("is offered to the model, judges each address as a call of its own, and answers the model once", async () => {
    const world = await run({ urls: ["https://a.test/", "https://b.test/"] }, ["cc.webfetch"]);
    expect(JSON.stringify(world.provider.asked[0]?.body["tools"])).toContain("ReadPage");
    expect(decisions(world)).toEqual(["allow", "allow"]);
    expect(told(world)).toEqual(["page of 1\npage of 2"]);
    expect(world.session.events().filter(({ type }) => type === "tool_result")).toHaveLength(2);
  });

  it("holds an address nobody approved, as today's web reading does, and reads nothing further", async () => {
    const world = await run({ urls: ["https://elsewhere.test/", "https://a.test/"] }, ["cc.webfetch"]);
    expect(opened).toEqual([]);
    expect(decisions(world)).toEqual(["park"]);
    expect(world.session.events().filter(({ type }) => type === "tool_call")).toHaveLength(1);
  });

  it("saves a file only where the kernel allows a write", async () => {
    const world = await run({ urls: ["https://a.test/"], save_to: "page.pdf" }, ["cc.webfetch", "cc.write"]);
    expect(readFileSync(join(world.kernel.project, "page.pdf"), "utf8")).toBe("%PDF");
    const refused = await run({ urls: ["https://a.test/"], save_to: "page.pdf" }, ["cc.webfetch"]);
    expect(() => readFileSync(join(refused.kernel.project, "page.pdf"))).toThrow();
  });

  it.skipIf(real === null)("saves the file JUNO's own reader made, judged once the page's call has its result", async () => {
    if (real === null) return;
    const use = real.pageReader({
      parameters: defaultsOf(real.READER_PARAMETERS),
      fetch: () => Promise.resolve({ status: 200, type: "text/html", bytes: Buffer.from("<h1>x</h1>"), moved: null }),
      driver: { unavailable: null, read: ({ url }: { url: string }) => Promise.resolve({ url, status: 200, text: "", file: Buffer.from("%PDF") }) },
    });
    const world = await run({ urls: ["https://a.test/"], format: "pdf", save_to: "page.pdf" }, ["cc.webfetch", "cc.write"], ["https://a.test/"], use);
    expect(readFileSync(join(world.kernel.project, "page.pdf"), "utf8")).toBe("%PDF");
    expect(decisions(world)).toEqual(["allow", "allow"]);
    expect(world.session.events().filter(({ type }) => type === "tool_blocked")).toEqual([]);
    expect(told(world)[0]).toContain("Saved the PDF");
  });
});
