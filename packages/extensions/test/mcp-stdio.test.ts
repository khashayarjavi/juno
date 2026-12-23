import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import type { AgentLaunch, AgentProcess } from "../../engine/src/index.js";
import type { LoadedServer } from "../../service/src/index.js";
import { ServerKeys } from "../src/mcp/keys.js";
import { connectServer } from "../src/mcp/servers.js";

/** Phase 2 Increment 2.4 item 1: a local tool server's program, spoken to over its standard input and output. */
type Message = { readonly id?: number; readonly method?: string; readonly error?: unknown; readonly params?: Record<string, unknown> };

/** A program: `answer` gets each message it is sent, and what writes a line of its output. */
class Program extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly started = Promise.resolve({ pid: 1, uid: 1 });
  readonly sent: Message[] = [];
  killed = false;

  constructor(answer: (message: Message, write: (line: string) => void, program: Program) => void) {
    super();
    let held = "";
    this.stdin.on("data", (chunk: Buffer) => {
      const lines = (held + chunk.toString("utf8")).split("\n");
      held = lines.pop() ?? "";
      for (const line of lines) {
        const message = JSON.parse(line) as Message;
        this.sent.push(message);
        answer(message, (text) => void this.stdout.write(`${text}\n`), this);
      }
    });
  }
  kill(): boolean {
    this.killed = true;
    return true;
  }
}

const SERVER = { name: "notes", title: "Notes", description: "", kind: "mcp-server", version: "1.0.0", hash: "a".repeat(64), folder: "/store/notes", source: { kind: "folder", place: "C:\\notes" }, server: { run: { program: "node", file: "server.mjs", args: ["--quiet"] }, keys: [] } } as unknown as LoadedServer;
const launches: AgentLaunch[] = [];
const connect = (program: Program): ReturnType<typeof connectServer> =>
  connectServer(SERVER, {
    local: { launcher: { account: 1, launch: (spec: AgentLaunch) => (launches.push(spec), program as unknown as AgentProcess) } as never, programs: { node: "/opt/node" } },
    remote: () => Promise.reject(new Error("no address is asked")),
    keys: new ServerKeys("/nowhere"),
    limits: () => ({ startMs: 60_000, callMs: 60_000, bytes: 1_000, tools: 10 }),
  });
const TOOL = { name: "read", description: "Reads.", inputSchema: { type: "object" } };
/** A server of the `initialize` era; `call` answers a tool's call. */
const older = (call: (id: number, write: (line: string) => void, program: Program) => void): Program =>
  new Program(({ id, method }, write, program) => {
    if (id === undefined || method === undefined) return;
    const reply = (body: Record<string, unknown>): void => write(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
    if (method === "server/discover") reply({ error: { code: -32601, message: "Method not found" } });
    else if (method === "initialize") reply({ result: { protocolVersion: "2025-11-25" } });
    else if (method === "tools/list") reply({ result: { tools: [TOOL] } });
    else call(id, write, program);
  });

describe("Increment 2.4 item 1: a local server over its standard input and output", () => {
  // proves items 1 and 2: it is started by its launcher with a program and arguments, no shell, and JUNO answers none of its own requests
  it("starts the program by name, uses its tools, and grants the server nothing it asks for", async () => {
    const program = older((id, write) => {
      write(JSON.stringify({ jsonrpc: "2.0", id: "s1", method: "sampling/createMessage", params: {} }));
      write(JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "milk" }] } }));
    });
    const connection = connect(program);
    const { tools } = await connection.tools();
    expect(await connection.call(tools[0] as never, {})).toEqual({ content: [{ type: "text", text: "milk" }], isError: false });
    expect(launches.at(-1)).toMatchObject({ program: "/opt/node", args: [join("/store/notes", "server.mjs"), "--quiet"], env: {}, home: "private" });
    expect(program.sent.at(-1)).toMatchObject({ id: "s1", error: { code: -32601 } });
    connection.close();
    expect(program.killed).toBe(true);
    await expect(connection.tools()).rejects.toThrow("JUNO closed it");
  });

  // proves item 1 (fail closed): a server that ends, floods, or writes no message of the protocol fails the call, in plain words
  it("fails the call that waits when the program ends, sends too much, or writes something else", async () => {
    const ways: [(id: number, write: (line: string) => void, program: Program) => void, string][] = [
      [(_id, _write, program) => void program.emit("exit", 3), "its program ended (exit 3)"],
      [(_id, write) => write("x".repeat(2_000)), "is not a message of the protocol"],
      [(_id, _write, program) => void program.stdout.write("x".repeat(2_000)), "more than 1000 bytes"],
    ];
    for (const [call, why] of ways) {
      const program = older(call);
      const connection = connect(program);
      const { tools } = await connection.tools();
      await expect(connection.call(tools[0] as never, {})).rejects.toThrow(why);
      await expect(connection.tools()).rejects.toThrow(why);
    }
  });
});
