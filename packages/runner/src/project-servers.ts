import { realpathSync } from "node:fs";
import { type AddressInfo, type Server, createServer } from "node:net";
import { dirname, join } from "node:path";
import process from "node:process";
import type { Readable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import type { EffectiveParameters } from "../../config/src/index.js";
import { type AgentLauncher, type AgentProcess, Door } from "../../engine/src/index.js";
import type { EngineBoxes } from "../../mediated/src/index.js";
import { displayLine, platform } from "../../platform/src/index.js";
import { PROJECT_SERVER_HOSTS, PROJECT_SERVER_LINES, PROJECT_SERVER_SCRIPT, PROJECT_SERVER_START_SECONDS, type ProjectServerView, type ProjectServers } from "../../service/src/index.js";

/**
 * A project's own web server (Phase 3A Increment 3A.5): one script of its package.json, run by npm in a box of the
 * system's own, as an AI's program is: the project's folder, no secret file, and no network but the hosts the operator
 * opened. The box listens on a loopback of its own; JUNO listens on this machine's, for the browser, and carries each
 * connection in. It ends when the operator says so, or with JUNO.
 */

type Running = { readonly script: string; readonly child: AgentProcess; readonly lines: string[]; readonly heard: () => Promise<void>; state: ProjectServerView["state"]; address: string | null };

/** Where a web server says it listens: the first address of this machine it prints. */
const LISTENS = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{1,5})\b/;

/** npm's own program: a link to it, or on Windows the command file beside it. */
function npmProgram(): string {
  const found = platform().programs.find("npm", "/usr/bin/npm");
  if (found === null) throw new Error("npm is not on this computer, and it runs a project's server; it comes with Node.js");
  const real = realpathSync.native(found);
  return real.endsWith(".js") ? real : join(dirname(real), "node_modules", "npm", "bin", "npm-cli.js");
}

export class BoxedProjectServers implements ProjectServers {
  readonly #launcher: AgentLauncher;
  readonly #boxes: EngineBoxes;
  readonly #parameters: EffectiveParameters;
  readonly #servers = new Map<string, Running>();
  /** A project's start or stop that is not over yet: the next one waits for it. */
  readonly #changing = new Map<string, Promise<unknown>>();

  constructor(options: { readonly launcher: AgentLauncher; readonly boxes: EngineBoxes; readonly parameters: EffectiveParameters }) {
    this.#launcher = options.launcher;
    this.#boxes = options.boxes;
    this.#parameters = options.parameters;
  }

  start(project: { readonly id: string; readonly path: string }, script: string | null): Promise<ProjectServerView> {
    return this.#inTurn(project.id, async () => {
      const wanted = script ?? this.#parameters.read(PROJECT_SERVER_SCRIPT);
      if (this.#alive(project.id) === null) await this.#launch(project, wanted);
      return this.show(project.id) as ProjectServerView;
    });
  }

  show(project: string): ProjectServerView | null {
    const server = this.#servers.get(project);
    return server === undefined ? null : { project, script: server.script, state: server.state, address: server.address, says: [...server.lines] };
  }

  stop(project: string): Promise<void> {
    return this.#inTurn(project, async () => {
      const server = this.#alive(project);
      if (server === null) return;
      server.child.kill("SIGKILL");
      await server.child.gone;
      await server.heard();
    });
  }

  close(): void {
    for (const { child, state } of this.#servers.values()) if (state !== "ended") child.kill("SIGKILL");
  }

  #alive(project: string): Running | null {
    const server = this.#servers.get(project);
    return server === undefined || server.state === "ended" ? null : server;
  }

  async #inTurn<T>(project: string, change: () => Promise<T>): Promise<T> {
    const before = this.#changing.get(project) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(change);
    this.#changing.set(project, mine);
    return mine;
  }

  async #launch(project: { readonly id: string; readonly path: string }, script: string): Promise<void> {
    const parameters = this.#parameters;
    const npm = npmProgram();
    const box = await this.#boxes(project.path);
    const hosts = parameters.read(PROJECT_SERVER_HOSTS);
    const door = new Door({ hosts: hosts === "" ? [] : hosts.split(" ") });
    const child = this.#launcher.launch({
      program: process.execPath,
      args: [npm, "run", script],
      cwd: project.path,
      env: { NO_COLOR: "1", BROWSER: "none", HTTPS_PROXY: "JUNO_ADDRESS", HTTP_PROXY: "JUNO_ADDRESS", NO_PROXY: "127.0.0.1,localhost,::1", NEXT_TELEMETRY_DISABLED: "1", npm_config_update_notifier: "false" },
      home: "private",
      confines: box.confines({ read: [dirname(dirname(npm))], keep: [], address: door.open }),
    });
    // It hears no end of its input while JUNO lives: some servers stop at one.
    let front: Server | null = null;
    const over = child.gone.then(() => {
      door.close();
      front?.close();
      box.remove();
    });
    const server: Running = { script, child, lines: [], heard: () => over, state: "starting", address: null };
    this.#servers.set(project.id, server);
    const most = parameters.read(PROJECT_SERVER_LINES);
    await new Promise<void>((resolve, reject) => {
      const waited = setTimeout(resolve, parameters.read(PROJECT_SERVER_START_SECONDS) * 1000);
      const answered = (): void => {
        clearTimeout(waited);
        resolve();
      };
      const rests = new Map<Readable, string>();
      const read = (from: Readable, chunk: Buffer): void => {
        const parts = stripVTControlCharacters((rests.get(from) ?? "") + chunk.toString("utf8")).split(/\r?\n/);
        rests.set(from, (parts.pop() ?? "").slice(-4_096));
        for (const line of parts) {
          if (line.trim() === "") continue;
          server.lines.push(displayLine(line).slice(0, 300));
          if (server.lines.length > most) server.lines.shift();
          const port = Number(LISTENS.exec(line)?.[1] ?? 0);
          if (port < 1 || port > 65_535 || front !== null || server.state !== "starting") continue;
          front = createServer((socket) => {
            const inside = child.reach(port);
            for (const [one, other] of [[socket, inside], [inside, socket]] as const) {
              one.on("error", () => other.destroy());
              one.on("close", () => other.destroy());
            }
            socket.pipe(inside).pipe(socket);
          });
          front.on("error", reject);
          front.listen(0, "127.0.0.1", () => {
            server.address = `http://127.0.0.1:${String((front?.address() as AddressInfo).port)}`;
            server.state = "running";
            answered();
          });
        }
      };
      for (const from of [child.stdout, ...(child.stderr === undefined ? [] : [child.stderr])]) from.on("data", (chunk: Buffer) => read(from, chunk));
      child.once("exit", () => {
        server.state = "ended";
        server.address = null;
        answered();
      });
      child.started.catch((error: unknown) => {
        server.state = "ended";
        clearTimeout(waited);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }
}
