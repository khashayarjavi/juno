import { type Duplex, duplexPair } from "node:stream";
import { createInterface } from "node:readline";

/**
 * JUNO's page reader as an engine sees it (the director's order of 2026-12-26, point 5; layer L5). The reader is an
 * optional module behind this contract: an engine offers its one tool to its model, and lends it JUNO's door and hands.
 * The reader does nothing of itself: every address and every file goes through `judged`.
 */
export type ReaderTool = { readonly name: string; readonly description: string; readonly input: Readonly<Record<string, unknown>> };
export type ReaderDone = { readonly text: string; readonly failed: boolean };

export interface ReaderHands {
  /**
   * THE door: asks the kernel for one call of the tool table (`WebFetch` for an address, `Write` for a file), runs `work`
   * only when it is allowed, and gives the kernel the result. A call that is not allowed answers why, as failed.
   */
  judged(tool: "WebFetch" | "Write", input: Readonly<Record<string, unknown>>, work: () => Promise<ReaderDone>): Promise<ReaderDone>;
  /** Where a path the model named lies, as the kernel is asked for it. */
  path(given: string): string;
  /** Puts a file in the project where the kernel allowed it, following no link. */
  write(path: string, content: Uint8Array): void;
  readonly signal: AbortSignal;
}

export interface PageReader {
  /** Why it does not run on this computer, in words for him; null when it does. */
  readonly unavailable: string | null;
  readonly tool: ReaderTool;
  read(input: Readonly<Record<string, unknown>>, hands: ReaderHands): Promise<ReaderDone>;
}

/** The newest version of the protocol this server speaks; a client that asks for another is told the one it asked for. */
const PROTOCOL = "2025-06-18";

/**
 * The reader's tool for an engine that takes tools only as a tool server (Model Context Protocol, one JSON message a
 * line): JUNO's end of a connection, in this process. It lists the one tool and hands its calls to `call`, one at a time.
 */
export function readerServer(tool: ReaderTool, call: (input: Readonly<Record<string, unknown>>) => Promise<ReaderDone>): () => Duplex {
  return () => {
    const [theirs, ours] = duplexPair();
    let queue: Promise<unknown> = Promise.resolve();
    const send = (message: Readonly<Record<string, unknown>>): void => {
      if (!ours.destroyed && ours.writable) ours.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    };
    ours.on("error", () => undefined);
    const lines = createInterface({ input: ours, crlfDelay: Infinity });
    lines.on("error", () => undefined);
    lines.on("line", (line) => {
      let asked: { id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown; protocolVersion?: unknown } };
      try {
        asked = JSON.parse(line) as typeof asked;
      } catch {
        return;
      }
      const { id, method, params } = asked ?? {};
      if (id === undefined || typeof method !== "string") return;
      if (method === "initialize") return send({ id, result: { protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: "juno-reader", version: "1" } } });
      if (method === "ping") return send({ id, result: {} });
      if (method === "tools/list") return send({ id, result: { tools: [{ name: tool.name, description: tool.description, inputSchema: tool.input }] } });
      if (method !== "tools/call" || params?.name !== tool.name) return send({ id, error: { code: -32601, message: "JUNO's reader has no such method" } });
      const input = typeof params.arguments === "object" && params.arguments !== null ? (params.arguments as Record<string, unknown>) : {};
      queue = queue.then(async () => {
        const done = await call(input).catch((error: unknown): ReaderDone => ({ text: error instanceof Error ? error.message : String(error), failed: true }));
        send({ id, result: { content: [{ type: "text", text: done.text }], isError: done.failed } });
      });
    });
    return theirs;
  };
}
