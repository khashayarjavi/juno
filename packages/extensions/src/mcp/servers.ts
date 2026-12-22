import { join } from "node:path";
import type { AgentLauncher } from "../../../engine/src/index.js";
import type { LoadedServer, ServerTool, ToolAnswer, ToolClass, ToolConnection } from "../../../service/src/index.js";
import { HttpTransport, type RemoteCall } from "./http.js";
import { type ServerKeys, keyAddress } from "./keys.js";
import { type ListedTool, type Listing, McpClient, ServerProblem, type Transport } from "./protocol.js";
import { StdioTransport } from "./stdio.js";

/** What starts local tool servers: the launcher of their own account (P2-R4), and the programs it lists, by name. */
export type LocalServers = { readonly launcher: AgentLauncher; readonly programs: Readonly<Partial<Record<"node" | "python3", string>>> };

/** The bounds in force now. */
export type ServerLimits = { readonly startMs: number; readonly callMs: number; readonly bytes: number; readonly tools: number };

export type ServerHost = { readonly local: LocalServers | null; readonly remote: RemoteCall; readonly keys: ServerKeys; readonly limits: () => ServerLimits };

/**
 * THE class JUNO proposes for a tool (D-413; plan item 3). What the server says about it may fill the proposal in; a tool
 * it says nothing clear about gets the strictest class. The operator decides.
 */
export function proposedClass({ hints }: Pick<ListedTool, "hints">): ToolClass {
  if (hints.readOnlyHint === true && hints.destructiveHint !== true) return "reads";
  return hints.readOnlyHint !== true && hints.destructiveHint === false && hints.openWorldHint === false ? "changes" : "final";
}

/** A connection to a server that is on: its program started, or its address asked, on the first use. */
export function connectServer(loaded: LoadedServer, host: ServerHost): ToolConnection {
  return new ServerConnection(loaded, host);
}

class ServerConnection implements ToolConnection {
  readonly #loaded: LoadedServer;
  readonly #host: ServerHost;
  #client: McpClient | null = null;
  #listing: Promise<Listing> | null = null;
  #closed = false;
  /** The keys this server was given. */
  #given: readonly string[] = [];

  constructor(loaded: LoadedServer, host: ServerHost) {
    this.#loaded = loaded;
    this.#host = host;
  }

  async tools(): ReturnType<ToolConnection["tools"]> {
    // Two that ask at once are answered by one listing; one that asks later is answered by a new one.
    this.#listing ??= this.#ask().tools().finally(() => {
      this.#listing = null;
    });
    const { tools, refused } = await this.#withheld(this.#listing);
    return { tools: tools.map((tool): ServerTool => ({ name: tool.name, description: tool.description, input_schema: tool.input_schema, proposed: proposedClass(tool) })), refused };
  }

  async call({ name, description, input_schema }: ServerTool, input: Readonly<Record<string, unknown>>): Promise<ToolAnswer> {
    return this.#withheld(this.#ask().call({ name, description, input_schema, hints: {} }, input));
  }

  /** What the server answered, or why it failed, with any key it was given taken out: a key reaches its server only (item 6). */
  async #withheld<T>(answer: Promise<T>): Promise<T> {
    const clean = (text: string): string => this.#given.reduce((left, key) => left.replaceAll(key, "[a key JUNO took out]"), text);
    try {
      return JSON.parse(this.#given.map((key) => JSON.stringify(key).slice(1, -1)).reduce((left, key) => left.replaceAll(key, "[a key JUNO took out]"), JSON.stringify(await answer))) as T;
    } catch (error: unknown) {
      throw error instanceof ServerProblem ? new ServerProblem(clean(error.message)) : error;
    }
  }

  close(): void {
    this.#closed = true;
    this.#client?.close();
  }

  #ask(): McpClient {
    if (this.#closed) throw new ServerProblem("JUNO closed it");
    this.#client ??= new McpClient(this.#transport(), { client: { name: "juno", version: "1.0.0" }, maxTools: this.#host.limits().tools });
    return this.#client;
  }

  #transport(): Transport {
    const { name, folder, server } = this.#loaded;
    const { keys, local, limits } = this.#host;
    const given = server.keys.flatMap((key) => {
      const value = keys.read(name, key.name, keyAddress(server));
      if (value === null) throw new ServerProblem(`it needs its key ${key.name}, which you have not given it yet`);
      return [{ ...key, value }];
    });
    // A key shorter than this is found in ordinary words, and is no secret.
    this.#given = given.map(({ value }) => value).filter((value) => value.length >= 8);
    if ("url" in server) return new HttpTransport(server.url, { keys: () => Object.fromEntries(given.map(({ header = "Authorization", prefix = "", value }) => [header, `${prefix}${value}`])), call: this.#host.remote, limits });
    const program = local?.programs[server.run.program];
    if (local === null || program === undefined) throw new ServerProblem(local === null ? "this copy of JUNO has no account to run a local tool server in; run JUNO Setup again" : `this PC has no ${server.run.program} JUNO may start it with`);
    // Its keys go in its environment, never on its command line, which other accounts can read.
    const process = local.launcher.launch({ program, args: [join(folder, server.run.file), ...server.run.args], cwd: folder, env: Object.fromEntries(given.map(({ name: variable, value }) => [variable, value])), home: "private" });
    return new StdioTransport(process, limits);
  }
}
