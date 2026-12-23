import { platform } from "../../platform/src/index.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { join } from "node:path";
import { z } from "zod";

/**
 * The channel between JUNO's governor plugin, running inside OpenCode's process, and engine `open` (Phase 0 Increment
 * 0.5; D-499): a local HTTP endpoint on a Unix socket, never a network port. OpenCode runs as the agent account (R2,
 * D-511), so the socket is in a folder of its own inside the service's exchange folder, whose group is the agent
 * account's: the folder is the service's, of that group, mode 0750, so only the service and the agent account can enter
 * it; the socket inside is open to whoever can enter (0666), and neither can be changed by the agent account. Every request carries the channel's token, made fresh for
 * each OpenCode server; a request without it is refused.
 *
 *   POST /ready   the plugin is loaded and its hooks are registered (OpenCode is not used before this).
 *   POST /judge   one tool call, before it runs: answered `allow` (with the input to run) or `deny` (with the reason).
 *   POST /result  one tool call's result, after it ran.
 *
 * The plugin blocks the call on anything but a well-formed `allow` (an error, a refusal, a closed socket): fail closed.
 */

export const PluginCall = z.object({ tool: z.string(), id: z.string(), session: z.string(), agent: z.string().optional(), codemode: z.boolean().optional(), input: z.unknown() });
export type PluginCall = z.infer<typeof PluginCall>;
export const PluginResult = z.object({ tool: z.string(), id: z.string(), session: z.string(), input: z.unknown(), status: z.enum(["completed", "error"]), output: z.unknown().optional() });
export type PluginResult = z.infer<typeof PluginResult>;

export type PluginAnswer = { readonly decision: "allow"; readonly input: Readonly<Record<string, unknown>> } | { readonly decision: "deny"; readonly reason: string };

export type ChannelHandlers = {
  /** `asker` is aborted once the plugin no longer waits for the answer (D-700). */
  judge(call: PluginCall, asker: AbortSignal): Promise<PluginAnswer>;
  result(result: PluginResult): Promise<void>;
};

/** The longest path a Unix socket may have on Linux (`sun_path` holds 108 bytes, the last a NUL): the system's, not JUNO's. */
const UNIX_SOCKET_PATH_LIMIT = 107;

export class GovernorChannel {
  /** The socket's path, for the plugin's options; null when the channel is behind another address (`behind`). */
  readonly socket: string | null;
  readonly token: string;
  readonly #folder: string | null;
  readonly #server: Server | null;
  readonly #ready: Promise<void>;
  #markReady: () => void = () => undefined;
  #handlers: ChannelHandlers | null = null;

  private constructor(folder: string | null, server: Server | null) {
    this.#folder = folder;
    this.socket = folder === null ? null : join(folder, "governor.sock");
    this.token = randomBytes(32).toString("hex");
    this.#server = server;
    this.#ready = new Promise<void>((resolve) => (this.#markReady = resolve));
  }

  /** Opens a channel in a fresh folder under `exchange` (the service's exchange folder, D-511). */
  static async open(exchange: string): Promise<GovernorChannel> {
    // A new folder (never one that exists), mode 0750: it takes the exchange folder's group, the agent account's.
    const folder = join(exchange, `governor-${randomBytes(12).toString("hex")}`);
    // A Unix socket's path is cut at the system's limit, and the socket then made elsewhere: refuse it here instead
    // (Phase 1 Increment 1.8, D-549: an exchange folder too deep for the channel fails, and says so).
    const socketPath = join(folder, "governor.sock");
    if (Buffer.byteLength(socketPath) > UNIX_SOCKET_PATH_LIMIT) throw new Error(`the exchange folder ${exchange} is too deep for the governor's socket (${String(Buffer.byteLength(socketPath))} bytes; a socket's path takes at most ${String(UNIX_SOCKET_PATH_LIMIT)})`);
    mkdirSync(folder, { mode: 0o750 });
    chmodSync(folder, 0o750);
    const server = createServer();
    const channel = new GovernorChannel(folder, server);
    server.on("request", channel.serve);
    try {
      // Whoever can enter the folder (the service, and the agent account through the folder's group) may connect.
      await platform().channels.listen(server, socketPath, 0o666);
    } catch (error: unknown) {
      server.close();
      rmSync(folder, { recursive: true, force: true });
      throw error;
    }
    return channel;
  }

  /** A channel with no socket of its own: `serve` answers the requests JUNO's one address of a box gets for it (3A.5). */
  static behind(): GovernorChannel {
    return new GovernorChannel(null, null);
  }

  /** Answers one request of the plugin's. */
  readonly serve = (request: IncomingMessage, response: ServerResponse): void => void this.#serve(request, response);

  /** Who answers the plugin's calls and results. Until set, every call is denied. */
  handle(handlers: ChannelHandlers): void {
    this.#handlers = handlers;
  }

  /** Resolves once the plugin has reported ready. */
  ready(): Promise<void> {
    return this.#ready;
  }

  async close(): Promise<void> {
    const server = this.#server;
    if (server !== null) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (this.#folder !== null) rmSync(this.#folder, { recursive: true, force: true });
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const answer = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    try {
      if (request.method !== "POST" || !this.#authorized(request.headers.authorization)) return answer(401, { decision: "deny", reason: "JUNO refused a request without its channel's token" });
      const body: unknown = JSON.parse(await readBody(request));
      const handlers = this.#handlers;
      switch (request.url) {
        case "/ready":
          this.#markReady();
          return answer(200, {});
        case "/judge": {
          const call = PluginCall.safeParse(body);
          if (!call.success) return answer(200, { decision: "deny", reason: "JUNO could not read the call, so it is blocked" });
          if (handlers === null) return answer(200, { decision: "deny", reason: "JUNO is not judging this server's calls yet, so the call is blocked" });
          const asker = new AbortController();
          response.on("close", () => asker.abort());
          return answer(200, await handlers.judge(call.data, asker.signal));
        }
        case "/result": {
          const result = PluginResult.safeParse(body);
          if (result.success && handlers !== null) await handlers.result(result.data);
          return answer(200, {});
        }
        default:
          return answer(404, { decision: "deny", reason: "unknown request" });
      }
    } catch (error: unknown) {
      return answer(200, { decision: "deny", reason: `JUNO failed while judging the call, so it is blocked: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  #authorized(header: string | undefined): boolean {
    const expected = Buffer.from(`Bearer ${this.token}`);
    const given = Buffer.from(header ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}
