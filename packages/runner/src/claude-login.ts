import { type FoundConfinement, boxLauncher, platform, temporaryFolder } from "../../platform/src/index.js";
import { join } from "node:path";
import process from "node:process";
import type { Readable, Writable } from "node:stream";
import { EffectiveParameters } from "../../config/src/index.js";
import { type EngineHostModule, type SignInContext, serviceRegistry } from "../../mediated/src/index.js";
import { loadEngineModule, readEnginesFile } from "./engines.js";
import { INSTALL_LAYOUT } from "./layout.js";

const L = INSTALL_LAYOUT;
/** Claude's section of the operator's engines file at `engines`, or why there is none. */
function claudeSettings(engines: string): { readonly program: string } {
  const settings = readEnginesFile(engines).engines["claude-sdk"] as { readonly program?: unknown } | undefined;
  if (settings === undefined || typeof settings.program !== "string") throw new Error(`Claude through the SDK is not set up in ${engines}: run \`juno setup\`, which adds it`);
  return settings as { readonly program: string };
}

/**
 * `juno claude-login` (Phase 1 Increment 1.10 item 2; Phase 3A Increment 3A.5, D-712): Claude Code's own sign-in, run in
 * the box its work runs in, so nothing needs an administrator. What it says and what the person answers pass through as
 * they are; JUNO reads and keeps none of it.
 */
export async function runClaudeLoginCli(args: readonly string[], io: HeldLoginIo = heldIo(), engines: string = L.engines): Promise<number> {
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

export const heldIo = (): HeldLoginIo => ({ input: process.stdin, output: process.stdout, err: (text) => process.stderr.write(text), module: loadEngineModule, confinement: () => platform().confinement.find(join(platform().places.code, "parts"), temporaryFolder()) });
