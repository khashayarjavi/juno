import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { join } from "node:path";
import { z } from "zod";

/**
 * The channel between JUNO's governor plugin, running inside OpenCode's process, and engine `open` (Phase 0 Increment
 * 0.5; D-499): a local HTTP endpoint on a Unix socket in a folder only JUNO's user can enter (mode 0700), never a network
 * port. Every request carries the channel's token, made fresh for each OpenCode server; a request without it is refused.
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
  judge(call: PluginCall): Promise<PluginAnswer>;
  result(result: PluginResult): Promise<void>;
};

export class GovernorChannel {
  /** The socket's path and the token, for the plugin's options. */
  readonly socket: string;
  readonly token: string;
  readonly #folder: string;
  readonly #server: Server;
  readonly #ready: Promise<void>;
  #markReady: () => void = () => undefined;
  #handlers: ChannelHandlers | null = null;

  private constructor(folder: string, server: Server) {
    this.#folder = folder;
    this.socket = join(folder, "governor.sock");
    this.token = randomBytes(32).toString("hex");
    this.#server = server;
    this.#ready = new Promise<void>((resolve) => (this.#markReady = resolve));
  }

  /** Opens a channel in a fresh private folder under `root`. */
  static async open(root: string): Promise<GovernorChannel> {
    // mkdtemp makes the folder with mode 0700: only JUNO's user can reach the socket inside it.
    const folder = mkdtempSync(join(root, "governor-"));
    const server = createServer();
    const channel = new GovernorChannel(folder, server);
    server.on("request", (request: IncomingMessage, response: ServerResponse) => void channel.#serve(request, response));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(channel.socket, () => resolve());
    });
    return channel;
  }

  /** Who answers the plugin's calls and results. Until set, every call is denied. */
  handle(handlers: ChannelHandlers): void {
    this.#handlers = handlers;
  }

  /** Resolves once the plugin has reported ready. */
  ready(): Promise<void> {
    return this.#ready;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
    rmSync(this.#folder, { recursive: true, force: true });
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
          return answer(200, await handlers.judge(call.data));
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
