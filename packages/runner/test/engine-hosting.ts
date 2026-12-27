import { GIT, folderRemoved } from "../../../test/support/programs.js";
import process from "node:process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryAnchorSink, TEST_ANCHOR, ordinaryHost, testAnchoring, testJournalKey, unsealedLauncher } from "../../enforcement/test/index.js";
import type { Anchoring } from "../../enforcement/src/index.js";
import { type EngineHostModule, type HookServeIo, runHookServeCli, systemFilesystemIo } from "../../mediated/src/index.js";
import { type FoundConfinement, platform } from "../../platform/src/index.js";
import { type ServiceClient, connectService } from "../../service/src/index.js";
import { engineHosting } from "../src/engines.js";
import { extensionsHosting } from "../src/extensions.js";

/**
 * The operator's PC, as far as a world of `HostingWorld` lies on it (Phase 2 Increment 2.9 item 2): the agent account
 * behind its real launcher, the exchange folder and the hook's socket at their installed places, and JUNO's own shim.
 * scripts/rootless/real-programs.sh makes them, and gives them in the environment `realAccounts` reads.
 */
export type RealAccounts = {
  readonly launcher: { readonly socket: string; readonly account: number };
  readonly exchange: string;
  readonly hookSocket: string;
  readonly shim: { readonly command: string; readonly file: string };
};

/**
 * The machine the real programs run on, for every world of a test file: the accounts real-programs.sh makes, or, where
 * JUNO_TEST_LEVEL says what the operating system itself gives, that: its sandbox (Phase 3A Increment 3A.5), or, at level
 * Basic, nothing (Increment 3A.12).
 */
export async function realMachine(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const level = env["JUNO_TEST_LEVEL"];
  if (level === undefined) {
    HostingWorld.accounts = realAccounts(env);
    return;
  }
  const found = await platform().confinement.find(env["JUNO_TEST_PARTS"] ?? "", realpathSync.native(tmpdir()));
  if (found.level !== level) throw new Error(`this machine is to give level ${level}, and gives ${found.level}: ${found.why ?? found.how}`);
  HostingWorld.box = found;
}

export function realAccounts(env: NodeJS.ProcessEnv = process.env): RealAccounts {
  const given = (name: string): string => {
    const value = env[name];
    if (value === undefined || value === "") throw new Error(`${name} is not set: run this through scripts/rootless/real-programs.sh`);
    return value;
  };
  return {
    launcher: { socket: given("JUNO_AGENT_LAUNCHER_SOCKET"), account: Number(given("JUNO_AGENT_UID")) },
    exchange: given("JUNO_ENGINE_EXCHANGE"),
    hookSocket: given("JUNO_REAL_HOOK_SOCKET"),
    shim: { command: process.execPath, file: given("JUNO_REAL_SHIM") },
  };
}

/**
 * Phase 1 Increment 1.8 (D-549): a test's service hosting the engines of an engines file: the real `juno hook serve`
 * with the Service API, the engine packages loaded by name, and their conformance suites run at its start. Each engine's
 * own hosting tests (in its package, so they go with it, R1) and the runner's use it.
 */
export class HostingWorld {
  /** The real accounts every world of this test file lies on; null: this test's own account, and stand-ins. */
  static accounts: RealAccounts | null = null;
  /** What the system itself gives every world of this test file: its sandbox, or nothing (level Basic); null: accounts, or stand-ins. */
  static box: FoundConfinement | null = null;
  readonly dir: string;
  /** How tool servers are reached (Phase 2 Increment 2.4): a test's own launcher and call. */
  servers: NonNullable<Parameters<typeof extensionsHosting>[1]> = {};
  readonly said: string[] = [];
  /**
   * The world's anchor destination and journal key, kept across its services' starts (Phase 1 Increment 1.9): a service
   * started again on the same journal checks its records against the anchors the one before it wrote, as on the
   * operator's machine.
   */
  readonly anchors = new MemoryAnchorSink();
  readonly journalKey = testJournalKey();
  /** The world's anchoring, when a test needs the operator's own (his public repository, slow or out of reach); else in memory. */
  anchoring: ((root: string) => Anchoring) | null = null;

  constructor() {
    this.dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-engines-")));
    for (const folder of ["work", "etc", "exchange", "scratch", "sdk"]) mkdirSync(join(this.dir, folder), { recursive: true });
    mkdirSync(join(this.dir, "state", "providers", "keys"), { recursive: true, mode: 0o700 });
    chmodSync(join(this.dir, "state"), 0o700);
    mkdirSync(join(this.dir, "sock"), { mode: 0o750 });
    mkdirSync(join(this.dir, "anchor"));
    writeFileSync(join(this.dir, "anchor", "operator.pub"), TEST_ANCHOR.export({ type: "spki", format: "pem" }), { mode: 0o444 });
    chmodSync(join(this.dir, "anchor", "operator.pub"), 0o444);
    chmodSync(join(this.dir, "anchor"), 0o555);
    // The agent account enters the world, and reads nothing of the service's in it.
    if (HostingWorld.accounts !== null) chmodSync(this.dir, 0o711);
    // Stands in for the built `juno-mcp.js`, whose own source packages/mediated/test/gateway-service.test.ts runs.
    writeFileSync(join(this.dir, "etc", "relay.mjs"), 'import { readFileSync } from "node:fs";\nimport { connect } from "node:net";\n// On Windows the file at the path names the pipe.\nconst socket = connect(process.platform === "win32" ? readFileSync(process.argv[3], "utf8") : process.argv[3]);\nprocess.stdin.pipe(socket).pipe(process.stdout);\n');
  }

  /** Why the first drive of a service here failed. */
  failed: Error | undefined;

  async close(): Promise<void> {
    chmodSync(join(this.dir, "anchor"), 0o755);
    // A test that failed before it removed its packages: the store's folders are read-only, and would hide its own error.
    const kept = join(this.dir, "store", "kept");
    if (lstatSync(kept, { throwIfNoEntry: false })?.isDirectory() === true) for (const entry of [kept, ...readdirSync(kept, { recursive: true, withFileTypes: true }).filter((each) => each.isDirectory()).map((each) => join(each.parentPath, each.name))]) chmodSync(entry, 0o755);
    // Windows lets go of an ended program's files a moment after it. A test that failed says its own reason, never this one.
    await folderRemoved(this.dir).catch((held: unknown) => {
      throw this.failed ?? held;
    });
  }

  /** The operator's engines file, with `engines` as its engines' sections. */
  enginesFile(engines: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
    const path = join(this.dir, "etc", "engines.jsonc");
    writeFileSync(path, `// The operator's engines file (juno install writes it).\n${JSON.stringify({ schema: 1, launcher: HostingWorld.box !== null ? undefined : HostingWorld.accounts?.launcher ?? { socket: join(this.dir, "launcher.sock"), account: (process.getuid?.() ?? 0) + 1 }, exchange: HostingWorld.accounts?.exchange ?? join(this.dir, "exchange"), scratch: join(this.dir, "scratch"), engines, ...extra })}\n`, { mode: 0o644 });
    return path;
  }

  /**
   * The words with which JUNO gives a plugin all the time it may ever be given: what a test says of plugins must not turn on
   * how soon a busy machine lets one answer (D-465). The limit itself is proven where a plugin never answers
   * (packages/extensions/test/plugins.test.ts). None where the extensions package is removed, and its parameter with it.
   */
  async patient(): Promise<string[]> {
    const extensions = "../../extensions/src/index.js";
    if ((await import(extensions).catch(() => null)) === null) return [];
    const path = join(this.dir, "etc", "operator.jsonc");
    writeFileSync(path, JSON.stringify({ schema: 1, parameters: { "extensions.plugin_answer_ms": 60_000 } }), { mode: 0o644 });
    return ["--config", path];
  }

  /** The operator's providers file and its one key file (as `juno provider add` writes them). */
  providersFile(): string {
    writeFileSync(join(this.dir, "state", "providers", "keys", "groq.key"), "not-a-real-key\n", { mode: 0o600 });
    const path = join(this.dir, "state", "providers", "providers.jsonc");
    writeFileSync(path, JSON.stringify({ schema: 1, providers: { groq: { name: "Groq", form: "openai", settings: { baseURL: "https://api.groq.com/openai/v1", apiKey: "{env:JUNO_PROVIDER_GROQ_KEY}" }, models: { "a-model": { name: "A model" } } } }, keys: { JUNO_PROVIDER_GROQ_KEY: join(this.dir, "state", "providers", "keys", "groq.key") } }), { mode: 0o600 });
    return path;
  }

  /** A stand-in for the operator's Claude Agent SDK install: a module that exports `query` (never called at start). */
  sdkModule(): string {
    const path = join(this.dir, "sdk", "sdk.mjs");
    writeFileSync(path, "export function query() { throw new Error('not called at the service start'); }\n");
    return path;
  }

  /**
   * Runs `juno hook serve` hosting the engines file at `engines` until `drive` (given a Service API client) finishes.
   * `extra`: more of the command's own options (a trust-levels file, a model catalogue).
   */
  async serving(engines: string, drive: (client: ServiceClient) => Promise<void>, modules?: (name: string) => Promise<EngineHostModule | null>, extra: readonly string[] = []): Promise<number> {
    const accounts = HostingWorld.accounts;
    // The workspace is open to both accounts, as `juno install` opens his (setfacl on the workspace's folder).
    if (accounts !== null) for (const how of [["-R", "-m"], ["-R", "-d", "-m"]]) await promisify(execFile)("/usr/bin/setfacl", [...how, `u:${String(process.getuid?.() ?? 0)}:rwx,u:${String(accounts.launcher.account)}:rwx`, join(this.dir, "work")]);
    const hosting = await engineHosting(engines, { host: ordinaryHost(), ...(modules === undefined ? {} : { modules }) });
    // Where the system holds a program itself, a package's runs as it would on the operator's machine, never by a test's own launcher.
    const { local, ...far } = this.servers;
    const packages = await extensionsHosting(undefined, HostingWorld.box !== null || local === undefined ? far : { ...far, local });
    const api = join(this.dir, "sock", "api.sock");
    let driving: Promise<void> = Promise.resolve();
    const io: HookServeIo = {
      host: ordinaryHost(),
      filesystem: systemFilesystemIo(),
      // With stand-ins for every program, no test hangs on what the machine it runs on can hold.
      ...(HostingWorld.box === null && accounts !== null ? {} : { confinement: () => Promise.resolve(HostingWorld.box ?? { level: "strong", how: "a test's stand-in holds it", why: null, start: null }) }),
      runtime: () => Promise.resolve({ cgroupDriver: "systemd", cgroupVersion: "2", rootless: true }),
      sealed: unsealedLauncher,
      anchoring: this.anchoring ?? testAnchoring({ sink: this.anchors, journalKey: this.journalKey }),
      ready: () => {
        driving = (async () => {
          const client = await connectService(api);
          try {
            await drive(client);
          } catch (error: unknown) {
            if (error instanceof Error) this.failed ??= error;
            if (error instanceof Error) error.message += `\nThe service said:\n${this.said.join("")}`;
            throw error;
          } finally {
            client.close();
          }
        })();
      },
      // A failed drive still has the service stop, and leave its sockets free for the next test; its error comes after.
      stopped: () => driving.catch(() => undefined),
      hostedParameters: [...hosting.parameters, ...packages.parameters],
      extensions: packages.extensions,
      engines: hosting.engines,
      toolShim: accounts?.shim ?? { command: process.execPath, file: join(this.dir, "etc", "relay.mjs") },
      out: (text: string) => this.said.push(text),
      err: (text: string) => this.said.push(text),
    };
    const code = await runHookServeCli([...this.args(engines, api), ...extra], io);
    await driving;
    return code;
  }

  /** The names of the engines the service registered. */
  static async registered(client: ServiceClient): Promise<string[]> {
    const listed = await client.request("engines.list", { proven: true });
    if (listed["ok"] !== true) throw new Error(`engines.list failed: ${JSON.stringify(listed)}`);
    return (listed["result"] as { name: string }[]).map((engine) => engine.name).sort();
  }

  private args(engines: string, api: string): string[] {
    const dir = this.dir;
    const pin = join(dir, "root-owned", "anchors.json");
    mkdirSync(join(dir, "root-owned"), { recursive: true, mode: 0o755 });
    writeFileSync(pin, JSON.stringify({ url: join(dir, "pinned-juno-anchors.git"), branch: "main", host_key_fingerprint: null, known_hosts: null, push_key: null, git: GIT, journals: [{ path: join(dir, "state", "journal"), recovery_epoch: "2020-01-01T00:00:00Z" }] }), { mode: 0o644 });
    return [
      ...["--socket", HostingWorld.accounts?.hookSocket ?? join(dir, "sock", "hook.sock"), "--control", join(dir, "sock", "admit.sock"), "--journal", join(dir, "state", "journal"), "--anchor", join(dir, "anchor", "operator.pub"), "--workspace", join(dir, "work")],
      ...["--checkpoints", join(dir, "state", "checkpoints"), "--journal-key", join(dir, "state", "journal-key"), "--anchors", join(dir, "state", "juno-anchors"), "--anchor-pin", pin, "--api", api, "--engines", engines],
    ];
  }
}
