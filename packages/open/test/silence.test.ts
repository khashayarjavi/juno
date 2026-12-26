import { type Server, createServer } from "node:http";
import { type AddressInfo, type Server as NetServer, type Socket, createServer as createNetServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { type Limits, type To, type Ways, ask } from "../src/ask.js";
import type { Clock } from "../src/clock.js";
import type { Asked } from "../src/forms/form.js";
import { openAiForm } from "../src/forms/openai.js";
import { streamed } from "../src/scripted-provider.js";
import { type Send, UNREACHED, machineSend } from "../src/send.js";

/**
 * The operator's first real use, fault 4 (D-768): "hello" was answered, and then his next message brought nothing for
 * 600 s, twice. A provider that answers once and then goes silent, on a real connection; the clock is the test's, so
 * nothing waits for a real one (D-465).
 */
const open: (Server | NetServer)[] = [];
const sockets = new Set<Socket>();
afterEach(() => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  for (const server of open.splice(0)) server.close();
});

/** A clock that only goes when it is told to: `pass` lets the wait of `ms` be over. */
class HandClock implements Clock {
  readonly #waits: { readonly ms: number; readonly work: () => void }[] = [];
  readonly #hoped: { readonly ms: number; readonly tell: () => void }[] = [];
  time = 0;
  now(): number {
    return this.time;
  }
  after(ms: number, work: () => void): () => void {
    const wait = { ms, work };
    this.#waits.push(wait);
    for (const hope of this.#hoped.filter((each) => each.ms === ms)) hope.tell();
    return () => {
      const at = this.#waits.indexOf(wait);
      if (at >= 0) this.#waits.splice(at, 1);
    };
  }
  /** What is being waited for now, shortest first. */
  get waits(): readonly number[] {
    return this.#waits.map(({ ms }) => ms).sort((a, b) => a - b);
  }
  /** Once somebody waits for `ms`: what comes before it runs on real sockets. */
  comes(ms: number): Promise<void> {
    return this.waits.includes(ms) ? Promise.resolve() : new Promise((tell) => this.#hoped.push({ ms, tell }));
  }
  pass(ms: number): void {
    const at = this.#waits.findIndex((wait) => wait.ms === ms);
    const [wait] = at < 0 ? [] : this.#waits.splice(at, 1);
    if (wait === undefined) throw new Error(`nothing waits for ${String(ms)} ms, but for ${this.waits.join(", ")}`);
    this.time += ms;
    wait.work();
  }
}

/** A provider on a real port: its `n`th question is answered, or never, as `answers` says; the port each came from. */
async function provider(answers: readonly ("answered" | "silent")[]): Promise<{ readonly base: string; readonly from: (number | undefined)[]; readonly asked: (n: number) => Promise<void> }> {
  const from: (number | undefined)[] = [];
  const told: (() => void)[] = [];
  const server = createServer((request, response) => {
    request.resume().once("end", () => {
      const how = answers[from.length];
      from.push(request.socket.remotePort);
      if (how === "answered") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(streamed({ text: "Hello." }).join(""));
      }
      for (const tell of told.splice(0)) tell();
    });
  });
  server.on("connection", (socket) => sockets.add(socket));
  open.push(server);
  await new Promise<void>((resolve) => void server.listen(0, "127.0.0.1", resolve));
  const asked = async (n: number): Promise<void> => {
    while (from.length < n) await new Promise<void>((resolve) => told.push(resolve));
  };
  return { base: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1`, from, asked };
}

const LIMITS: Limits = { retries: 5, retrySeconds: 2, waitSeconds: 180, stallSeconds: 600, connectSeconds: 15, firstSeconds: 60, silentRetries: 2, silenceToldSeconds: 20, lineCheckSeconds: 15 };
const ASKED: Asked = { model: "m", system: "A SECRET INSTRUCTION", messages: [{ role: "user", text: "HIS WORDS" }], tools: [], mayCall: false, sampling: { temperature: null, topP: null, output: null, outputTold: 4_096, effort: null } };
/** A question to `base`, as one on the internet unless `own`; what he is told, and JUNO's log. */
function question(base: string, clock: Clock, more: { readonly own?: boolean; readonly send?: Send; readonly proxy?: Ways["proxy"]; readonly last?: Ways["last"] } = {}) {
  const notices: string[] = [];
  const log: string[] = [];
  const to: To = { form: openAiForm, base, headers: { authorization: "Bearer HIS-KEY" }, model: "far/model", own: more.own ?? false, secrets: ["HIS-KEY"] };
  const ways: Ways = { proxy: more.proxy ?? (() => Promise.resolve(null)), last: more.last ?? new Map(), log: (line) => log.push(line) };
  const stop = new AbortController();
  return { notices, log, stop, answer: ask(to, ASKED, more.send ?? machineSend, LIMITS, stop.signal, { partial: () => undefined, notice: (text) => notices.push(text) }, clock, ways) };
}

describe("a provider that answers once and then goes silent (D-768)", () => {
  it("is asked again after a minute, on a new connection, and he is told how long JUNO has waited", async () => {
    const { base, from, asked } = await provider(["answered", "silent", "answered"]);
    const clock = new HandClock();
    await expect(question(base, clock).answer).resolves.toMatchObject({ text: "Hello." });
    const second = question(base, clock);
    await asked(2);
    // 20 s to tell him, 60 s for the first sign of life: not the 600 s a model on his own computer may think.
    expect(clock.waits).toEqual([20_000, 60_000]);
    clock.pass(20_000);
    expect(second.notices).toEqual(["far/model has sent nothing for 20 s. JUNO waits until 60 s, then asks again on a new connection."]);
    clock.pass(20_000);
    expect(second.notices.at(-1)).toContain("nothing for 40 s");
    clock.pass(60_000);
    await clock.comes(2_000);
    clock.pass(2_000);
    await expect(second.answer).resolves.toMatchObject({ text: "Hello." });
    expect(new Set(from).size).toBe(3);
    // The log says when each question connected, was first answered and ended: no word of his, no key.
    expect(second.log).toHaveLength(2);
    expect(second.log[0]).toMatch(/^\S+Z model request: 127\.0\.0\.1:\d+ far\/model, try 1, direct, 1 messages, 0 tools; connected after \d+ ms, first answered never, ended after \d+ ms: failed \(stalled\)$/);
    expect(second.log[1]).toMatch(/try 2, direct, .*connected after \d+ ms, first answered after \d+ ms, ended after \d+ ms: answered$/);
    expect(second.log.join()).not.toMatch(/HIS|SECRET|Hello/);
  });

  it("ends the turn when it stays silent, each try twice as patient as the one before", async () => {
    const { base, asked } = await provider(["silent", "silent", "silent"]);
    const clock = new HandClock();
    const { answer, notices } = question(base, clock);
    const failed = expect(answer).rejects.toMatchObject({ code: "stalled" });
    for (const [index, seconds] of [60, 120, 240].entries()) {
      await asked(index + 1);
      clock.pass(seconds * 1_000);
      if (index === 2) break;
      await clock.comes(2_000 * 2 ** index);
      clock.pass(2_000 * 2 ** index);
    }
    await failed;
    expect(notices).toHaveLength(2);
  });

  // The long wait stays for a server on his own computer.
  it("waits as long as before for a model on his own computer", async () => {
    const { base, asked } = await provider(["silent"]);
    const clock = new HandClock();
    const { answer, stop } = question(base, clock, { own: true });
    await asked(1);
    expect(clock.waits).toEqual([20_000, 600_000]);
    stop.abort();
    await expect(answer).rejects.toThrow();
  });

  it("does not wait for an address that never lets it in", async () => {
    // It takes the connection and never says a word of TLS.
    const server = createNetServer((socket) => void sockets.add(socket.on("error", () => undefined)));
    open.push(server);
    await new Promise<void>((resolve) => void server.listen(0, "127.0.0.1", resolve));
    const connected: string[] = [];
    const line = { connectMs: 20, checkMs: 1_000, proxy: null, connected: () => connected.push("connected") };
    await expect(machineSend(`https://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1`, { headers: {}, body: "{}", signal: new AbortController().signal, line })).rejects.toMatchObject({ code: UNREACHED });
    expect(connected).toEqual([]);
  });

  /** A proxy that takes the question of where to go, says `first`, and then nothing ever: a VPN whose own way out is dead. */
  const deadProxy = async (first: string): Promise<{ readonly address: string; readonly asked: Promise<void> }> => {
    let tell = (): void => undefined;
    const asked = new Promise<void>((resolve) => (tell = resolve));
    const server = createNetServer((socket) => {
      sockets.add(socket.on("error", () => undefined));
      socket.once("data", () => {
        socket.write(first);
        tell();
      });
    });
    open.push(server);
    await new Promise<void>((resolve) => void server.listen(0, "127.0.0.1", resolve));
    return { address: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, asked };
  };

  // Node.js tells nobody that a question was ended while its proxy keeps silent: without JUNO's own word the turn never ended.
  it.each([["never answers", ""], ["opens the way and then keeps silent", "HTTP/1.1 200 OK\r\n\r\n"]])("ends in time, and at once when he stops, behind a proxy that %s", async (_what, first) => {
    const late = await deadProxy(first);
    const line = { connectMs: 20, checkMs: 1_000, proxy: { HTTPS_PROXY: late.address }, connected: () => undefined };
    await expect(machineSend("https://provider.invalid/v1", { headers: {}, body: "{}", signal: new AbortController().signal, line })).rejects.toMatchObject({ code: UNREACHED });
    const { address, asked } = await deadProxy(first);
    const { answer, stop, log } = question("https://provider.invalid/v1", new HandClock(), { proxy: () => Promise.resolve({ HTTPS_PROXY: address }), last: new Map([["provider.invalid", "proxy"]]) });
    await asked;
    stop.abort();
    await expect(answer).rejects.toThrow();
    expect(log.at(-1)).toMatch(/: stopped$/);
  });

  it("waits for the system to name its proxy no longer than for a line, and stops at once meanwhile", async () => {
    const send: Send = () => Promise.reject(Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }));
    const never = { send, proxy: () => new Promise<null>(() => undefined) };
    const clock = new HandClock();
    const slow = question("https://provider.invalid/v1", clock, never);
    await clock.comes(15_000);
    clock.pass(15_000);
    // It goes on without one.
    await clock.comes(2_000);
    slow.stop.abort();
    await expect(slow.answer).rejects.toThrow();
    const second = new HandClock();
    const stopped = question("https://provider.invalid/v1", second, never);
    await second.comes(15_000);
    stopped.stop.abort();
    await expect(stopped.answer).rejects.toThrow();
    expect(stopped.notices).toEqual([]);
  });

  // A browser goes by the system's proxy; JUNO goes straight, and by the proxy where that leads nowhere.
  it("tries the system's proxy when the straight way leads nowhere, and keeps the way that answered", async () => {
    const proxies: (string | undefined)[] = [];
    const send: Send = (_url, { line }) => {
      proxies.push(line?.proxy?.["HTTPS_PROXY"]);
      if (line?.proxy === null) return Promise.reject(Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }));
      return Promise.resolve({ status: 200, headers: {}, body: (async function* () { yield await Promise.resolve(Buffer.from(streamed({ text: "Hello." }).join(""))); })() });
    };
    const clock = new HandClock();
    const more = { send, proxy: () => Promise.resolve({ HTTPS_PROXY: "http://127.0.0.1:7890" }), last: new Map<string, "direct" | "proxy">() };
    const first = question("https://provider.invalid/v1", clock, more);
    await clock.comes(2_000);
    clock.pass(2_000);
    await expect(first.answer).resolves.toMatchObject({ text: "Hello." });
    expect(first.log[1]).toContain("through the system's proxy");
    await expect(question("https://provider.invalid/v1", clock, more).answer).resolves.toMatchObject({ text: "Hello." });
    expect(proxies).toEqual([undefined, "http://127.0.0.1:7890", "http://127.0.0.1:7890"]);
  });
});
