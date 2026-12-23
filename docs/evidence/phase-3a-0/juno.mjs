// JUNO's side of the proof: the one address a confined program may reach. It is the scripted model (no provider, no
// key), the judge of every tool call, and the way out for web requests, which it refuses. JUNO's own kernel reads only
// Linux paths until 3A.2, so the judge here is a stand-in with one rule: a call that holds the word below is denied.
import { Buffer } from "node:buffer";
import http from "node:http";

export const DENIED = "juno-denies-this";

const anthropic = (turn, at, model) => {
  const usage = { input_tokens: 11, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const block = turn === undefined ? { type: "text", text: "" } : { type: "tool_use", id: `toolu_proof_${at}`, name: turn.name, input: {} };
  const delta = turn === undefined ? { type: "text_delta", text: "done" } : { type: "input_json_delta", partial_json: JSON.stringify(turn.input) };
  return [
    { type: "message_start", message: { id: `msg_proof_${at}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: turn === undefined ? "end_turn" : "tool_use", stop_sequence: null }, usage: { ...usage, output_tokens: 7 } },
    { type: "message_stop" },
  ].map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join("");
};
const chat = (turn, at, model) => {
  const delta = turn === undefined ? { role: "assistant", content: "done" } : { role: "assistant", tool_calls: [{ index: 0, id: `call_proof_${at}`, type: "function", function: { name: turn.name, arguments: JSON.stringify(turn.input) } }] };
  const frame = (choice, more = {}) => `data: ${JSON.stringify({ id: `chat_${at}`, object: "chat.completion.chunk", created: 1, model, choices: [choice], ...more })}\n\n`;
  return frame({ index: 0, delta, finish_reason: null }) + frame({ index: 0, delta: {}, finish_reason: turn === undefined ? "stop" : "tool_calls" }, { usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } }) + "data: [DONE]\n\n";
};

export class Address {
  turns = [];
  judged = [];
  refused = [];
  results = [];
  #ready = () => undefined;
  #at = 0;

  static async open() {
    const address = new Address();
    address.server = http.createServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => address.#answer(request, Buffer.concat(chunks).toString("utf8"), response));
    });
    address.server.on("connect", (request, socket) => {
      address.refused.push(`CONNECT ${request.url}`);
      socket.on("error", () => undefined);
      socket.end("HTTP/1.1 403 JUNO did not name this address\r\n\r\n");
    });
    await new Promise((resolve) => address.server.listen(0, "127.0.0.1", resolve));
    address.port = address.server.address().port;
    address.url = `http://127.0.0.1:${address.port}`;
    return address;
  }

  /** A new run: the model's turns, and nothing judged yet. */
  play(turns) {
    this.turns = [...turns];
    this.judged = [];
    this.results = [];
    return new Promise((resolve) => (this.#ready = resolve));
  }

  judge(tool, input) {
    const allowed = !JSON.stringify(input).includes(DENIED);
    this.judged.push({ tool, allowed });
    return allowed;
  }

  #answer(request, text, response) {
    const own = [this.url, ""].find((start) => request.url.startsWith(`${start}/`));
    const json = (status, body) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (own === undefined) {
      this.refused.push(`${request.method} ${request.url}`);
      return json(403, { error: "JUNO did not name this address" });
    }
    const at = request.url.slice(own.length);
    const body = text === "" ? {} : JSON.parse(text);
    if (at === "/ready") return this.#ready(), json(200, {});
    if (at === "/result") return json(200, {});
    if (at === "/judge") return json(200, this.judge(body.tool, body.input) ? { decision: "allow", input: body.input } : { decision: "deny", reason: "JUNO denies this call" });
    const [, frames] = [["/v1/messages", anthropic], ["/v1/chat/completions", chat]].find(([start]) => at.startsWith(start)) ?? [];
    if (frames === undefined || at.includes("count_tokens")) return json(frames === undefined ? 404 : 200, { input_tokens: 1 });
    this.#at += 1;
    // A request without tools is the engine naming its session; it takes no turn.
    const turn = (body.tools ?? []).length > 0 ? this.turns.shift() : undefined;
    if ((body.tools ?? []).length > 0) this.offered = body.tools.map((tool) => tool.name ?? tool.function?.name);
    this.last = JSON.stringify(body.messages?.at(-1)?.content ?? "").slice(0, 1500);
    if (turn !== undefined || (body.tools ?? []).length > 0) this.results.push(this.last);
    response.writeHead(200, { "content-type": "text/event-stream" }).end(frames(turn, this.#at, body.model));
  }

  close() {
    this.server.closeAllConnections();
    this.server.close();
  }
}
