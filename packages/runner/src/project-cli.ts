import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { sshAgentSign } from "../../enforcement/src/index.js";
import { type DraftAnswer, type ServiceClient, connectService } from "../../service/src/index.js";

/**
 * `juno project` (layer L1, L0; Phase 1 Increment 1.3 items 1 to 3; D-519, D-524): projects and their grants without
 * hand-writing a grant. A thin client of the Service API (architecture §3): the service drafts the grant from the trust
 * level and says what it allows; this command shows those words, asks the operator to confirm, and asks his OpenSSH
 * agent to sign exactly the bytes the service handed out. The key's passphrase is typed by him into `ssh-add`, never
 * into JUNO: with the key not loaded, nothing is signed (D-271). Then the service verifies the signature itself.
 *
 *   juno project add <folder> --trust <level> --api <api.sock> --ssh-key <key.pub> [--name <name>]
 *   juno project trust <project> <level> --api <api.sock> --ssh-key <key.pub>    a new grant at another level
 *   juno project renew <project> --api <api.sock> --ssh-key <key.pub>            a new grant at the same level
 *   juno project list --api <api.sock>                                           projects, levels and expiry warnings
 *   juno project levels --api <api.sock>                                         the trust levels and what each allows
 */

export type ProjectCliIo = {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** Asks the operator a yes/no question in the terminal; true only for his yes. */
  readonly confirm: (question: string) => Promise<boolean>;
  readonly connect: (socket: string) => Promise<ServiceClient>;
  /** Signs bytes with the agent's key whose public half is `publicKeyFile` (`sshAgentSign`; replaced in tests). */
  readonly sign: (message: Uint8Array, publicKeyFile: string) => Promise<string>;
  /** The folder a relative path is read from. */
  readonly cwd: () => string;
};

export function systemProjectIo(): ProjectCliIo {
  return {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    confirm: async (question) => {
      const reader = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return /^(y|yes)$/i.test((await reader.question(question)).trim());
      } finally {
        reader.close();
      }
    },
    connect: connectService,
    sign: (message, key) => sshAgentSign(message, key),
    cwd: () => process.cwd(),
  };
}

const USAGE =
  "usage: juno project add <folder> --trust <level> --api <api.sock> --ssh-key <key.pub> [--name <name>] | juno project trust <project> <level> --api <api.sock> --ssh-key <key.pub> | juno project renew <project> --api <api.sock> --ssh-key <key.pub> | juno project list --api <api.sock> | juno project levels --api <api.sock>\n";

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
    if (!["--trust", "--api", "--ssh-key", "--name"].includes(arg) || value === undefined || flags.has(arg)) return null;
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
  const [command, ...rest] = parsed?.words ?? [];
  const api = parsed?.flags.get("--api");
  const key = parsed?.flags.get("--ssh-key");
  const signs = command === "add" || command === "trust" || command === "renew";
  const shape: Record<string, number> = { add: 1, trust: 2, renew: 1, list: 0, levels: 0 };
  if (parsed === null || command === undefined || shape[command] !== rest.length || api === undefined || (signs && key === undefined) || (!signs && key !== undefined) || (command !== "add" && (parsed.flags.has("--trust") || parsed.flags.has("--name"))) || (command === "add" && !parsed.flags.has("--trust"))) {
    io.err(USAGE);
    return 2;
  }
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
      if (projects.length === 0) io.out("No projects yet. Add one: juno project add <folder> --trust <level>\n");
      for (const project of projects) {
        io.out(`${project.id}  ${project.path}  trust: ${project.trust ?? "none"}  grant: ${project.grant_status?.state ?? "unknown"}${project.grant_status?.expires_at === null || project.grant_status === null ? "" : ` (until ${project.grant_status.expires_at})`}\n`);
        if (project.grant_status?.warning !== null && project.grant_status?.warning !== undefined) io.out(`  ! ${project.grant_status.warning}\n`);
      }
      return 0;
    }
    if (command === "levels") {
      const levels = (await call(client, "grants.levels", {})) as { name: string; says: string[]; commands: string[] }[];
      for (const level of levels) {
        io.out(`${level.name}\n`);
        for (const line of level.says) io.out(`  - ${line}\n`);
        if (level.commands.length > 0) io.out(`  - Allowed commands: ${level.commands.join(" | ")}\n`);
      }
      return 0;
    }
    const request =
      command === "add"
        ? (() => {
            const folder = realpathSync(resolve(io.cwd(), rest[0] ?? ""));
            return { name: parsed.flags.get("--name") ?? projectNameOf(folder), path: folder, trust: parsed.flags.get("--trust") };
          })()
        : command === "trust"
          ? { project: rest[0], trust: rest[1] }
          : { project: rest[0] };
    const draft = (await call(client, "grants.draft", request)) as DraftAnswer;
    io.out(`Project ${draft.project.id} (${draft.project.path}), trust level "${draft.trust}". If you sign, this grant allows:\n`);
    for (const line of draft.says) io.out(`  - ${line}\n`);
    if (!(await io.confirm("Sign this grant with your key? [y/N] "))) {
      io.out("Nothing was signed and nothing changed.\n");
      return 1;
    }
    const signature = await io.sign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), key ?? "");
    const signed = (await call(client, "grants.sign", { draft: draft.draft, signature })) as { project: { id: string }; status: { expires_at: string } };
    io.out(`Signed. Project ${signed.project.id} is at trust level "${draft.trust}" until ${signed.status.expires_at}.\n`);
    return 0;
  } catch (error: unknown) {
    // D-271: a refusal before signing already says, in plain words, how to load the key into the agent.
    io.err(`juno project: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    client.close();
  }
}
