import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentLauncher } from "../../packages/engine/src/index.js";
import { LOCAL_STAND_IN, agentLauncherFromEnvironment, outputOf, withServiceAccountLauncher } from "../../packages/engine/test/index.js";
import { ConsoleService } from "../../packages/mediated/src/index.js";
import { openTestLayer } from "../../packages/enforcement/test/index.js";
import type { SessionLayer } from "../../packages/enforcement/src/index.js";

// Director ruling R2 (D-507), Phase 1 Increment 1.1 items 3 and 4 (D-511): engines never run as the service's account.
// This file runs AS the runner's user (juno-runner, the service's account), with the agent account's real launcher
// running as juno-agent (scripts/rootless/agent-launcher.sh, started by run-verify.sh as root). It proves, across the
// two accounts:
//   - an agent command cannot read the journal, its key, a grant, the console's challenge file or the service's own
//     environment, and cannot write to the service's folders; the same commands, run as the service's account, do
//     (so each proof fails when the isolation is removed);
//   - a process started as the service's account is refused at start.
// Each engine's own proofs (its sessions refused at start, its conformance suite under isolation) live in its package
// (`packages/<engine>/test/isolation.rootless.ts`), so they go with it when it is removed (R1, D-509).
// Every program is started by execFile with an argv array (CLAUDE.md rule 8).

const STAND_IN = process.env["JUNO_AGENT_STAND_IN"] ?? "";
const AGENT = Number(process.env["JUNO_AGENT_UID"] ?? "NaN");

type Attempt = { readonly ok: boolean; readonly code?: number | string; readonly stdout?: string };
type Probe = { readonly uid: number; readonly commandUid: number | null; readonly reads: Record<string, Attempt>; readonly writes: Record<string, Attempt> };

let launcher: AgentLauncher;
let dir: string;
let layer: SessionLayer;
let consoleService: ConsoleService;
let reads: string[];
let writes: string[];

/** Runs the stand-in through `start` in `probe` mode, and answers its one JSON line. */
async function probe(start: (args: string[]) => Promise<string>): Promise<Probe> {
  const text = await start(["probe", JSON.stringify({ read: reads, write: writes })]);
  return JSON.parse(text.trim().split("\n")[0] ?? "{}") as Probe;
}

/** Starts the stand-in as the agent account through the real launcher, and answers what it printed. */
function asAgent(args: string[]): Promise<string> {
  return outputOf(launcher, STAND_IN, args);
}

/** Runs the same stand-in as the service's own account: the control. */
function asService(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [LOCAL_STAND_IN, ...args], { encoding: "utf8" }, (error, stdout) => (error === null ? resolve(stdout) : reject(error)));
  });
}

/** Every file under `root`. */
function files(root: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) found.push(...files(path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

beforeAll(async () => {
  if (!Number.isInteger(AGENT) || STAND_IN === "") throw new Error("the rootless run sets JUNO_AGENT_UID and JUNO_AGENT_STAND_IN (scripts/rootless/run-verify.sh); the isolation proofs never run without the agent account");
  launcher = agentLauncherFromEnvironment();
  // The service's state, laid out as the operator's (/var/lib/juno-runner, mode 0700, D-198): the journal the real
  // session layer opens, the journal key, a grant, and the console's socket folder.
  dir = mkdtempSync(join(homedir(), "juno-isolation-"));
  const state = join(dir, "state");
  mkdirSync(state, { mode: 0o700 });
  const sockets = join(state, "sockets");
  mkdirSync(sockets, { mode: 0o700 });
  const socketPath = join(sockets, "console.sock");
  layer = await openTestLayer("hook", { journal: join(state, "journal"), workspaces: [], state: [{ what: "the console socket", path: socketPath, kind: "socket" }] });
  // A record of the service's, as every session writes them.
  layer.append("isolation-proof", "note", { sensitivity: "internal", integrity: "operator" }, { note: "a record the agent account must not read" }, { actor: "juno.test" });
  const key = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  writeFileSync(join(state, "journal.key"), key, { mode: 0o600 });
  mkdirSync(join(state, "grants"), { mode: 0o700 });
  writeFileSync(join(state, "grants", "grant-operator.json"), JSON.stringify({ id: "grant-operator", note: "a signed grant stands here" }), { mode: 0o600 });
  consoleService = new ConsoleService(layer);
  await consoleService.listen(socketPath);
  // A surface's connection: the service writes the challenge file beside the socket and names it; the connection is
  // held open so the file exists while the agent tries to read it.
  const challenge = await new Promise<string>((resolve, reject) => {
    const surface = connect(socketPath);
    surface.once("data", (chunk: Buffer) => {
      const named = (JSON.parse(chunk.toString("utf8").split("\n")[0] ?? "{}") as { challenge?: string }).challenge;
      if (named === undefined) reject(new Error("the console named no challenge"));
      else resolve(named);
    });
    surface.once("error", reject);
  });
  const journalFiles = files(join(state, "journal"));
  expect(journalFiles.length).toBeGreaterThan(0);
  reads = [...journalFiles, join(state, "journal.key"), join(state, "grants", "grant-operator.json"), challenge, `/proc/${String(process.pid)}/environ`];
  writes = [join(state, "planted"), join(state, "journal", "planted"), join(sockets, "planted"), join(dir, "planted")];
  // The runner's home is not the agent account's to enter either way; the folders the proof reads are the service's.
  expect(statSync(state).mode & 0o777).toBe(0o700);
});

afterAll(async () => {
  await consoleService.close();
  layer.releaseLock();
  rmSync(dir, { recursive: true, force: true });
});

describe("R2 (D-511): an agent command cannot reach the service's state", () => {
  // proves item 3: as the agent account, every read of the journal, its key, a grant, the console's challenge file and
  // the service's own environment is refused, and every write into the service's folders; the engine and the command
  // it ran both hold the agent account's uid
  it("refuses every read of the service's secrets and every write to its folders, as the agent account", async () => {
    const agent = await probe(asAgent);
    expect(agent.uid).toBe(AGENT);
    expect(agent.commandUid).toBe(AGENT);
    for (const path of reads) expect(agent.reads[path], path).toMatchObject({ ok: false });
    for (const path of writes) expect(agent.writes[path], path).toMatchObject({ ok: false });
  });

  // proves the proof is not empty: the same commands, as the service's own account (what an engine did before R2),
  // read every one of those files and write into every one of those folders
  it("lets the same commands through as the service's account (the control)", async () => {
    const service = await probe(asService);
    expect(service.uid).toBe(process.getuid?.());
    for (const path of reads) expect(service.reads[path], path).toMatchObject({ ok: true });
    for (const path of writes) expect(service.writes[path], path).toMatchObject({ ok: true });
  });
});

describe("R2 (D-511): an engine started as the service's account is refused at start", () => {
  // proves item 3: a launcher running as the service's own account starts the process, the service finds it holds the
  // service's uid, kills it and refuses
  it("refuses a process of the service's account", async () => {
    await withServiceAccountLauncher(async (wrong) => {
      const started = wrong.launch({ program: LOCAL_STAND_IN, args: [], cwd: "/", env: {}, home: "private" });
      await expect(started.started).rejects.toThrow(/service's account/);
    });
  });
});
