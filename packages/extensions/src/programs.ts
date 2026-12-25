import { join } from "node:path";
import type { AgentLaunch, AgentProcess } from "../../engine/src/index.js";
import { type ProgramHold, holdWords } from "../../service/src/index.js";
import { ServerProblem } from "./mcp/protocol.js";

/** A program of a package as its definition names it, and the hosts it declares. */
export type PackageProgram = { readonly run: { readonly program: "node" | "python3"; readonly file: string; readonly args: readonly string[] }; readonly network?: readonly string[] | undefined };

/** What starts the packages' programs on this machine (P2-R4, P3A-R5), and the programs that run their files, by name. */
export type LocalPrograms = {
  readonly hold: Exclude<ProgramHold, { readonly refused: string }>;
  readonly programs: Readonly<Partial<Record<"node" | "python3", string>>>;
  /** Starts one: it reads `folder`, its own files, and reaches `network`, as far as this machine holds it to that (`hold`). */
  start(own: { readonly folder: string; readonly network: readonly string[] }, launch: AgentLaunch): AgentProcess;
};
/** The same, or why none starts here; null: this copy of JUNO was set up without a place for them. */
export type LocalHost = LocalPrograms | { readonly refused: string } | null;

const refusedBy = (local: LocalHost): string | null => (local === null ? "this copy of JUNO has no account to run a local tool server or a plugin in; run JUNO Setup again" : "refused" in local ? local.refused : null);

/** What holds a package's programs here, in plain words. */
export function heldWords(local: LocalHost, network: readonly string[]): string[] {
  const refused = refusedBy(local);
  return holdWords(refused !== null ? { refused } : (local as LocalPrograms).hold, network);
}

/** THE start of a package's program (D-413), a tool server's and a plugin's alike: with nothing of JUNO's but the keys it was given. */
export function startProgram(local: LocalHost, folder: string, { run, network = [] }: PackageProgram, keys: Readonly<Record<string, string>>): AgentProcess {
  if (local === null || "refused" in local) throw new ServerProblem(refusedBy(local) ?? "");
  const program = local.programs[run.program];
  if (program === undefined) throw new ServerProblem(`this computer has no ${run.program} JUNO may start it with`);
  // Its keys go in its environment, never on its command line, which other accounts can read.
  return local.start({ folder, network }, { program, args: [join(folder, run.file), ...run.args], cwd: folder, env: keys, home: "private" });
}
