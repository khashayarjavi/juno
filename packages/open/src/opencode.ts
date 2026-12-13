import { execFile } from "node:child_process";
import { z } from "zod";

/**
 * OpenCode 2's server (`opencode serve`), as engine `open` uses it (Phase 0 Increment 0.5; D-499): only the part of its
 * HTTP API the engine touches, written from the OpenAPI document OpenCode 2.5.1's own server publishes
 * (`/openapi.json`, read 2026-12-13), never from memory. OpenCode is MIT-licensed; it is a program the operator installs
 * (`npm install -g @opencode/cli`), so JUNO starts it as a program and talks to it, and ships no copy (D-501). CI drives
 * the engine with the scripted fake OpenCode (D-002), which implements this same port.
 */

/** Everything a server is started with. */
export type OpenCodeLaunch = {
  /** The absolute path of the `opencode` program. */
  readonly program: string;
  /** The working folder: OpenCode's sessions run there. */
  readonly cwd: string;
  /** OpenCode's whole configuration (`OPENCODE_CONFIG_CONTENT`); no file of the user's or the project's is read. */
  readonly config: Readonly<Record<string, unknown>>;
  /** A private folder for OpenCode's home, configuration, data, state and cache. */
  readonly home: string;
  /** The variables OpenCode's process gets besides the ones the engine sets (the operator's provider keys, `PATH`). */
  readonly environment: Readonly<Record<string, string>>;
  /** The server's password (HTTP basic authentication), fresh for each server. */
  readonly password: string;
  /** How long to wait for the server to listen, in milliseconds. */
  readonly deadline: number;
};

/** One part of an assistant message the engine reads; every other kind is ignored. */
export const OpenPart = z.union([
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("tool"), id: z.string(), name: z.string() }),
  z.object({ type: z.string() }),
]);
export const OpenTokens = z.object({ input: z.number(), output: z.number(), reasoning: z.number().optional(), cache: z.object({ read: z.number(), write: z.number() }).optional() });
/** A session's message (`GET /api/session/:id/message`): an assistant turn, or the session's end (`idle`). */
export const OpenMessage = z.union([
  z.object({ id: z.string(), type: z.literal("assistant"), content: z.array(OpenPart), tokens: OpenTokens.optional(), cost: z.number().optional() }),
  z.object({ id: z.string(), type: z.literal("idle"), outcome: z.string().optional() }),
  z.object({ id: z.string(), type: z.string() }),
]);
export type OpenMessage = z.infer<typeof OpenMessage>;

/** A running OpenCode server. */
export interface OpenCodeServer {
  /** `POST /api/session`: a session at `directory` on `model`; answers its id. */
  createSession(directory: string, model: { readonly providerID: string; readonly id: string }): Promise<string>;
  /** `POST /api/session/:id/prompt`: queues the operator's input and starts the agent. */
  prompt(session: string, text: string): Promise<void>;
  /** `POST /api/experimental/session/:id/wait`: resolves once the session's agent has stopped running. */
  wait(session: string): Promise<void>;
  /** `GET /api/session/:id/message`: the session's messages. */
  messages(session: string): Promise<readonly OpenMessage[]>;
  /** `POST /api/session/:id/interrupt`: stops the session's agent if it is running. */
  interrupt(session: string): Promise<void>;
  /** `GET /api/shell`: the ids of the shell commands still running in `directory` (D-504). */
  runningShells(directory: string): Promise<readonly string[]>;
  /** `DELETE /api/shell/:id`: stops one shell command in `directory` (D-504). */
  stopShell(directory: string, id: string): Promise<void>;
  /** Stops the server. */
  close(): Promise<void>;
}

export interface OpenCodeHost {
  launch(options: OpenCodeLaunch): Promise<OpenCodeServer>;
}

export class OpenCodeError extends Error {
  override readonly name = "OpenCodeError";
}

/**
 * The real host: starts `opencode serve` on the loopback address with a port the system picks, its every file in the
 * engine's private folder, project configuration off (`OPENCODE_DISABLE_PROJECT_CONFIG`), and the configuration the
 * engine wrote as its whole configuration. No shell: the program and its arguments are passed as they are (CLAUDE.md
 * rule 8).
 */
export const openCodeProcess: OpenCodeHost = {
  launch: async (options) => {
    const environment: Record<string, string> = {
      ...options.environment,
      HOME: options.home,
      XDG_CONFIG_HOME: `${options.home}/config`,
      XDG_DATA_HOME: `${options.home}/data`,
      XDG_STATE_HOME: `${options.home}/state`,
      XDG_CACHE_HOME: `${options.home}/cache`,
      OPENCODE_CONFIG_CONTENT: JSON.stringify(options.config),
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      // The models are the operator's providers' own: OpenCode fetches no catalogue over the network at start.
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_SERVER_PASSWORD: options.password,
    };
    const child = execFile(options.program, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: options.cwd, env: environment, maxBuffer: Number.MAX_SAFE_INTEGER, killSignal: "SIGTERM" }, () => undefined);
    const address = await new Promise<string>((resolve, reject) => {
      let seen = "";
      const timer = setTimeout(() => reject(new OpenCodeError(`OpenCode's server did not start within ${String(options.deadline)} ms`)), options.deadline);
      child.stdout?.on("data", (chunk: Buffer) => {
        seen += chunk.toString("utf8");
        const found = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(seen);
        if (found?.[1] !== undefined) {
          clearTimeout(timer);
          resolve(found[1]);
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new OpenCodeError(`OpenCode's server exited (${String(code)}) before it listened`));
      });
    }).catch((error: unknown) => {
      child.kill();
      throw error;
    });
    const authorization = `Basic ${Buffer.from(`opencode:${options.password}`).toString("base64")}`;
    const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
      const response = await fetch(`${address}${path}`, { method, headers: { authorization, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await response.text();
      if (!response.ok) throw new OpenCodeError(`OpenCode answered ${String(response.status)} to ${method} ${path}: ${text.slice(0, 500)}`);
      return text.length === 0 ? null : (JSON.parse(text) as unknown);
    };
    const located = (directory: string): string => new URLSearchParams({ "location[directory]": directory }).toString();
    const data = (value: unknown): unknown => (typeof value === "object" && value !== null && "data" in value ? value.data : undefined);
    // OpenCode boots the working folder's instance, and loads its plugins there, on the first request about it; the
    // engine waits for the governor plugin's ready report before it uses the server.
    try {
      await call("GET", "/api/plugin");
    } catch (error: unknown) {
      child.kill();
      throw error;
    }
    return {
      createSession: async (directory, model) => {
        const created = data(await call("POST", "/api/session", { model, location: { directory } }));
        const id = typeof created === "object" && created !== null && "id" in created ? created.id : undefined;
        if (typeof id !== "string") throw new OpenCodeError("OpenCode created a session without an id");
        return id;
      },
      prompt: async (session, text) => {
        await call("POST", `/api/session/${encodeURIComponent(session)}/prompt`, { text });
      },
      wait: async (session) => {
        await call("POST", `/api/experimental/session/${encodeURIComponent(session)}/wait`);
      },
      messages: async (session) => z.array(OpenMessage).parse(data(await call("GET", `/api/session/${encodeURIComponent(session)}/message`))),
      interrupt: async (session) => {
        await call("POST", `/api/session/${encodeURIComponent(session)}/interrupt`);
      },
      runningShells: async (directory) => {
        const listed = z.array(z.object({ id: z.string(), status: z.string() })).parse(data(await call("GET", `/api/shell?${located(directory)}`)));
        return listed.filter((shell) => shell.status === "running").map((shell) => shell.id);
      },
      stopShell: async (directory, id) => {
        await call("DELETE", `/api/shell/${encodeURIComponent(id)}?${located(directory)}`);
      },
      close: () => {
        child.kill();
        return Promise.resolve();
      },
    };
  },
};
