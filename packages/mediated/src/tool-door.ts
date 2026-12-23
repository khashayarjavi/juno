import { platform } from "../../platform/src/index.js";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { type Duplex, duplexPair } from "node:stream";
import { fileURLToPath } from "node:url";
import { SessionLayer } from "../../enforcement/src/index.js";
import { DOOR_TOOL_PREFIX, type DoorTools, type OpenDoor, TOOL_DOOR, type ToolDoors } from "../../service/src/index.js";
import { lines } from "./gateway-stdio.js";

/**
 * The door of an engine run's tool servers (Phase 2 Increment 2.4 item 2; spec §4.3 mode B): the one MCP server the
 * engine is given. The engine starts the stdio shim (`juno-mcp.js`), as the agent account, and the shim relays each line
 * to this socket, which the service serves in a folder of its own that only the service and the agent account can enter.
 * No key and no token goes to the engine: whoever reaches the socket still gets no call through, because the door runs
 * a call only when the kernel has just allowed exactly that call (`take`), and once.
 */

/** What the door is served in: the exchange folder the engines share with the service (D-511), and the shim's start. */
export type ToolDoorOptions = {
  readonly exchange: string;
  /** Takes the kernel's allowance of this very call: true once for each call it allowed, else false. */
  readonly take: (run: string, tool: string, input: Readonly<Record<string, unknown>>) => boolean;
  /** The shim's program and file; this copy of JUNO's own unless a test gives its own. */
  readonly shim?: { readonly command: string; readonly file: string };
};

/** The versions of the protocol an engine's MCP client may speak with the door, newest first. */
const VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type Message = { readonly id?: unknown; readonly method?: unknown; readonly params?: { readonly protocolVersion?: unknown; readonly name?: unknown; readonly arguments?: unknown } };

export class ToolDoorService implements ToolDoors {
  readonly #options: ToolDoorOptions;

  constructor(layer: unknown, options: ToolDoorOptions) {
    // D-194, D-457: only on the one service's layer, which the shared start-up check opened.
    SessionLayer.require(layer, "hook");
    this.#options = options;
  }

  async open(run: string, tools: DoorTools): Promise<OpenDoor> {
    const folder = join(this.#options.exchange, `tools-${randomBytes(12).toString("hex")}`);
    const path = join(folder, "tools.sock");
    // A Unix socket's path is cut at the system's limit: refused here instead (as D-549).
    const { longest } = platform().channels;
    if (longest !== null && Buffer.byteLength(path) > longest) throw new Error(`the exchange folder ${this.#options.exchange} is too deep for the tools' socket`);
    mkdirSync(folder, { mode: 0o750 });
    chmodSync(folder, 0o750);
    const sockets = new Set<Duplex>();
    const serve = (socket: Duplex): void => {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => sockets.delete(socket));
      lines(socket, (line) => void this.#answer(run, tools, line).then((answer) => {
        if (answer !== null && !socket.destroyed) socket.write(`${JSON.stringify(answer)}\n`);
      }), () => socket.end());
    };
    const server = createServer(serve);
    const connect = (): Duplex => {
      const [engine, juno] = duplexPair();
      serve(juno);
      return engine;
    };
    const close = (): void => {
      for (const socket of sockets) socket.destroy();
      server.close();
      rmSync(folder, { recursive: true, force: true });
    };
    try {
      // Whoever can enter the folder (the service, and the agent account through the folder's group) may connect.
      await platform().channels.listen(server, path, 0o666);
    } catch (error: unknown) {
      close();
      throw error;
    }
    const shim = this.#options.shim ?? { command: process.execPath, file: fileURLToPath(new URL("./juno-mcp.js", import.meta.url)) };
    return { command: shim.command, args: [shim.file, "--socket", path], connect, close };
  }

  async #answer(run: string, tools: DoorTools, line: string): Promise<Record<string, unknown> | null> {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return { jsonrpc: "2.0", id: null, error: { code: -32700, message: "JUNO could not read this message" } };
    }
    if (typeof message !== "object" || (message as unknown) === null) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "JUNO could not read this message" } };
    const { id, method, params } = message;
    if (id === undefined) return null;
    const result = (value: Record<string, unknown>): Record<string, unknown> => ({ jsonrpc: "2.0", id, result: value });
    const serverInfo = { name: TOOL_DOOR, version: "1.0.0" };
    // A list may change with every look, so no client may keep one.
    const fresh = { resultType: "complete", ttlMs: 0, cacheScope: "private" };
    try {
      switch (method) {
        case "initialize": {
          const asked = params?.protocolVersion;
          return result({ protocolVersion: typeof asked === "string" && VERSIONS.includes(asked) ? asked : VERSIONS[1], capabilities: { tools: {} }, serverInfo });
        }
        case "server/discover":
          return result({ ...fresh, supportedVersions: VERSIONS, capabilities: { tools: {} }, _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } });
        case "ping":
          return result({});
        case "tools/list":
          return result({ ...fresh, tools: (await tools.list()).map(({ offered, description, input_schema }) => ({ name: offered, description, inputSchema: input_schema })) });
        case "tools/call": {
          const { name, arguments: input = {} } = params ?? {};
          if (typeof name !== "string" || typeof input !== "object" || input === null || Array.isArray(input)) return { jsonrpc: "2.0", id, error: { code: -32602, message: "JUNO could not read this call" } };
          if (!this.#options.take(run, `${DOOR_TOOL_PREFIX}${name}`, input as Record<string, unknown>)) return result(refused("JUNO's kernel did not allow this call, so it did not run"));
          const answer = await tools.call(name, input as Record<string, unknown>).catch((error: unknown) => refused(`the tool's server failed: ${error instanceof Error ? error.message : String(error)}`));
          return result({ resultType: "complete", content: answer.content, isError: answer.isError });
        }
        default:
          return { jsonrpc: "2.0", id, error: { code: -32601, message: "JUNO's tools take no such request" } };
      }
    } catch (error: unknown) {
      return { jsonrpc: "2.0", id, error: { code: -32603, message: `JUNO could not answer: ${error instanceof Error ? error.message : String(error)}` } };
    }
  }
}

function refused(text: string): { readonly content: readonly unknown[]; readonly isError: boolean; readonly resultType: string } {
  return { resultType: "complete", content: [{ type: "text", text }], isError: true };
}
