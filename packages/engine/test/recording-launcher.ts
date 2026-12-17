import { type AgentLauncher, agentAccountLauncher } from "../src/index.js";

/**
 * The real agent account's launcher, as the environment names it (the rootless jobs, set by
 * scripts/rootless/run-verify.sh, and the operator's proofs): `JUNO_AGENT_LAUNCHER_SOCKET`, the launcher's socket, and
 * `JUNO_AGENT_UID`, the agent account's uid. Throws when either is missing: a proof never runs without isolation.
 */
export function agentLauncherFromEnvironment(environment: Readonly<Record<string, string | undefined>> = process.env): AgentLauncher {
  const socket = environment["JUNO_AGENT_LAUNCHER_SOCKET"];
  const account = environment["JUNO_AGENT_UID"];
  if (socket === undefined || account === undefined || !/^\d+$/.test(account)) throw new Error("set JUNO_AGENT_LAUNCHER_SOCKET and JUNO_AGENT_UID: engines start only as the agent account (R2, D-511)");
  return agentAccountLauncher({ socket, account: Number(account) });
}

/**
 * The service's exchange folder the environment names (`JUNO_ENGINE_EXCHANGE`): the service's, its group the agent
 * account's, mode 2750 (D-511). Throws when it is missing.
 */
export function exchangeFromEnvironment(environment: Readonly<Record<string, string | undefined>> = process.env): string {
  const folder = environment["JUNO_ENGINE_EXCHANGE"];
  if (folder === undefined || !folder.startsWith("/")) throw new Error("set JUNO_ENGINE_EXCHANGE to the service's exchange folder (D-511)");
  return folder;
}
