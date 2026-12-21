import { existsSync, readFileSync } from "node:fs";
import process from "node:process";
import { type Parameter, readConfigFile, refusalText, resolveParameters } from "../../config/src/index.js";
import { serviceRegistry } from "../../mediated/src/index.js";
import { APPROVAL_METHOD, type ApprovalMethod, approvalWords, currentApproval } from "../../service/src/index.js";
import { engineHosting } from "./engines.js";
import { INSTALL_LAYOUT } from "./layout.js";

/**
 * `juno approval` (layer L0; the director's ruling of 2026-12-22, D-584, D-586): how the operator approves. It reads the
 * setting `approval.method` from his settings file, exactly as the service reads that file, and the method JUNO Setup
 * set up last from the trust anchor. JUNO Setup asks it with `--json` before it makes a key, while the service may be
 * down, so it asks no service. It changes nothing.
 */

export type ApprovalState = { readonly setting: string; readonly now: ApprovalMethod | null };

/** Exit 3: the settings file is refused (Setup stops on it; any other failure means no JUNO here can say). */
export const SETTINGS_REFUSED = 3;

export class SettingsRefused extends Error {
  override readonly name = "SettingsRefused";
}

export type ApprovalPaths = { readonly config: string; readonly engines: string; readonly anchor: string };
const INSTALLED: ApprovalPaths = { config: INSTALL_LAYOUT.operatorConfig, engines: INSTALL_LAYOUT.engines, anchor: INSTALL_LAYOUT.operatorKey };

/** THE reading of how the operator approves on this install (D-413): the setting, and the method set up now. */
export async function approvalState(paths: ApprovalPaths = INSTALLED): Promise<ApprovalState> {
  const hosted: readonly Parameter[] = existsSync(paths.engines) ? (await engineHosting(paths.engines)).parameters : [];
  const registry = serviceRegistry(hosted);
  const parsed = existsSync(paths.config) ? readConfigFile(paths.config, "operator", registry) : null;
  const resolved = parsed === null ? resolveParameters(registry, []) : parsed.ok ? resolveParameters(registry, [parsed.input]) : parsed;
  if (!resolved.ok) throw new SettingsRefused(resolved.refusals.map(refusalText).join("; "));
  return { setting: resolved.parameters.read(APPROVAL_METHOD), now: existsSync(paths.anchor) ? currentApproval(readFileSync(paths.anchor, "utf8")) : null };
}

export async function runApprovalCli(args: readonly string[], io: { readonly out: (text: string) => void; readonly err: (text: string) => void; readonly state: () => Promise<ApprovalState> } = { out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text), state: () => approvalState() }): Promise<number> {
  const json = args.length === 1 && args[0] === "--json";
  if (args.length > 0 && !json) {
    io.err("usage: juno approval [--json]\n");
    return 2;
  }
  try {
    const state = await io.state();
    io.out(json ? `${JSON.stringify(state)}\n` : `You approve with ${state.now === null ? "nothing yet: run JUNO Setup" : approvalWords(state.now)}. The setting is "${state.setting}"; JUNO Setup applies it each time it runs.\n`);
    return 0;
  } catch (error: unknown) {
    io.err(`juno approval: ${error instanceof Error ? error.message : String(error)}\n`);
    return error instanceof SettingsRefused ? SETTINGS_REFUSED : 1;
  }
}
