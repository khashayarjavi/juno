import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { LaunchedProcess, parseLauncherConfig, serveLauncher } from "../../engine/src/index.js";
import { launcherCloser } from "../../engine/test/index.js";
import type { EngineHostModule, SignInContext } from "../../mediated/src/index.js";
import { type HeldLoginIo, claudeLoginPlan, runClaudeLoginCli, runHeldClaudeLoginCli } from "../src/claude-login.js";
import { launcherConfig, launcherUnit } from "../src/install.js";
import { INSTALL_LAYOUT } from "../src/layout.js";

// Phase 1 Increment 1.10 item 2 (D-563): `juno claude-login` signs Claude Code in as the agent account with exactly the
// home the engine launcher starts Claude Code with, so the engine finds the sign-in by construction.

const L = INSTALL_LAYOUT;
const STAND_IN = fileURLToPath(new URL("../../../test/rootless/agent/stand-in.mjs", import.meta.url));
const SDK = "/opt/claude/sdk.mjs";
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The install's own launcher configuration and engines file, written to a scratch folder (its socket and private homes there). */
function installed(programs: readonly string[], claude: string | null): { readonly dir: string; readonly paths: { readonly launcherConfig: string; readonly engines: string }; readonly socket: string } {
  const dir = mkdtempSync(join(tmpdir(), "juno-claude-login-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const socket = join(dir, "launcher.sock");
  mkdirSync(join(dir, "homes"), { mode: 0o700 });
  // The launcher's own parser, without its owner check: CI does not run as root, so its files are not root's (the check
  // itself is the launcher's, proven in packages/engine/test/agent-launcher.test.ts).
  const paths = { launcherConfig: join(dir, "agent-launcher.json"), engines: join(dir, "engines.jsonc"), readLauncher: (path: string) => parseLauncherConfig(JSON.parse(readFileSync(path, "utf8")) as unknown) };
  writeFileSync(paths.launcherConfig, JSON.stringify({ ...launcherConfig(programs), socket, homes: join(dir, "homes") }));
  writeFileSync(paths.engines, JSON.stringify({ schema: 1, launcher: { socket, account: 4242 }, exchange: dir, engines: claude === null ? {} : { "claude-sdk": { sdk: SDK, program: claude } } }));
  return { dir, paths, socket };
}

describe("Increment 1.10 item 2: juno claude-login (D-563)", () => {
  // proves item 2 ("a test proves the launcher and the login use the same home"): the real launcher, on the install's
  // own configuration, starts a program with `home: account` in the home the login signs in with. Fails with the fix
  // removed: the launcher then gives its own account's home from the password database, not the configured one
  it("signs in with exactly the home the launcher starts Claude Code with", async () => {
    const world = installed([STAND_IN], STAND_IN);
    const server: Server = await serveLauncher(parseLauncherConfig(JSON.parse(JSON.stringify({ ...launcherConfig([STAND_IN]), socket: world.socket, homes: join(world.dir, "homes") })) as unknown), () => undefined);
    cleanups.push(launcherCloser(server));
    const started = new LaunchedProcess(connect(world.socket), { program: STAND_IN, args: [], cwd: tmpdir(), env: {}, home: "account" }, () => null);
    let text = "";
    started.stdout.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    const ended = new Promise<void>((resolve) => started.stdout.on("end", () => resolve()));
    await started.started;
    started.stdin.end();
    await ended;
    const launched = (JSON.parse(text.split("\n")[0] ?? "{}") as { home: string }).home;

    const plan = claudeLoginPlan(world.paths, 0, "xterm");
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(launched).toBe(L.agentHome);
    expect(plan.home).toBe(launched);
    expect(plan.argv).toContain(`HOME=${launched}`);
    // The launcher's own unit runs with the same home, for anything it starts beyond `home: account` launches.
    expect(launcherUnit()).toContain(`Environment=HOME=${L.agentHome}`);
  });

  // proves item 2 (the command, CLAUDE.md rule 8): runuser as the agent account, an emptied environment with that home,
  // then Claude Code's own `auth login`; one argument list, no shell, no command string; the process is replaced
  it("runs Claude Code's own sign-in as the agent account, with an argument list", () => {
    const world = installed([STAND_IN], STAND_IN);
    let replaced: readonly string[] = [];
    const said: string[] = [];
    const io = {
      uid: 0,
      term: "xterm-256color; rm -rf /",
      replace: (program: string, argv: readonly string[]): never => {
        replaced = [program, ...argv];
        throw new Error("replaced");
      },
      out: (text: string) => said.push(text),
      err: (text: string) => said.push(text),
    };
    expect(runClaudeLoginCli([], io, world.paths)).toBe(1);
    expect(replaced).toEqual(["/usr/sbin/runuser", "/usr/sbin/runuser", "-u", L.agent, "--", "/usr/bin/env", "-i", `HOME=${L.agentHome}`, `PATH=/opt/node22/bin:/usr/local/bin:/usr/bin:/bin`, "TERM=xterm-256color", STAND_IN, "auth", "login"]);
    expect(said[0]).toContain(`as ${L.agent}`);
  });

  // proves item 2 (refusals in plain words, before anything runs): not root; Claude not set up; a launcher configuration
  // without the account's home; a Claude Code the launcher does not start
  it("refuses, saying why, when it is not root or the install is not ready", () => {
    const world = installed([STAND_IN], STAND_IN);
    expect(claudeLoginPlan(world.paths, 1000, undefined)).toMatchObject({ ok: false, reason: expect.stringContaining("sudo juno claude-login") });
    expect(claudeLoginPlan(installed([STAND_IN], null).paths, 0, undefined)).toMatchObject({ ok: false, reason: expect.stringContaining("not set up") });
    expect(claudeLoginPlan(installed(["/opt/opencode/bin/opencode"], STAND_IN).paths, 0, undefined)).toMatchObject({ ok: false, reason: expect.stringContaining("does not start") });
    const old = installed([STAND_IN], STAND_IN);
    writeFileSync(old.paths.launcherConfig, JSON.stringify({ socket: old.socket, homes: join(old.dir, "homes"), programs: [STAND_IN] }));
    expect(claudeLoginPlan(old.paths, 0, undefined)).toMatchObject({ ok: false, reason: expect.stringContaining("account_home") });
    expect(runClaudeLoginCli(["--now"], { uid: 0, term: undefined, replace: () => { throw new Error("never"); }, out: () => undefined, err: () => undefined }, world.paths)).toBe(2);
  });
});

describe("Phase 3A Increment 3A.5: the sign-in where the system's sandbox holds Claude Code (D-712)", () => {
  const run = async (engines: string, over: Partial<HeldLoginIo>, args: readonly string[] = []): Promise<{ readonly code: number; readonly said: string }> => {
    const output = new PassThrough();
    const said: string[] = [];
    output.on("data", (chunk: Buffer) => said.push(chunk.toString("utf8")));
    const io: HeldLoginIo = { input: new PassThrough(), output, err: (text) => said.push(text), module: () => Promise.resolve(null), confinement: () => Promise.resolve({ level: "basic", how: "JUNO alone", why: "no box here", start: null }), ...over };
    return { code: await runHeldClaudeLoginCli(args, io, engines), said: said.join("") };
  };

  // proves D-712: Claude's own sign-in gets the operator's settings, a launcher that starts nothing unheld, and his
  // terminal's two ends as they are; its exit code is the command's
  it("hands the sign-in the sandbox and the terminal", async () => {
    const { paths } = installed([STAND_IN], STAND_IN);
    const input = new PassThrough();
    const given: SignInContext[] = [];
    const signIn = (context: SignInContext): Promise<number> => {
      given.push(context);
      context.output.write("the address\n");
      return Promise.resolve(3);
    };
    const start = (): never => {
      throw new Error("nothing is started here");
    };
    const { code, said } = await run(paths.engines, { input, module: () => Promise.resolve({ ENGINE_PARAMETERS: [], hostEngine: () => Promise.reject(new Error("no engine is hosted")), signIn }), confinement: () => Promise.resolve({ level: "strong", how: "a box", why: null, start }) });
    expect([code, said.split("\n").at(-2)]).toEqual([3, "the address"]);
    expect(given).toEqual([expect.objectContaining({ settings: { sdk: SDK, program: STAND_IN }, input })]);
    expect(given[0]?.launcher.boxed).toBe(true);
  });

  // proves the director's ruling 4 (never run it unheld) for the sign-in, and that each refusal says why
  it("starts nothing where nothing holds it, and says why", async () => {
    const { paths } = installed([STAND_IN], STAND_IN);
    const module = (): Promise<EngineHostModule> => Promise.resolve({ ENGINE_PARAMETERS: [], hostEngine: () => Promise.reject(new Error("no engine is hosted")), signIn: () => Promise.reject(new Error("started unheld")) });
    expect(await run(paths.engines, { module })).toEqual({ code: 1, said: expect.stringMatching(/nothing holds Claude Code on this computer.*no box here/) as unknown });
    expect(await run(paths.engines, {})).toEqual({ code: 1, said: expect.stringContaining("no Claude part") as unknown });
    expect(await run(installed([STAND_IN], null).paths.engines, { module })).toEqual({ code: 1, said: expect.stringContaining("not set up") as unknown });
    expect((await run(paths.engines, { module }, ["--now"])).code).toBe(2);
  });
});
