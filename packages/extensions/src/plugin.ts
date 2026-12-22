import { join } from "node:path";
import { z } from "zod";
import type { AgentProcess } from "../../engine/src/index.js";
import { type LoadedPlugin, PLUGIN_ANSWERS, type PluginAnswers, type PluginConnection, type PluginPoint, type PluginQuestions } from "../../service/src/index.js";
import { readLines } from "./lines.js";
import type { LocalServers } from "./mcp/servers.js";
import { EXTENSIONS_PLUGIN_ANSWER_MS, EXTENSIONS_PLUGIN_MAX_ANSWER_BYTES, EXTENSIONS_PLUGIN_START_SECONDS } from "./parameters.js";

/**
 * The plugin contract, version 1.0.0 (Phase 2 Increment 2.5 item 1): one JSON message a line, over the socket the
 * launcher of juno-extension opens for the plugin's process (P2-R4). The plugin sees it as its standard input and output.
 *
 *   JUNO    {"juno":"1.0.0","id":0,"hello":{"points":[...],"project":"..."}}     plugin  {"id":0,"ready":true}
 *   JUNO    {"id":7,"point":"tool.call.before","data":{"tool":"Bash","input":{...}}}
 *   plugin  {"id":7,"answer":{"decision":"deny","why":"..."}}
 *
 * JUNO asks and the plugin answers; it can ask for nothing. A message that is not the answer to a waiting question, or
 * an answer with a field its point does not take, breaks the contract: JUNO stops the process, and says what it sent.
 */
export const PLUGIN_CONTRACT_VERSION = "1.0.0";

/** The bounds in force now: how long a plugin may take to start and to answer, and the longest message JUNO takes. */
export type PluginBounds = { readonly startMs: number; readonly answerMs: number; readonly bytes: number };
export type PluginHost = { readonly local: LocalServers | null; readonly limits: () => PluginBounds; /** The names the operator put in order, first to last. */ readonly order: () => readonly string[] };

const Ready = z.strictObject({ id: z.literal(0), ready: z.literal(true) });
const Answered = z.strictObject({ id: z.number().int(), answer: z.unknown() });
/** The most of a message shown in the reason it is refused with. */
const SHOWN = 300;

type Waiting = { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void; readonly read: z.ZodType; readonly timer: NodeJS.Timeout };

const sent = (message: string): string => (message.length > SHOWN ? `${message.slice(0, SHOWN)}...` : message);

export function connectPlugin(loaded: LoadedPlugin, host: PluginHost, to: { readonly project: string; readonly broke: (why: string) => void }): PluginConnection {
  return new Connection(loaded, host, to);
}

class Connection implements PluginConnection {
  readonly #loaded: LoadedPlugin;
  readonly #host: PluginHost;
  readonly #to: { readonly project: string; readonly broke: (why: string) => void };
  readonly #waiting = new Map<number, Waiting>();
  #process: AgentProcess | null = null;
  #ready: Promise<unknown> | null = null;
  #next = 1;
  #ended: Error | null = null;

  constructor(loaded: LoadedPlugin, host: PluginHost, to: { readonly project: string; readonly broke: (why: string) => void }) {
    this.#loaded = loaded;
    this.#host = host;
    this.#to = to;
  }

  async ask<P extends PluginPoint>(point: P, data: PluginQuestions[P]): Promise<PluginAnswers[P]> {
    if (!this.#loaded.points.includes(point)) throw new Error(`it does not declare ${point}`);
    this.#ready ??= this.#start();
    await this.#ready;
    const id = this.#next;
    this.#next += 1;
    return (await this.#question(id, { id, point, data }, PLUGIN_ANSWERS[point], this.#host.limits().answerMs, EXTENSIONS_PLUGIN_ANSWER_MS.id)) as PluginAnswers[P];
  }

  close(): void {
    this.#stop(new Error("JUNO closed it"));
  }

  #start(): Promise<unknown> {
    const { plugin, folder, points } = this.#loaded;
    const { local, limits } = this.#host;
    const program = plugin === null ? undefined : local?.programs[plugin.run.program];
    if (this.#ended !== null) return Promise.reject(this.#ended);
    if (plugin === null || local === null || program === undefined) return Promise.reject(new Error(local === null ? "this copy of JUNO has no account to run a plugin in; run JUNO Setup again" : `this PC has no ${plugin?.run.program ?? "program"} JUNO may start it with`));
    // Nothing of JUNO's goes with it: no key, no variable, and a home of its own that ends with it.
    const process = local.launcher.launch({ program, args: [join(folder, plugin.run.file), ...plugin.run.args], cwd: folder, env: {}, home: "private" });
    this.#process = process;
    process.on("error", (error) => this.#end(new Error(`its program could not be started: ${error.message}`)));
    process.on("exit", (code) => this.#end(new Error(`its program ended${code === null ? "" : ` (exit ${String(code)})`}`)));
    process.stdin.on("error", () => undefined);
    readLines(process.stdout, () => limits().bytes, { line: (line) => this.#receive(line), tooLong: () => this.#broke(`it sent more than ${String(limits().bytes)} bytes in one message (the parameter ${EXTENSIONS_PLUGIN_MAX_ANSWER_BYTES.id})`) });
    return this.#question(0, { juno: PLUGIN_CONTRACT_VERSION, id: 0, hello: { points, project: this.#to.project } }, Ready, limits().startMs, EXTENSIONS_PLUGIN_START_SECONDS.id);
  }

  #question(id: number, message: unknown, read: z.ZodType, ms: number, parameter: string): Promise<unknown> {
    if (this.#ended !== null) return Promise.reject(this.#ended);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#stop(new Error(`it did not answer in time (the parameter ${parameter})`)), ms);
      this.#waiting.set(id, { resolve, reject, read, timer });
      this.#process?.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  #receive(line: string): void {
    if (this.#ended !== null) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return this.#broke(`it sent something that is no message of the contract: ${sent(line)}`);
    }
    const id = typeof message === "object" && message !== null ? (message as { id?: unknown }).id : undefined;
    const waiting = typeof id === "number" ? this.#waiting.get(id) : undefined;
    if (typeof id !== "number" || waiting === undefined) return this.#broke(`it asked JUNO for something, or answered what was not asked; a plugin only answers: ${sent(line)}`);
    const answered = id === 0 ? { success: true as const, data: message } : Answered.safeParse(message);
    const parsed = answered.success ? waiting.read.safeParse(id === 0 ? answered.data : (answered.data as { answer: unknown }).answer) : answered;
    if (!parsed.success) return this.#broke(`its answer holds what its place in JUNO does not take: ${sent(line)}`);
    this.#waiting.delete(id);
    clearTimeout(waiting.timer);
    waiting.resolve(parsed.data);
  }

  /** The contract is broken: those who wait are told by their question's failure; with none waiting, `broke` is. */
  #broke(why: string): void {
    if (this.#ended !== null) return;
    const unasked = this.#waiting.size === 0;
    this.#stop(new Error(why));
    if (unasked) this.#to.broke(why);
  }

  #stop(problem: Error): void {
    if (this.#ended !== null) return;
    this.#end(problem);
    this.#process?.stdin.end();
    this.#process?.kill("SIGKILL");
  }

  #end(problem: Error): void {
    if (this.#ended !== null) return;
    this.#ended = problem;
    for (const { reject, timer } of this.#waiting.values()) {
      clearTimeout(timer);
      reject(problem);
    }
    this.#waiting.clear();
  }
}
