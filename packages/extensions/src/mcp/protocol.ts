import { hiddenCharacter } from "../hidden.js";
import { headerParams } from "./headers.js";

/**
 * JUNO's side of the Model Context Protocol, as a client (Phase 2 Increment 2.4 item 1), from the published
 * specification of revision 2026-07-28 (modelcontextprotocol.io/specification/2026-07-28), with that revision's own
 * fallback to servers of the `initialize` era. JUNO offers a server no client capability: a server that asks for the
 * user's input, for a model's answer or for a folder gets a refusal. Tools are all JUNO reads from one.
 */
export const MCP_VERSION = "2026-07-28";
/** The versions of the `initialize` era JUNO also speaks, newest first. */
export const MCP_OLDER_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
/** The error codes only a server of the current era answers with (UnsupportedProtocolVersion, HeaderMismatch, MissingRequiredClientCapability). */
const CURRENT_ERRORS: ReadonlySet<number> = new Set([-32022, -32020, -32021]);

/** A tool server could not be used: the message is the reason, in plain words. */
export class ServerProblem extends Error {
  override readonly name = "ServerProblem";
}

export type Answer = { readonly result: unknown } | { readonly error: { readonly code: number; readonly message: unknown } };

/** The way to a server: one request, one answer. `headers` are for a remote server's requests only. */
export interface Transport {
  /** Rejects with a `ServerProblem` when the server cannot be reached or does not answer in time. */
  request(method: string, params: Readonly<Record<string, unknown>>, options: { readonly version: string; readonly era: "current" | "older"; readonly headers?: Readonly<Record<string, string>> }): Promise<Answer>;
  notify(method: string, version: string): Promise<void>;
  /** Whether a failed first request of the current era may mean a server of the older one. */
  readonly silenceMeansOlder: boolean;
  close(): void;
}

/** A tool as its server describes it: what the operator is shown, and what a change of is held against. */
export type ListedTool = { readonly name: string; readonly description: string; readonly input_schema: Readonly<Record<string, unknown>>; readonly hints: Readonly<Partial<Record<"readOnlyHint" | "destructiveHint" | "openWorldHint", boolean>>> };
export type Listing = { readonly tools: readonly ListedTool[]; readonly refused: readonly { readonly name: string; readonly reason: string }[] };
export type CallAnswer = { readonly content: readonly unknown[]; readonly isError: boolean };

const plainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** What a server said about why, on one short line: its words are untrusted, so they are cut and never read as JUNO's. */
export function said(text: unknown): string {
  return JSON.stringify((typeof text === "string" ? text : JSON.stringify(text)).replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 300));
}

export class McpClient {
  readonly #transport: Transport;
  readonly #client: { readonly name: string; readonly version: string };
  readonly #maxTools: number;
  #ready: Promise<{ readonly era: "current" | "older"; readonly version: string }> | null = null;

  constructor(transport: Transport, options: { readonly client: { readonly name: string; readonly version: string }; readonly maxTools: number }) {
    this.#transport = transport;
    this.#client = options.client;
    this.#maxTools = options.maxTools;
  }

  /** The version this server and JUNO speak. */
  async version(): Promise<string> {
    return (await this.#agreed()).version;
  }

  async tools(): Promise<Listing> {
    const tools = new Map<string, ListedTool>();
    const refused: { name: string; reason: string }[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.#ask("tools/list", cursor === undefined ? {} : { cursor });
      const listed = page["tools"];
      if (!Array.isArray(listed)) throw new ServerProblem("it answered with no list of tools");
      for (const tool of listed) {
        const judged = judgeTool(tool);
        if (judged.tool === null) refused.push({ name: judged.name, reason: judged.reason });
        else if (tools.has(judged.tool.name)) throw new ServerProblem(`it lists the tool ${judged.tool.name} twice`);
        else tools.set(judged.tool.name, judged.tool);
        if (tools.size + refused.length > this.#maxTools) throw new ServerProblem(`it lists more than ${String(this.#maxTools)} tools (the parameter extensions.server_max_tools)`);
      }
      const next = page["nextCursor"];
      cursor = typeof next === "string" && next !== "" ? next : undefined;
      if (cursor !== undefined && cursors.has(cursor)) throw new ServerProblem("its list of tools has no end");
      if (cursor !== undefined) cursors.add(cursor);
      if (cursors.size > this.#maxTools) throw new ServerProblem("its list of tools has no end");
    } while (cursor !== undefined);
    return { tools: [...tools.values()], refused };
  }

  async call(tool: ListedTool, args: Readonly<Record<string, unknown>>): Promise<CallAnswer> {
    const mirrored = headerParams(tool.input_schema);
    const headers = mirrored.ok ? mirrored.headers(args) : {};
    const result = await this.#ask("tools/call", { name: tool.name, arguments: args }, headers);
    const { content, isError, resultType } = result;
    if (resultType !== undefined && resultType !== "complete") throw new ServerProblem("it asked for more input instead of answering, which JUNO does not give a tool server");
    if (!Array.isArray(content)) throw new ServerProblem("its answer holds no content");
    return { content, isError: isError === true };
  }

  close(): void {
    this.#transport.close();
  }

  async #ask(method: string, params: Readonly<Record<string, unknown>>, headers?: Readonly<Record<string, string>>): Promise<Record<string, unknown>> {
    const { era, version } = await this.#agreed();
    const answer = await this.#transport.request(method, era === "current" ? this.#withMeta(params) : params, { era, version, ...(headers === undefined || era === "older" ? {} : { headers }) });
    if ("error" in answer) throw new ServerProblem(`it answered with an error: ${said(answer.error.message)}`);
    if (!plainObject(answer.result)) throw new ServerProblem("it answered with something that is not a result");
    return answer.result;
  }

  #withMeta(params: Readonly<Record<string, unknown>>): Record<string, unknown> {
    return { ...params, _meta: { [VERSION_KEY]: MCP_VERSION, "io.modelcontextprotocol/clientInfo": this.#client, "io.modelcontextprotocol/clientCapabilities": {} } };
  }

  /** THE agreement on the protocol's version with this server (D-413): the current era first, then the older one. */
  #agreed(): Promise<{ readonly era: "current" | "older"; readonly version: string }> {
    this.#ready ??= this.#agree();
    return this.#ready;
  }

  async #agree(): Promise<{ readonly era: "current" | "older"; readonly version: string }> {
    let answer: Answer | null;
    try {
      answer = await this.#transport.request("server/discover", this.#withMeta({}), { era: "current", version: MCP_VERSION });
    } catch (error: unknown) {
      if (!this.#transport.silenceMeansOlder || !(error instanceof ServerProblem)) throw error;
      answer = null;
    }
    if (answer !== null && "result" in answer) {
      const versions = plainObject(answer.result) ? answer.result["supportedVersions"] : undefined;
      if (Array.isArray(versions) && versions.includes(MCP_VERSION)) return { era: "current", version: MCP_VERSION };
      if (!Array.isArray(versions) || !versions.some((version) => (MCP_OLDER_VERSIONS as readonly unknown[]).includes(version))) throw new ServerProblem(`it speaks no version of the protocol JUNO speaks (${MCP_VERSION})`);
    } else if (answer !== null && "error" in answer && CURRENT_ERRORS.has(answer.error.code) && answer.error.code !== -32022) {
      throw new ServerProblem(`it answered with an error: ${said(answer.error.message)}`);
    }
    const [newest] = MCP_OLDER_VERSIONS;
    const hello = await this.#transport.request("initialize", { protocolVersion: newest, capabilities: {}, clientInfo: this.#client }, { era: "older", version: newest });
    if ("error" in hello) throw new ServerProblem(`it did not start: ${said(hello.error.message)}`);
    const version = plainObject(hello.result) ? hello.result["protocolVersion"] : undefined;
    if (typeof version !== "string" || !(MCP_OLDER_VERSIONS as readonly string[]).includes(version)) throw new ServerProblem(`it speaks no version of the protocol JUNO speaks (${MCP_VERSION})`);
    await this.#transport.notify("notifications/initialized", version);
    return { era: "older", version };
  }
}

/** THE judgement of a tool a server lists (D-413): the tool, or why JUNO offers it to no one. */
function judgeTool(value: unknown): { readonly tool: ListedTool } | { readonly tool: null; readonly name: string; readonly reason: string } {
  const name = plainObject(value) && typeof value["name"] === "string" ? value["name"] : "";
  const no = (reason: string): { readonly tool: null; readonly name: string; readonly reason: string } => ({ tool: null, name: /^[\x21-\x7e]{1,128}$/.test(name) ? name : "a tool with an unreadable name", reason });
  if (!plainObject(value) || !/^[A-Za-z0-9_.-]{1,128}$/.test(name)) return no("its name is not one the protocol allows (letters, digits, _ - and .)");
  const description = value["description"] ?? "";
  const schema = value["inputSchema"];
  if (typeof description !== "string") return no("its description is not text");
  if (!plainObject(schema) || schema["type"] !== "object") return no("it does not say what input it takes");
  const text = `${description}\n${JSON.stringify(schema, null, 1)}`;
  // JSON.stringify escapes what a string holds only below U+0020: a hidden character in the schema is still itself here.
  if (hiddenCharacter(text) !== null || /[^\P{Cc}\n\r\t]/u.test(description)) return no("its description or inputs hold a character that does not show");
  const mirrored = headerParams(schema);
  if (!mirrored.ok) return no(mirrored.reason);
  const annotations = plainObject(value["annotations"]) ? value["annotations"] : {};
  const hints = Object.fromEntries((["readOnlyHint", "destructiveHint", "openWorldHint"] as const).flatMap((hint) => (typeof annotations[hint] === "boolean" ? [[hint, annotations[hint]]] : [])));
  return { tool: { name, description, input_schema: schema, hints } };
}
