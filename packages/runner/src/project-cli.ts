import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { AGENT_SIGN_TIMEOUT_MS } from "../../enforcement/src/index.js";
import { type DraftAnswer, type ServiceClient, connectService, windowsGrantCommand } from "../../service/src/index.js";
import { INSTALL_LAYOUT } from "./layout.js";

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
 *   juno project sign <draft> <signature> [--api <api.sock>]          the SSH signature's blob (base64); the service verifies it
 *   juno project list [--api <api.sock>]                                                  projects, levels and expiry warnings
 *   juno project levels [--api <api.sock>]                                                the trust levels and what each allows
 */

export type ProjectCliIo = {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly connect: (socket: string) => Promise<ServiceClient>;
  /** The folder a relative path is read from. */
  readonly cwd: () => string;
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
  "usage: juno project draft add <folder> --trust <level> [--name <name>] | juno project draft trust <project> <level> | juno project draft renew <project> | juno project sign <draft> <signature> | juno project list | juno project levels  (each takes --api <api.sock>; the service's own socket by default)\n";

/** What the draft line carries beyond the service's answer: how long the Windows side may let ssh-keygen sign (D-271). */
export type DraftLine = DraftAnswer & { readonly sign_seconds: number };

/** A project's name from its folder: lower-case letters, digits and -, starting with a letter. */
export function projectNameOf(folder: string): string {
  const name = basename(folder).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return /^[a-z]/.test(name) ? name : `p-${name || "project"}`;
}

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
    if (!["--trust", "--api", "--name"].includes(arg) || value === undefined || flags.has(arg)) return null;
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
    io.err(`juno project ${command}: grants are signed on Windows, where your key is loaded, never in WSL. Run: ${windowsGrantCommand(command === "add" ? `add ${words[0] ?? "<folder>"} --trust ${parsed?.flags.get("--trust") ?? "<level>"}` : command === "trust" ? `trust ${words[0] ?? "<project>"} ${words[1] ?? "<level>"}` : `renew ${words[0] ?? "<project>"}`)}\n`);
    return 2;
  }
  const drafting = command === "draft";
  const [kind, ...rest] = drafting ? words : [command, ...words];
  const shape: Record<string, number> = drafting ? { add: 1, trust: 2, renew: 1 } : { sign: 2, list: 0, levels: 0 };
  if (parsed === null || kind === undefined || shape[kind] === undefined || shape[kind] !== rest.length || (!(drafting && kind === "add") && (parsed.flags.has("--trust") || parsed.flags.has("--name"))) || (drafting && kind === "add" && !parsed.flags.has("--trust"))) {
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
      if (projects.length === 0) io.out(`No projects yet. Add one: ${windowsGrantCommand("add <folder> --trust <level>")}\n`);
      for (const project of projects) {
        io.out(`${project.id}  ${project.path}  trust: ${project.trust ?? "none"}  grant: ${project.grant_status?.state ?? "unknown"}${project.grant_status?.expires_at === null || project.grant_status === null ? "" : ` (until ${project.grant_status.expires_at})`}\n`);
        if (project.grant_status?.warning !== null && project.grant_status?.warning !== undefined) io.out(`  ! ${project.grant_status.warning}\n`);
      }
      return 0;
    }
    if (!drafting && kind === "levels") {
      const levels = (await call(client, "grants.levels", {})) as { name: string; says: string[]; commands: string[] }[];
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
      const signed = (await call(client, "grants.sign", { draft, signature: rest[1] ?? "" })) as { project: { id: string; trust: string | null }; status: { expires_at: string } };
      io.out(`Signed. Project ${signed.project.id} is at trust level "${signed.project.trust ?? "?"}" until ${signed.status.expires_at}.\n`);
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
          : { project: rest[0] };
    const draft = (await call(client, "grants.draft", request)) as DraftAnswer;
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
