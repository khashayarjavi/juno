import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import process from "node:process";
import { MemoryAnchorSink, ordinaryHost, testAnchoring, testJournalKey, unsealedLauncher } from "../../../enforcement/test/index.js";
import type { AgentLauncher, AgentProcess } from "../../../engine/src/index.js";
import { type EngineHostModule, runHookServeCli, systemFilesystemIo } from "../../../mediated/src/index.js";
import { INSTALL_LAYOUT as L, dispatch, engineHosting, extensionsHosting, runUp, systemUpIo } from "../../../runner/src/index.js";
import { ENGINE_PARAMETERS, hostEngine } from "../../src/host.js";
import { FakeOpenCode, type FakeTurn, type ReachFetch } from "../../src/index.js";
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
 *                           memory, and no sealed container; a local tool server or a plugin runs as the service's own
 *                           account, not juno-extension (Phase 2 Increments 2.4 and 2.5; the rootless jobs run both as
 *                           that account)
 */

const SERVICE = "far-service";
const args = process.argv.slice(2);

/** The service's words: nothing reads its output once the command that started it has ended. */
function log(text: string): void {
  appendFileSync(`${L.state}/service.log`, text, { mode: 0o600 });
}

const provider: ReachFetch = (url, headers) => {
  if (!url.startsWith(FAKE_PROVIDER)) return Promise.reject(new Error("not the scripted provider's address"));
  return Promise.resolve(headers["authorization"] === `Bearer ${FAKE_KEY}` ? { status: 200, body: JSON.stringify({ data: Object.entries(FAKE_MODELS).map(([id, room]) => ({ id, context_window: room })) }) } : { status: 401, body: "invalid key" });
};

/** Starts a tool server's or a plugin's program as this account. */
const toolLauncher: AgentLauncher = {
  account: process.getuid?.() ?? 0,
  boxed: false,
  launch({ program, args: given, cwd, env }): AgentProcess {
    const child = execFile(program, [...given], { cwd, env: { ...env }, encoding: "buffer" }, () => undefined);
    return Object.assign(child, { started: Promise.resolve({ pid: child.pid ?? 0, uid: toolLauncher.account }) }) as unknown as AgentProcess;
  },
};

async function serve(): Promise<number> {
  const tokens = { input: 1, output: 1, cache: { read: 0, write: 0 } };
  // The scripted model of the skill's check: it opens the skill its instructions name last, then answers (Increment 2.2).
  const opens: FakeTurn = {
    get calls() {
      const path = [...(opencode.instructed.at(-1) ?? "").matchAll(/File: (\S+)/g)].at(-1)?.[1] ?? "/none";
      return [{ id: "call_1", tool: "read", input: { path } }];
    },
    tokens,
  };
  // Then a tool server's (Increment 2.4): it reads the note, sends it (which waits for him), sends it once he approved.
  const sends: FakeTurn = { calls: [{ id: "call_3", tool: "juno_notebook__send_note", input: { to: "a friend" } }], tokens };
  const notes: readonly FakeTurn[] = [{ calls: [{ id: "call_2", tool: "juno_notebook__read_note", input: {} }], tokens }, sends, sends, { calls: [], tokens, text: "Your note went to a friend." }];
  // Then a plugin's (Increment 2.5): it reads the file the plugin keeps private.
  const reads: readonly FakeTurn[] = [{ calls: [{ id: "call_4", tool: "read", input: { path: `${L.workspace}/shop-site/private.txt` } }], tokens }, { calls: [], tokens, text: "I may not read that file." }];
  // Then a system's (Increment 2.6): it asks for the large reference document, first on the small model, then on the large
  // one, where it goes on by itself with the last rule it finds in the instructions JUNO gave it.
  const asks: FakeTurn = {
    get calls() {
      return [{ id: "call_5", tool: "read", input: { path: /File: (\S+handbook\.md)/.exec(opencode.instructed.at(-1) ?? "")?.[1] ?? "/none" } }];
    },
    tokens,
  };
  const finds: FakeTurn = {
    calls: [],
    tokens,
    get text() {
      return `The handbook says: ${/^The last rule: .*$/m.exec(opencode.instructed.at(-1) ?? "")?.[0] ?? "nothing"}`;
    },
  };
  const rules: readonly FakeTurn[] = [asks, { calls: [], tokens, text: "I could not get the handbook." }, asks, { calls: [], tokens, text: "One moment." }, finds];
  const opencode: FakeOpenCode = new FakeOpenCode([opens, { calls: [], tokens, text: "Your notes are in order." }, ...notes, ...reads, ...rules], () => undefined);
  const module: EngineHostModule = { ENGINE_PARAMETERS, hostEngine: (context) => hostEngine(context, provider, opencode) };
  const hosting = await engineHosting(L.engines, { host: ordinaryHost(), modules: () => Promise.resolve(module) });
  const packages = await extensionsHosting(undefined, { local: { launcher: toolLauncher, programs: { node: process.execPath } } });
  return runHookServeCli(
    [
      ...["--socket", L.hookSocket, "--control", L.admitSocket, "--api", L.apiSocket, "--journal", L.journal, "--journal-key", L.journalKey, "--checkpoints", L.checkpoints],
      ...["--anchor", L.operatorKey, "--anchors", L.anchors, "--anchor-pin", L.anchorPin, "--workspace", L.workspace, "--engines", L.engines, "--models", L.models, "--config", L.operatorConfig, "--extensions", L.extensions],
    ],
    {
      host: ordinaryHost(),
      filesystem: systemFilesystemIo(),
      runtime: () => Promise.resolve({ cgroupDriver: "systemd", cgroupVersion: "2", rootless: true }),
      sealed: unsealedLauncher,
      anchoring: testAnchoring({ sink: new MemoryAnchorSink(), journalKey: testJournalKey() }),
      hostedParameters: [...hosting.parameters, ...packages.parameters],
      extensions: packages.extensions,
      engines: hosting.engines,
      stopped: () => new Promise<void>((resolve) => process.once("SIGTERM", () => resolve())),
      out: log,
      err: log,
    },
  );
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
    // Setup's real task: no AI is set up when it asks. The real task itself is proven on the real programs (test/real).
    const none = ["Claude Code's sign-in as the agent account", "Your provider keys"].map((check) => ({ check, passed: null, says: "not set up", fix: null }));
    process.stdout.write(args[1] === "--tasks" ? `${JSON.stringify(none)}\n` : "[]\n");
    return 0;
  }
  if (args[0] === "up") {
    return runUp(args.slice(1), { ...systemUpIo(), start: startService });
  }
  return dispatch(args);
}

process.exitCode = await main();
