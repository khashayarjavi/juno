import { isHostPath } from "../../contracts/src/index.js";
import { chmodSync, closeSync, constants, existsSync, fchmodSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { EffectiveParameters, ParameterRegistry, defineParameter } from "../../config/src/index.js";
import { HOOK_SERVICE_UNIT, commandText, serviceLogCommand } from "../../journal/src/index.js";
import { runMachineProgram } from "../../mediated/src/index.js";
import { trustAnchorFromPem } from "../../enforcement/src/index.js";
import { approvalWords, currentApproval } from "../../service/src/index.js";
import { readEnginesFile } from "./engines.js";
import { INSTALL_LAYOUT } from "./layout.js";

/**
 * `juno install` (Phase 1 Increment 1.8 item 1; D-552): one command, run once as root by the operator's admin account
 * (`sudo`), that sets up or upgrades everything JUNO runs on in WSL: the accounts; the service, the engines' isolation
 * (the agent account's launcher, R2); OpenCode at its pinned version; the Claude Agent SDK from the operator's own install
 * (R1); and the operator's journal, keys and grants, kept where they are and never deleted. Its last step, the gate, is
 * the smoke check (`juno smoke`, D-553), run as the service's account.
 *
 * It is a plan of steps, each checked against what is there before it acts, so running it again does nothing twice and an
 * upgrade of the existing install (68c7fa8, set up by hand from docs/operator-setup.md) finds everything in its place.
 * Every program it runs is run with `execFile` and an argument list (CLAUDE.md rule 8). What it needs first and cannot
 * do for the operator (WSL with systemd, Docker Engine, node 22, his grant-signing key, the anchors repository) it checks,
 * and names the part of docs/operator-setup.md that does it.
 */

/** D-552: how long the installer waits for the service it started to answer, before the smoke check says it does not. */
export const INSTALL_SERVICE_START = defineParameter({
  id: "install.service_start_seconds",
  type: "integer",
  range: { min: 10, max: 3_600 },
  default: 300,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How long `juno install` waits for JUNO's service to answer after starting it (its start reads the anchors from GitHub and checks the engines).",
});
export const INSTALL_PARAMETERS = Object.freeze([INSTALL_SERVICE_START]);

/** What the installer does to the machine: every program it runs, and every file it reads or writes, through here. */
export type InstallIo = {
  /** Runs `program` with `argv` (never a shell); its exit code and output. */
  run(program: string, argv: readonly string[]): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;
  /** The machine's path for an absolute path of the layout (the identity on the machine; a test's own root otherwise). */
  path(absolute: string): string;
  /** An account's uid, gid and home, or null when there is none. */
  account(name: string): { readonly uid: number; readonly gid: number; readonly home: string } | null;
  /** A file's owner and mode on the machine (`stat`, following links), for the layout's absolute path; null when it is not there. */
  owned(absolute: string): { readonly uid: number; readonly mode: number } | null;
  /** The uid the installer runs as. */
  readonly uid: number;
  /** Waits until `check` holds or `seconds` pass (the machine's clock); whether it held. */
  waitFor(check: () => boolean, seconds: number): Promise<boolean>;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

export type InstallOptions = {
  /** The finished build of the new JUNO (`make build` done): it becomes /opt/juno. */
  readonly from: string;
  /** The operator's Claude Agent SDK (its `sdk.mjs`) and the Claude Code program it starts, both root's (R1). */
  readonly claudeSdk?: string;
  readonly claude?: string;
  /**
   * Increment 1.12 item 2 (D-573, D-585): a file holding one OpenSSH public key line, the operator's approval key, made
   * by JUNO Setup. It joins the trust anchor (/etc/juno/operator.pub) as its last key, the one he approves with now
   * (D-586); every key already there stays.
   */
  readonly addAnchor?: string;
};

/** The operator's settings file as `juno install` first makes it (D-584): nothing set, so every parameter is at its default. */
const OPERATOR_CONFIG = `// Your JUNO settings (docs/operator-install.md, "How you approve"). JUNO made this file once and never changes it.
{
  "schema": 1,
  "parameters": {}
}
`;

class InstallRefusal extends Error {
  override readonly name = "InstallRefusal";
}

const L = INSTALL_LAYOUT;
const NODE_BIN = dirname(L.node);
/** The environment every program the installer runs as another account starts with: nothing of root's. */
const PATH = `${NODE_BIN}:/usr/local/bin:/usr/bin:/bin`;

/** The installer's steps, in order; each says what it does in plain words before it does it. */
export async function install(options: InstallOptions, io: InstallIo): Promise<number> {
  const p = (absolute: string): string => io.path(absolute);
  let step = 0;
  const say = (text: string): void => {
    step += 1;
    io.out(`juno install: ${String(step)}. ${text}\n`);
  };
  const must = async (program: string, argv: readonly string[]): Promise<string> => {
    const ran = await io.run(program, argv);
    if (ran.code !== 0) throw new InstallRefusal(`${program} ${argv.join(" ")} failed (exit ${String(ran.code)}): ${(ran.stderr || ran.stdout).trim().split("\n").slice(-3).join(" / ")}`);
    return ran.stdout;
  };
  const asUser = (user: string, home: string, uid: number, program: string, argv: readonly string[]): Promise<string> =>
    must("/usr/sbin/runuser", ["-u", user, "--", "/usr/bin/env", "-i", `HOME=${home}`, `PATH=${PATH}`, `XDG_RUNTIME_DIR=/run/user/${String(uid)}`, `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${String(uid)}/bus`, `DOCKER_HOST=unix:///run/user/${String(uid)}/docker.sock`, program, ...argv]);
  const userctl = (argv: readonly string[]): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> => io.run(L.serviceManager, ["--user", "-M", `${L.runner}@`, ...argv]);
  const userMust = (argv: readonly string[]): Promise<string> => must(L.serviceManager, ["--user", "-M", `${L.runner}@`, ...argv]);
  // Root makes folders only where root alone can make an entry (/var/lib, /srv, /etc): never inside a folder the
  // service's account or the agent account owns, which either could fill with a link (review round 1 of PR #116, D-555).
  const folder = (path: string, owner: string, group: string, mode: string): Promise<string> => must("/usr/bin/install", ["-d", "-o", owner, "-g", group, "-m", mode, p(path)]);
  // Inside the service account's own folders, everything is made as that account, with its powers only (D-226, D-555).
  const asRunner = (program: string, argv: readonly string[]): Promise<string> => must("/usr/sbin/runuser", ["-u", L.runner, "--", program, ...argv]);
  const runnerFolder = (path: string, mode: string): Promise<string> => asRunner("/usr/bin/install", ["-d", "-m", mode, p(path)]);
  const runnerFile = async (path: string, text: string, mode: string): Promise<void> => {
    // Root stages the text (never a secret) in a folder of its own that only lets others through, and the account copies it.
    const staging = mkdtempSync(join(tmpdir(), "juno-install-"));
    try {
      chmodSync(staging, 0o711);
      const staged = join(staging, "file");
      writeFileSync(staged, text, { flag: "wx", mode: 0o644 });
      await asRunner("/usr/bin/install", ["-m", mode, "-T", staged, p(path)]);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  };
  const runnerText = async (path: string): Promise<string | null> => {
    const read = await io.run("/usr/sbin/runuser", ["-u", L.runner, "--", "/usr/bin/cat", "--", p(path)]);
    return read.code === 0 ? read.stdout : null;
  };
  // Root's own files, only in folders root owns: made new (never through a link), given their mode on the descriptor,
  // and renamed into place.
  const rootFile = async (path: string, text: string, mode: number): Promise<void> => {
    const parent = io.owned(dirname(path));
    if (parent !== null && parent.uid !== 0) throw new InstallRefusal(`${dirname(path)} is not root's, so JUNO does not write ${path} in it`);
    const next = `${p(path)}.juno-install`;
    mkdirSync(dirname(next), { recursive: true });
    rmSync(next, { force: true });
    const fd = openSync(next, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      writeFileSync(fd, text);
      fchmodSync(fd, mode);
    } finally {
      closeSync(fd);
    }
    renameSync(next, p(path));
  };
  // The service's unit is restarted when the install stops after it was stopped, so a failed upgrade leaves JUNO running.
  let stopped = false;

  try {
    // 1. What must be there first.
    say("checking what JUNO needs first");
    if (io.uid !== 0) throw new InstallRefusal("run it as root, from your admin account: `sudo juno-install` (docs/operator-install.md)");
    const needs: readonly [string, string][] = [
      ["/run/systemd/system", "WSL with systemd switched on (docs/operator-setup.md, Part E steps 1 and 2)"],
      [L.node, `node 22 at ${L.node} (Part E step 7)`],
      ["/usr/bin/dockerd-rootless-setuptool.sh", "Docker Engine with its rootless extras (Part E step 3)"],
      ["/usr/bin/setfacl", "the acl package (Part E step 3)"],
      ...(options.addAnchor === undefined ? [[L.operatorKey, "your grant-signing key's public half in /etc/juno (JUNO Setup puts your approval key there)"] as [string, string]] : []),
      [L.anchorPin, "the anchors repository and its pin (Part D)"],
      [join(options.from, "dist", "build-manifest.json"), `a finished build of JUNO in ${options.from}`],
    ];
    const missing = needs.filter(([path]) => !existsSync(p(path)));
    if (missing.length > 0) throw new InstallRefusal(`first: ${missing.map(([, what]) => what).join("; ")}`);
    await must(L.node, [p(join(options.from, "dist", "runner", "src", "juno-build-check.js"))]);
    for (const [flag, path] of [["--claude-sdk", options.claudeSdk], ["--claude", options.claude]] as const) {
      if (path === undefined) continue;
      const facts = isHostPath(path) ? io.owned(path) : null;
      if (facts === null) throw new InstallRefusal(`${flag} names ${path}, which is not there`);
      if (facts.uid !== 0 || (facts.mode & 0o022) !== 0) throw new InstallRefusal(`${flag} names ${path}, which must be root's and writable by nobody else (install it with sudo, docs/operator-install.md)`);
    }
    if ((options.claudeSdk === undefined) !== (options.claude === undefined)) throw new InstallRefusal("give --claude-sdk and --claude together, or neither");
    // D-578 (the field fix "engines kept on upgrade"): an upgrade run without --claude-sdk keeps Claude through the SDK
    // as the engines file already names it, while both its programs are still there and root's alone.
    const claude = options.claudeSdk !== undefined && options.claude !== undefined ? { sdk: options.claudeSdk, program: options.claude } : keptClaude(io, p(L.engines));
    // D-573, D-586: the approval key becomes the trust anchor's last key, the current one; every key already there stays
    // valid for the grants it signed.
    if (options.addAnchor !== undefined) {
      let added: string;
      try {
        added = readFileSync(p(options.addAnchor), "utf8").trim();
        if (added.includes("\n") || !/^ssh-(rsa|ed25519) [A-Za-z0-9+/]+={0,2}( [^\n]*)?$/.test(added)) throw new Error("it is not one OpenSSH public key line");
        trustAnchorFromPem(added);
      } catch (error: unknown) {
        throw new InstallRefusal(`--add-anchor names ${options.addAnchor}, which is not a public key JUNO trusts: ${error instanceof Error ? error.message : String(error)}`);
      }
      const existing = existsSync(p(L.operatorKey)) ? readFileSync(p(L.operatorKey), "utf8") : "";
      const keyOf = (line: string): string => line.trim().split(/\s+/).slice(0, 2).join(" ");
      const lines = existing.split(/\r?\n/).filter((line) => line.trim() !== "");
      const next = `${[...lines.filter((line) => keyOf(line) !== keyOf(added)), added].join("\n")}\n`;
      if (next !== existing) {
        say(`your approval key joins JUNO's trust anchor (the keys already there stay valid): you approve with ${approvalWords(currentApproval(next) ?? "other")}`);
        await rootFile(L.operatorKey, next, 0o644);
      }
    }

    // 2. The accounts (docs/operator-setup.md Part E steps 6 and 9): made when missing, never changed otherwise.
    say(`the accounts ${L.runner} (JUNO's service), ${L.agent} (where every AI program runs) and ${L.extension} (where tool servers run)`);
    if ((await io.run("/usr/bin/getent", ["group", L.hookGroup])).code !== 0) await must("/usr/sbin/groupadd", ["--system", L.hookGroup]);
    if (io.account(L.runner) === null) await must("/usr/sbin/useradd", ["--create-home", "--user-group", "--shell", "/bin/bash", L.runner]);
    if (io.account(L.agent) === null) await must("/usr/sbin/useradd", ["--create-home", "--home-dir", L.agentHome, "--user-group", "--shell", "/bin/bash", L.agent]);
    // Claude Code keeps its sign-in in the agent account's home, which the launcher and `juno claude-login` both name (D-563).
    const agentHome = io.account(L.agent)?.home;
    if (agentHome !== undefined && agentHome !== L.agentHome) throw new InstallRefusal(`the account ${L.agent} has the home ${agentHome}, not ${L.agentHome}: JUNO does not change an existing account. Set it with \`sudo usermod --home ${L.agentHome} --move-home ${L.agent}\`, then run the install again`);
    await must("/usr/sbin/usermod", ["-aG", L.hookGroup, L.agent]);
    // P2-R4: made on an upgrade as well. It is in no group but its own, and no one signs in as it.
    if (io.account(L.extension) === null) await must("/usr/sbin/useradd", ["--create-home", "--home-dir", L.extensionHome, "--user-group", "--shell", "/usr/sbin/nologin", L.extension]);
    await must("/usr/sbin/usermod", ["-G", "", L.extension]);
    for (const user of [L.runner, L.agent, L.extension]) await must("/usr/bin/passwd", ["-l", user]);
    await must("/usr/bin/loginctl", ["enable-linger", L.runner]);
    const runner = io.account(L.runner);
    const agent = io.account(L.agent);
    const extension = io.account(L.extension);
    if (runner === null || agent === null || extension === null) throw new InstallRefusal("the accounts could not be read back after they were made");

    // 3. The service stops (and is kept from starting by itself) before its code is touched (D-244).
    say("stopping JUNO's service while it is upgraded");
    const unitThere = existsSync(p(L.serviceUnit));
    if (unitThere) {
      await userctl(["stop", HOOK_SERVICE_UNIT]);
      await userctl(["disable", HOOK_SERVICE_UNIT]);
      stopped = true;
    }
    // Read as the service's account: the file is in its home, where a link could point anywhere (D-555).
    const existingUnit = unitThere ? await runnerText(L.serviceUnit) : null;

    // 4. JUNO's code: the new build becomes /opt/juno; the one before it is kept as /opt/juno.previous.
    say(`JUNO's code in ${L.code} (the copy before it kept in ${L.previousCode})`);
    if (p(options.from) !== p(L.code)) {
      // The running copy is moved aside first, so a step back (`--from /opt/juno.previous`) is never removed with it.
      const aside = `${p(L.code)}.juno-install-aside`;
      rmSync(aside, { recursive: true, force: true });
      const had = existsSync(p(L.code));
      if (had) renameSync(p(L.code), aside);
      renameSync(p(options.from), p(L.code));
      if (had) {
        rmSync(p(L.previousCode), { recursive: true, force: true });
        renameSync(aside, p(L.previousCode));
      }
    }
    await must(L.node, [p(join(L.code, "dist", "runner", "src", "juno-build-check.js"))]);
    await rootFile(L.command, `#!/bin/sh\n# The juno command (juno install writes it, D-552).\nexec ${L.node} ${L.code}/dist/runner/src/juno.js "$@"\n`, 0o755);

    // 5. The folders: made when missing, with their owners and modes; nothing in them is ever removed.
    say("JUNO's folders (your journal, keys and grants stay as they are)");
    await folder(L.state, L.runner, L.runner, "0700");
    for (const path of [L.grants, L.checkpoints, dirname(L.providers), L.providerKeys]) await runnerFolder(path, "0700");
    await folder(L.hookFolder, L.runner, L.hookGroup, "2750");
    await folder(L.exchange, L.runner, L.agent, "2750");
    await folder(L.agentHomes, L.agent, L.agent, "0700");
    await folder(L.extensionHomes, L.extension, L.extension, "0700");
    await folder(L.extensions, L.runner, L.runner, "0755");
    if (!existsSync(p(L.workspace))) await folder(L.workspace, L.agent, L.agent, "0755");
    // The workspace is the agent account's: its access list is set as that account, never as root (D-226).
    await must("/usr/sbin/runuser", ["-u", L.agent, "--", "/usr/bin/setfacl", "-m", `u:${L.runner}:rwx,u:${L.agent}:rwx`, p(L.workspace)]);
    await must("/usr/sbin/runuser", ["-u", L.agent, "--", "/usr/bin/setfacl", "-d", "-m", `u:${L.runner}:rwx,u:${L.agent}:rwx`, p(L.workspace)]);
    // P2-R4: tool servers' account may not enter the workspace, whatever the folders in it let others do.
    await must("/usr/sbin/runuser", ["-u", L.agent, "--", "/usr/bin/setfacl", "-m", `u:${L.extension}:---`, p(L.workspace)]);
    if (!existsSync(p(L.models))) await runnerFile(L.models, '// Your model catalogue (D-540): `/keys` in JUNO adds its entries here.\n{ "schema": 1, "models": {} }\n', "0600");

    // 6. OpenCode at its pinned version, root's (R1, D-501).
    const pin = readOpenCodePin(p(L.code));
    let openCode: string | null = null;
    if (pin !== null) {
      say(`OpenCode ${pin} in ${L.openCodePrefix}`);
      openCode = join(L.openCodePrefix, "bin", "opencode");
      const version = existsSync(p(openCode)) ? (await io.run("/usr/bin/env", [`PATH=${PATH}`, openCode, "--version"])).stdout.trim() : "";
      if (!version.includes(pin)) await must("/usr/bin/env", [`PATH=${PATH}`, join(NODE_BIN, "npm"), "install", "--global", "--prefix", p(L.openCodePrefix), "--no-fund", "--no-audit", `@opencode/cli@${pin}`]);
      await must("/usr/bin/chmod", ["-R", "go-w", p(L.openCodePrefix)]);
    } else say("engine open is not part of this copy of JUNO: OpenCode is not installed (R1)");

    // 7. The agent account's launcher (R2, D-511): every AI program is started through it, as that account.
    say(`the launcher that starts every AI program as ${L.agent}`);
    const programs = [...(openCode === null ? [] : [openCode]), ...(claude === null ? [] : [claude.program])];
    await rootFile(L.launcherConfig, `${JSON.stringify(launcherConfig(programs), null, 2)}\n`, 0o644);
    await rootFile(L.launcherUnit, launcherUnit(), 0o644);
    await must(L.serviceManager, ["daemon-reload"]);
    await must(L.serviceManager, ["enable", "juno-agent-launcher.service"]);
    await must(L.serviceManager, ["restart", "juno-agent-launcher.service"]);

    // P2-R4: the tool servers' own launcher. A step back to a copy from before tool servers leaves it out of the engines
    // file, which that copy would refuse.
    const serves = existsSync(p(join(L.code, "dist", "mediated", "src", "tool-door.js")));
    const serverPrograms = { node: L.node, ...(existsSync(p(L.python)) ? { python3: L.python } : {}) };
    if (serves) {
      say(`the launcher that starts your tool servers as ${L.extension}`);
      await rootFile(L.extensionLauncherConfig, `${JSON.stringify(launcherConfig(Object.values(serverPrograms), "extension"), null, 2)}\n`, 0o644);
      await rootFile(L.extensionLauncherUnit, launcherUnit("extension"), 0o644);
      await must(L.serviceManager, ["daemon-reload"]);
      await must(L.serviceManager, ["enable", "juno-extension-launcher.service"]);
      await must(L.serviceManager, ["restart", "juno-extension-launcher.service"]);
    }

    // 8. The engines file: which engines the service registers, and where their programs are (D-549).
    say(`the engines file ${L.engines}${claude === null ? " (Claude through the SDK is not set up: JUNO Setup sets it up)" : options.claudeSdk === undefined ? " (Claude through the SDK kept as it was)" : ""}`);
    const engines: Record<string, unknown> = {};
    if (openCode !== null) engines["open"] = { program: openCode, providers: L.providers };
    if (claude !== null) engines["claude-sdk"] = { sdk: claude.sdk, program: claude.program };
    const enginesFile = { schema: 1, launcher: { socket: L.launcherSocket, account: agent.uid }, ...(serves ? { servers: { socket: L.extensionLauncherSocket, account: extension.uid, programs: serverPrograms } } : {}), exchange: L.exchange, scratch: `/run/user/${String(runner.uid)}`, engines };
    await rootFile(L.engines, `// JUNO's engines (juno install writes this file, D-549, D-552).\n${JSON.stringify(enginesFile, null, 2)}\n`, 0o644);
    if (openCode !== null && !existsSync(p(L.providers))) await runnerFile(L.providers, '// Your providers (`/keys` in JUNO writes this file, D-551, D-594).\n{ "schema": 1, "providers": {}, "keys": {} }\n', "0600");

    // 9. Rootless Docker for the service's account, and the sealed image its undo runs in (D-228).
    say("rootless Docker for JUNO's service, and the sealed container it copies and undoes your files in");
    if (!existsSync(p(join(runner.home, ".config", "systemd", "user", "docker.service")))) await asUser(L.runner, runner.home, runner.uid, "/usr/bin/dockerd-rootless-setuptool.sh", ["install"]);
    await userctl(["enable", "--now", "docker.service"]);
    await asUser(L.runner, runner.home, runner.uid, "/usr/bin/docker", ["compose", "-f", p(join(L.code, "containers", "docker-compose.yml")), "build", "workload"]);

    // D-584: the operator's settings file, made empty once (every parameter at its default) and never changed after.
    if (!existsSync(p(L.operatorConfig))) await rootFile(L.operatorConfig, OPERATOR_CONFIG, 0o644);

    // 10. The service: its unit, with the Service API and the engines; the terminal app's settings.
    say("JUNO's service, with the Service API and its engines");
    const template = readFileSync(p(join(L.code, "docs", "examples", HOOK_SERVICE_UNIT)), "utf8");
    await runnerFolder(dirname(L.serviceUnit), "0755");
    await runnerFile(L.serviceUnit, serviceUnit(template, existingUnit), "0644");
    if (!existsSync(p(L.terminalSettings))) {
      await runnerFolder(dirname(L.terminalSettings), "0700");
      await runnerFile(L.terminalSettings, `${JSON.stringify({ schema: 1, socket: L.apiSocket })}\n`, "0600");
    }
    await userMust(["daemon-reload"]);
    await userMust(["enable", HOOK_SERVICE_UNIT]);
    await userMust(["start", HOOK_SERVICE_UNIT]);
    stopped = false;
    const seconds = EffectiveParameters.defaults(new ParameterRegistry(INSTALL_PARAMETERS)).read(INSTALL_SERVICE_START);
    const answered = await io.waitFor(() => isSocket(p(L.apiSocket)), seconds);
    if (!answered) throw new InstallRefusal(`JUNO's service did not start within ${String(seconds)} s. In the JUNO command prompt (juno-prompt.cmd on Windows), ${commandText(serviceLogCommand())} says why; your journal, keys and grants are untouched`);

    // 11. The gate: the smoke check, as the service's account (D-553).
    say("the smoke check: one session on a scripted model reads, edits, is denied, parks, and its edit is undone");
    const smoke = await io.run("/usr/sbin/runuser", ["-u", L.runner, "--", "/usr/bin/env", "-i", `HOME=${runner.home}`, `PATH=${PATH}`, `XDG_RUNTIME_DIR=/run/user/${String(runner.uid)}`, `DOCKER_HOST=unix:///run/user/${String(runner.uid)}/docker.sock`, L.node, join(L.code, "dist", "runner", "src", "juno.js"), "smoke"]);
    io.out(smoke.stdout);
    if (smoke.code !== 0) {
      io.err(smoke.stderr);
      throw new InstallRefusal("the smoke check failed (above). JUNO is installed and running, but do not use it until the agent has seen these lines");
    }
    io.out("juno install: done. Open JUNO from Windows with juno.cmd, or type `juno` in the JUNO command prompt (juno-prompt.cmd).\n");
    return 0;
  } catch (error: unknown) {
    io.err(`juno install: stopped: ${error instanceof Error ? error.message : String(error)}\n`);
    if (stopped) {
      // JUNO's service was stopped for the upgrade: it is started again, on whichever copy is now in place.
      await userctl(["enable", HOOK_SERVICE_UNIT]);
      const again = await userctl(["start", HOOK_SERVICE_UNIT]);
      io.err(again.code === 0 ? "juno install: JUNO's service was started again as it was\n" : `juno install: JUNO's service could not be started again: ${commandText(serviceLogCommand())} says why\n`);
    }
    return 1;
  }
}

/**
 * D-578: Claude through the SDK as the existing engines file names it, when both its programs are still there and
 * root's alone (as `--claude-sdk` and `--claude` must be); null otherwise, or when there is no engines file yet.
 */
function keptClaude(io: InstallIo, enginesPath: string): { readonly sdk: string; readonly program: string } | null {
  let entry: unknown;
  try {
    entry = readEnginesFile(enginesPath).engines["claude-sdk"];
  } catch {
    return null;
  }
  if (typeof entry !== "object" || entry === null) return null;
  const { sdk, program } = entry as { readonly sdk?: unknown; readonly program?: unknown };
  if (typeof sdk !== "string" || typeof program !== "string" || !isHostPath(sdk) || !isHostPath(program)) return null;
  for (const path of [sdk, program]) {
    const facts = io.owned(path);
    if (facts === null || facts.uid !== 0 || (facts.mode & 0o022) !== 0) return null;
  }
  return { sdk, program };
}

function isSocket(path: string): boolean {
  try {
    return lstatSync(path).isSocket();
  } catch {
    return false;
  }
}

/** OpenCode's pinned version, as engine open declares it (`OPENCODE_VERSION`), or null when engine open was removed. */
export function readOpenCodePin(code: string): string | null {
  const engine = join(code, "dist", "open", "src", "engine.js");
  if (!existsSync(engine)) return null;
  const pinned = /export const OPENCODE_VERSION = "([0-9]+\.[0-9]+\.[0-9]+)"/.exec(readFileSync(engine, "utf8"));
  if (pinned?.[1] === undefined) throw new InstallRefusal(`${engine} declares no OpenCode version`);
  return pinned[1];
}

/**
 * THE launcher's configuration the install writes (R2, D-511; D-563): its socket, the folder of private homes, the agent
 * account's own home (where Claude Code keeps its sign-in, and where `juno claude-login` puts it), and the programs it
 * may start.
 */
export function launcherConfig(programs: readonly string[], which: Launched = "agent"): { readonly socket: string; readonly homes: string; readonly account_home: string; readonly programs: readonly string[] } {
  const { socket, homes, home } = LAUNCHERS[which];
  return { socket, homes, account_home: home, programs: [...programs] };
}

/** The two launchers: the engines' account's (R2), and the tool servers' (P2-R4). */
type Launched = "agent" | "extension";
const LAUNCHERS = {
  agent: { account: L.agent, home: L.agentHome, homes: L.agentHomes, socket: L.launcherSocket, config: L.launcherConfig, what: "AI program JUNO runs", as: "the agent account", limits: [] },
  // No program there gains an account's rights another way (a set-user-ID program, sudo).
  extension: { account: L.extension, home: L.extensionHome, homes: L.extensionHomes, socket: L.extensionLauncherSocket, config: L.extensionLauncherConfig, what: "local tool server JUNO runs", as: "the tool servers' account", limits: ["NoNewPrivileges=yes"] },
} as const;

/** An account's launcher as a system service, run as that account (R2, D-511; P2-R4). */
export function launcherUnit(which: Launched = "agent"): string {
  const { account, home, socket, config, what, as, limits } = LAUNCHERS[which];
  return [
    `# JUNO's ${which} launcher (juno install writes this file, D-552): every ${what} is started by it, as`,
    `# ${account}. Only ${L.runner} (the socket folder's group) can ask it to start one, and only a program in its root-owned list.`,
    "[Unit]",
    `Description=JUNO ${which} launcher (starts every ${what} as ${as})`,
    "",
    "[Service]",
    "Type=simple",
    `User=${account}`,
    `Group=${account}`,
    `ExecStartPre=+/usr/bin/install -d -o ${account} -g ${L.runner} -m 2750 ${dirname(socket)}`,
    `ExecStartPre=+/usr/bin/rm -f ${socket}`,
    `Environment=HOME=${home}`,
    `Environment=PATH=${NODE_BIN}:/usr/bin:/bin`,
    ...limits,
    `ExecStart=${L.node} ${L.code}/dist/engine/src/agent-launcher.mjs ${config}`,
    "Restart=on-failure",
    "UMask=0077",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

/**
 * The service's unit: the shipped example (docs/examples/juno-hook.service) with the Service API, the engines file, the
 * model catalogue and the operator's settings file (D-584) added to its start line. The operator's own journal folder, if he moved it after a recovery
 * (docs/operator-setup.md, "When something goes wrong"), is kept.
 */
export function serviceUnit(template: string, existing: string | null): string {
  const journal = existing === null ? null : (/--journal (\S+)/.exec(existing)?.[1] ?? null);
  return template
    .split("\n")
    .map((line) => {
      if (!line.startsWith("ExecStart=")) return line;
      const kept = journal === null ? line : line.replace(/--journal \S+/, `--journal ${journal}`);
      return `${kept} --api ${L.apiSocket} --engines ${L.engines} --models ${L.models} --config ${L.operatorConfig} --extensions ${L.extensions}`;
    })
    .join("\n");
}

/** The machine itself. */
export function systemInstallIo(): InstallIo {
  return {
    run: runMachineProgram,
    path: (absolute) => absolute,
    account: (name) => {
      for (const line of readFileSync("/etc/passwd", "utf8").split("\n")) {
        const [user, , uid, gid, , home] = line.split(":");
        if (user === name && uid !== undefined && gid !== undefined && home !== undefined) return { uid: Number(uid), gid: Number(gid), home };
      }
      return null;
    },
    owned: (absolute) => {
      const facts = statSync(absolute, { throwIfNoEntry: false });
      return facts === undefined ? null : { uid: facts.uid, mode: facts.mode };
    },
    uid: process.getuid?.() ?? -1,
    waitFor: async (check, seconds) => {
      const until = Date.now() + seconds * 1000;
      while (Date.now() < until) {
        if (check()) return true;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      return check();
    },
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  };
}

const USAGE = "usage: juno install [--from <built JUNO>] [--claude-sdk <sdk.mjs> --claude <claude program>] [--add-anchor <key.pub>]\n";

/** The copy of JUNO this program runs from (its `dist/runner/src` is two folders under it). */
export function ownCode(): string {
  return fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, "");
}

export function runInstallCli(args: readonly string[], io: InstallIo = systemInstallIo()): Promise<number> {
  let from = ownCode();
  let claudeSdk: string | undefined;
  let claude: string | undefined;
  let addAnchor: string | undefined;
  for (let at = 0; at < args.length; at += 2) {
    const value = args[at + 1];
    if (value === undefined) return (io.err(USAGE), Promise.resolve(2));
    if (args[at] === "--from") from = value;
    else if (args[at] === "--claude-sdk") claudeSdk = value;
    else if (args[at] === "--claude") claude = value;
    else if (args[at] === "--add-anchor") addAnchor = value;
    else return (io.err(USAGE), Promise.resolve(2));
  }
  return install({ from, ...(claudeSdk === undefined ? {} : { claudeSdk }), ...(claude === undefined ? {} : { claude }), ...(addAnchor === undefined ? {} : { addAnchor }) }, io);
}

