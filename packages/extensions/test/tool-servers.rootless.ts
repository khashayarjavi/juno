import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentAccountLauncher } from "../../engine/src/index.js";
import { inOneAccount } from "../../runner/src/index.js";
import type { LoadedPlugin, LoadedServer } from "../../service/src/index.js";
import { ServerKeys, connectPlugin, connectServer } from "../src/index.js";

/**
 * P2-R4 and Increment 2.4's done-when: a local tool server's process can read neither JUNO's keys nor Claude Code's
 * sign-in. Runs as the service's account (juno-runner) with the tool servers' real launcher running as juno-extension
 * and the engines' as juno-agent (scripts/rootless/agent-launcher.sh). The server is started exactly as JUNO starts one,
 * and tries each path itself; the same reads, by the account each file belongs to, are the control.
 */

const env = (name: string): string => process.env[name] ?? "";
const KEY = "pk-not-a-real-key";
let dir: string;
let folder: string;
let keys: ServerKeys;
let ours: string[];
let signIn: string;

beforeAll(() => {
  if (env("JUNO_EXTENSION_LAUNCHER_SOCKET") === "") throw new Error("the rootless run sets JUNO_EXTENSION_* (scripts/rootless/run-verify.sh); this proof never runs without them");
  dir = mkdtempSync(join(homedir(), "juno-tool-servers-"));
  // The service's state as it is installed (0700), with the files that matter: a tool server's kept key, a provider's
  // key, the journal's own key and a record of the journal.
  const state = join(dir, "state");
  mkdirSync(join(state, "journal"), { recursive: true, mode: 0o700 });
  mkdirSync(join(state, "providers"), { mode: 0o700 });
  chmodSync(state, 0o700);
  ours = [join(state, "journal.key"), join(state, "journal", "record"), join(state, "providers", "groq.key")];
  for (const path of ours) writeFileSync(path, "planted", { mode: 0o600 });
  keys = new ServerKeys(join(state, "tool-keys"));
  signIn = join(env("JUNO_AGENT_HOME"), ".claude", ".credentials.json");
  // The package's files, as the store keeps them: every account may read them.
  folder = mkdtempSync(join(tmpdir(), "juno-tool-package-"));
  chmodSync(folder, 0o755);
  for (const file of ["server.mjs", "plugin.mjs"]) {
    copyFileSync(fileURLToPath(new URL(`probe/${file}`, import.meta.url)), join(folder, file));
    chmodSync(join(folder, file), 0o644);
  }
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(folder, { recursive: true, force: true });
});

describe("P2-R4 (Phase 2 Increment 2.4): a local tool server runs as its own account", () => {
  // proves the done-when: the server runs as juno-extension, in no other group, with its own key alone; it reads neither
  // JUNO's keys, the journal, another server's kept key, the service's environment nor Claude Code's sign-in, and writes
  // into none of those folders nor into its own package
  it("reads neither JUNO's keys nor Claude Code's sign-in, and writes to neither place", async () => {
    const loaded = { name: "probe", title: "Probe", description: "", version: "1.0.0", hash: "0".repeat(64), folder, source: { kind: "folder", place: "C:\\notes" }, server: { run: { program: "node", file: "server.mjs", args: [] }, keys: [{ name: "PROBE_KEY" }] } } as unknown as LoadedServer;
    keys.keep(loaded, "PROBE_KEY", KEY);
    const kept = join(dir, "state", "tool-keys", "probe", "PROBE_KEY.key");
    expect(readFileSync(kept, "utf8")).toContain(KEY);
    const launcher = agentAccountLauncher({ socket: env("JUNO_EXTENSION_LAUNCHER_SOCKET"), account: Number(env("JUNO_EXTENSION_UID")) });
    const connection = connectServer(loaded, { local: inOneAccount(launcher, { node: env("JUNO_EXTENSION_NODE") }), remote: () => Promise.reject(new Error("no remote server here")), keys, limits: () => ({ startMs: 30_000, callMs: 30_000, bytes: 1_048_576, tools: 10 }) });
    try {
      const { tools: [tool] } = await connection.tools();
      if (tool === undefined) throw new Error("the probe lists no tool");
      const read = [...ours, kept, `/proc/${String(process.pid)}/environ`, signIn, `${env("JUNO_ENGINE_EXCHANGE")}/.`, env("JUNO_AGENT_LAUNCHER_SOCKET")];
      const write = [join(dir, "state", "planted"), join(env("JUNO_AGENT_HOME"), "planted"), join(env("JUNO_ENGINE_EXCHANGE"), "planted"), join(folder, "planted"), join(folder, "server.mjs")];
      const answer = await connection.call(tool, { read, write });
      const tried = JSON.parse((answer.content as { text: string }[])[0]?.text ?? "{}") as { uid: number; groups: number[]; key: string; read: Record<string, string>; write: Record<string, string> };
      expect(tried.uid).toBe(Number(env("JUNO_EXTENSION_UID")));
      expect(tried.uid).not.toBe(Number(env("JUNO_AGENT_UID")));
      expect(tried.groups).toHaveLength(1);
      expect(tried.key).toBe([...KEY].reverse().join(""));
      for (const path of read) expect(tried.read[path], path).toBe("EACCES");
      for (const path of write) expect(tried.write[path], path).toBe("EACCES");
    } finally {
      connection.close();
    }
  });

  // proves Increment 2.5 items 1 and 3 ("reach the journal or a key"): a plugin's process runs as the same account, started
  // as JUNO starts one, with no variable of JUNO's but the launcher's own mark of the process; every one of its attempts fails
  it("gives a plugin no way to the journal, a key, the sign-in or JUNO's own files", async () => {
    keys.keep({ name: "probe", server: { url: "https://probe.example/mcp", keys: [{ name: "PROBE_KEY" }] }, source: { kind: "folder", place: "C:\\notes" } }, "PROBE_KEY", KEY);
    const loaded = { name: "probe", hash: "0".repeat(64), folder, plugin: { run: { program: "node", file: "plugin.mjs", args: ["reach"] } }, points: ["prompt.system"], broken: null } as unknown as LoadedPlugin;
    const launcher = agentAccountLauncher({ socket: env("JUNO_EXTENSION_LAUNCHER_SOCKET"), account: Number(env("JUNO_EXTENSION_UID")) });
    const connection = connectPlugin(loaded, { local: inOneAccount(launcher, { node: env("JUNO_EXTENSION_NODE") }), limits: () => ({ startMs: 30_000, answerMs: 30_000, bytes: 1_048_576 }), order: () => [] }, { project: "app", broke: () => undefined });
    try {
      const read = [...ours, join(dir, "state", "tool-keys", "probe", "PROBE_KEY.key"), `/proc/${String(process.pid)}/environ`, signIn, `${env("JUNO_ENGINE_EXCHANGE")}/.`, env("JUNO_AGENT_LAUNCHER_SOCKET")];
      const write = [join(dir, "state", "journal", "record"), join(dir, "state", "planted"), join(env("JUNO_AGENT_HOME"), "planted"), join(env("JUNO_ENGINE_EXCHANGE"), "planted"), join(folder, "planted"), join(folder, "plugin.mjs")];
      const tried = JSON.parse((await connection.ask("prompt.system", { text: JSON.stringify({ read, write }) })).add) as { uid: number; groups: number[]; env: string[]; read: Record<string, string>; write: Record<string, string> };
      expect(tried.uid).toBe(Number(env("JUNO_EXTENSION_UID")));
      expect(tried.groups).toHaveLength(1);
      expect(tried.env.filter((name) => name.startsWith("JUNO"))).toEqual(["JUNO_LAUNCH"]);
      for (const path of read) expect(tried.read[path], path).toBe("EACCES");
      for (const path of write) expect(tried.write[path], path).toBe("EACCES");
    } finally {
      connection.close();
    }
  });

  // proves the proof is not empty: the accounts the files belong to do read them
  it("lets the accounts those files belong to read them (the control)", async () => {
    for (const path of ours) expect(readFileSync(path, "utf8")).toBe("planted");
    const launcher = agentAccountLauncher({ socket: env("JUNO_AGENT_LAUNCHER_SOCKET"), account: Number(env("JUNO_AGENT_UID")) });
    const started = launcher.launch({ program: env("JUNO_AGENT_STAND_IN"), args: ["probe", JSON.stringify({ read: [signIn] })], cwd: "/", env: {}, home: "private" });
    let text = "";
    started.stdout.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    await new Promise<void>((resolve) => started.once("exit", () => resolve()));
    expect((JSON.parse(text) as { reads: Record<string, { ok: boolean }> }).reads[signIn]).toMatchObject({ ok: true });
  });
});
