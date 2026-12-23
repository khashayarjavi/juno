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
 */
export const ClaudeSdkHostSettings = z.strictObject({ sdk: HostAddress, program: HostAddress });

export const ENGINE_PARAMETERS = CLAUDE_SDK_PARAMETERS;

export async function hostEngine(context: EngineHostContext): Promise<HostedEngine> {
  const settings = ClaudeSdkHostSettings.safeParse(context.settings);
  if (!settings.success) throw new Error(`engine claude-sdk's settings take { sdk, program }: ${settings.error.message}`);
  const sdk = await loadClaudeSdk(settings.data.sdk);
  const on: HostedEngine["on"] = (kernel, journal) => new ClaudeSdkEngine({ sdk, kernel, journal, parameters: context.parameters, launcher: context.launcher, program: settings.data.program });
  return { engine: on(context.kernel, context.journal), on, subject: claudeSdkSubject({ layers: context.layers }) };
}
