import { StringDecoder } from "node:string_decoder";
import type { AgentProcess } from "../../../engine/src/index.js";
import { type Answer, ServerProblem, type Transport, said } from "./protocol.js";

/**
 * A local tool server over its standard input and output, one JSON-RPC message a line (MCP 2026-07-28, stdio). The
 * process is the launcher's (P2-R4): this side only speaks to it. A line too long, one that is not JSON, and the
 * process's end each fail every call that waits (fail closed).
 */
export class StdioTransport implements Transport {
  readonly silenceMeansOlder = true;
  readonly #process: AgentProcess;
  readonly #limits: () => { readonly callMs: number; readonly startMs: number; readonly bytes: number };
  readonly #waiting = new Map<number, { readonly resolve: (answer: Answer) => void; readonly reject: (error: ServerProblem) => void; readonly timer: NodeJS.Timeout }>();
  #next = 1;
  #ended: ServerProblem | null = null;

  constructor(process: AgentProcess, limits: () => { readonly callMs: number; readonly startMs: number; readonly bytes: number }) {
    this.#process = process;
    this.#limits = limits;
    process.on("error", (error) => this.#end(new ServerProblem(`its program could not be started: ${error.message}`)));
    process.on("exit", (code) => this.#end(new ServerProblem(`its program ended${code === null ? "" : ` (exit ${String(code)})`}`)));
    process.stdin.on("error", () => undefined);
    const decoder = new StringDecoder("utf8");
    let held: string[] = [];
    let size = 0;
    process.stdout.on("data", (chunk: Buffer) => {
      if (this.#ended !== null) return;
      const [first = "", ...rest] = decoder.write(chunk).split("\n");
      held.push(first);
      size += first.length;
      for (const part of rest) {
        const line = held.join("");
        held = [part];
        size = part.length;
        if (line.trim() !== "") this.#receive(line);
      }
      if (size > this.#limits().bytes) this.#stop(new ServerProblem(`it sent more than ${String(this.#limits().bytes)} bytes in one answer (the parameter extensions.server_max_answer_bytes)`));
    });
  }

  async request(method: string, params: Readonly<Record<string, unknown>>, options: { readonly era: "current" | "older" }): Promise<Answer> {
    if (this.#ended !== null) throw this.#ended;
    const id = this.#next;
    this.#next += 1;
    const { callMs, startMs } = this.#limits();
    const starting = method === "server/discover" || (method === "initialize" && options.era === "older");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        if (!starting) this.#send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
        reject(new ServerProblem(`it did not answer in time (the parameter extensions.${starting ? "server_start_seconds" : "server_call_seconds"})`));
      }, starting ? startMs : callMs);
      this.#waiting.set(id, { resolve, reject, timer });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string): Promise<void> {
    this.#send({ jsonrpc: "2.0", method });
    return Promise.resolve();
  }

  close(): void {
    this.#stop(new ServerProblem("JUNO closed it"));
  }

  #send(message: unknown): void {
    if (this.#ended === null) this.#process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #receive(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.#stop(new ServerProblem("it wrote something on its output that is not a message of the protocol"));
      return;
    }
    if (typeof message !== "object" || message === null) return;
    const { id, method, result, error } = message as { id?: unknown; method?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } };
    if (typeof method === "string") {
      // The server's own request (a question to the user, a model's answer, a folder): JUNO gives none.
      if (id !== undefined) this.#send({ jsonrpc: "2.0", id, error: { code: -32601, message: "JUNO answers no request from a tool server" } });
      return;
    }
    const waiting = typeof id === "number" ? this.#waiting.get(id) : undefined;
    if (typeof id !== "number" || waiting === undefined) return;
    this.#waiting.delete(id);
    clearTimeout(waiting.timer);
    waiting.resolve(error === undefined ? { result } : answeredError(error));
  }

  #stop(problem: ServerProblem): void {
    if (this.#ended !== null) return;
    this.#end(problem);
    // The specification's own order: its input closed, then the process stopped. The launcher ends its whole group.
    this.#process.stdin.end();
    this.#process.kill("SIGKILL");
  }

  #end(problem: ServerProblem): void {
    if (this.#ended !== null) return;
    this.#ended = problem;
    for (const { reject, timer } of this.#waiting.values()) {
      clearTimeout(timer);
      reject(problem);
    }
    this.#waiting.clear();
  }
}

export function answeredError(error: unknown): Answer {
  const { code, message } = (typeof error === "object" && error !== null ? error : {}) as { code?: unknown; message?: unknown };
  return { error: { code: typeof code === "number" ? code : 0, message: typeof message === "string" ? message : said(message ?? "no reason given") } };
}
