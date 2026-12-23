import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { Server, Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLauncherConfig as parseConfig, serveLauncher as serve } from "../../platform/src/index.js";
import { type AgentLauncher, agentAccountLauncher } from "../src/index.js";

/**
 * Support for the isolation proofs of the rootless jobs (D-511), shared by the core's and each engine's: the stand-in
 * engine process (`test/rootless/agent/stand-in.mjs`), its root-owned copy the agent account's launcher lists, and a
 * launcher wrongly run as the service's own account.
 */

/**
 * Closes a launcher run inside a test. Its account is the test's own, whose other programs it cannot tell from what a
 * launch left (D-669), so it may still watch a launch that has ended: its connections are ended with it. Call it before
 * the first launch; what it answers closes the launcher.
 */
export function launcherCloser(server: Server): () => Promise<void> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  return () =>
    new Promise((resolve) => {
      server.close(() => resolve());
      for (const socket of sockets) socket.destroy();
    });
}

/** The stand-in in the checkout, which the service's own account can run. */
export const LOCAL_STAND_IN = fileURLToPath(new URL("../../../test/rootless/agent/stand-in.mjs", import.meta.url));

/** The root-owned copy of the stand-in the agent account's launcher lists (`JUNO_AGENT_STAND_IN`). */
export function agentStandIn(environment: Readonly<Record<string, string | undefined>> = process.env): string {
  const path = environment["JUNO_AGENT_STAND_IN"];
  if (path === undefined || !path.startsWith("/")) throw new Error("the rootless run sets JUNO_AGENT_STAND_IN (scripts/rootless/run-verify.sh): the isolation proofs never run without the agent account");
  return path;
}

/** The agent account's uid (`JUNO_AGENT_UID`). */
export function agentUid(environment: Readonly<Record<string, string | undefined>> = process.env): number {
  const uid = Number(environment["JUNO_AGENT_UID"] ?? "NaN");
  if (!Number.isInteger(uid)) throw new Error("the rootless run sets JUNO_AGENT_UID (scripts/rootless/run-verify.sh)");
  return uid;
}

/**
 * Runs `work` with a launcher that runs as the service's own account (a mistake the service must refuse), its client
 * told the agent account's uid; the launcher lists the checkout's stand-in.
 */
export async function withServiceAccountLauncher<T>(work: (launcher: AgentLauncher) => Promise<T>): Promise<T> {
  const own = mkdtempSync(join(homedir(), "juno-own-launcher-"));
  mkdirSync(join(own, "homes"), { mode: 0o700 });
  const config = parseConfig({ socket: join(own, "launcher.sock"), homes: join(own, "homes"), programs: [LOCAL_STAND_IN] });
  const close = launcherCloser(await serve(config, () => undefined));
  try {
    return await work(agentAccountLauncher({ socket: config.socket, account: agentUid() }));
  } finally {
    await close();
    rmSync(own, { recursive: true, force: true });
  }
}

/** Starts `program` through `launcher` with `args`, closes its input, and answers what it printed. */
export function outputOf(launcher: AgentLauncher, program: string, args: string[]): Promise<string> {
  const started = launcher.launch({ program, args, cwd: "/", env: {}, home: "private" });
  started.stdin.end();
  return new Promise((resolve, reject) => {
    let text = "";
    started.stdout.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    started.once("exit", () => resolve(text));
    started.started.catch(reject);
  });
}
