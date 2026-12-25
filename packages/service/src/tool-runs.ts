import type { Duplex } from "node:stream";
import type { GrantStore } from "../../enforcement/src/index.js";
import { instant } from "../../contracts/src/index.js";
import type { ExtensionControl } from "./extensions.js";
import type { ProjectView } from "./records.js";
import { type ApprovedTool, DOOR_TOOL_PREFIX, type LoadedServer, type ServerTool, type ToolAnswer, type ToolConnection, isApproved, takenTools } from "./tools.js";

/** The tools' own way into an engine run: what its MCP client is started with, and its end. */
export type OpenDoor = { readonly command: string; readonly args: readonly string[]; /** The same way in without a program (3A.5): for an engine held in a box. */ readonly connect?: () => Duplex; readonly close: () => void };
/** What a door serves: the tools offered now, and one call the kernel has just allowed. */
export type DoorTools = {
  readonly list: () => Promise<readonly (Pick<ServerTool, "name" | "description" | "input_schema"> & { readonly offered: string })[]>;
  readonly call: (offered: string, input: Readonly<Record<string, unknown>>) => Promise<ToolAnswer>;
};
/** Opens the door of an engine run (`packages/mediated`): it passes on only the calls the kernel allowed, each once. */
export type ToolDoors = { open(run: string, tools: DoorTools): Promise<OpenDoor> };

/** A tool he approved, with the server it is of and the grant that is his approval. */
export type OfferedTool = { readonly server: string; readonly tool: ApprovedTool; readonly grant: string };

type Run = { readonly project: string; readonly tools: ReadonlyMap<string, OfferedTool>; readonly connections: Map<string, { readonly hash: string; readonly connection: ToolConnection }>; readonly seen: Map<string, { readonly connection: ToolConnection; readonly tool: ServerTool }>; door: OpenDoor | null };

/**
 * The tool servers of each engine run (Phase 2 Increment 2.4 items 2 to 4): started on their first use, for one run
 * only, and stopped with it. Whether a tool may be used is asked of the server anew for each call.
 */
export class ToolRuns {
  readonly #extensions: ExtensionControl;
  readonly #grants: GrantStore;
  readonly #doors: ToolDoors;
  readonly #project: (id: string) => ProjectView;
  readonly #now: () => Date;
  readonly #runs = new Map<string, Run>();

  constructor(options: { readonly extensions: ExtensionControl; readonly grants: GrantStore; readonly doors: ToolDoors; readonly project: (id: string) => ProjectView; readonly now: () => Date }) {
    this.#extensions = options.extensions;
    this.#grants = options.grants;
    this.#doors = options.doors;
    this.#project = options.project;
    this.#now = options.now;
  }

  /** THE tools he approved that a session of the project may be offered now (D-413): the server on, the approval valid. */
  approved(project: string): OfferedTool[] {
    const servers = this.#extensions.servers(project);
    const offered = new Map<string, OfferedTool>();
    for (const { package: server, tools, grant } of this.#project(project).tools) {
      const held = this.#grants.get(grant.id);
      if (!servers.some(({ name }) => name === server) || held === undefined || held.revoked_at !== null || instant(held.expires_at) <= this.#now().getTime()) continue;
      for (const tool of tools) if (!offered.has(tool.offered)) offered.set(tool.offered, { server, tool, grant: grant.id });
    }
    return [...offered.values()];
  }

  async open(run: string, project: string, tools: readonly OfferedTool[]): Promise<OpenDoor> {
    const opened: Run = { project, tools: new Map(tools.map((tool) => [tool.tool.offered, tool])), connections: new Map(), seen: new Map(), door: null };
    this.#runs.set(run, opened);
    try {
      opened.door = await this.#doors.open(run, {
        list: async () => {
          const listed = await Promise.all([...opened.tools.keys()].map(async (offered) => ({ offered, judged: await this.#judge(run, offered) })));
          return listed.flatMap(({ offered, judged }) => (judged.ok ? [{ offered, name: judged.tool.name, description: judged.tool.description, input_schema: judged.tool.input_schema }] : []));
        },
        call: (offered, input) => {
          // The kernel's own check of this very call has just asked the server (`refusal`); it is not asked twice.
          const seen = opened.seen.get(offered);
          return seen === undefined ? Promise.reject(new Error("that tool is not on now")) : seen.connection.call(seen.tool, input);
        },
      });
      return opened.door;
    } catch (error: unknown) {
      this.close(run);
      throw error;
    }
  }

  /** THE judgement whether a run may call a tool now (plan item 4), for the kernel, before each call: null when it may. */
  async refusal(run: string, tool: string): Promise<string | null> {
    if (!tool.startsWith(DOOR_TOOL_PREFIX)) return "that is no tool of JUNO's";
    const judged = await this.#judge(run, tool.slice(DOOR_TOOL_PREFIX.length));
    return judged.ok ? null : judged.reason;
  }

  close(run: string): void {
    const opened = this.#runs.get(run);
    this.#runs.delete(run);
    opened?.door?.close();
    for (const { connection } of opened?.connections.values() ?? []) connection.close();
  }

  /** Stops, in every run, each server none of whose tools may be used in its project any more (B-391; D-696). */
  stopOff(): void {
    for (const opened of this.#runs.values()) {
      const servers = new Set(this.approved(opened.project).map(({ server }) => server));
      for (const [name, { connection }] of opened.connections) {
        if (servers.has(name)) continue;
        opened.connections.delete(name);
        connection.close();
      }
    }
  }

  closeAll(): void {
    for (const run of [...this.#runs.keys()]) this.close(run);
  }

  async #judge(run: string, offered: string): Promise<{ readonly ok: true; readonly tool: ServerTool } | { readonly ok: false; readonly reason: string }> {
    const opened = this.#runs.get(run);
    const no = (reason: string): { readonly ok: false; readonly reason: string } => {
      opened?.seen.delete(offered);
      return { ok: false, reason };
    };
    const wanted = opened?.tools.get(offered);
    if (opened === undefined || wanted === undefined) return no("that tool was not offered to this session");
    const { server, tool } = wanted;
    if (!this.approved(opened.project).some((now) => now.tool.capability === tool.capability)) return no(`the tool ${tool.name} of ${server} is not on in this project any more`);
    const loaded = this.#extensions.servers(opened.project).find(({ name }) => name === server);
    if (loaded === undefined) return no(`${server} is not on in this project any more`);
    const connection = this.#connection(opened, loaded);
    try {
      const { tools } = takenTools(await connection.tools());
      const now = tools.find(({ name }) => name === tool.name);
      if (now === undefined) return no(`${server} has no tool ${tool.name} any more`);
      if (!isApproved(loaded, tool, now)) return no(`the tool ${tool.name} of ${server} changed since the operator turned it on, so it is off until he looks at it again (/extensions in the JUNO app)`);
      opened.seen.set(offered, { connection, tool: now });
      return { ok: true, tool: now };
    } catch (error: unknown) {
      // Its next use starts it again.
      if (opened.connections.get(server)?.connection === connection) opened.connections.delete(server);
      connection.close();
      return no(`${server} cannot be used: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  #connection(opened: Run, loaded: LoadedServer): ToolConnection {
    const had = opened.connections.get(loaded.name);
    if (had?.hash === loaded.hash) return had.connection;
    had?.connection.close();
    const connection = this.#extensions.connect(loaded);
    opened.connections.set(loaded.name, { hash: loaded.hash, connection });
    return connection;
  }
}
