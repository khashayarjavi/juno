import { afterEach, describe, expect, it } from "vitest";
import type { EngineEvent } from "../../engine/src/index.js";
import { type AskFailed, ask, waitOf } from "../src/ask.js";
import type { Clock } from "../src/clock.js";
import { anthropicForm } from "../src/forms/anthropic.js";
import type { Asked } from "../src/forms/form.js";
import { geminiForm } from "../src/forms/gemini.js";
import { openAiForm } from "../src/forms/openai.js";
import { providerWay } from "../src/loop.js";
import { LoopWorld, type LoopWorldOptions } from "../src/loop-conformance.js";
import { OPEN_CONTEXT_TOKENS, OPEN_KEEP_PERCENT, OPEN_WAIT_SECONDS } from "../src/parameters.js";
import { objectOf, readCall, writtenCalls } from "../src/repair.js";
import type { ScriptedAnswer } from "../src/scripted-provider.js";
import { type Send, events } from "../src/send.js";
import { testLayers } from "./layers.js";

/** Phase 3A Increment 3A.9 (D-757): providers that misbehave, their own forms, and models that write their calls wrongly. */
const worlds: LoopWorld[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.close();
});

/** A clock that is always there already: what was waited for is written down, and nothing is waited out but by its place in line. */
class QuickClock implements Clock {
  readonly waited: number[] = [];
  now(): number {
    return 0;
  }
  after(ms: number, then: () => void): () => void {
    this.waited.push(ms);
    // The guards on silence (a stall, and when he is told of it) are set with every question and must not fire here.
    if (ms >= STALL) return () => undefined;
    const timer = setImmediate(then);
    return () => clearImmediate(timer);
  }
}
const STALL = 20_000;

let ids = 0;
const call = (name: string, input: unknown): ScriptedAnswer => ({ calls: [{ id: `p_${String((ids += 1))}`, name, input }] });
async function open(answers: readonly ScriptedAnswer[], options: Partial<LoopWorldOptions> = {}): Promise<{ readonly world: LoopWorld; readonly clock: QuickClock }> {
  const clock = new QuickClock();
  const world = await LoopWorld.open({ granted: true, turns: [] }, { layers: testLayers, capabilities: ["cc.read", "cc.grep"], answers, clock, ...options });
  worlds.push(world);
  return { world, clock };
}
const notices = (world: LoopWorld): readonly string[] => world.session.events().filter((event): event is Extract<EngineEvent, { type: "notice" }> => event.type === "notice").map(({ text }) => text);
const told = (world: LoopWorld): readonly string[] => ((world.provider.asked.at(-1)?.body["messages"] ?? []) as { role: string; content: string }[]).filter(({ role }) => role === "tool").map(({ content }) => content);
const waits = ({ waited }: QuickClock): readonly number[] => waited.filter((ms) => ms < STALL);

describe("3A.9: providers that misbehave", () => {
  // proves D-757: a free tier's limit is waited out for as long as the provider says, and said
  it("waits out a limit, and says how long", async () => {
    const { world, clock } = await open([{ refuses: { status: 429, says: "Rate limit reached. Please try again in 7.5s.", headers: { "retry-after": "8" } } }, { text: "here" }]);
    expect(await world.session.send("hi")).toMatchObject({ state: "ended" });
    expect(waits(clock)).toEqual([8_000]);
    expect(notices(world)).toHaveLength(1);
    expect(notices(world)[0]).toContain("8 s");
  });

  // proves D-757: a wait longer than he allows is not begun; he is told at once, and the conversation goes on afterwards
  it("ends the turn at once where the limit lasts longer than he allows", async () => {
    const { world, clock } = await open([{ refuses: { status: 429, says: "daily limit", headers: { "retry-after": "7200" } } }, { text: "back" }], { operator: { [OPEN_WAIT_SECONDS.id]: 60 } });
    expect(await world.session.send("hi")).toMatchObject({ state: "failed", goes_on: true });
    expect(waits(clock)).toEqual([]);
    expect(await world.session.send("again")).toMatchObject({ state: "ended" });
  });

  // proves D-757: a cut stream is asked again, with growing pauses, and nothing of the half answer is kept or done
  it("asks again after a cut stream, and does nothing of a half answer", async () => {
    const { world, clock } = await open([{ ...call("Read", { file_path: "notes.txt" }), cut: true }, { text: "half an ans", cut: true }, { text: "whole" }]);
    expect(await world.session.send("hi")).toMatchObject({ state: "ended" });
    expect(world.session.events().filter(({ type }) => type === "tool_call")).toEqual([]);
    expect(world.session.events().filter((event) => event.type === "text")).toEqual([{ type: "text", text: "whole" }]);
    const [first = 0, second = 0] = waits(clock);
    expect(second).toBe(first * 2);
  });

  // proves D-757: a wrong key is said, never asked again and never shown
  it("does not ask again where the provider refuses the key, and shows no key", async () => {
    const { world, clock } = await open([{ refuses: { status: 401, says: "invalid api key scripted-stand-in" } }]);
    const outcome = await world.session.send("hi");
    expect(outcome.state).toBe("failed");
    expect(waits(clock)).toEqual([]);
    expect(JSON.stringify([outcome, world.session.events()])).not.toContain("scripted-stand-in");
  });

  // proves D-772: a model is told its own name and who serves it, and the next model after a switch its own
  it("tells each model its own name and its provider", async () => {
    const providers = { "a-b": { name: "A and B", settings: { baseURL: "http://127.0.0.1:9/v1" }, models: { "vendor/first:free": {} } }, plain: { settings: { baseURL: "http://127.0.0.1:9/v1" }, models: { second: {} } } };
    const { world } = await open([{ text: "I am the first." }, { text: "I am the second." }], { providers, model: "a-b/vendor/first:free" });
    await world.session.send("Who are you?");
    await (world.session as unknown as { switchModel: (name: string) => Promise<void> }).switchModel("plain/second");
    await world.session.send("And you?");
    const said = world.provider.asked.map(({ body }) => (body["messages"] as { role: string; content: string }[])[0]?.content ?? "");
    expect(said).toHaveLength(2);
    expect(said[0]).toContain("You are the AI model vendor/first:free, and A and B serves you");
    expect(said[1]).toContain("You are the AI model second, and plain serves you");
    expect(said[1]).not.toContain("vendor/first");
  });

  // proves the same for an error inside a stream, which is asked again and told as it goes on
  it("shows no key a provider repeats inside its stream", async () => {
    const { world } = await open([{ fails: "upstream did not take Bearer scripted-stand-in" }, { text: "Hello." }]);
    expect(await world.session.send("hi")).toMatchObject({ state: "ended" });
    expect(notices(world).join()).toContain("did not take Bearer (the key)");
    expect(JSON.stringify(world.session.events())).not.toContain("scripted-stand-in");
  });

  /** One question to a provider that answers with `status` and `body`; what became of it. */
  const failed = async (status: number, body: string): Promise<AskFailed> => {
    const send: Send = () => Promise.resolve({ status, headers: {}, body: (async function* () { yield await Promise.resolve(Buffer.from(body)); })() });
    const asked: Asked = { model: "m", system: "", messages: [], tools: [], mayCall: false, sampling: { temperature: null, topP: null, output: null, outputTold: 4_096, effort: null } };
    const limits = { retries: 0, retrySeconds: 1, waitSeconds: 1, stallSeconds: 1_000, connectSeconds: 1_000, firstSeconds: 1_000, silentRetries: 0, silenceToldSeconds: 1_000, lineCheckSeconds: 1_000 };
    return ask({ form: openAiForm, base: "http://provider", headers: {}, model: "m", own: true, secrets: ["the-key-it-went-with"] }, asked, send, limits, new AbortController().signal, { partial: () => undefined, notice: () => undefined }).then(() => { throw new Error("it answered"); }, (error: unknown) => error as AskFailed);
  };

  // proves D-757: what a failure hides is the key its question went with, not the one that is set by the time it fails
  it("carries the key a failed question went with", async () => {
    expect((await failed(401, "bad the-key-it-went-with")).secrets).toEqual(["the-key-it-went-with"]);
  });

  // proves the same for a piece of a key, which the parser's own words would quote
  it("quotes nothing of an event that does not read", async () => {
    expect((await failed(200, "data: the-key-it-went-with\n\n")).message).toBe("the answer does not read");
  });

  // proves D-757 with D-663: a model the key has no free use of answers as a limit does; it is not waited for
  it("waits for no model that needs payment", async () => {
    const { world, clock } = await open([{ refuses: { status: 429, says: JSON.stringify([{ error: { code: 429, message: "Quota exceeded for metric: free_tier_requests, limit: 0, model: m", status: "RESOURCE_EXHAUSTED" } }]) } }]);
    expect(await world.session.send("hi")).toMatchObject({ state: "failed", reason: expect.stringContaining("needs payment") as unknown });
    expect(waits(clock)).toEqual([]);
  });

  // proves D-757: a conversation near what the model takes is shortened before it is sent, and he sees it
  it("shortens a long conversation, and says so", async () => {
    const long = "word ".repeat(6_000);
    const { world } = await open([{ text: long }, { text: "SUMMARY" }, { text: "on" }, { text: "on" }], { operator: { [OPEN_CONTEXT_TOKENS.id]: 8_000, [OPEN_KEEP_PERCENT.id]: 5 } });
    await world.session.send("first");
    await world.session.send("second");
    await world.session.send("third");
    expect(notices(world).join("\n")).toContain("too long");
    const sent = JSON.stringify(world.provider.asked.at(-1)?.body);
    expect(sent).toContain("SUMMARY");
    expect(sent).not.toContain(long.slice(0, 200));
    expect(sent).toContain("third");
  });

  // proves D-757: where the provider says the conversation is too long, JUNO learns it, shortens and asks again
  it("shortens when the provider says the conversation is too long", async () => {
    const { world } = await open([{ text: "word ".repeat(2_000) }, { refuses: { status: 400, says: "This model's maximum context length is 2048 tokens." } }, { text: "SUMMARY" }, { text: "on" }]);
    await world.session.send("first");
    expect(await world.session.send("second")).toMatchObject({ state: "ended" });
    expect(JSON.stringify(world.provider.asked.at(-1)?.body)).toContain("second");
  });
});

describe("3A.9: models that write their calls wrongly", () => {
  const tools = [{ name: "Read", description: "", input: { type: "object", properties: { file_path: { type: "string" }, offset: { type: "integer" } }, required: ["file_path"] } }];
  const read = (name: string, text: string): ReturnType<typeof readCall> => readCall({ id: "x", name, text }, tools, new Set(["Read"]), false);

  // proves D-757: what can be read without guessing is put right
  it.each([
    ["a code fence", "Read", '```json\n{"file_path":"a"}\n```'],
    ["a comma too many", "Read", '{"file_path":"a",}'],
    ["written twice over", "Read", JSON.stringify('{"file_path":"a"}')],
    ["another case", "read", '{"file_path":"a"}'],
  ])("puts right %s", (_what, name, text) => {
    expect(read(name, text)).toMatchObject({ name: "Read", input: { file_path: "a" }, wrong: null });
  });

  // proves D-757: what cannot be read is no call, and the model is told why
  it.each([["a missing field", "Read", "{}"], ["no object", "Read", "[1]"], ["words", "Read", "please read a"]])("sends back %s", (_what, name, text) => {
    expect(read(name, text).wrong).toEqual(expect.any(String));
  });
  it("never runs a call whose words were cut", () => {
    expect(readCall({ id: "x", name: "Read", text: '{"file_path":"/etc/pas' }, tools, new Set(["Read"]), true).wrong).toEqual(expect.any(String));
  });
  it("makes no prototype of a call's words", () => {
    const parsed = objectOf('{"__proto__":{"polluted":1}}');
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect("value" in parsed ? Object.getPrototypeOf(parsed.value) : null).not.toHaveProperty("polluted");
  });

  // proves D-757: a model that writes its call into its answer is understood, and the call is judged like any other
  it("understands a call written into the answer, and judges it", async () => {
    const { world } = await open([{ text: 'I look.\n<tool_call>\n{"name": "Read", "arguments": {"file_path": "notes.txt"}}\n</tool_call>' }, { text: "ok" }]);
    await world.session.send("look");
    expect(told(world)).toEqual(["1\tnotes"]);
    expect(world.session.events().filter(({ type }) => type === "tool_decision")).toHaveLength(1);
    expect(world.session.events().find((event) => event.type === "text")).toEqual({ type: "text", text: "I look." });
  });
  it.each([
    ["Hermes' form", '<tool_call> {"name":"Read","arguments":{}} </tool_call>b<tool_call>no call</tool_call>', "b<tool_call>no call</tool_call>"],
    ["Hermes' other form", '<|tool_call|>{"name":"Read","arguments":{}}<|/tool_call|> b', "b"],
    ["Mistral's form", '[TOOL_CALLS] [{"name":"Read","arguments":{"file_path":"a[1]"}}] b', "b"],
  ])("takes %s out of the answer, and nothing else", (_what, answer, text) => {
    expect(writtenCalls(answer, tools)).toEqual({ text, calls: [expect.objectContaining({ name: "Read" })] });
  });
  // proves the last review's finding (#173, D-757): no answer holds JUNO's one thread. By the patterns that stood here
  // before, 4,000 blanks after an open sign took 16 s, and time grew with their cube: these would take days.
  it("reads through a sign that is never closed once", () => {
    const blanks = "\n".repeat(200_000);
    for (const sign of ["<tool_call>", "<|tool_call|>", "[TOOL_CALLS]", "```json"]) {
      expect(writtenCalls(`${sign}${blanks}x`, tools)).toBeNull();
      expect(writtenCalls(sign.repeat(20_000), tools)).toBeNull();
      expect(objectOf(`${sign}${blanks}x`)).toHaveProperty("why");
    }
  });
  it("takes no words after Mistral's sign for its list", () => {
    expect(writtenCalls('[TOOL_CALLS] {"name":"Read","arguments":{}} see [1]', tools)).toBeNull();
  });
  it("takes no example of a call for a call", () => {
    expect(writtenCalls('You could write {"name":"Read"} for that.', tools)).toBeNull();
  });

  // proves D-757: the model is told what was wrong, and tries again; a model that never gets it right is stopped
  it("sends a wrong call back, and goes on with the right one", async () => {
    const { world } = await open([call("Read", '{"path": 5'), call("Read", { file_path: "notes.txt" }), { text: "ok" }]);
    expect(await world.session.send("look")).toMatchObject({ state: "ended" });
    expect(told(world).at(-1)).toBe("1\tnotes");
    expect(notices(world)).toHaveLength(1);
  });
  it("gives up on a model that writes every call wrongly", async () => {
    const { world } = await open(Array.from({ length: 30 }, () => call("Fly", {})));
    expect(await world.session.send("look")).toMatchObject({ state: "failed", goes_on: true });
    expect(world.provider.asked.length).toBeLessThan(30);
  });
});

describe("3A.9: the forms", () => {
  const asked: Asked = {
    model: "m", system: "S", mayCall: true, tools: [{ name: "Read", description: "reads", input: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } }],
    messages: [{ role: "user", text: "u" }, { role: "assistant", text: "a", calls: [{ id: "c1", name: "Read", input: { file_path: "x" } }], by: "p/m" }, { role: "tool", call: "c1", name: "Read", text: "r", failed: true }, { role: "user", text: "v" }],
    sampling: { temperature: 0.2, topP: null, output: null, outputTold: 1000, effort: "high" },
  };
  const readAll = async (form: typeof openAiForm, lines: readonly unknown[]): Promise<{ readonly text: string; readonly answer: ReturnType<ReturnType<typeof form.read>["answer"]> }> => {
    const reading = form.read();
    let text = "";
    for await (const event of events((async function* () { await Promise.resolve(); yield Buffer.from(lines.map((line) => `event: x\r\ndata: ${JSON.stringify(line)}\r\n\r\n`).join("")); })())) if (event !== null) text += reading.take(event);
    return { text, answer: reading.answer() };
  };

  // proves D-757 against Anthropic's Messages API: blocks, a result first in the user's turn, usage from two events
  it("speaks Anthropic's own form", async () => {
    const { path, body } = anthropicForm.ask(asked);
    expect(path).toBe("/messages");
    expect(body["messages"]).toMatchObject([{ role: "user" }, { role: "assistant", content: [{ type: "text", text: "a" }, { type: "tool_use", id: "c1", name: "Read", input: { file_path: "x" } }] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", is_error: true }, { type: "text", text: "v" }] }]);
    expect(body).toMatchObject({ model: "m", stream: true });
    expect(body).not.toHaveProperty("temperature");
    const { text, answer } = await readAll(anthropicForm, [
      { type: "message_start", message: { usage: { input_tokens: 5, cache_read_input_tokens: 7, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hey" } }, { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t", name: "Read", input: {} } }, { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"file_path":' } }, { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '"x"}' } }, { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } }, { type: "message_stop" },
    ]);
    expect(text).toBe("hey");
    expect(answer).toMatchObject({ text: "hey", calls: [{ id: "t", name: "Read", text: '{"file_path":"x"}' }], usage: { tokens_in: 5, tokens_out: 9, tokens_cached: 7 } });
    await expect(readAll(anthropicForm, [{ type: "error", error: { type: "overloaded_error", message: "busy" } }])).rejects.toThrow("busy");
  });

  // proves D-757 against Gemini's own form: a model's call goes back with the signature it came with
  it("speaks Gemini's own form", async () => {
    const { path, body } = geminiForm.ask(asked);
    expect(path).toContain("/models/m:streamGenerateContent?alt=sse");
    expect(JSON.stringify(body)).toContain("skip_thought_signature_validator");
    expect(body["contents"]).toMatchObject([{ role: "user" }, { role: "model" }, { role: "user" }, { role: "user" }]);
    const { answer } = await readAll(geminiForm, [{ candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "Read", args: { file_path: "x" } }, thoughtSignature: "SIG" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, cachedContentTokenCount: 4, candidatesTokenCount: 3, thoughtsTokenCount: 2 } }]);
    expect(answer).toMatchObject({ calls: [{ name: "Read" }], usage: { tokens_in: 6, tokens_out: 5, tokens_cached: 4 } });
    const [call0] = answer.calls;
    const again = geminiForm.ask({ ...asked, messages: [{ role: "user", text: "u" }, { role: "assistant", text: "", calls: [{ id: call0?.id ?? "", name: "Read", input: { file_path: "x" } }], by: "p/m", ...(answer.kept === undefined ? {} : { kept: answer.kept }) }, { role: "tool", call: call0?.id ?? "", name: "Read", text: "r", failed: false }] });
    expect(JSON.stringify(again.body)).toContain("SIG");
  });

  // proves D-757: a stream's own error is an error, whatever its status was
  it("hears an error inside a stream of OpenAI's form", async () => {
    await expect(readAll(openAiForm, [{ error: { message: "upstream gone", code: 502 } }])).rejects.toThrow("upstream gone");
  });

  // proves D-757: the ways providers name a wait
  it("reads how long a provider asks to wait", () => {
    expect(waitOf({ "retry-after": "12" }, "")).toBe(12);
    expect(waitOf({ "retry-after-ms": "1500" }, "")).toBe(1.5);
    expect(waitOf({ "retry-after": "Fri, 25 Dec 2026 00:00:30 GMT" }, "", Date.parse("2026-12-25T00:00:00Z"))).toBe(30);
    expect(waitOf({}, '{"retryDelay": "32s"}')).toBe(32);
    expect(waitOf({}, "Please try again in 1m26.4s.")).toBeCloseTo(86.4);
    expect(waitOf({}, "Please try again in 740ms.")).toBeCloseTo(0.74);
    expect(waitOf({}, "slow down")).toBeNull();
  });

  // proves D-757: a key goes to its own https address alone
  it("sends no key over an open line, and names what is missing", () => {
    const way = (baseURL: string, key?: string): ReturnType<typeof providerWay> => providerWay("p", { models: {}, settings: { baseURL, apiKey: "{env:P_KEY}" } } as never, () => key);
    expect(way("https://api.example.com/v1/", "k")).toMatchObject({ base: "https://api.example.com/v1", headers: { authorization: "Bearer k" } });
    expect(way("http://127.0.0.1:11434/v1", "k").base).toBe("http://127.0.0.1:11434/v1");
    expect(() => way("http://api.example.com/v1", "k")).toThrow("https");
    expect(() => way("https://api.example.com/v1")).toThrow("P_KEY");
  });
});
