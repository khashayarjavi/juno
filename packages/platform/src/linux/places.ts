/** The hook service's systemd user unit, as the guide installs it (Part E step 11; `docs/examples/juno-hook.service`). */
export const HOOK_SERVICE_UNIT = "juno-hook.service";

/**
 * THE layout of an installed JUNO (Phase 1 Increment 1.8; D-552): where `juno install` puts each thing on the operator's
 * machine, and where the commands that run there look for it by default. These are the places docs/operator-setup.md
 * set up by hand for the 68c7fa8 install; `juno install` keeps every one of them, so an upgrade finds the operator's
 * journal, keys and grants where they are. One table, read by the installer and by each command's defaults (D-413).
 */
export const INSTALL_LAYOUT = Object.freeze({
  /** The service's account, and the agent account every engine process runs as (R2, D-511). */
  runner: "juno-runner",
  agent: "juno-agent",
  /**
   * The agent account's own home (D-563): where Claude Code keeps its sign-in. The launcher starts Claude Code with this
   * home, and `juno claude-login` signs in with it, both read from the launcher's configuration (`account_home`).
   */
  agentHome: "/home/juno-agent",
  /**
   * The account local tool servers run as (P2-R4, Phase 2 Increment 2.4): neither the service's nor the engines', so what
   * runs there reads neither JUNO's keys nor Claude Code's sign-in, and may not enter the workspace.
   */
  extension: "juno-extension",
  extensionHome: "/home/juno-extension",
  /** The group the hook client's socket folder is shared with (D-173). */
  hookGroup: "juno-hook",
  /** JUNO's code: the copy the service runs (root's), and the one before it, kept for a step back. */
  code: "/opt/juno",
  previousCode: "/opt/juno.previous",
  /** The node JUNO runs on (docs/operator-setup.md Part C). */
  node: "/opt/node22/bin/node",
  /** The `juno` command on the operator's PATH. */
  command: "/usr/local/bin/juno",
  /** Root's configuration: the operator's key, the anchor pin, and the files `juno install` writes. */
  etc: "/etc/juno",
  operatorKey: "/etc/juno/operator.pub",
  anchorPin: "/etc/juno/anchors.json",
  engines: "/etc/juno/engines.jsonc",
  /** The operator's settings (D-584): the service's `--config`, read by JUNO Setup through `juno approval`. */
  operatorConfig: "/etc/juno/operator.jsonc",
  launcherConfig: "/etc/juno/agent-launcher.json",
  extensionLauncherConfig: "/etc/juno/extension-launcher.json",
  /** The service's state (juno-runner's, 0700): never deleted by an install or an upgrade. */
  state: "/var/lib/juno-runner",
  journal: "/var/lib/juno-runner/journal",
  journalKey: "/var/lib/juno-runner/journal-key",
  grants: "/var/lib/juno-runner/grants",
  checkpoints: "/var/lib/juno-runner/checkpoints",
  anchors: "/var/lib/juno-runner/juno-anchors",
  admitSocket: "/var/lib/juno-runner/admit.sock",
  apiSocket: "/var/lib/juno-runner/api.sock",
  /** What the Windows logon task last recorded (`juno up --logon`, D-569), read by `juno doctor`. */
  keepUp: "/var/lib/juno-runner/keep-up.json",
  providers: "/var/lib/juno-runner/providers/providers.jsonc",
  providerKeys: "/var/lib/juno-runner/providers/keys",
  models: "/var/lib/juno-runner/models.jsonc",
  /** The hook socket's folder (runner:juno-hook 2750, D-173). */
  hookFolder: "/var/lib/juno-hook",
  hookSocket: "/var/lib/juno-hook/hook.sock",
  /** The operator's projects live under this workspace (ACLs give the agent account its way in, D-511). */
  workspace: "/srv/juno-work",
  /** The engines' exchange folder (runner:agent 2750) and the agent account's homes (D-511). */
  exchange: "/var/lib/juno-engines",
  agentHomes: "/var/lib/juno-agent-homes",
  /** The packages' store (Phase 2 Increment 2.1): juno-runner's, and only read by every other account. */
  extensions: "/var/lib/juno-extensions",
  /** The agent account's launcher: its socket folder and its daemon's unit (R2, D-511). */
  launcherSocket: "/run/juno-agent-launcher/launcher.sock",
  launcherUnit: "/etc/systemd/system/juno-agent-launcher.service",
  /** The tool servers' account's own launcher: the same code, another account, its own list of programs (P2-R4). */
  extensionLauncherSocket: "/run/juno-extension-launcher/launcher.sock",
  extensionLauncherUnit: "/etc/systemd/system/juno-extension-launcher.service",
  extensionHomes: "/var/lib/juno-extension-homes",
  /** The Python a local tool server may be run with, when this machine has it. */
  python: "/usr/bin/python3",
  /** OpenCode, installed root-owned at its pinned version (R1). */
  openCodePrefix: "/opt/opencode",
  /** The service's own unit, in juno-runner's user units (docs/examples/juno-hook.service). */
  serviceUnit: `/home/juno-runner/.config/systemd/user/${HOOK_SERVICE_UNIT}`,
  /** The machine's service manager, which the installer runs for both units (the system's and juno-runner's). */
  serviceManager: "/usr/bin/systemctl",
  /** The settings Claude Code itself obeys above every other (its own managed settings), where `juno hook install` writes. */
  claudeSettings: "/etc/claude-code/managed-settings.json",
  /** The engines' programs in their usual places: what a conformance run names when it is given none. */
  exampleClaude: "/opt/claude-code/bin/claude",
  exampleOpenCode: "/opt/opencode/bin/opencode",
  /** The terminal app's settings, in juno-runner's home. */
  terminalSettings: "/home/juno-runner/.config/juno/tui.jsonc",
  /** D-576, D-591: the links between JUNO's window and the Windows app, one folder each, and the project last opened. */
  appWindows: "/home/juno-runner/.config/juno/windows",
  lastProject: "/home/juno-runner/.config/juno/last-project",
});
