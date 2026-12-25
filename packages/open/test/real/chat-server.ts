import { type Server, createServer } from "node:http";

/**
 * A scripted chat-completions server on the loopback address (D-002), for the tests of engine `open` on the real machine (Phase 2
 * Increment 2.9 item 2). It answers each request of the conversation with the next turn, streamed as a provider streams
 * it. A request without tools (a conversation being shortened) takes no turn. No model, no network beyond this machine.
 */
export type ChatTurn = {
  readonly text?: string;
  readonly call?: { readonly name: string; readonly input: Readonly<Record<string, unknown>> };
  /** Answers with this error instead of a message, as the provider words it. */
  readonly error?: { readonly status: number; readonly body: unknown };
};

export type ChatMessage = { readonly role: string; readonly content?: unknown; readonly tool_call_id?: string; readonly tool_calls?: readonly { readonly id: string; readonly function: { readonly name: string; readonly arguments: string } }[] };
export type ChatRequest = { readonly model: string; readonly messages: readonly ChatMessage[]; readonly tools?: readonly { readonly function: { readonly name: string } }[] };

/** The text of a message's content, one part after the other. */
export function chatText(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? (content as { text?: string }[]).map((part) => part.text ?? "").join("\n") : "";
}

export class ChatServer {
  /** The requests of the conversation, in order. */
  readonly requests: ChatRequest[] = [];
  readonly #server: Server;
  #at = 0;

  private constructor(turns: readonly ChatTurn[]) {
    const queue = [...turns];
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ChatRequest;
        const conversation = (body.tools ?? []).length > 0;
        if (conversation) this.requests.push(body);
        const turn: ChatTurn = (conversation ? queue.shift() : undefined) ?? { text: "done" };
        if (turn.error !== undefined) {
          response.writeHead(turn.error.status, { "content-type": "application/json" }).end(JSON.stringify(turn.error.body));
          return;
        }
        this.#at += 1;
        response.writeHead(200, { "content-type": "text/event-stream" });
        const send = (choice: unknown, more: object = {}): void => void response.write(`data: ${JSON.stringify({ id: `chat_${String(this.#at)}`, object: "chat.completion.chunk", created: 1, model: body.model, choices: [choice], ...more })}\n\n`);
        const { call } = turn;
        if (call === undefined) send({ index: 0, delta: { role: "assistant", content: turn.text ?? "done" }, finish_reason: null });
        else send({ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_real_${String(this.#at)}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) } }] }, finish_reason: null });
        send({ index: 0, delta: {}, finish_reason: call === undefined ? "stop" : "tool_calls" }, { usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } });
        response.end("data: [DONE]\n\n");
      });
    });
  }

  static async open(port: number, turns: readonly ChatTurn[]): Promise<ChatServer> {
    const server = new ChatServer(turns);
    await new Promise<void>((resolve, reject) => server.#server.once("error", reject).listen(port, "127.0.0.1", () => resolve()));
    return server;
  }

  close(): void {
    this.#server.closeAllConnections();
    this.#server.close();
  }
}
