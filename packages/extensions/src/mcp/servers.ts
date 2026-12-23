import { join } from "node:path";
import type { AgentLauncher } from "../../../engine/src/index.js";
import type { LoadedServer, ServerTool, ToolAnswer, ToolClass, ToolConnection } from "../../../service/src/index.js";
import { HttpTransport, type RemoteCall } from "./http.js";
import { type ServerKeys } from "./keys.js";
import { type Answer, type ListedTool, type Listing, McpClient, ServerProblem, type Transport } from "./protocol.js";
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

const TAKEN_OUT = "[a key JUNO took out]";

/** `text` with every one of `keys` taken out; where two overlap, all that either covers goes. */
function takenOut(text: string, keys: readonly string[]): string {
  const found = keys.flatMap((key) => {
    const places: { readonly from: number; readonly to: number }[] = [];
    for (let from = text.indexOf(key); from !== -1; from = text.indexOf(key, from + 1)) places.push({ from, to: from + key.length });
    return places;
  }).sort((one, other) => one.from - other.from);
  let left = "";
  let end = 0;
  for (const { from, to } of found) {
    if (from >= end) left += text.slice(end, from) + TAKEN_OUT;
    end = Math.max(end, to);
  }
  return left + text.slice(end);
}

/**
 * THE withholding of a server's keys (item 6; D-413, D-691): the way to a server, with every key it was given taken out
 * of what it sends, before anything reads, cuts or writes it. A number that spells a key is one too.
 */
function withoutKeys(transport: Transport, keys: readonly string[]): Transport {
  const clean = (text: string): string => takenOut(text, keys);
  const every = (value: unknown): unknown => {
    if (typeof value === "string") return clean(value);
    if (typeof value === "number") return clean(String(value)) === String(value) ? value : clean(String(value));
    if (Array.isArray(value)) return value.map(every);
    return typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([name, held]) => [clean(name), every(held)])) : value;
  };
  const reason = (error: unknown): never => {
    throw error instanceof ServerProblem ? new ServerProblem(clean(error.message)) : error;
  };
  return {
    silenceMeansOlder: transport.silenceMeansOlder,
    request: async (...asked) => every(await transport.request(...asked).catch(reason)) as Answer,
    notify: (...told) => transport.notify(...told).catch(reason),
    close: () => transport.close(),
  };
}

class ServerConnection implements ToolConnection {
  readonly #loaded: LoadedServer;
  readonly #host: ServerHost;
  #client: McpClient | null = null;
  #listing: Promise<Listing> | null = null;
  #closed = false;

  constructor(loaded: LoadedServer, host: ServerHost) {
    this.#loaded = loaded;
    this.#host = host;
  }

  async tools(): ReturnType<ToolConnection["tools"]> {
    // Two that ask at once are answered by one listing; one that asks later is answered by a new one.
    this.#listing ??= this.#ask().tools().finally(() => {
      this.#listing = null;
    });
    const { tools, refused } = await this.#listing;
    return { tools: tools.map((tool): ServerTool => ({ name: tool.name, description: tool.description, input_schema: tool.input_schema, proposed: proposedClass(tool) })), refused };
  }

  async call({ name, description, input_schema }: ServerTool, input: Readonly<Record<string, unknown>>): Promise<ToolAnswer> {
    return this.#ask().call({ name, description, input_schema, hints: {} }, input);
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
    const { folder, server } = this.#loaded;
    const { keys, local, limits } = this.#host;
    const given = server.keys.flatMap((key) => {
      const value = keys.read(this.#loaded, key.name);
      if (value === null) throw new ServerProblem(`it needs its key ${key.name}, which you have not given it yet`);
      return [{ ...key, value }];
    });
    // A key shorter than this is found in ordinary words, and is no secret (D-691).
    const secret = given.map(({ value }) => value).filter((value) => value.length >= 8);
    if ("url" in server) return withoutKeys(new HttpTransport(server.url, { keys: () => Object.fromEntries(given.map(({ header = "Authorization", prefix = "", value }) => [header, `${prefix}${value}`])), call: this.#host.remote, limits }), secret);
    const program = local?.programs[server.run.program];
    if (local === null || program === undefined) throw new ServerProblem(local === null ? "this copy of JUNO has no account to run a local tool server in; run JUNO Setup again" : `this PC has no ${server.run.program} JUNO may start it with`);
    // Its keys go in its environment, never on its command line, which other accounts can read.
    const process = local.launcher.launch({ program, args: [join(folder, server.run.file), ...server.run.args], cwd: folder, env: Object.fromEntries(given.map(({ name: variable, value }) => [variable, value])), home: "private" });
    return withoutKeys(new StdioTransport(process, limits), secret);
  }
}
