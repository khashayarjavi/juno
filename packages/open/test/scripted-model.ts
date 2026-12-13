import { type Server, createServer } from "node:http";
import type { ScriptedCall, ScriptedTurn } from "../../engine/src/index.js";

/**
 * A scripted model behind an OpenAI-compatible chat completions endpoint on the loopback address (D-002; Phase 0
 * Increment 0.5, D-502): what the real OpenCode program talks to in the proof that runs the conformance suite against
 * it (`packages/open/test/proof/open.proof.ts`). No provider, no network beyond this machine, no key. It plays the suite's turns in
 * order; a request with no tools (OpenCode naming the session) is answered without taking a turn. It is also the
 * tool's witness: a call ran exactly when its real output (the marker file's content, `ran <marker>`) comes back to
 * the model in a later request.
 */
export class ScriptedModel {
  readonly url: string;
  readonly #server: Server;

  private constructor(server: Server, url: string) {
    this.#server = server;
    this.url = url;
  }

  /**
   * `turns`: the suite's turns; `call`: the OpenCode tool call a scripted call becomes; `witnessed`: each marker whose
   * real output came back; `asked`: the held turn's request has arrived.
   */
  static async open(turns: readonly ScriptedTurn[], call: (scripted: ScriptedCall) => { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }, witnessed: (marker: string) => void, asked: () => void, released: Promise<void>): Promise<ScriptedModel> {
    const queue = [...turns];
    const seen = new Set<string>();
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        void (async () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { tools?: unknown[]; messages?: { role: string; content: unknown }[] };
          for (const message of body.messages ?? []) {
            if (message.role !== "tool") continue;
            for (const found of JSON.stringify(message.content).matchAll(/ran (conformance-marker-\d+)/g)) {
              if (found[1] !== undefined && !seen.has(found[1])) {
                seen.add(found[1]);
                witnessed(found[1]);
              }
            }
          }
          response.writeHead(200, { "content-type": "text/event-stream" });
          const send = (chunk: unknown): void => void response.write(`data: ${JSON.stringify(chunk)}\n\n`);
          const base = { id: "scripted", object: "chat.completion.chunk", created: 1, model: "model" };
          const tools = Array.isArray(body.tools) && body.tools.length > 0;
          const turn = tools ? queue.shift() : undefined;
          if (turn?.held === true) {
            asked();
            await released;
          }
          const usage = turn === undefined ? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } : { prompt_tokens: turn.usage.tokens_in + turn.usage.tokens_cached, completion_tokens: turn.usage.tokens_out, total_tokens: turn.usage.tokens_in + turn.usage.tokens_cached + turn.usage.tokens_out, prompt_tokens_details: { cached_tokens: turn.usage.tokens_cached } };
          // Without tools (no turn is left, or OpenCode asks for the session's title or a text-only answer): text.
          const calls = tools && turn !== undefined ? turn.calls : [];
          if (calls.length > 0) {
            send({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: calls.map((scripted, index) => { const made = call(scripted); return { index, id: scripted.id, type: "function", function: { name: made.tool, arguments: JSON.stringify(made.input) } }; }) }, finish_reason: null }] });
            send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage });
          } else {
            send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null }] });
            send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
          }
          response.end("data: [DONE]\n\n");
        })();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("the scripted model did not listen");
    return new ScriptedModel(server, `http://127.0.0.1:${String(address.port)}/v1`);
  }

  close(): void {
    this.#server.closeAllConnections();
    this.#server.close();
  }
}
