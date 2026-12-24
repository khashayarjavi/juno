import { type FoundConfinement, boxLauncher, platform, temporaryFolder } from "../../platform/src/index.js";
import { dirname, join } from "node:path";
import process from "node:process";
import type { Readable, Writable } from "node:stream";
import { EffectiveParameters } from "../../config/src/index.js";
import { type EngineHostModule, type SignInContext, serviceRegistry } from "../../mediated/src/index.js";
import { type LauncherConfig, accountHome, readLauncherConfig } from "../../engine/src/index.js";
import { loadEngineModule, readEnginesFile } from "./engines.js";
import { INSTALL_LAYOUT } from "./layout.js";

/**
 * `juno claude-login` (Phase 1 Increment 1.10 item 2; D-563): signs Claude Code in as the agent account, run once by the
 * operator with `sudo`. It runs Claude Code's own sign-in (`claude auth login`) as `juno-agent`, with exactly the home
 * the agent launcher gives Claude Code when engine claude-sdk starts it (`accountHome`, read from the same launcher
 * configuration), so the engine finds the sign-in by construction. JUNO never sees, keeps or prints the sign-in: Claude
 * Code writes it into that home itself.
 *
 * The sign-in is interactive (it shows an address and asks for the code the browser gives back), so it keeps the
 * operator's terminal: this process is replaced by `runuser` with an argument list (`process.execve`), never a shell and
 * never a command string (CLAUDE.md rule 8; D-563).
 */

const L = INSTALL_LAYOUT;
/** The PATH the sign-in runs with: node's folder (Claude Code is a node program) and the system's, nothing of root's. */
const PATH = `${dirname(L.node)}:/usr/local/bin:/usr/bin:/bin`;
const RUNUSER = "/usr/sbin/runuser";

/**
 * Where the install's files are, and how the launcher's configuration is read: on the machine, as the launcher itself
 * reads it (`readLauncherConfig`: a plain file, root's, writable by nobody else); tests, which do not run as root, read
 * the same text without the owner check.
 */
export type ClaudeLoginPaths = { readonly launcherConfig: string; readonly engines: string; readonly readLauncher?: (path: string) => LauncherConfig };
export type ClaudeLoginPlan = { readonly ok: true; readonly program: string; readonly argv: readonly string[]; readonly home: string } | { readonly ok: false; readonly reason: string };

/** Claude's section of the operator's engines file at `engines`, or why there is none. */
function claudeSettings(engines: string): { readonly program: string } {
  const settings = readEnginesFile(engines).engines["claude-sdk"] as { readonly program?: unknown } | undefined;
  if (settings === undefined || typeof settings.program !== "string") throw new Error(`Claude through the SDK is not set up in ${engines}: install it first (docs/operator-install.md, "Claude"), then run this again`);
  return settings as { readonly program: string };
}

/**
 * THE sign-in's command (D-563): `runuser -u juno-agent -- env -i HOME=<the launcher's account home> PATH=… TERM=…
 * <Claude Code> auth login`, or why it cannot run. `uid` is the caller's; `term` the operator's terminal type.
 */
export function claudeLoginPlan(paths: ClaudeLoginPaths, uid: number, term: string | undefined): ClaudeLoginPlan {
  if (uid !== 0) return { ok: false, reason: "run it with sudo, from your admin account: `sudo juno claude-login` (it signs Claude Code in as the agent account, which only root can switch to)" };
  let home: string;
  let program: string;
  try {
    const config = (paths.readLauncher ?? readLauncherConfig)(paths.launcherConfig);
    home = accountHome(config, () => {
      throw new Error(`the launcher's configuration ${paths.launcherConfig} names no account_home: run \`sudo juno install\` again, which writes it`);
    });
    const settings = claudeSettings(paths.engines);
    if (!config.programs.includes(settings.program)) throw new Error(`the launcher does not start ${settings.program}: run \`sudo juno install\` again with --claude, which adds it`);
    program = settings.program;
  } catch (error: unknown) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  // The terminal type only shapes what Claude Code draws; it is passed as one argument, never interpreted.
  const terminal = term !== undefined && /^[A-Za-z0-9._+-]{1,64}$/.test(term) ? term : "xterm-256color";
  return { ok: true, program: RUNUSER, home, argv: ["-u", L.agent, "--", "/usr/bin/env", "-i", `HOME=${home}`, `PATH=${PATH}`, `TERM=${terminal}`, program, "auth", "login"] };
}

export type ClaudeLoginIo = {
  readonly uid: number;
  readonly term: string | undefined;
  /** Replaces this process with `program` and `argv` (argv[0] included), keeping the terminal. */
  readonly replace: (program: string, argv: readonly string[]) => never;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

function systemIo(): ClaudeLoginIo {
  return {
    uid: platform().accounts.self.started,
    term: process.env["TERM"],
    replace: (program, argv) => {
      // Node 22.15 and later can replace the process (`process.execve`); the install's node (docs/operator-install.md) is.
      if (process.execve === undefined) throw new Error(`this node (${process.version}) cannot hand the terminal to the sign-in: install node 22.15 or later (docs/operator-install.md)`);
      return process.execve(program, [...argv], {});
    },
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  };
}

/**
 * The sign-in where the system's own sandbox holds Claude Code (Phase 3A Increment 3A.5; D-712): JUNO has no account of
 * its own there, so nothing needs an administrator, and Claude Code's own sign-in runs in the box its work runs in. What
 * it says and what the person answers pass through as they are; JUNO reads and keeps none of it.
 */
export async function runHeldClaudeLoginCli(args: readonly string[], io: HeldLoginIo = heldIo(), engines: string = L.engines): Promise<number> {
  if (args.length > 0) {
    io.err("usage: juno claude-login\n");
    return 2;
  }
  try {
    const { module, context } = await heldClaude(io, engines);
    if (module.signIn === undefined) throw new Error(NO_CLAUDE);
    io.output.write("juno claude-login: Claude Code's own sign-in. Open the address it shows, sign in, and paste the code the page gives you here.\n");
    return await module.signIn({ ...context, input: io.input, output: io.output });
  } catch (error: unknown) {
    io.err(`juno claude-login: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

const NO_CLAUDE = "this copy of JUNO has no Claude part, so there is nothing to sign in";

/** Claude's part of this JUNO, and what its Claude Code is started with, in its box. */
async function heldClaude(io: Pick<HeldLoginIo, "module" | "confinement">, engines: string): Promise<{ readonly module: EngineHostModule; readonly context: Omit<SignInContext, "input" | "output"> }> {
  const settings = claudeSettings(engines);
  const module = await io.module("claude-sdk");
  if (module === null) throw new Error(NO_CLAUDE);
  const held = await io.confinement();
  if (held.start === null) throw new Error(`nothing holds Claude Code on this computer (${held.how}${held.why === null ? "" : `: ${held.why}`}), so JUNO does not start it`);
  return { module, context: { settings, parameters: EffectiveParameters.defaults(serviceRegistry(module.ENGINE_PARAMETERS)), launcher: boxLauncher(held, platform().accounts.self.acting) } };
}

/** Whether Claude Code is signed in where the system's own sandbox holds it. */
export async function heldClaudeSignedIn(io: Pick<HeldLoginIo, "module" | "confinement"> = heldIo(), engines: string = L.engines): Promise<boolean> {
  const { module, context } = await heldClaude(io, engines);
  if (module.signedIn === undefined) throw new Error(NO_CLAUDE);
  return module.signedIn(context);
}

export type HeldLoginIo = {
  readonly input: Readable;
  readonly output: Writable;
  readonly err: (text: string) => void;
  readonly module: (name: string) => Promise<EngineHostModule | null>;
  readonly confinement: () => Promise<FoundConfinement>;
};

const heldIo = (): HeldLoginIo => ({ input: process.stdin, output: process.stdout, err: (text) => process.stderr.write(text), module: loadEngineModule, confinement: () => platform().confinement.find(join(platform().places.code, "parts"), temporaryFolder()) });

export function runClaudeLoginCli(args: readonly string[], io: ClaudeLoginIo = systemIo(), paths: ClaudeLoginPaths = { launcherConfig: L.launcherConfig, engines: L.engines }): number {
  if (args.length > 0) {
    io.err("usage: sudo juno claude-login\n");
    return 2;
  }
  const plan = claudeLoginPlan(paths, io.uid, io.term);
  if (!plan.ok) {
    io.err(`juno claude-login: ${plan.reason}\n`);
    return 1;
  }
  io.out(`juno claude-login: Claude Code's own sign-in, as ${L.agent} (its home ${plan.home}, the one JUNO starts Claude Code with). Follow what it asks; when it says you are signed in, \`juno doctor\` checks it.\n`);
  try {
    return io.replace(plan.program, [plan.program, ...plan.argv]);
  } catch (error: unknown) {
    io.err(`juno claude-login: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
