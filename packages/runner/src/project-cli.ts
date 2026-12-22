import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { AGENT_SIGN_TIMEOUT_MS } from "../../enforcement/src/index.js";
import { type ApprovalMethod, type DraftAnswer, type ServiceClient, approvalWords, connectService, windowsGrantCommand } from "../../service/src/index.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { type ImportIo, projectNameOf, runProjectImport, systemImportIo } from "./project-import.js";

export { projectNameOf };

/**
 * `juno project` (layer L1, L0; Phase 1 Increment 1.3 items 1 to 3, D-519, D-524; Increment 1.11 item 1, D-568): the
 * WSL side of projects and their grants. A thin client of the Service API (architecture §3).
 *
 * The operator's signing key is loaded only into Windows' OpenSSH agent, from its backup (docs/operator-setup.md Part
 * B), which WSL cannot reach by design. So a grant is signed on Windows, by `scripts/windows/juno-project.ps1`: it asks
 * this command for the draft and its plain words (`draft`), shows them, asks him, signs the exact bytes there, and hands
 * the signature back (`sign`) for the service to verify. Nothing here runs ssh-add or ssh-keygen, or sees the key, its
 * passphrase or the agent: `add`, `trust` and `renew` typed here name the Windows command instead.
 *
 *   juno project draft add <folder> --trust <level> [--name <name>] [--api <api.sock>]   the draft, as one JSON line
 *   juno project draft trust <project> <level> [--api <api.sock>]                         a new grant at another level
 *   juno project draft renew <project> [--api <api.sock>]                                 a new grant at the same level
 *   juno project draft held <draft> [--api <api.sock>]                                 a draft JUNO's window asked for (tools, one call; 2.4)
 *   juno project sign <draft> <signature> [--api <api.sock>]          the SSH signature's blob (base64); the service verifies it
 *   juno project list [--api <api.sock>]                                                  projects, levels and expiry warnings
 *   juno project levels [--api <api.sock>]                                                the trust levels and what each allows
 *   (list and levels take --json: one JSON line, for the Windows app)
 *   juno project secrets | check | scan | prepare <name> | discard <name> | receive <name> --kind git|folder [--origin <url>] |
 *     export <name>                     Increment 1.12 items 3 and 4 (D-574, D-575): bringing a project in from Windows
 *                                       and sending its commits back; project-import.ts
 */

export type ProjectCliIo = {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly connect: (socket: string) => Promise<ServiceClient>;
  /** The folder a relative path is read from. */
  readonly cwd: () => string;
  /** Items 3 and 4 (D-574, D-575): bringing projects in and sending them back; the service's lookup is added here. */
  readonly imports?: (project: ImportIo["project"]) => ImportIo;
};

export function systemProjectIo(): ProjectCliIo {
  return {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    connect: connectService,
    cwd: () => process.cwd(),
  };
}

const USAGE =
  "usage: juno project draft add <folder> --trust <level> [--name <name>] | juno project draft trust <project> <level> | juno project draft renew <project> | juno project draft held <draft> | juno project sign <draft> <signature> | juno project list [--json] | juno project levels [--json] | juno project secrets|check|scan | juno project prepare|discard|export <name> | juno project receive <name> --kind git|folder [--origin <url>]  (each takes --api <api.sock>; the service's own socket by default)\n";

/** Increment 1.12 (D-574, D-575): the import commands and how many words each takes. */
const IMPORT_COMMANDS: Readonly<Record<string, number>> = Object.freeze({ secrets: 0, check: 0, scan: 0, prepare: 1, discard: 1, receive: 1, export: 1 });

/** What the draft line carries beyond the service's answer: how long the Windows side may let ssh-keygen sign (D-271). */
export type DraftLine = DraftAnswer & { readonly sign_seconds: number };


type Parsed = { readonly words: readonly string[]; readonly flags: ReadonlyMap<string, string> };

function parse(args: readonly string[]): Parsed | null {
  const words: string[] = [];
  const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (!arg.startsWith("--")) {
      words.push(arg);
      continue;
    }
    const value = args[index + 1];
    if (arg === "--json") {
      if (flags.has(arg)) return null;
      flags.set(arg, "");
      continue;
    }
    if (!["--trust", "--api", "--name", "--kind", "--origin"].includes(arg) || value === undefined || flags.has(arg)) return null;
    flags.set(arg, value);
    index += 1;
  }
  return { words, flags };
}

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
  const parsed = parse(args);
  const [command, ...words] = parsed?.words ?? [];
  // D-568: a grant is signed where the key lives, on Windows. These name the command that does it there.
  if (command === "add" || command === "trust" || command === "renew") {
    io.err(`juno project ${command}: you approve grants on Windows, never in WSL. Use ${windowsGrantCommand(command === "add" ? `add ${words[0] ?? "<folder>"} --trust ${parsed?.flags.get("--trust") ?? "<level>"}` : command === "trust" ? `trust ${words[0] ?? "<project>"} ${words[1] ?? "<level>"}` : `renew ${words[0] ?? "<project>"}`)}\n`);
    return 2;
  }
  if (command !== undefined && IMPORT_COMMANDS[command] !== undefined && parsed !== null) {
    const known = new Set(["--api", ...(command === "receive" ? ["--kind", "--origin"] : [])]);
    if (words.length !== IMPORT_COMMANDS[command] || [...parsed.flags.keys()].some((flag) => !known.has(flag)) || (command === "receive" && !parsed.flags.has("--kind"))) {
      io.err(USAGE);
      return 2;
    }
    const api = parsed.flags.get("--api") ?? INSTALL_LAYOUT.apiSocket;
    let client: ServiceClient | null = null;
    const lookup: ImportIo["project"] = async (name) => {
      client ??= await io.connect(api);
      const projects = (await call(client, "projects.list", {})) as { id: string; path: string; grant_status: { state: string } | null }[];
      const found = projects.find((project) => project.id === name);
      return found === undefined ? null : { path: found.path, granted: found.grant_status?.state === "valid" || found.grant_status?.state === "expiring" };
    };
    try {
      return await runProjectImport(command, words, parsed.flags, (io.imports ?? systemImportIo)(lookup));
    } finally {
      (client as ServiceClient | null)?.close();
    }
  }
  const drafting = command === "draft";
  const [kind, ...rest] = drafting ? words : [command, ...words];
  const shape: Record<string, number> = drafting ? { add: 1, trust: 2, renew: 1, held: 1 } : { sign: 2, list: 0, levels: 0 };
  const json = parsed?.flags.has("--json") === true;
  if (parsed === null || kind === undefined || shape[kind] === undefined || shape[kind] !== rest.length || (!(drafting && kind === "add") && (parsed.flags.has("--trust") || parsed.flags.has("--name"))) || (drafting && kind === "add" && !parsed.flags.has("--trust")) || parsed.flags.has("--kind") || parsed.flags.has("--origin") || (json && kind !== "list" && kind !== "levels")) {
    io.err(USAGE);
    return 2;
  }
  const api = parsed.flags.get("--api") ?? INSTALL_LAYOUT.apiSocket;
  let client: ServiceClient;
  try {
    client = await io.connect(api);
  } catch (error: unknown) {
    io.err(`juno project: could not reach the JUNO service at ${api}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  try {
    if (!drafting && kind === "list") {
      const projects = (await call(client, "projects.list", {})) as { id: string; path: string; trust: string | null; grant_status: { state: string; expires_at: string | null; warning: string | null } | null }[];
      if (json) {
        io.out(`${JSON.stringify(projects.map((project) => ({ id: project.id, path: project.path, trust: project.trust, state: project.grant_status?.state ?? "none", expires_at: project.grant_status?.expires_at ?? null, warning: project.grant_status?.warning ?? null })))}\n`);
        return 0;
      }
      if (projects.length === 0) io.out(`No projects yet. Add one: ${windowsGrantCommand("add <folder> --trust <level>")}\n`);
      for (const project of projects) {
        io.out(`${project.id}  ${project.path}  trust: ${project.trust ?? "none"}  grant: ${project.grant_status?.state ?? "unknown"}${project.grant_status?.expires_at === null || project.grant_status === null ? "" : ` (until ${project.grant_status.expires_at})`}\n`);
        if (project.grant_status?.warning !== null && project.grant_status?.warning !== undefined) io.out(`  ! ${project.grant_status.warning}\n`);
      }
      return 0;
    }
    if (!drafting && kind === "levels") {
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
    }
    if (!drafting) {
      // `sign`: the service verifies the signature over that draft's own bytes, and refuses an expired draft (D-568).
      const draft = rest[0] ?? "";
      const signed = (await call(client, "grants.sign", { draft, signature: rest[1] ?? "" })) as { project: { id: string; trust: string | null; grant: { method: ApprovalMethod | null } | null }; status: { expires_at: string } };
      io.out(`Signed. Project ${signed.project.id} is at trust level "${signed.project.trust ?? "?"}" until ${signed.status.expires_at}. Approved with ${approvalWords(signed.project.grant?.method ?? "other")}.\n`);
      return 0;
    }
    const request =
      kind === "add"
        ? (() => {
            const folder = realpathSync(resolve(io.cwd(), rest[0] ?? ""));
            return { name: parsed.flags.get("--name") ?? projectNameOf(folder), path: folder, trust: parsed.flags.get("--trust") };
          })()
        : kind === "trust"
          ? { project: rest[0], trust: rest[1] }
          : kind === "held"
            ? { draft: rest[0] }
            : { project: rest[0] };
    const draft = (await call(client, kind === "held" ? "grants.held" : "grants.draft", request)) as DraftAnswer;
    const line: DraftLine = { ...draft, sign_seconds: AGENT_SIGN_TIMEOUT_MS / 1000 };
    io.out(`${JSON.stringify(line)}\n`);
    return 0;
  } catch (error: unknown) {
    io.err(`juno project: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}
