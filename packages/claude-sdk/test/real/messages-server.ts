import { type Duplex, duplexPair } from "node:stream";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";

/**
 * A scripted Anthropic Messages server on the loopback address (D-002), for the tests that run the real Claude Code
 * (Phase 2 Increment 2.9 item 2). It answers each request of the conversation with the next turn, as a streamed message
 * whose first frame counts one output token and whose last counts them all, as the real service does. A request without
 * tools (Claude Code naming the session, and the like) takes no turn. No model, no network beyond this machine, no key.
 */
export type ModelTurn = {
  readonly text?: string;
  readonly call?: { readonly name: string; readonly input: Readonly<Record<string, unknown>>; readonly id?: string };
  /** More calls in the same message, after `call`. */
  readonly and?: readonly { readonly name: string; readonly input: Readonly<Record<string, unknown>>; readonly id: string }[];
  /** The answer waits for this. */
  readonly held?: Promise<void>;
  /** What the last frame counts, for this turn (default 7). */
  readonly output_tokens?: number;
  /** Answers with this error instead of a message. */
  readonly error?: { readonly status: number; readonly type: string; readonly message: string };
};

export type ModelBlock = { readonly type: string; readonly id?: string; readonly tool_use_id?: string; readonly text?: string; readonly name?: string; readonly input?: unknown; readonly is_error?: boolean; readonly content?: unknown };
export type ModelRequest = { readonly model: string; readonly system?: string | readonly ModelBlock[]; readonly tools?: readonly { readonly name: string }[]; readonly messages: readonly { readonly role: string; readonly content: string | readonly ModelBlock[] }[] };

/** Every text of a message's content, one after the other. */
export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as ModelBlock[]).map((block) => block.text ?? textOf(block.content)).join("\n");
}

function frames(turn: ModelTurn, at: number, model: string): [string, unknown][] {
  const usage = { input_tokens: 11, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const blocks = turn.call === undefined
    ? [{ block: { type: "text", text: "" }, delta: { type: "text_delta", text: turn.text ?? "done" } }]
    : [turn.call, ...(turn.and ?? [])].map(({ id, name, input }) => ({ block: { type: "tool_use", id: id ?? `toolu_real_${String(at)}`, name, input: {} }, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }));
  return [
    ["message_start", { type: "message_start", message: { id: `msg_real_${String(at)}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } }],
    ...blocks.flatMap(({ block, delta }, index): [string, unknown][] => [
      ["content_block_start", { type: "content_block_start", index, content_block: block }],
      ["content_block_delta", { type: "content_block_delta", index, delta }],
      ["content_block_stop", { type: "content_block_stop", index }],
    ]),
    ["message_delta", { type: "message_delta", delta: { stop_reason: turn.call === undefined ? "end_turn" : "tool_use", stop_sequence: null }, usage: { ...usage, output_tokens: turn.output_tokens ?? 7 } }],
    ["message_stop", { type: "message_stop" }],
  ];
}

/** Turns answered so far by every scripted model of this process: a call's id is never given twice, as Anthropic's never is, also when a conversation goes on after a restart (D-766). */
let answered = 0;

export class MessagesServer {
  /** Told of each request of the conversation, as it arrives. */
  onRequest: (request: ModelRequest) => void = () => undefined;
  /** Another conversation's turn (one a test started by hand), or null for the scripted conversation's own request. */
  aside: (request: ModelRequest) => ModelTurn | null = () => null;
  /** The answer once the turns are used up. */
  otherwise: ModelTurn = { text: "done" };
  /** The requests without tools, whole. */
  readonly others: ModelRequest[] = [];
  readonly #turns: ModelTurn[];
  readonly #server: Server;

  private constructor(turns: readonly ModelTurn[]) {
    this.#turns = [...turns];
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => this.#answer(request, Buffer.concat(chunks).toString("utf8"), response));
    });
  }

  static async open(port: number, turns: readonly ModelTurn[]): Promise<MessagesServer> {
    const server = new MessagesServer(turns);
    await new Promise<void>((resolve, reject) => server.#server.once("error", reject).listen(port, "127.0.0.1", () => resolve()));
    return server;
  }

  #answer(request: IncomingMessage, text: string, response: ServerResponse): void {
    const json = (status: number, body: unknown): void => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const url = request.url ?? "";
    if (request.method !== "POST" || !url.startsWith("/v1/messages")) return json(404, { type: "error", error: { type: "not_found_error", message: "not scripted" } });
    const body = JSON.parse(text) as ModelRequest;
    if (url.includes("count_tokens")) return json(200, { input_tokens: Math.ceil(text.length / 4) });
    const conversation = (body.tools ?? []).length > 0;
    const aside = conversation ? this.aside(body) : null;
    if (aside !== null) return this.#say(aside, body, response);
    if (conversation) this.onRequest(body);
    else this.others.push(body);
    // A call JUNO parked ends the conversation: a request Claude Code still sends as it is stopped takes no turn.
    const last = body.messages.at(-1);
    const parked = Array.isArray(last?.content) && (last.content as ModelBlock[]).some((block) => block.type === "tool_result" && /JUNO parked this|JUNO holds this|is parked, waiting|STOP what you are doing and wait|closed its connection, so its PreToolUse hook/.test(textOf(block.content)));
    const turn: ModelTurn = conversation && !parked ? (this.#turns.shift() ?? this.otherwise) : { text: "done" };
    const { held } = turn;
    if (held === undefined) this.#say(turn, body, response);
    else void held.then(() => this.#say(turn, body, response));
  }

  #say(turn: ModelTurn, body: ModelRequest, response: ServerResponse): void {
    const json = (status: number, answer: unknown): void => void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
    answered += 1;
    if (turn.error !== undefined) return json(turn.error.status, { type: "error", error: { type: turn.error.type, message: turn.error.message } });
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [name, data] of frames(turn, answered, body.model)) response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    response.end();
  }

  /** One address in a box: this model for what is asked of the address itself, and `beyond` for every connection carried on. */
  inFrontOf(beyond: () => Duplex): () => Duplex {
    const front = createServer((request, response) => void this.#server.emit("request", request, response));
    front.on("connect", (request, socket: Duplex) => {
      const other = beyond();
      other.write(`CONNECT ${request.url ?? ""} HTTP/1.1\r\n\r\n`);
      socket.pipe(other).pipe(socket);
      for (const [one, two] of [[socket, other], [other, socket]] as const) one.on("error", () => undefined).on("close", () => two.destroy());
    });
    return () => {
      const [box, model] = duplexPair();
      front.emit("connection", model);
      return box;
    };
  }

  /** More turns, after those it has. */
  play(turns: readonly ModelTurn[]): void {
    this.#turns.push(...turns);
  }

  close(): void {
    this.#server.closeAllConnections();
    this.#server.close();
  }
}
