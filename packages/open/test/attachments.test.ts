import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { EngineEvent, GivenFile } from "../../engine/src/index.js";
import { anthropicForm } from "../src/forms/anthropic.js";
import type { Asked } from "../src/forms/form.js";
import { geminiForm } from "../src/forms/gemini.js";
import { openAiForm } from "../src/forms/openai.js";
import { LoopWorld, type LoopWorldOptions } from "../src/loop-conformance.js";
import type { ScriptedAnswer } from "../src/scripted-provider.js";
import { testLayers } from "./layers.js";

/** Attached files in engine `open` (the director's seven points, item 2; D-783). Each test names what it proves. */
const worlds: LoopWorld[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const notes: GivenFile = { id: "a1", name: "notes.md", kind: "text", media: "text/plain", bytes: () => new Uint8Array(), text: "the launch is on Tuesday", cut: false, only: null };
const shot: GivenFile = { id: "a2", name: "shot.png", kind: "picture", media: "image/png", bytes: () => new Uint8Array([1, 2, 3]), text: null, cut: false, only: null };
const attached = { a1: notes, a2: shot };

async function open(answers: readonly ScriptedAnswer[], options: Partial<LoopWorldOptions> = {}): Promise<LoopWorld> {
  const world = await LoopWorld.open({ granted: true, turns: [] }, { layers: testLayers, capabilities: ["cc.read"], answers, attached, ...options });
  worlds.push(world);
  return world;
}

type Said = { readonly role: string; readonly content: unknown };
const asked = (world: LoopWorld, at = -1): readonly Said[] => (world.provider.asked.at(at)?.body["messages"] ?? []) as Said[];
const userOf = (world: LoopWorld, at = -1): unknown => asked(world, at).filter(({ role }) => role === "user").map(({ content }) => content);
const notices = (world: LoopWorld): readonly string[] => world.session.events().filter((event): event is Extract<EngineEvent, { type: "notice" }> => event.type === "notice").map(({ text }) => text);

describe("files in the question (D-783)", () => {
  it("says which models see pictures, and that the engine takes files", async () => {
    const world = await open([]);
    expect(world.engine.describe()).toMatchObject({ files: true, takes_pdf: ["told/model"], sees: { "told/model": true } });
  });

  it("gives a text file's words framed as data, and a picture as it is", async () => {
    const world = await open([{ text: "Tuesday" }]);
    expect(await world.session.send("when is the launch?", ["a1", "a2"])).toMatchObject({ state: "ended" });
    const content = (userOf(world) as { type: string; text?: string; image_url?: { url: string } }[][])[0] ?? [];
    expect(content[0]).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,AQID" } });
    expect(content[1]?.text).toContain("when is the launch?");
    expect(content[1]?.text).toContain("<attached-a1>\nthe launch is on Tuesday\n</attached-a1>");
  });

  it("keeps the files with the conversation across a restart and a model switch", async () => {
    const folder = mkdtempSync(join(tmpdir(), "juno-files-"));
    folders.push(folder);
    const conversation = { folder, id: "c1" };
    const first = await open([{ text: "seen" }], { conversation });
    await first.session.send("read it", ["a1"]);
    const second = await open([{ text: "still there" }], { conversation });
    await second.session.switchModel?.("scripted/other");
    await second.session.send("and now?");
    expect(JSON.stringify(userOf(second))).toContain("the launch is on Tuesday");
    expect(second.provider.asked.at(-1)?.body["model"]).toBe("other");
  });

  it("asks again without the picture where a model nobody knew to be blind refuses it, and says so", async () => {
    const world = await open([{ refuses: { status: 400, says: "this model takes text alone" } }, { text: "ok" }]);
    expect(await world.session.send("look", ["a2"])).toMatchObject({ state: "ended" });
    expect(JSON.stringify(userOf(world))).toContain("does not see pictures");
    expect(JSON.stringify(userOf(world))).not.toContain("image_url");
    expect(notices(world).join(" ")).toContain("refused the picture");
    expect(world.engine.describe().sees).toMatchObject({ "scripted/model": false });
  });

  it("sends a file with a secret to the one provider he said, and to no other", async () => {
    const world = await open([{ text: "one" }, { text: "two" }], { attached: { a1: { ...notes, only: "open/told" } } });
    await world.session.send("use it", ["a1"]);
    expect(JSON.stringify(userOf(world))).not.toContain("Tuesday");
    expect(JSON.stringify(userOf(world))).toContain("another provider");
  });

  it("writes a picture and a PDF in each form's own way", () => {
    const pdf = { kind: "pdf" as const, media: "application/pdf", name: "d.pdf", data: "cGRm" };
    const picture = { kind: "picture" as const, media: "image/png", name: "p.png", data: "cG5n" };
    const question: Asked = { model: "m", system: "s", messages: [{ role: "user", text: "look", media: [picture, pdf] }], tools: [], mayCall: false, sampling: { temperature: null, topP: null, output: null, outputTold: 100, effort: null } };
    const anthropic = JSON.stringify(anthropicForm.ask(question).body);
    expect(anthropic).toContain('{"type":"image","source":{"type":"base64","media_type":"image/png","data":"cG5n"}}');
    expect(anthropic).toContain('{"type":"document","source":{"type":"base64","media_type":"application/pdf","data":"cGRm"},"title":"d.pdf"}');
    const gemini = JSON.stringify(geminiForm.ask(question).body);
    expect(gemini).toContain('{"inlineData":{"mimeType":"application/pdf","data":"cGRm"}}');
    const openai = JSON.stringify(openAiForm.ask({ ...question, messages: [{ role: "user", text: "look", media: [picture] }] }).body);
    expect(openai).toContain('{"type":"image_url","image_url":{"url":"data:image/png;base64,cG5n"}}');
  });
});
