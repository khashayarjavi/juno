import type { Duplex } from "node:stream";
import { z } from "zod";
import { MCP_REVISION } from "../../mediated/src/index.js";
import type { Offered } from "./forms/form.js";

/**
 * Engine `open` as the client of JUNO's own tool server (contract 1.4; Phase 3A Increment 3A.9): the tools of the MCP
 * servers the operator approved, behind the gateway. The server runs a call only after the kernel has allowed that call.
 */
const Message = z.object({ id: z.union([z.number(), z.string()]).optional(), method: z.string().optional(), result: z.record(z.string(), z.unknown()).optional(), error: z.object({ message: z.string() }).loose().optional() }).loose();
const Listed = z.object({ tools: z.array(z.object({ name: z.string().min(1), description: z.string().default(""), inputSchema: z.record(z.string(), z.unknown()) }).loose()), nextCursor: z.string().optional() });
const Result = z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional() }).loose()).default([]), structuredContent: z.unknown().optional(), isError: z.boolean().default(false) }).loose();

/** The longest name every provider takes for a tool. */
const NAME_CHARS = 64;

export class ToolServer {
  readonly #line: Duplex;
  readonly #waiting = new Map<number, { readonly resolve: (result: Readonly<Record<string, unknown>>) => void; readonly reject: (error: Error) => void }>();
  #next = 0;
  #held = "";
  #ended = false;
  /** The kernel's name of each tool, by the name the model is told. */
  #names = new Map<string, string>();
  #tools: readonly Offered[] = [];

  private constructor(line: Duplex) {
    this.#line = line;
    const letters = new TextDecoder();
    line.on("data", (piece: Buffer) => {
      this.#held += letters.decode(piece, { stream: true });
      for (let at = this.#held.indexOf("\n"); at >= 0; at = this.#held.indexOf("\n")) {
        const text = this.#held.slice(0, at);
        this.#held = this.#held.slice(at + 1);
        this.#hear(text);
      }
    });
    const over = (): void => {
      this.#ended = true;
      for (const { reject } of this.#waiting.values()) reject(new Error("the tool server ended"));
      this.#waiting.clear();
    };
    line.on("error", over);
    line.on("close", over);
    line.on("end", over);
  }

  static async open(name: string, line: Duplex): Promise<ToolServer> {
    const server = new ToolServer(line);
    await server.#ask("initialize", { protocolVersion: MCP_REVISION, capabilities: {}, clientInfo: { name: "juno", version: "1.0.0" } });
    server.#say({ method: "notifications/initialized" });
    const tools: Offered[] = [];
    let cursor: string | undefined;
    do {
      const page = Listed.parse(await server.#ask("tools/list", cursor === undefined ? {} : { cursor }));
      for (const tool of page.tools) {
        const whole = `mcp__${name}__${tool.name}`;
        const plain = whole.replace(/[^A-Za-z0-9_-]/g, "_");
        let told = plain.slice(0, NAME_CHARS);
        for (let more = 2; server.#names.has(told); more += 1) told = `${plain.slice(0, NAME_CHARS - 4)}_${String(more)}`;
        server.#names.set(told, whole);
        tools.push({ name: told, description: tool.description, input: tool.inputSchema });
      }
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    server.#tools = tools;
    return server;
  }

  get ended(): boolean {
    return this.#ended;
  }
  get tools(): readonly Offered[] {
    return this.#tools;
  }
  /** What the kernel calls the tool the model calls `told`, or undefined when it is none of this server's. */
  named(told: string): string | undefined {
    return this.#names.get(told);
  }

  /** `signal`: the operator stopped; the server is told, and its answer is waited for no longer. */
  async call(name: string, input: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<{ readonly text: string; readonly failed: boolean }> {
    const result = Result.parse(await this.#ask("tools/call", { name: name.split("__").slice(2).join("__"), arguments: input }, signal));
    const said = result.content.map((part) => part.text ?? `(${part.type})`).join("\n");
    return { text: said === "" && result.structuredContent !== undefined ? JSON.stringify(result.structuredContent) : said, failed: result.isError };
  }

  close(): void {
    this.#line.destroy();
  }

  #hear(text: string): void {
    if (text.trim() === "") return;
    let read: unknown;
    try {
      read = JSON.parse(text);
    } catch {
      return;
    }
    const message = Message.safeParse(read);
    if (!message.success) return;
    const { id, method, result, error } = message.data;
    if (method !== undefined) {
      // What it asks of its client: it is alive; nothing else is offered to it.
      if (id !== undefined) this.#say(method === "ping" ? { id, result: {} } : { id, error: { code: -32601, message: "not offered" } });
      return;
    }
    const waiting = typeof id === "number" ? this.#waiting.get(id) : undefined;
    if (waiting === undefined) return;
    this.#waiting.delete(Number(id));
    if (result === undefined) waiting.reject(new Error(error?.message ?? "the tool server gave no result"));
    else waiting.resolve(result);
  }

  #say(message: Readonly<Record<string, unknown>>): void {
    if (!this.#ended) this.#line.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  #ask(method: string, params: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
    if (this.#ended) return Promise.reject(new Error("the tool server ended"));
    this.#next += 1;
    const id = this.#next;
    return new Promise<Readonly<Record<string, unknown>>>((resolve, reject) => {
      const stopped = (): void => {
        if (!this.#waiting.delete(id)) return;
        this.#say({ method: "notifications/cancelled", params: { requestId: id } });
        reject(new Error("stopped"));
      };
      const over = <T,>(then: (value: T) => void) => (value: T): void => {
        signal?.removeEventListener("abort", stopped);
        then(value);
      };
      this.#waiting.set(id, { resolve: over(resolve), reject: over(reject) });
      this.#say({ id, method, params });
      if (signal?.aborted === true) stopped();
      else signal?.addEventListener("abort", stopped, { once: true });
    });
  }
}
