import { generateKeyPairSync } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readConfigFile } from "../../config/src/index.js";
import { sshPublicKeyBlob } from "../../enforcement/src/index.js";
import { serviceRegistry } from "../../mediated/src/index.js";
import { currentApproval } from "../../service/src/index.js";
import { type InstallIo, install, launcherUnit, serviceUnit } from "../src/install.js";
import { INSTALL_LAYOUT as L } from "../src/layout.js";

/**
 * Phase 1 Increment 1.8 item 1 (D-552): `juno install` on a machine of its own (a folder standing for `/`), every
 * program it runs recorded and answered as the machine would. It proves the plan: what it refuses before it starts, the
 * order (the service stopped before its code is touched, started only once the new code is in place), what it writes,
 * and that the operator's journal, keys and grants are never removed or changed, on a fresh machine and on the
 * existing 68c7fa8 install.
 */

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
let root: string;
let ran: string[];
let accounts: Map<string, { uid: number; gid: number; home: string }>;
let groups: Set<string>;
let smokeCode: number;

const at = (absolute: string): string => join(root, absolute);
function put(absolute: string, text: string, mode = 0o644): void {
  mkdirSync(dirname(at(absolute)), { recursive: true });
  writeFileSync(at(absolute), text, { mode });
}
const read = (absolute: string): string => readFileSync(at(absolute), "utf8");

function io(uid = 0): InstallIo {
  return {
    uid,
    path: at,
    account: (name) => accounts.get(name) ?? null,
    // The test's files stand for root's: the test made them, as the operator's sudo would (CI runs as an ordinary user).
    owned: (path) => {
      const facts = statSync(at(path), { throwIfNoEntry: false });
      return facts === undefined ? null : { uid: facts.uid === process.getuid?.() ? 0 : facts.uid, mode: facts.mode };
    },
    waitFor: () => Promise.resolve(true),
    out: () => undefined,
    err: (text) => ran.push(`ERR ${text}`),
    run: (given, givenArgv) => {
      ran.push([given, ...givenArgv].join(" "));
      // `env PATH=… program …`: the program, run with node's folder on its PATH.
      const viaEnv = given === "/usr/bin/env" && givenArgv[0]?.startsWith("PATH=") === true;
      const program = viaEnv ? (givenArgv[1] ?? "") : given;
      const argv = viaEnv ? givenArgv.slice(2) : givenArgv;
      const ok = { code: 0, stdout: "", stderr: "" };
      switch (program) {
        case "/usr/bin/install":
          mkdirSync(argv.at(-1) ?? "", { recursive: true });
          return Promise.resolve(ok);
        case "/usr/bin/getent":
          return Promise.resolve({ ...ok, code: groups.has(argv[1] ?? "") ? 0 : 2 });
        case "/usr/sbin/groupadd":
          groups.add(argv.at(-1) ?? "");
          return Promise.resolve(ok);
        case "/usr/sbin/useradd": {
          const name = argv.at(-1) ?? "";
          const home = argv.includes("--home-dir") ? (argv[argv.indexOf("--home-dir") + 1] ?? "") : `/home/${name}`;
          accounts.set(name, { uid: 1001 + accounts.size, gid: 1001 + accounts.size, home });
          return Promise.resolve(ok);
        }
        case join(dirname(L.node), "npm"):
          put(join(L.openCodePrefix, "bin", "opencode"), "#!/bin/sh\n", 0o755);
          return Promise.resolve(ok);
        case join(L.openCodePrefix, "bin", "opencode"):
          return Promise.resolve({ ...ok, stdout: "2.5.1\n" });
        case "/usr/sbin/runuser": {
          if (argv.includes("smoke")) return Promise.resolve({ code: smokeCode, stdout: "juno smoke: PASSED\n", stderr: "" });
          // What the account does with its own powers: make a folder, copy a staged file in, read a file back.
          const [program, ...rest] = argv.slice(argv.indexOf("--") + 1);
          if (program === "/usr/bin/install" && rest[0] === "-d") mkdirSync(rest.at(-1) ?? "", { recursive: true });
          if (program === "/usr/bin/install" && rest.includes("-T")) {
            const [source, target] = rest.slice(-2);
            cpSync(source ?? "", target ?? "");
            chmodSync(target ?? "", Number.parseInt(rest[rest.indexOf("-m") + 1] ?? "0", 8));
          }
          if (program === "/usr/bin/cat") {
            const file = rest.at(-1) ?? "";
            return Promise.resolve(existsSync(file) ? { ...ok, stdout: readFileSync(file, "utf8") } : { code: 1, stdout: "", stderr: "no such file" });
          }
          return Promise.resolve(ok);
        }
        default:
          return Promise.resolve(ok);
      }
    },
  };
}

/** What every machine has before `juno install`: the prerequisites, and the new build in /opt/juno.next. */
function prerequisites(): void {
  for (const folder of ["/run/systemd/system"]) mkdirSync(at(folder), { recursive: true });
  put(L.node, "", 0o755);
  put("/usr/bin/dockerd-rootless-setuptool.sh", "", 0o755);
  put("/usr/bin/setfacl", "", 0o755);
  put(L.operatorKey, "ssh-ed25519 AAAA operator\n", 0o444);
  put(L.anchorPin, "{}\n");
  put("/opt/juno.next/dist/build-manifest.json", "{}\n");
  put("/opt/juno.next/dist/open/src/engine.js", 'export const OPENCODE_VERSION = "2.5.1";\n');
  put("/opt/juno.next/containers/docker-compose.yml", "services: {}\n");
  mkdirSync(at("/opt/juno.next/docs/examples"), { recursive: true });
  cpSync(join(ROOT, "docs", "examples", "juno-hook.service"), at("/opt/juno.next/docs/examples/juno-hook.service"));
}

/** The operator's machine as 68c7fa8's guide left it: accounts, his state, his own change to the unit. */
function existingInstall(tools = true): void {
  groups.add(L.hookGroup);
  accounts.set(L.runner, { uid: 1001, gid: 1001, home: "/home/juno-runner" });
  accounts.set(L.agent, { uid: 1002, gid: 1002, home: "/home/juno-agent" });
  if (tools) accounts.set(L.extension, { uid: 1003, gid: 1003, home: L.extensionHome });
  put("/opt/juno/dist/build-manifest.json", '{"old":true}\n');
  put("/opt/juno/docs/examples/juno-hook.service", readFileSync(join(ROOT, "docs", "examples", "juno-hook.service"), "utf8"));
  put("/opt/juno/containers/docker-compose.yml", "services: {}\n");
  put(join(L.journal, "runner.lock.pipe"), "");
  put(join("/var/lib/juno-runner/journal-2", "trajectory"), "the operator's journal\n", 0o600);
  put(join(L.grants, "grant-operator-first.json"), '{"signed":true}\n', 0o600);
  put(join(L.journalKey, "journal-key.pem"), "a key\n", 0o600);
  put(join(L.anchors, "HEAD"), "ref\n");
  put(join(L.checkpoints, "abc"), "content\n");
  put(L.serviceUnit, readFileSync(join(ROOT, "docs", "examples", "juno-hook.service"), "utf8").replace("--journal /var/lib/juno-runner/journal ", "--journal /var/lib/juno-runner/journal-2 "));
  put(L.terminalSettings, '{ "schema": 1, "socket": "/somewhere/else.sock" }\n');
  put(L.models, '{ "schema": 1, "models": { "claude-sdk/claude": { "says": "mine", "ceiling": "internal" } } }\n');
  put("/home/juno-runner/.config/systemd/user/docker.service", "");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "juno-install-"));
  ran = [];
  accounts = new Map();
  groups = new Set();
  smokeCode = 0;
  prerequisites();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const index = (pattern: RegExp): number => ran.findIndex((line) => pattern.test(line));

describe("Increment 1.8 item 1: juno install upgrades the existing install in place (D-552)", () => {
  // proves item 1 ("It must upgrade the existing 68c7fa8 install"; "the operator's existing journal, keys and grants,
  // upgraded in place, never deleted"): every file of his state is as it was; the old code is kept beside the new
  it("keeps the journal, keys, grants, anchors and checkpoints, and his own journal folder in the unit", async () => {
    existingInstall();
    const before = ["/var/lib/juno-runner/journal-2/trajectory", join(L.grants, "grant-operator-first.json"), join(L.journalKey, "journal-key.pem"), join(L.anchors, "HEAD"), join(L.checkpoints, "abc"), L.models, L.terminalSettings].map((path) => [path, read(path)] as const);
    expect(await install({ from: "/opt/juno.next" }, io()), ran.join("\n")).toBe(0);
    for (const [path, text] of before) expect(read(path), path).toBe(text);
    expect(read("/opt/juno/dist/build-manifest.json")).toBe("{}\n");
    expect(read("/opt/juno.previous/dist/build-manifest.json")).toBe('{"old":true}\n');
    expect(existsSync(at("/opt/juno.next"))).toBe(false);
    // Nothing is removed by a program: no rm, and no useradd (the accounts are there).
    expect(ran.filter((line) => /^\/usr\/bin\/rm |^\/bin\/rm |useradd|userdel|groupdel/.test(line))).toEqual([]);
    const unit = read(L.serviceUnit);
    expect(unit).toContain("--journal /var/lib/juno-runner/journal-2 ");
    expect(unit).toContain(`--api ${L.apiSocket} --engines ${L.engines} --models ${L.models}`);
  });

  // proves D-244 and D-552: the service is stopped and disabled before its code is touched, started only after the new
  // code is in place and checked; the smoke check is the last step
  it("stops the service before the code changes and starts it after, then runs the smoke check", async () => {
    existingInstall();
    expect(await install({ from: "/opt/juno.next" }, io())).toBe(0);
    const stop = index(/systemctl --user -M juno-runner@ stop juno-hook\.service/);
    const disable = index(/systemctl --user -M juno-runner@ disable juno-hook\.service/);
    const checkNew = index(new RegExp(`node ${at("/opt/juno/dist/runner/src/juno-build-check.js")}`.replaceAll("/", "\\/")));
    const start = index(/systemctl --user -M juno-runner@ start juno-hook\.service/);
    const smoke = index(/runuser -u juno-runner .* smoke$/);
    expect(stop).toBeGreaterThanOrEqual(0);
    expect([stop < disable, disable < checkNew, checkNew < start, start < smoke]).toEqual([true, true, true, true]);
    expect(smoke).toBe(ran.length - 1);
  });

  // proves D-551, D-552 and R2: the engines file names OpenCode at its pin and the agent account's uid; the launcher
  // runs as the agent account with OpenCode in its root-owned list; OpenCode is installed root's at its pin
  it("installs OpenCode at its pin and writes the engines file and the launcher for the agent account", async () => {
    existingInstall();
    expect(await install({ from: "/opt/juno.next" }, io())).toBe(0);
    expect(ran).toContainEqual(expect.stringMatching(/npm install --global --prefix .*\/opt\/opencode --no-fund --no-audit @opencode\/cli@2\.5\.1$/));
    const engines = JSON.parse(read(L.engines).split("\n").slice(1).join("\n")) as Record<string, unknown>;
    expect(engines).toEqual({ schema: 1, launcher: { socket: L.launcherSocket, account: 1002 }, exchange: L.exchange, scratch: "/run/user/1001", engines: { open: { program: "/opt/opencode/bin/opencode", providers: L.providers } } });
    expect(JSON.parse(read(L.launcherConfig))).toEqual({ socket: L.launcherSocket, homes: L.agentHomes, account_home: L.agentHome, programs: ["/opt/opencode/bin/opencode"] });
    expect(read(L.launcherUnit)).toBe(launcherUnit());
    expect(launcherUnit()).toMatch(/^User=juno-agent$/m);
    // A second run finds OpenCode at its pin and does not install it again.
    ran = [];
    expect(await install({ from: "/opt/juno" }, io())).toBe(0);
    expect(ran.filter((line) => line.includes("npm install"))).toEqual([]);
  });

  // proves item 1 (Claude Agent SDK from the operator's install path, R1): both paths go to the engines file and the
  // launcher's list; a path that others could change is refused before anything is done
  it("adds the operator's Claude Agent SDK when he names it, and refuses one others could change", async () => {
    existingInstall();
    put("/opt/claude-agent-sdk/sdk.mjs", "export function query() {}\n", 0o644);
    put("/opt/claude-agent-sdk/cli.js", "", 0o755);
    expect(await install({ from: "/opt/juno.next", claudeSdk: "/opt/claude-agent-sdk/sdk.mjs", claude: "/opt/claude-agent-sdk/cli.js" }, io())).toBe(0);
    expect(read(L.engines)).toContain('"claude-sdk": {\n      "sdk": "/opt/claude-agent-sdk/sdk.mjs",\n      "program": "/opt/claude-agent-sdk/cli.js"');
    expect(JSON.parse(read(L.launcherConfig))).toMatchObject({ programs: ["/opt/opencode/bin/opencode", "/opt/claude-agent-sdk/cli.js"] });
    chmodSync(at("/opt/claude-agent-sdk/cli.js"), 0o775);
    ran = [];
    expect(await install({ from: "/opt/juno", claudeSdk: "/opt/claude-agent-sdk/sdk.mjs", claude: "/opt/claude-agent-sdk/cli.js" }, io())).toBe(1);
    expect(ran.join("\n")).toMatch(/must be root's and writable by nobody else/);
    expect(ran.filter((line) => !line.startsWith("ERR") && !line.includes("juno-build-check"))).toEqual([]);
  });
});

describe("Phase 2 Increment 2.4 item 8: the tool servers' own account (P2-R4)", () => {
  // proves item 8 on an upgrade and P2-R4: the account is made in no other group, with no login; it has its own launcher
  // with node and python alone in its list, and may not enter the workspace
  it("makes juno-extension and its launcher on an upgrade, and names them in the engines file", async () => {
    existingInstall(false);
    put("/opt/juno.next/dist/mediated/src/tool-door.js", "");
    put(L.python, "", 0o755);
    expect(await install({ from: "/opt/juno.next" }, io()), ran.join("\n")).toBe(0);
    expect(ran).toContain("/usr/sbin/useradd --create-home --home-dir /home/juno-extension --user-group --shell /usr/sbin/nologin juno-extension");
    expect(ran).toContain("/usr/sbin/usermod -G  juno-extension");
    expect(ran).toContain("/usr/bin/passwd -l juno-extension");
    expect(ran).toContain(`/usr/sbin/runuser -u juno-agent -- /usr/bin/setfacl -m u:juno-extension:--- ${at(L.workspace)}`);
    const { servers, launcher } = JSON.parse(read(L.engines).split("\n").slice(1).join("\n")) as { servers: { account: number; socket: string }; launcher: { account: number } };
    expect(servers).toEqual({ socket: L.extensionLauncherSocket, account: accounts.get(L.extension)?.uid, programs: { node: L.node, python3: L.python } });
    expect(servers.account).not.toBe(launcher.account);
    expect(JSON.parse(read(L.extensionLauncherConfig))).toEqual({ socket: L.extensionLauncherSocket, homes: L.extensionHomes, account_home: L.extensionHome, programs: [L.node, L.python] });
    expect(read(L.extensionLauncherUnit)).toMatch(/^User=juno-extension$/m);
    expect(read(L.extensionLauncherUnit)).toMatch(/^NoNewPrivileges=yes$/m);
    expect(ran).toContain("/usr/bin/systemctl restart juno-extension-launcher.service");
    // A second run makes no second account.
    ran = [];
    expect(await install({ from: "/opt/juno" }, io())).toBe(0);
    expect(ran.filter((line) => line.includes("useradd"))).toEqual([]);
  });
});

describe("Increment 1.12 item 5: JUNO Setup's install keeps what is set up (D-578, D-573)", () => {
  // proves D-578 (the field fix): an upgrade run without --claude-sdk keeps Claude through the SDK as configured
  it("keeps Claude through the SDK on an upgrade that does not name it", async () => {
    existingInstall();
    put("/opt/claude-agent-sdk/sdk.mjs", "export function query() {}\n", 0o644);
    put("/opt/claude-code/bin/claude", "", 0o755);
    expect(await install({ from: "/opt/juno.next", claudeSdk: "/opt/claude-agent-sdk/sdk.mjs", claude: "/opt/claude-code/bin/claude" }, io())).toBe(0);
    put("/opt/juno.next/dist/build-manifest.json", "{}\n");
    put("/opt/juno.next/dist/open/src/engine.js", 'export const OPENCODE_VERSION = "2.5.1";\n');
    put("/opt/juno.next/containers/docker-compose.yml", "services: {}\n");
    cpSync(join(ROOT, "docs", "examples", "juno-hook.service"), at("/opt/juno.next/docs/examples/juno-hook.service"));
    expect(await install({ from: "/opt/juno.next" }, io())).toBe(0);
    const engines = JSON.parse(read(L.engines).split("\n").slice(1).join("\n")) as { engines: Record<string, unknown> };
    expect(engines.engines["claude-sdk"]).toEqual({ sdk: "/opt/claude-agent-sdk/sdk.mjs", program: "/opt/claude-code/bin/claude" });
    expect(JSON.parse(read(L.launcherConfig))).toMatchObject({ programs: ["/opt/opencode/bin/opencode", "/opt/claude-code/bin/claude"] });
    // Once Claude Code is gone (or others could change it), the upgrade no longer names it.
    chmodSync(at("/opt/claude-code/bin/claude"), 0o777);
    expect(await install({ from: "/opt/juno" }, io())).toBe(0);
    expect((JSON.parse(read(L.engines).split("\n").slice(1).join("\n")) as { engines: Record<string, unknown> }).engines["claude-sdk"]).toBeUndefined();
  });

  // proves D-573: the Windows Hello key joins the trust anchor, the first key stays, and a second run adds nothing
  it("adds the Windows Hello key to the trust anchor, keeping the first key", async () => {
    existingInstall();
    const hello = `ssh-rsa ${sshPublicKeyBlob(generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey).toString("base64")} JUNO Windows Hello`;
    put("/opt/juno-setup/hello.pub", `${hello}\n`);
    expect(await install({ from: "/opt/juno.next", addAnchor: "/opt/juno-setup/hello.pub" }, io())).toBe(0);
    expect(read(L.operatorKey)).toBe(`ssh-ed25519 AAAA operator\n${hello}\n`);
    expect(await install({ from: "/opt/juno", addAnchor: "/opt/juno-setup/hello.pub" }, io())).toBe(0);
    expect(read(L.operatorKey)).toBe(`ssh-ed25519 AAAA operator\n${hello}\n`);
    // Anything but one public key JUNO trusts is refused, and the anchor is left as it was.
    put("/opt/juno-setup/bad.pub", `ssh-rsa ${sshPublicKeyBlob(generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey).toString("base64")}\n`);
    ran = [];
    expect(await install({ from: "/opt/juno", addAnchor: "/opt/juno-setup/bad.pub" }, io())).toBe(1);
    expect(ran.join("\n")).toContain("is not a public key JUNO trusts");
    expect(read(L.operatorKey)).toBe(`ssh-ed25519 AAAA operator\n${hello}\n`);
  });

  // proves D-586: the key JUNO Setup set up last is the anchor's last line, the current method; a switch either way keeps
  // every key; and the operator's settings file is made once, given to the service, and never changed (D-584)
  it("makes the key set up last the current one, and keeps the operator's settings", async () => {
    const line = (name: string): string => `ssh-rsa ${sshPublicKeyBlob(generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey).toString("base64")} ${name}`;
    const [hello, device] = [line("JUNO Windows Hello"), line("JUNO device key")];
    put("/opt/juno-setup/hello.pub", `${hello}\n`);
    put("/opt/juno-setup/device.pub", `${device}\n`);
    expect(await install({ from: "/opt/juno.next", addAnchor: "/opt/juno-setup/device.pub" }, io())).toBe(0);
    expect(currentApproval(read(L.operatorKey))).toBe("device");
    expect(readConfigFile(at(L.operatorConfig), "operator", serviceRegistry([]))).toMatchObject({ ok: true, input: { values: {} } });
    expect(read(L.serviceUnit)).toContain(` --config ${L.operatorConfig}`);
    put(L.operatorConfig, '{ "schema": 1, "parameters": { "approval.method": "hello" } }\n');
    expect(await install({ from: "/opt/juno", addAnchor: "/opt/juno-setup/hello.pub" }, io())).toBe(0);
    expect(read(L.operatorKey)).toBe(`ssh-ed25519 AAAA operator\n${device}\n${hello}\n`);
    expect(await install({ from: "/opt/juno", addAnchor: "/opt/juno-setup/device.pub" }, io())).toBe(0);
    expect(read(L.operatorKey)).toBe(`ssh-ed25519 AAAA operator\n${hello}\n${device}\n`);
    expect(read(L.operatorConfig)).toContain('"approval.method": "hello"');
  });

  // proves item 2: on a PC with no USB key, the Windows Hello key alone is enough to install
  it("installs with only the Windows Hello key as the trust anchor", async () => {
    rmSync(at(L.operatorKey));
    const hello = `ssh-rsa ${sshPublicKeyBlob(generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey).toString("base64")} JUNO Windows Hello`;
    put("/opt/juno-setup/hello.pub", `${hello}\n`);
    expect(await install({ from: "/opt/juno.next" }, io())).toBe(1);
    put("/opt/juno.next/dist/build-manifest.json", "{}\n");
    expect(await install({ from: "/opt/juno.next", addAnchor: "/opt/juno-setup/hello.pub" }, io())).toBe(0);
    expect(read(L.operatorKey)).toBe(`${hello}\n`);
  });
});

describe("Increment 1.8 item 1: root never acts inside the service account's folders (D-226, D-555)", () => {
  // proves D-555 (review round 1 of PR #116): every program run as root names no path inside a folder juno-runner owns
  // (its state folder's contents, its home); those folders and files are made, copied and read as juno-runner
  it("makes, writes and reads what is the service account's as that account", async () => {
    existingInstall();
    expect(await install({ from: "/opt/juno.next" }, io()), ran.join("\n")).toBe(0);
    const runnerOwned = [`${at(L.state)}/`, `${at("/home/juno-runner")}/`];
    const asRoot = ran.filter((line) => !line.startsWith("/usr/sbin/runuser ") && !line.startsWith("ERR"));
    expect(asRoot.filter((line) => runnerOwned.some((inside) => line.includes(inside)))).toEqual([]);
    for (const path of [L.grants, L.checkpoints, L.providerKeys, dirname(L.serviceUnit)]) expect(ran, path).toContainEqual(expect.stringMatching(new RegExp(`^/usr/sbin/runuser -u juno-runner -- /usr/bin/install -d -m 07[05]{2} ${at(path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)));
    expect(ran).toContainEqual(expect.stringMatching(/^\/usr\/sbin\/runuser -u juno-runner -- \/usr\/bin\/install -m 0644 -T \S+ \S+juno-hook\.service$/));
    expect(ran).toContainEqual(`/usr/sbin/runuser -u juno-runner -- /usr/bin/cat -- ${at(L.serviceUnit)}`);
  });

  // proves D-555: root writes its own files only in a folder root owns; one that is not root's is refused, unwritten
  it("refuses to write root's files in a folder that is not root's", async () => {
    existingInstall();
    const base = io();
    const before = read(L.operatorKey);
    expect(await install({ from: "/opt/juno.next" }, { ...base, owned: (path) => (path === L.etc ? { uid: 1001, mode: 0o40755 } : base.owned(path)) })).toBe(1);
    expect(ran.join("\n")).toMatch(/\/etc\/juno is not root's, so JUNO does not write/);
    expect(read(L.operatorKey)).toBe(before);
  });

  // proves review round 1 of PR #116 (non-blocking item 1): an install that stops after the service was stopped starts it again
  it("starts JUNO's service again when the upgrade stops part way", async () => {
    existingInstall();
    const base = io();
    const failing: InstallIo = { ...base, run: (program, argv) => (argv.includes("compose") ? (ran.push([program, ...argv].join(" ")), Promise.resolve({ code: 1, stdout: "", stderr: "no docker" })) : base.run(program, argv)) };
    expect(await install({ from: "/opt/juno.next" }, failing)).toBe(1);
    const stop = index(/systemctl --user -M juno-runner@ stop juno-hook\.service/);
    const start = index(/systemctl --user -M juno-runner@ start juno-hook\.service/);
    expect(stop).toBeGreaterThanOrEqual(0);
    expect(start).toBeGreaterThan(stop);
    expect(ran.join("\n")).toMatch(/JUNO's service was started again as it was/);
  });
});

describe("Increment 1.8 item 1: a step back to the copy before (D-552)", () => {
  // proves D-552: installing from /opt/juno.previous puts it back in /opt/juno and keeps the newer copy as the previous
  it("swaps the copy before back in, losing neither", async () => {
    existingInstall();
    expect(await install({ from: "/opt/juno.next" }, io())).toBe(0);
    expect(await install({ from: "/opt/juno.previous" }, io())).toBe(0);
    expect(read("/opt/juno/dist/build-manifest.json")).toBe('{"old":true}\n');
    expect(read("/opt/juno.previous/dist/build-manifest.json")).toBe("{}\n");
  });
});

describe("Increment 1.8 item 1: juno install on a fresh machine (D-552)", () => {
  // proves item 1 ("sets up ... the accounts"): the group and both accounts are made, the agent account in the hook
  // group, both locked; the folders are made; the terminal app is pointed at the Service API
  it("makes the accounts and folders, and points the terminal app at the service", async () => {
    expect(await install({ from: "/opt/juno.next" }, io()), ran.join("\n")).toBe(0);
    expect(ran).toEqual(expect.arrayContaining(["/usr/sbin/groupadd --system juno-hook", "/usr/sbin/useradd --create-home --user-group --shell /bin/bash juno-runner", "/usr/sbin/useradd --create-home --home-dir /home/juno-agent --user-group --shell /bin/bash juno-agent", "/usr/sbin/usermod -aG juno-hook juno-agent", "/usr/bin/passwd -l juno-agent", "/usr/bin/loginctl enable-linger juno-runner"]));
    for (const folder of [L.state, L.grants, L.checkpoints, L.providerKeys, L.hookFolder, L.exchange, L.extensions, L.agentHomes, L.workspace]) expect(existsSync(at(folder)), folder).toBe(true);
    expect(JSON.parse(read(L.terminalSettings))).toEqual({ schema: 1, socket: L.apiSocket });
    expect(read(L.command)).toContain(`exec ${L.node} /opt/juno/dist/runner/src/juno.js "$@"`);
    expect(ran).toContainEqual(expect.stringMatching(/dockerd-rootless-setuptool\.sh install$/));
  });
});

describe("Increment 1.8 item 1: what juno install refuses (D-552)", () => {
  // proves D-552: not root, or a prerequisite missing, refuses before anything is done, naming the guide's part
  it("refuses without root, and without the operator's key, before it changes anything", async () => {
    expect(await install({ from: "/opt/juno.next" }, io(1000))).toBe(1);
    expect(ran.join("\n")).toMatch(/run it as root/);
    ran = [];
    rmSync(at(L.operatorKey));
    expect(await install({ from: "/opt/juno.next" }, io())).toBe(1);
    expect(ran.join("\n")).toMatch(/your grant-signing key's public half in \/etc\/juno \(JUNO Setup puts your approval key there\)/);
    expect(ran.filter((line) => !line.startsWith("ERR"))).toEqual([]);
  });

  // proves D-553: a failed smoke check fails the install, and says the journal is untouched
  it("fails when the smoke check fails", async () => {
    existingInstall();
    smokeCode = 1;
    expect(await install({ from: "/opt/juno.next" }, io())).toBe(1);
    expect(ran.join("\n")).toMatch(/the smoke check failed/);
  });

  // proves D-552: the service's unit is the shipped example with the Service API, the engines and the catalogue added
  it("writes the service's unit from the shipped example", () => {
    const template = readFileSync(join(ROOT, "docs", "examples", "juno-hook.service"), "utf8");
    const unit = serviceUnit(template, null);
    expect(unit.split("\n").filter((line, number) => line !== template.split("\n")[number])).toEqual([expect.stringMatching(/^ExecStart=.* --api \/var\/lib\/juno-runner\/api\.sock --engines \/etc\/juno\/engines\.jsonc --models \/var\/lib\/juno-runner\/models\.jsonc --config \/etc\/juno\/operator\.jsonc --extensions \/var\/lib\/juno-extensions$/)]);
  });
});

describe("Increment 1.8 item 3: the Windows launcher (D-552)", () => {
  // proves item 3: juno.cmd opens Windows Terminal into WSL running the installed `juno`, as the service's account, in
  // the workspace: the very paths and account `juno install` sets up (one layout, D-413)
  it("starts the installed juno as the service's account in the workspace", () => {
    const launcher = readFileSync(join(ROOT, "scripts", "windows", "juno.cmd"), "utf8");
    expect(launcher).toContain(`wt.exe new-tab --title JUNO wsl.exe -d %JUNO_DISTRO% -u ${L.runner} --cd ${L.workspace} --exec ${L.command} %*`);
    expect(launcher.split("\r\n").length).toBeGreaterThan(5);
    expect(launcher.replaceAll("\r\n", "")).not.toContain("\n");
  });
});
