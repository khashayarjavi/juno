import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import type { PlatformPlaces } from "./contract.js";

/**
 * Where JUNO keeps each thing on a system where it is installed for one person, without an administrator and without
 * accounts of its own (P3A-R1; Phase 3A Increment 3A.2; D-682): all of it under `base`, the person's own folder for
 * programs' data. 3A.7's setup fills it.
 */
export function placesUnder(base: string, user: string, join: (...parts: string[]) => string, program: string): PlatformPlaces {
  const at = (...parts: string[]): string => join(base, ...parts);
  return Object.freeze({
    runner: user, agent: user, agentHome: at("engines", "home"), extension: user, extensionHome: at("extension-home"), hookGroup: user,
    code: at("app"), previousCode: at("app.previous"), node: at("node", program), command: at("bin", "juno"),
    etc: at("settings"), operatorKey: at("settings", "operator.pub"), anchorPin: at("settings", "anchors.json"), engines: at("settings", "engines.jsonc"),
    operatorConfig: at("settings", "operator.jsonc"), launcherConfig: at("settings", "agent-launcher.json"), extensionLauncherConfig: at("settings", "extension-launcher.json"),
    state: at("state"), journal: at("state", "journal"), journalKey: at("state", "journal-key"), grants: at("state", "grants"), checkpoints: at("state", "checkpoints"), anchors: at("state", "juno-anchors"),
    admitSocket: at("state", "admit.sock"), apiSocket: at("state", "api.sock"), keepUp: at("state", "keep-up.json"),
    providers: at("state", "providers", "providers.jsonc"), providerKeys: at("state", "providers", "keys"), models: at("state", "models.jsonc"),
    hookFolder: at("hook"), hookSocket: at("hook", "hook.sock"), workspace: at("projects"), exchange: at("engines", "exchange"), agentHomes: at("engines", "homes"), extensions: at("extensions"),
    launcherSocket: at("engines", "launcher.sock"), launcherUnit: at("engines", "launcher"), extensionLauncherSocket: at("extension-home", "launcher.sock"), extensionLauncherUnit: at("extension-home", "launcher"), extensionHomes: at("extension-homes"),
    python: at("python"), openCodePrefix: at("opencode"), serviceUnit: at("service"), serviceManager: at("service"), claudeSettings: at("settings", "claude-code.json"),
    exampleClaude: at("claude-code", "claude"), exampleOpenCode: at("opencode", "opencode"),
    terminalSettings: at("terminal", "tui.jsonc"), appWindows: at("terminal", "windows"), lastProject: at("terminal", "last-project"),
  });
}

/**
 * The temporary folder for JUNO's scratch journals, by its real path (D-686): macOS names it through a link (/var), and
 * JUNO opens no journal on a path that holds one. One that is not there is named as the system names it, so whoever uses
 * it says so.
 */
export function temporaryFolder(): string {
  try {
    return realpathSync.native(tmpdir());
  } catch {
    return tmpdir();
  }
}
