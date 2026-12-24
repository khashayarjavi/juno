import { type ServiceClient, connectService, grantCommand } from "../../service/src/index.js";
import { INSTALL_LAYOUT } from "./layout.js";

/**
 * `juno project` (layer L1, L0; Phase 1 Increment 1.3 items 1 to 3, D-519, D-524): the projects and what each trust level
 * allows, as a thin client of the Service API (architecture §3). A project is added, and its grant approved, in JUNO's own
 * window (own-desk.ts, D-732): nothing here signs, or sees a key.
 *
 *   juno project list [--json] [--api <api.sock>]       projects, levels and expiry warnings
 *   juno project levels [--json] [--api <api.sock>]     the trust levels and what each allows
 */

export type ProjectCliIo = {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly connect: (socket: string) => Promise<ServiceClient>;
};

export function systemProjectIo(): ProjectCliIo {
  return { out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text), connect: connectService };
}

const USAGE = "usage: juno project list|levels [--json] [--api <api.sock>]  (the service's own socket by default)\n";

async function call(client: ServiceClient, op: string, args: Record<string, unknown>): Promise<unknown> {
  const answer = await client.request(op, args);
  if (answer["ok"] !== true) {
    const error = answer["error"] as { message?: string } | undefined;
    throw new Error(error?.message ?? "the service refused");
  }
  return answer["result"];
}

/** Runs `juno project <args>`; returns the exit code. */
export async function runProjectCli(args: readonly string[], io: ProjectCliIo = systemProjectIo()): Promise<number> {
  const [command, ...rest] = args;
  // D-568, D-732: a grant is approved where the person reads it. These name the place.
  if (command === "add" || command === "trust" || command === "renew") {
    io.err(`juno project ${command}: you approve grants in JUNO's own window: ${grantCommand(command === "add" ? "add" : `${command} ${rest[0] ?? "<project>"} ${rest[1] ?? "<level>"}`)}\n`);
    return 2;
  }
  let api: string = INSTALL_LAYOUT.apiSocket;
  let json = false;
  for (let at = 0; at < rest.length; at += 1) {
    const value = rest[at + 1];
    if (rest[at] === "--json" && !json) json = true;
    else if (rest[at] === "--api" && value !== undefined) {
      api = value;
      at += 1;
    } else return (io.err(USAGE), 2);
  }
  if (command !== "list" && command !== "levels") return (io.err(USAGE), 2);
  let client: ServiceClient;
  try {
    client = await io.connect(api);
  } catch (error: unknown) {
    io.err(`juno project: could not reach the JUNO service at ${api}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  try {
    if (command === "list") {
      const projects = (await call(client, "projects.list", {})) as { id: string; path: string; trust: string | null; grant_status: { state: string; expires_at: string | null; warning: string | null } | null }[];
      if (json) {
        io.out(`${JSON.stringify(projects.map((project) => ({ id: project.id, path: project.path, trust: project.trust, state: project.grant_status?.state ?? "none", expires_at: project.grant_status?.expires_at ?? null, warning: project.grant_status?.warning ?? null })))}\n`);
        return 0;
      }
      if (projects.length === 0) io.out(`No projects yet. Add one: ${grantCommand("add")}\n`);
      for (const project of projects) {
        io.out(`${project.id}  ${project.path}  trust: ${project.trust ?? "none"}  grant: ${project.grant_status?.state ?? "unknown"}${project.grant_status?.expires_at === null || project.grant_status === null ? "" : ` (until ${project.grant_status.expires_at})`}\n`);
        if (project.grant_status?.warning !== null && project.grant_status?.warning !== undefined) io.out(`  ! ${project.grant_status.warning}\n`);
      }
      return 0;
    }
    const levels = (await call(client, "grants.levels", {})) as { name: string; says: string[]; commands: string[] }[];
    if (json) {
      io.out(`${JSON.stringify(levels)}\n`);
      return 0;
    }
    for (const level of levels) {
      io.out(`${level.name}\n`);
      for (const line of level.says) io.out(`  - ${line}\n`);
      if (level.commands.length > 0) io.out(`  - Allowed commands: ${level.commands.join(" | ")}\n`);
    }
    return 0;
  } catch (error: unknown) {
    io.err(`juno project: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}
