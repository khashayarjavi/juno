import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import process from "node:process";
import { MemoryAnchorSink, ordinaryHost, testAnchoring, testJournalKey, unsealedLauncher } from "../../../enforcement/test/index.js";
import { type EngineHostModule, runHookServeCli, systemFilesystemIo } from "../../../mediated/src/index.js";
import { INSTALL_LAYOUT as L, dispatch, engineHosting, runUp } from "../../../runner/src/index.js";
import { connectService } from "../../../service/src/index.js";
import { ENGINE_PARAMETERS, hostEngine } from "../../src/host.js";
import { FakeOpenCode, type ReachFetch } from "../../src/index.js";
import { FAKE_KEY, FAKE_MODELS, FAKE_PROVIDER } from "./fake-provider.js";

/**
 * `juno` in the runner's real WSL, for the Windows end-to-end check (run.ps1 here; the director's ruling of 2026-12-22,
 * item 4; D-598). far-install.sh makes it /usr/local/bin/juno. Every command is JUNO's own (`dispatch`): the terminal
 * app, `juno app`, `juno project`, `juno approval`, over the real Service API of a real `juno hook serve` with its
 * journal on disk. Stood in for, because the runner's Ubuntu has no systemd, no Docker, no GitHub sign-in and no AI
 * provider:
 *
 *   juno up                 JUNO's own waiting, but the service is started by this program instead of by systemd
 *   juno doctor --problems  answers that there is no problem: what it checks (Docker, OpenCode, the anchors) is not here
 *   the service             the engine's scripted OpenCode (D-002), a scripted provider at Groq's address, anchors kept in
 *                           memory, and no sealed container
 */

const SERVICE = "far-service";
const args = process.argv.slice(2);

/** The service's words: nothing reads its output once the command that started it has ended. */
function log(text: string): void {
  appendFileSync(`${L.state}/service.log`, text, { mode: 0o600 });
}

const provider: ReachFetch = (url, headers) => {
  if (!url.startsWith(FAKE_PROVIDER)) return Promise.reject(new Error("not the scripted provider's address"));
  return Promise.resolve(headers["authorization"] === `Bearer ${FAKE_KEY}` ? { status: 200, body: JSON.stringify({ data: FAKE_MODELS.map((id) => ({ id })) }) } : { status: 401, body: "invalid key" });
};

async function serve(): Promise<number> {
  const uid = statSync(L.agentHome).uid;
  const scratch = `${L.state}/scratch`;
  const pin = `${L.state}/pin.json`;
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  writeFileSync(pin, JSON.stringify({ url: `${L.state}/no-anchors.git`, branch: "main", host_key_fingerprint: null, known_hosts: null, push_key: null, git: "/usr/bin/git", journals: [{ path: L.journal, recovery_epoch: "2020-01-01T00:00:00Z" }] }), { mode: 0o644 });
  const engines = `${L.state}/engines.jsonc`;
  writeFileSync(engines, JSON.stringify({ schema: 1, launcher: { socket: L.launcherSocket, account: uid }, exchange: L.exchange, scratch, engines: { open: { program: `${L.openCodePrefix}/bin/opencode`, providers: L.providers } } }), { mode: 0o644 });
  const opencode = new FakeOpenCode([], () => undefined);
  const module: EngineHostModule = { ENGINE_PARAMETERS, hostEngine: (context) => hostEngine(context, provider, opencode) };
  const hosting = await engineHosting(engines, { host: ordinaryHost(), modules: () => Promise.resolve(module) });
  return runHookServeCli(
    [
      ...["--socket", L.hookSocket, "--control", L.admitSocket, "--api", L.apiSocket, "--journal", L.journal, "--journal-key", L.journalKey, "--checkpoints", L.checkpoints],
      ...["--anchor", L.operatorKey, "--anchors", L.anchors, "--anchor-pin", pin, "--workspace", L.workspace, "--engines", engines, "--models", L.models, "--config", L.operatorConfig],
    ],
    {
      host: ordinaryHost(),
      filesystem: systemFilesystemIo(),
      runtime: () => Promise.resolve({ cgroupDriver: "systemd", cgroupVersion: "2", rootless: true }),
      sealed: unsealedLauncher,
      anchoring: testAnchoring({ sink: new MemoryAnchorSink(), journalKey: testJournalKey() }),
      hostedParameters: hosting.parameters,
      engines: hosting.engines,
      stopped: () => new Promise<void>((resolve) => process.once("SIGTERM", () => resolve())),
      out: log,
      err: log,
    },
  );
}

async function answers(): Promise<boolean> {
  try {
    (await connectService(L.apiSocket)).close();
    return true;
  } catch {
    return false;
  }
}

/** The service, in a session of its own, so it outlives this command and its wsl.exe, as systemd's does. */
function startService(): Promise<number> {
  return new Promise((resolve) => {
    const started = execFile("/usr/bin/setsid", ["--fork", L.command, SERVICE]);
    started.on("exit", (code) => {
      started.stdout?.destroy();
      started.stderr?.destroy();
      resolve(code ?? 1);
    });
  });
}

async function main(): Promise<number> {
  if (args[0] === SERVICE) {
    return serve().catch((error: unknown) => {
      log(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      return 1;
    });
  }
  if (args[0] === "doctor") {
    process.stdout.write("[]\n");
    return 0;
  }
  if (args[0] === "up") {
    const text = (stream: NodeJS.WriteStream) => (words: string): void => void stream.write(words);
    return runUp(args.slice(1), {
      answers,
      start: startService,
      tick: () => new Promise((resolve) => setTimeout(resolve, 1_000)),
      record: (value) => {
        writeFileSync(L.keepUp, JSON.stringify(value), { mode: 0o600 });
      },
      now: () => new Date(),
      seconds: 60,
      out: text(process.stdout),
      err: text(process.stderr),
    });
  }
  return dispatch(args);
}

process.exitCode = await main();
