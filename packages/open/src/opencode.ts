import { z } from "zod";
import type { AgentLaunch, AgentLauncher } from "../../engine/src/index.js";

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
  /** The server's password (HTTP basic authentication), fresh for each server. */
  readonly password: string;
  /** How long to wait for the server to listen, in milliseconds. */
  readonly deadline: number;
};

/** One part of an assistant message the engine reads; every other kind is ignored. */
export const OpenPart = z.union([
  z.object({ type: z.literal("text"), text: z.string() }),
  // A call, and once it has ended without a result, why (OpenCode 2.5.1, observed 2026-12-23).
  z.object({ type: z.literal("tool"), id: z.string(), name: z.string(), state: z.object({ status: z.string(), input: z.record(z.string(), z.unknown()).optional().catch(undefined), error: z.object({ message: z.string() }).optional() }).optional() }),
  z.object({ type: z.string() }),
]);
export const OpenTokens = z.object({ input: z.number(), output: z.number(), reasoning: z.number().optional(), cache: z.object({ read: z.number(), write: z.number() }).optional() });
/** Why a turn failed, as OpenCode 2.5.1 keeps it (observed 2026-12-23): its own kind, and the provider's status and words. */
const OpenTurnError = z.object({ type: z.string().optional(), message: z.string().default(""), status: z.number().optional() });

/** A session's message (`GET /api/session/:id/message`): an assistant turn, or the session's end (`idle`). */
export const OpenMessage = z.union([
  z.object({ id: z.string(), type: z.literal("assistant"), content: z.array(OpenPart), tokens: OpenTokens.optional(), cost: z.number().optional(), error: OpenTurnError.optional() }),
  z.object({ id: z.string(), type: z.literal("idle"), outcome: z.string().optional(), error: OpenTurnError.optional() }),
  z.object({ id: z.string(), type: z.string() }),
]);
export type OpenMessage = z.infer<typeof OpenMessage>;

/** The name OpenCode keeps JUNO's standing instructions under; the model sees it beside them. */
const INSTRUCTIONS_KEY = "juno";

/** A running OpenCode server. */
export interface OpenCodeServer {
  /** `POST /api/session`: a session at `directory` on `model`; answers its id. */
  createSession(directory: string, model: { readonly providerID: string; readonly id: string }): Promise<string>;
  /**
   * `POST /api/session/:id/model`: the model the session uses from its next model call on (OpenCode 2.5.1's API: "Change
   * the model the session uses from its next model call on"; observed in place, D-542).
   */
  setModel(session: string, model: { readonly providerID: string; readonly id: string }): Promise<void>;
  /**
   * `PUT` or `DELETE /api/experimental/session/:id/instructions/entries/:key`: JUNO's standing instructions in the
   * session's system prompt from its next model call on; empty text takes them away (OpenCode 2.5.1, observed
   * 2026-12-22; Phase 2 Increment 2.2).
   */
  setInstructions(session: string, text: string): Promise<void>;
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
  /** Resolves once nothing of the server, or of what it started, is alive (D-669). */
  readonly gone: Promise<void>;
}

export interface OpenCodeHost {
  launch(options: OpenCodeLaunch): Promise<OpenCodeServer>;
}

export class OpenCodeError extends Error {
  override readonly name = "OpenCodeError";
}

/**
 * THE request that starts an OpenCode server (D-413; D-511): `opencode serve` on the loopback address with a port the
 * system picks, as the agent account (R2), in a fresh private home the launcher makes (OpenCode's configuration, data,
 * state and cache go there), project configuration off (`OPENCODE_DISABLE_PROJECT_CONFIG`), and the configuration the
 * engine wrote as its whole configuration. Nothing of the service's environment is passed: OpenCode starts from the
 * agent account's own (its `PATH`), and its provider keys never reach it (the engine's gateway holds them, D-511). The
 * only secrets it gets are the server's own: its password and, in its configuration, the governor channel's token and
 * the gateway's tokens, each made fresh for this server and useless once it stops.
 */
export function openCodeAgentLaunch(options: OpenCodeLaunch): AgentLaunch {
  return {
    program: options.program,
    args: ["serve", "--hostname", "127.0.0.1", "--port", "0"],
    cwd: options.cwd,
    env: {
      OPENCODE_CONFIG_CONTENT: JSON.stringify(options.config),
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      // The models are the operator's providers' own: OpenCode fetches no catalogue over the network at start.
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_SERVER_PASSWORD: options.password,
    },
    home: "private",
  };
}

/**
 * The real host: starts each server through the agent account's launcher (R2, D-511), never as the service's own
 * account, and uses it only once the launcher's process is known to run as the agent account. No shell: the launcher
 * passes the program and its arguments as they are (CLAUDE.md rule 8).
 */
export function openCodeHost(launcher: AgentLauncher): OpenCodeHost {
  return {
    launch: async (options) => {
      const child = launcher.launch(openCodeAgentLaunch(options));
      const address = await new Promise<string>((resolve, reject) => {
        let seen = "";
        const timer = setTimeout(() => reject(new OpenCodeError(`OpenCode's server did not start within ${String(options.deadline)} ms`)), options.deadline);
        child.started.catch((error: unknown) => {
          clearTimeout(timer);
          reject(error instanceof Error ? error : new OpenCodeError(String(error)));
        });
        child.stdout.on("data", (chunk: Buffer) => {
          seen += chunk.toString("utf8");
          const found = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(seen);
          if (found?.[1] !== undefined) {
            clearTimeout(timer);
            resolve(found[1]);
          }
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          // A process the launcher refused exits too: the refusal is the reason given.
          const exited = new OpenCodeError(`OpenCode's server exited (${String(code)}) before it listened`);
          child.started.then(() => reject(exited), (error: unknown) => reject(error instanceof Error ? error : exited));
        });
      }).catch((error: unknown) => {
        child.kill("SIGTERM");
        throw error;
      });
      // Only a process the launcher started as the agent account is used (its output is withheld until then).
      await child.started;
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
        child.kill("SIGTERM");
        throw error;
      }
      return {
        createSession: async (directory, model) => {
          const created = data(await call("POST", "/api/session", { model, location: { directory } }));
          const id = typeof created === "object" && created !== null && "id" in created ? created.id : undefined;
          if (typeof id !== "string") throw new OpenCodeError("OpenCode created a session without an id");
          return id;
        },
        setModel: async (session, model) => {
          await call("POST", `/api/session/${encodeURIComponent(session)}/model`, { model: { providerID: model.providerID, id: model.id } });
        },
        setInstructions: async (session, text) => {
          const entry = `/api/experimental/session/${encodeURIComponent(session)}/instructions/entries/${INSTRUCTIONS_KEY}`;
          await (text === "" ? call("DELETE", entry) : call("PUT", entry, { value: text }));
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
          child.kill("SIGTERM");
          return Promise.resolve();
        },
        gone: child.gone,
      };
    },
  };
}
