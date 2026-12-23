import { chmodSync } from "node:fs";
import { type Server, type Socket, createServer } from "node:net";
import { ASKER_GONE } from "./hosted-calls.js";
import type { MediatedSessions } from "./session.js";
import { SessionLayer } from "../../enforcement/src/index.js";
import { operatorText, socketInUse } from "../../journal/src/index.js";
import { nothingAnswers } from "../../service/src/index.js";

/**
 * What a service says when it cannot listen on its socket `path` (D-247): a socket already in use is named by its real
 * path, with a remedy that works; any other error keeps Node's words, with no descriptor path in them.
 */
export function listenError(error: Error, path: string): Error {
  if ("code" in error && error.code === "EADDRINUSE") return new Error(socketInUse(path));
  return new Error(operatorText(error.message));
}

// D-514: the probe of a stale socket is the service package's, shared with the Service API.
export { nothingAnswers };

/**
 * The boundary service for mode C (spec §4.3; DECISIONS.md D-142): a Unix-domain socket on the runner's host. Each
 * connection carries one request line, `{ "event": <hook event>, "input": <Claude Code's hook input> }`, and gets one
 * answer line:
 *   - PreToolUse: `{ "decision": "none" }`, `{ "decision": "deny", "reason": <text> }`, or, for a Bash call JUNO proceeded
 *     only, `{ "decision": "allow", "updatedInput": <the whole Bash input, its command rebuilt from what JUNO judged> }`
 *     (D-152);
 *   - PostToolUse / PostToolUseFailure: `{ "recorded": true | false }`.
 * A client keeps its side of the connection open until it has its answer: one that closes it is not waiting any more, so
 * its call is not judged, or, judged already, is withdrawn (D-700).
 * Anything it cannot read gets a denial (for PreToolUse) or `recorded: false`. Requests are judged one at a time, in
 * arrival order, so a session's calls and results are journalled in order.
 */

const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

/** One request line: whether it reads as JSON, its hook event and Claude Code's hook input. */
function readRequest(line: string): { readonly read: boolean; readonly event: unknown; readonly input: unknown; readonly program: number | null } {
  let request: unknown;
  try {
    request = JSON.parse(line);
  } catch {
    return { read: false, event: undefined, input: undefined, program: null };
  }
  const record = typeof request === "object" && request !== null ? (request as Record<string, unknown>) : {};
  const program = record["program"];
  return { read: true, event: record["event"], input: record["input"], program: typeof program === "number" && Number.isSafeInteger(program) && program > 1 ? program : null };
}

export class HookService {
  readonly #sessions: MediatedSessions;
  readonly #server: Server;
  #queue: Promise<void> = Promise.resolve();
  readonly #socketMode: number;

  /**
   * `socketMode` is the mode the socket gets once it listens (default 0600: the runner alone). In real use it is 0660,
   * and the socket's folder (the runner's, group `juno-hook`, set-group-ID, 2750) gives the socket the group through
   * which the Claude Code user, and only it, connects (D-173; STATE.md Part E).
   */
  constructor(sessions: MediatedSessions, options: { readonly socketMode?: number } = {}) {
    // D-194: a service runs only on a session layer the shared start-up check opened for it.
    SessionLayer.require(sessions.layer, "hook");
    this.#sessions = sessions;
    this.#socketMode = options.socketMode ?? 0o600;
    this.#server = createServer((socket) => {
      this.#serve(socket);
    });
  }

  /**
   * Listens on `path`, an absolute Unix socket path. Its folder must be writable by no one but its owner, or someone
   * else could replace the socket (D-173). After it listens, the socket gets the service's socket mode.
   */
  listen(path: string): Promise<void> {
    const mode = this.#socketMode;
    // D-194: only a socket the shared start-up check judged, its folder still writable by no one else, and a mode of at
    // most 0660; an absolute path only, since Node reads a bare number as a TCP port (D-144, D-148, D-173).
    try {
      this.#sessions.layer.requireSocket(path, mode);
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    // D-243: a socket file left by a service killed without a stop is removed first, under the journal's lock.
    return this.#sessions.layer.clearStaleSocket(path, nothingAnswers).then(() => new Promise<void>((resolve, reject) => {
      // D-247: a socket already in use is named by its real path, with a remedy that works.
      const failed = (error: Error): void => reject(listenError(error, path));
      this.#server.once("error", failed);
      this.#server.listen(path, () => {
        this.#server.off("error", failed);
        try {
          chmodSync(path, mode);
        } catch (error: unknown) {
          this.#server.close();
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        resolve();
      });
    }));
  }

  close(): Promise<void> {
    // D-445: the service stops: its lock sweep ends with it (its locks end with its process, judged by the shared table).
    this.#sessions.close();
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }

  #serve(socket: Socket): void {
    const chunks: Buffer[] = [];
    let size = 0;
    let asked = false;
    const asker = new AbortController();
    const gone = (): void => asker.abort();
    socket.on("end", gone);
    socket.on("close", gone);
    socket.on("data", (chunk: Buffer) => {
      if (asked) return;
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      const newline = text.indexOf("\n");
      if (newline === -1) return;
      // The connection is still read, so that its end is seen; nothing more it says is.
      asked = true;
      const line = text.slice(0, newline);
      const request = readRequest(line);
      // D-659: a call of a conversation JUNO itself is running waits for the engine's judgement of it, outside the queue.
      const hosted = this.#sessions.hosted.answer(request.event, request.input, asker.signal);
      if (hosted !== null) {
        void hosted.then((answer) => socket.end(`${JSON.stringify(answer)}\n`));
        return;
      }
      this.#queue = this.#queue.then(async () => {
        const answer = await this.#answer(request, asker.signal);
        socket.end(`${JSON.stringify(answer)}\n`);
      });
    });
    socket.on("error", () => socket.destroy());
  }

  async #answer({ read, event, input, program }: ReturnType<typeof readRequest>, asker: AbortSignal): Promise<unknown> {
    if (!read) return { decision: "deny", reason: "JUNO could not read the request, so the call is blocked (§4.3 fail-closed)" };
    try {
      if (event === "PreToolUse") {
        if (asker.aborted) return { decision: "deny", reason: ASKER_GONE };
        const decision = await this.#sessions.preToolUse(input, { guest: program, asker });
        if (asker.aborted && decision.decision !== "deny") this.#sessions.withdraw(input);
        return decision;
      }
      if (event === "PostToolUse" || event === "PostToolUseFailure") return await this.#sessions.postToolUse(input);
    } catch (error: unknown) {
      return { decision: "deny", reason: `JUNO failed while judging the call, so it is blocked: ${error instanceof Error ? error.message : String(error)}` };
    }
    return { decision: "deny", reason: "JUNO does not handle this hook event, so the call is blocked" };
  }
}
