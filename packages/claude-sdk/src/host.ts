import { HostAddress } from "../../contracts/src/index.js";
import { z } from "zod";
import type { EngineHostContext, HostedEngine } from "../../mediated/src/index.js";
import { claudeSdkSubject } from "./conformance.js";
import { ClaudeSdkEngine } from "./engine.js";
import { CLAUDE_SDK_PARAMETERS } from "./parameters.js";
import { loadClaudeSdk } from "./sdk.js";

/**
 * Engine `claude-sdk` as the service hosts it (Phase 1 Increment 1.8; D-549): the Claude Agent SDK loaded from the
 * operator's own install (`sdk`, its `sdk.mjs`; R1, D-506: never a dependency), and the Claude Code program it starts
 * (`program`, root-owned), started as the agent account through its launcher, where the operator signed Claude Code in.
 *
 * Where the system's own sandbox holds Claude Code (level Strong; Phase 3A Increment 3A.5), `home` is the folder it keeps
 * from run to run, its sign-in in it: only a Claude Code of JUNO's, in its box, reads it there.
 */
export const ClaudeSdkHostSettings = z.strictObject({ sdk: HostAddress, program: HostAddress, home: HostAddress.optional() });

export const ENGINE_PARAMETERS = CLAUDE_SDK_PARAMETERS;

export async function hostEngine(context: EngineHostContext): Promise<HostedEngine> {
  const settings = ClaudeSdkHostSettings.safeParse(context.settings);
  if (!settings.success) throw new Error(`engine claude-sdk's settings take { sdk, program, home? }: ${settings.error.message}`);
  const { program, home } = settings.data;
  const { boxes, launcher } = context;
  if (launcher.boxed && (boxes === undefined || home === undefined)) throw new Error("engine claude-sdk's settings name no home for Claude Code in the sandbox: set `home`, a folder of JUNO's own");
  const sdk = await loadClaudeSdk(settings.data.sdk);
  const on: HostedEngine["on"] = (kernel, journal) => new ClaudeSdkEngine({ sdk, kernel, journal, parameters: context.parameters, launcher, program, ...(boxes === undefined || home === undefined ? {} : { box: { made: boxes, home } }) });
  return { engine: on(context.kernel, context.journal), on, subject: claudeSdkSubject({ layers: context.layers }) };
}
