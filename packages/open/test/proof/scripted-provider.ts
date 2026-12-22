import { type Server, createServer } from "node:http";

/**
 * A model on the loopback address for the proofs on the real OpenCode program: it asks for `calls`, one turn each, then
 * answers text. It keeps every tool result it is sent in `results`, and every request, whole, in `requests`.
 */
export async function scriptedModel(calls: readonly { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }[], kept: { readonly results?: string[]; readonly requests?: string[] }): Promise<{ readonly url: string; readonly server: Server }> {
  const queue = [...calls];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      kept.requests?.push(text);
      const body = JSON.parse(text || "{}") as { tools?: unknown[]; messages?: { role: string; content: unknown }[] };
      for (const message of body.messages ?? []) if (message.role === "tool") kept.results?.push(JSON.stringify(message.content));
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (chunk: unknown): void => void response.write(`data: ${JSON.stringify(chunk)}\n\n`);
      const base = { id: "scripted", object: "chat.completion.chunk", created: 1, model: "model" };
      const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
      const call = Array.isArray(body.tools) && body.tools.length > 0 ? queue.shift() : undefined;
      if (call !== undefined) {
        send({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${String(queue.length)}`, type: "function", function: { name: call.tool, arguments: JSON.stringify(call.input) } }] }, finish_reason: null }] });
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage });
      } else {
        send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null }] });
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
      }
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("the scripted model did not listen");
  return { url: `http://127.0.0.1:${String(address.port)}/v1`, server };
}
