import { execFile } from "node:child_process";
import { platform } from "../../platform/src/index.js";

/**
 * The scripted side of an engine's MCP client (D-002; Phase 2 Increment 2.4), for the engines' scripted transports: it
 * starts the one tool server a session names, exactly as named, and speaks the protocol to it over standard input and
 * output, as Claude Code and OpenCode do. What it offers and answers is the server's own.
 */
export type ScriptedTool = { readonly name: string; readonly description: string; readonly inputSchema: Readonly<Record<string, unknown>> };

export class ScriptedToolClient {
  readonly #child: ReturnType<typeof execFile>;
  readonly #waiting = new Map<number, (message: { readonly result?: Record<string, unknown>; readonly error?: { readonly message: string } }) => void>();
  #next = 0;
  #held = "";

  private constructor(server: { readonly command: string; readonly args: readonly string[] }) {
    this.#child = execFile(server.command, [...server.args], { env: { ...platform().processes.bareEnvironment() }, encoding: "utf8", maxBuffer: Number.MAX_SAFE_INTEGER }, () => {
      for (const answer of this.#waiting.values()) answer({ error: { message: "the tool server ended" } });
      this.#waiting.clear();
    });
    this.#child.stdin?.on("error", () => undefined);
    this.#child.stdout?.on("data", (chunk: string) => {
      this.#held += chunk;
      for (let at = this.#held.indexOf("\n"); at >= 0; at = this.#held.indexOf("\n")) {
        const message = JSON.parse(this.#held.slice(0, at)) as { id: number; result?: Record<string, unknown>; error?: { message: string } };
        this.#held = this.#held.slice(at + 1);
        this.#waiting.get(message.id)?.(message);
        this.#waiting.delete(message.id);
      }
    });
  }

  static async open(server: { readonly command: string; readonly args: readonly string[] }): Promise<ScriptedToolClient> {
    const client = new ScriptedToolClient(server);
    await client.#ask("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "scripted", version: "1.0.0" } });
    client.#child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    return client;
  }

  async tools(): Promise<readonly ScriptedTool[]> {
    return (await this.#ask("tools/list", {}))["tools"] as readonly ScriptedTool[];
  }

  call(name: string, input: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
    return this.#ask("tools/call", { name, arguments: input });
  }

  close(): void {
    this.#child.stdin?.end();
    this.#child.kill();
  }

  #ask(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.#next += 1;
    const id = this.#next;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, ({ result, error }) => (result === undefined ? reject(new Error(error?.message ?? "no result")) : resolve(result)));
      this.#child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }
}
