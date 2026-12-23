import { execFile } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeOutbound } from "../../packages/registry/src/index.js";
import { HOOK_SERVICE_UNIT, junoEntry } from "../../packages/journal/src/index.js";
import { ANCHOR_COPY_RETRY_SECONDS, GrantStore } from "../../packages/enforcement/src/index.js";
import { TEST_ANCHOR, signed } from "../../packages/enforcement/test/test-keys.js";

/**
 * The operator's rulings of 2026-11-13 for the setup guide (DECISIONS.md D-214; built as D-216), proven against the
 * guide's own text: each test first asserts the guide says the exact command, then runs it (or its git part) for real.
 * The PowerShell lines cannot run here; their git commands are the same on Windows and are run as written.
 */

const guide = readFileSync(new URL("../../docs/operator-setup.md", import.meta.url), "utf8");
const GIT = "/usr/bin/git";

async function run(file: string, args: readonly string[]): Promise<string> {
  const result = await executeOutbound({ file, args: [...args] });
  if (result.exitCode !== 0) throw new Error(`${file} ${args.join(" ")}: ${result.stderr.toString("utf8")}`);
  return result.stdout.toString("utf8");
}

/**
 * The guide's `cmd /c "wsl ... dd of=<target> status=none < <source>"` copy: dd reads the file on its standard input.
 * Here dd writes to its standard output, which is stored as the target, so no argument is built from a path (rule 8).
 */
function ddFrom(source: string, target: string): Promise<number> {
  return new Promise((resolve) => {
    const child = execFile("/usr/bin/dd", ["status=none"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      if (error === null) writeFileSync(target, stdout);
      resolve(error === null ? 0 : typeof error.code === "number" ? error.code : 1);
    });
    if (child.stdin === null) throw new Error("dd has no standard input");
    createReadStream(source).pipe(child.stdin);
  });
}

describe("D-214 item 1: JUNO reaches WSL as a bundle of the exact commit, never by a second sign-in", () => {
  let dir: string;
  let upstream: string;
  let wanted: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "juno-bundle-"));
    // A stand-in for the private repository: three commits; the director gives the operator the middle one.
    upstream = join(dir, "juno-upstream");
    await run(GIT, ["-c", "init.defaultBranch=main", "init", "--quiet", upstream]);
    for (const n of [1, 2, 3]) {
      writeFileSync(join(upstream, "file.txt"), `version ${String(n)}\n`);
      await run(GIT, ["-C", upstream, "add", "file.txt"]);
      await run(GIT, ["-C", upstream, "-c", "user.name=o", "-c", "user.email=o@o", "commit", "--quiet", "-m", `commit ${String(n)}`]);
    }
    wanted = (await run(GIT, ["-C", upstream, "rev-parse", "HEAD~1"])).trim();
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // proves D-214 item 1: the guide's Part A and Part E steps 11 and 12 are these commands, and no step clones the
  // private repository from inside WSL
  it("is what the guide tells the operator to do", () => {
    for (const line of [
      "git clone https://github.com/khashayarjavi/juno.git $env:USERPROFILE\\juno",
      "git checkout --detach <commit>",
      "git rev-parse HEAD",
      "git bundle create $env:USERPROFILE\\juno.bundle HEAD",
      "wsl -d Ubuntu-24.04 -u root --exec /usr/bin/install -d -m 0755 /opt/juno-setup",
      'cmd /c "wsl -d Ubuntu-24.04 -u root --exec /usr/bin/dd of=/opt/juno-setup/juno.bundle status=none < %USERPROFILE%\\juno.bundle"',
      "wsl -d Ubuntu-24.04 -u root --exec /usr/bin/chmod 0444 /opt/juno-setup/juno.bundle",
      "git clone --quiet /opt/juno-setup/juno.bundle ~/juno",
      "git -C ~/juno rev-parse HEAD",
      "sudo git clone --quiet /opt/juno-setup/juno.bundle /opt/juno",
      "sudo git -C /opt/juno rev-parse HEAD",
    ]) {
      expect(guide, line).toContain(line);
    }
    // The only clone of the private repository is the Windows one; inside WSL nothing asks for a token.
    expect(guide.match(/git clone https:\/\/github\.com\/khashayarjavi\/juno\.git/g)).toHaveLength(1);
    expect(guide).not.toContain("git clone https://github.com/khashayarjavi/juno.git ~/juno");
    expect(guide).not.toContain("sudo git clone https://github.com/khashayarjavi/juno.git /opt/juno");
    // After each clone a check names the hash to compare with.
    expect(guide.match(/exactly the commit hash from Part A step 4/g)?.length).toBe(2);
  });

  // proves D-214 item 1 with the real git: the bundle carries exactly the commit checked out on Windows, a byte-for-byte
  // copy of it (dd from standard input, as the guide's copy line) clones twice, and both clones are at that commit with
  // a clean tree that is the commit's own content
  it("bundles the checked-out commit and clones it twice, each at that commit", async () => {
    const windows = join(dir, "windows-juno");
    await run(GIT, ["clone", "--quiet", upstream, windows]);
    await run(GIT, ["-C", windows, "checkout", "--quiet", "--detach", wanted]);
    expect((await run(GIT, ["-C", windows, "rev-parse", "HEAD"])).trim()).toBe(wanted);
    const bundle = join(dir, "juno.bundle");
    await run(GIT, ["-C", windows, "bundle", "create", bundle, "HEAD"]);

    const setup = join(dir, "opt", "juno-setup");
    mkdirSync(setup, { recursive: true, mode: 0o755 });
    const copied = join(setup, "juno.bundle");
    expect(await ddFrom(bundle, copied)).toBe(0);
    expect(readFileSync(copied).equals(readFileSync(bundle))).toBe(true);
    await run("/bin/chmod", ["0444", copied]);

    for (const target of [join(dir, "home", "juno"), join(dir, "opt", "juno")]) {
      await run(GIT, ["clone", "--quiet", copied, target]);
      expect((await run(GIT, ["-C", target, "rev-parse", "HEAD"])).trim(), target).toBe(wanted);
      expect(readFileSync(join(target, "file.txt"), "utf8"), target).toBe("version 2\n");
      expect((await run(GIT, ["-C", target, "status", "--porcelain"])).trim(), target).toBe("");
    }
    // The bundle holds the wanted commit and its history only: the later commit is not in it.
    const later = (await run(GIT, ["-C", upstream, "rev-parse", "HEAD"])).trim();
    const missing = await executeOutbound({ file: GIT, args: ["-C", join(dir, "opt", "juno"), "cat-file", "-e", `${later}^{commit}`] });
    expect(missing.exitCode).not.toBe(0);
  });

  // proves D-214 item 1: a bundle that was changed on the way is not cloned as if it were the commit (git checks every
  // object), so the hash check after a clone is never reached with other content
  it("refuses a bundle damaged on the way", async () => {
    const source = join(dir, "windows-juno");
    const bundle = join(dir, "damaged.bundle");
    await run(GIT, ["-C", source, "bundle", "create", bundle, "HEAD"]);
    const bytes = readFileSync(bundle);
    bytes[bytes.length - 30] = (bytes[bytes.length - 30] ?? 0) ^ 0xff;
    writeFileSync(bundle, bytes);
    const clone = await executeOutbound({ file: GIT, args: ["clone", "--quiet", bundle, join(dir, "damaged-clone")] });
    expect(clone.exitCode).not.toBe(0);
  });
});

describe("D-214 item 5: the date for a new grant after a torn write", () => {
  const COMMAND = "date -u +%Y-%m-%dT%H:%M:%S.000Z";
  const RECOVERY = "date -u +%Y-%m-%dT%H:%M:%SZ";
  function reason(epoch: string, issuedAt: string, now = new Date()): string {
    const store = new GrantStore(TEST_ANCHOR);
    store.add(signed({ id: "g", principal: "operator", capability_selector: { capabilities: ["fs.read"] }, resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" }, issuance: "preissued", issued_by: "operator", issued_at: issuedAt, expires_at: "2099-01-01T00:00:00Z", max_invocations: null, attenuation_parent: null, revoked_at: null }));
    store.restoreRecovery({ exhausted: [], recoveryEpoch: Date.parse(epoch) });
    const coverage = store.coverage({ principal: "operator", grants: ["g"] }, "fs.read", now);
    return coverage.covering.length === 1 ? "honoured" : (coverage.refused[0]?.reason ?? "none");
  }

  // proves D-214 item 5: the guide states the rule and gives one command, and no longer says "yesterday" there
  it("is what the guide tells the operator to do", () => {
    const section = guide.slice(guide.indexOf("**A power loss or a crash interrupted one journal write**"), guide.indexOf("- The service refuses to start saying `the anchor repository's history"));
    expect(section).toContain("**at or after the recovery epoch**");
    expect(section).toContain("**and in the past**");
    expect(section).toContain(COMMAND);
    expect(section).toContain("`issued_at`, to the time you copied in step 1");
    expect(section).not.toContain("yesterday's");
    // The service, and where the message appears.
    expect(section).toContain("systemctl --user status juno-hook.service --no-pager");
    expect(section).toContain("journalctl --user -u juno-hook.service --no-pager");
    // D-457 (restated, D-459): the gateway is a mode of the one service, so its repair is the service's line above;
    // `juno gateway serve` and its own terminal are gone.
    expect(section).not.toContain("juno gateway serve");
    expect(section).toContain("/var/lib/juno-runner/gateway-session.json");
    expect(section).toContain("--gateway-grant /var/lib/juno-runner/grants/grant-operator-2.json");
  });

  // proves D-214 item 5 with §3.2: the value the command prints is a grant time the contract accepts, and a grant issued
  // at it is honoured on the first journal (epoch 2020) and on a journal recovered just before (epoch printed earlier by
  // the manual recovery's command), at once and later; one issued yesterday is refused on the recovered journal
  it("prints a value honoured on the first journal and right after a manual recovery", async () => {
    const epoch = (await run("/usr/bin/date", ["-u", "+%Y-%m-%dT%H:%M:%SZ"])).trim();
    expect(guide).toContain(RECOVERY);
    const value = (await run("/usr/bin/date", ["-u", "+%Y-%m-%dT%H:%M:%S.000Z"])).trim();
    expect(value).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.000Z$/);
    // The value is in the past (or now) by the time a grant is used; the rule is at or after the epoch.
    expect(Date.parse(value)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(value)).toBeGreaterThanOrEqual(Date.parse(epoch));
    expect(reason("2020-01-01T00:00:00Z", value)).toBe("honoured");
    expect(reason(epoch, value)).toBe("honoured");
    expect(reason(epoch, value, new Date(Date.now() + 86_400_000))).toBe("honoured");
    const yesterday = `${new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)}T00:00:00.000Z`;
    expect(reason(epoch, yesterday)).toBe("issued_before_recovery");
    // A value ahead of the service's clock is refused until that time: why the guide prints it on the WSL side.
    expect(reason(epoch, new Date(Date.now() + 3_600_000).toISOString())).toBe("not_yet_issued");
  });
});

describe("D-214 item 2: the check that counts runs from the admin account", () => {
  // proves D-214 item 2 (D-211): the guide's Part G step 7 is run as the admin user, in a clean environment, using only
  // root's node and JUNO, on a fresh clone the admin user made and a journal copy root made into the admin's own folder
  it("is what the guide tells the operator to do", () => {
    const step = guide.slice(guide.indexOf("7. **Check the journal against what GitHub holds, from your admin account"), guide.indexOf("A session JUNO did not admit is denied every call."));
    for (const line of [
      "install -d -m 0700 ~/juno-check",
      "git clone --quiet https://github.com/<you>/juno-anchors.git ~/juno-check/anchors",
      "sudo cp -RP /var/lib/juno-runner/journal ~/juno-check/journal",
      "sudo cp -P /var/lib/juno-runner/journal-key/journal-key.pub.pem ~/juno-check/journal-key.pub.pem",
      'sudo chown -hR "$(id -un):$(id -gn)" ~/juno-check/journal ~/juno-check/journal-key.pub.pem',
      "env -i /opt/node22/bin/node /opt/juno/dist/runner/src/juno.js journal check --journal ~/juno-check/journal --anchors ~/juno-check/anchors --key ~/juno-check/journal-key.pub.pem <task id>",
    ]) {
      expect(step, line).toContain(line);
    }
    // The commands after stopping the service are the admin terminal's; nothing of the check is done as juno-runner.
    expect(step.indexOf("**admin terminal**")).toBeGreaterThan(step.indexOf("systemctl --user stop juno-hook.service"));
    expect(step).not.toContain("~/anchors-check");
    // D-217: the check reads the fresh clone's history, and the operator's check line requires it.
    expect(step).toContain('`"history": "checked"`');
    expect(step).not.toContain("--no-history");
    expect(step).not.toMatch(/git clone[^\n]*--depth/);
    expect(step).toContain("A check run as `juno-runner` does not count.");
  });
});

describe("D-214 items 3 and 4: the Windows account's rules, the signing key's window, and OpenSSH's version", () => {
  // proves D-214 item 3: the key is loaded from the backup only to sign and removed straight after, the guide no longer
  // claims the key never leaves the agent or that deleting the file removes it, and the box of rules comes first
  it("says what the operator must do and no longer claims more than holds", () => {
    expect(guide.indexOf("**Rules for your Windows account**")).toBeGreaterThan(0);
    expect(guide.indexOf("**Rules for your Windows account**")).toBeLessThan(guide.indexOf("## Part A"));
    expect(guide).not.toContain("never leaves Windows' key agent");
    expect(guide).not.toContain("Hand the key to the agent: `ssh-add $env:USERPROFILE\\.ssh\\juno_grant`");
    expect(guide).toContain("deleting the key file does **not** remove the key from this computer while the agent holds it");
    // Every signing in the guide is wrapped: loaded from the backup before, removed after, and the agent shown empty.
    const signings = guide.split("\n").filter((line) => line.includes("grant sign --ssh-key"));
    expect(signings.length).toBe(2);
    for (const marker of ["## Part C", "**A power loss or a crash interrupted one journal write**"]) {
      const from = guide.indexOf(marker);
      const sign = guide.indexOf("grant sign --ssh-key", from);
      const before = guide.lastIndexOf("ssh-add <backup path>", sign);
      const removed = guide.indexOf("ssh-add -D", sign);
      const empty = guide.indexOf("ssh-add -l", removed);
      expect(before, marker).toBeGreaterThan(from);
      expect(removed - sign, marker).toBeLessThan(400);
      expect(empty - removed, marker).toBeLessThan(40);
    }
    expect(guide).toContain("`ssh-add -l` prints `The agent has no identities.`, and `Test-Path $env:USERPROFILE\\.ssh\\juno_grant` prints `False`");
  });

  // proves D-214 item 4: Part A prints the OpenSSH version and names the minimum (D-216), with what to do when older
  it("checks OpenSSH's version in Part A", () => {
    const partA = guide.slice(guide.indexOf("## Part A"), guide.indexOf("## Part B"));
    expect(partA).toContain("ssh -V");
    expect(partA).toContain("**The version must be 8.2 or later**");
    expect(partA).toContain("If it is still older than 8.2, **stop**");
  });
});

describe("D-219: CI covers the operator's own Docker and login shell, and the guide checks for files others could change", () => {
  const setup = readFileSync(new URL("../../scripts/rootless/setup-root.sh", import.meta.url), "utf8");
  const workflow = readFileSync(new URL("../../.github/workflows/verify.yml", import.meta.url), "utf8");

  // proves D-219: the CI job that stands for the operator's machine installs exactly the Docker version the guide pins
  // (Part E step 3) and runs in the runner's login shell (steps 8 and 11), so issue #56's setup is in CI from now on
  it("installs in CI the Docker version the guide pins, and runs in the login shell", () => {
    const pinned = /^ {3}V=(\S+)$/m.exec(guide)?.[1];
    expect(pinned).toBe("5:29.9.2-1~ubuntu.24.04~noble");
    expect(setup).toContain(`APT_VERSION=${pinned ?? "missing"}`);
    expect(guide).toContain("sudo apt install -y docker-ce=$V docker-ce-cli=$V docker-ce-rootless-extras=$V containerd.io docker-buildx-plugin docker-compose-plugin");
    expect(setup).toContain('"docker-ce=$APT_VERSION" "docker-ce-cli=$APT_VERSION" "docker-ce-rootless-extras=$APT_VERSION"');
    expect(setup).toContain("containerd.io docker-buildx-plugin docker-compose-plugin");
    expect(setup).toContain("systemctl disable --now docker.service docker.socket");
    expect(workflow).toContain("sudo bash scripts/rootless/setup-root.sh --docker-from-apt");
    expect(workflow).toContain("bash scripts/rootless/run-verify.sh --login-shell");
  });

  // proves D-219 in the guide: step 11 can be run again on a new commit, and step 12 checks every file and folder of
  // JUNO's root copy and of node for write access by anyone but root, as `juno hook check` will
  it("lets step 11 be run again and checks every file of the root copy in step 12", () => {
    const partE = guide.slice(guide.indexOf("## Part E"), guide.indexOf("## Part D"));
    expect(partE).toContain("remove it first with `rm -rf ~/juno`");
    expect(partE).toContain("find /opt/juno /opt/node22 ! -type l -perm /022 -print");
    expect(partE.indexOf("find /opt/juno /opt/node22")).toBeGreaterThan(partE.indexOf("sudo env PATH=/opt/node22/bin:$PATH make build"));
  });
});

describe("the guide after the field report of the first real install (issue #59; D-222)", () => {
  const part = (start: string, end: string): string => guide.slice(guide.indexOf(start), guide.indexOf(end, guide.indexOf(start)));

  // proves D-222 finding 1: GitHub's host key is taken without ssh-keyscan, seen first with strict checking against an
  // empty known-hosts file, and compared in full with api.github.com/meta, then checked by ssh against the pinned key
  it("pins GitHub's host key by a full comparison, never by ssh-keyscan or a banner", () => {
    const step = part("7. **Pin the repository where", "**Check:** step 5's");
    expect(step).not.toMatch(/^\s*ssh-keyscan/m);
    expect(step).toContain("-o StrictHostKeyChecking=yes -o UserKnownHostsFile=/dev/null");
    expect(step).toContain("Host key verification failed.");
    expect(step).toContain("curl -fsS https://api.github.com/meta -o meta.json");
    expect(step).toContain('cmp offered.txt published.txt && echo "the same key"');
    expect(step).toContain("-o StrictHostKeyChecking=yes -o UserKnownHostsFile=/etc/juno/anchors_known_hosts");
    expect(guide).not.toContain("babeld");
  });

  // proves D-241 ruling 1 (D-242): Part E step 12's Check reads the workspace disk's features from its superblock with
  // dumpe2fs, as root, and stops on casefold; Part G step 4's check names what the real check prints on success
  it("has you read the casefold feature from the superblock, and juno hook check confirm it", () => {
    const step = part("12. **A root-owned copy of JUNO", "13. **Put your public key");
    expect(step).toContain("findmnt -no SOURCE --target /srv/juno-work");
    expect(step).toContain(`sudo dumpe2fs -h "$(findmnt -no SOURCE --target /srv/juno-work)" | grep '^Filesystem features'`);
    expect(step).toContain("the word `casefold` is **not** in it");
    const check = part("4. **Check the separation** (D-173).", "5. **Admit the session.**");
    expect(check).toContain("`Case folding is switched off for its whole file system`");
    expect(check).toContain("It must run with `sudo`");
  });

  // proves D-222's guide findings: the disk under WSL, landscape-client, the default user, the drive check, the access
  // list, Claude Code's own sign-in, one run per session, the standing need for GitHub, and the upgrade section
  it("says what the field report found", () => {
    expect(guide).toContain("`BusType` is `SATA`, `NVMe` or `SAS`");
    expect(guide).toContain("does **not** contain `Compressed`");
    expect(guide).toContain("sudo systemctl mask --now landscape-client.service");
    expect(guide).toContain("Set-ItemProperty $key.PSPath -Name DefaultUid -Value ([int]$uid)");
    expect(guide).toContain("findmnt -t drvfs,9p,virtiofs");
    expect(guide).not.toContain("`ls /mnt/c` prints `No such file or directory`;");
    expect(guide).toContain("sudo -u juno-agent setfacl -d -m u:juno-runner:rwx,u:juno-agent:rwx /srv/juno-work");
    expect(guide).toContain("sudo -u juno-agent setfacl -R -d -m u:juno-runner:rwx,u:juno-agent:rwx /srv/juno-work");
    expect(guide).toContain("run `claude auth login`");
    expect(guide).toContain("**Never copy Claude Code's credentials file");
    expect(guide).toContain("**One admitted session is one Claude Code run.**");
    expect(guide).toContain("**JUNO works without the internet (P3A-R7).**");
    expect(guide).toContain("checkpoint restore --journal /var/lib/juno-runner/journal --checkpoints /var/lib/juno-runner/checkpoints --workspace /srv/juno-work");
    const upgrade = part("## Upgrading JUNO to a new commit", "## When something goes wrong");
    for (const line of ["git bundle create $env:USERPROFILE\\juno.bundle HEAD", "systemctl --user stop juno-hook.service", "rm -rf ~/juno", "sudo rm -rf /opt/juno", "sudo git clone --quiet /opt/juno-setup/juno.bundle /opt/juno", "find /opt/juno /opt/node22 ! -type l -perm /022 -print", "systemctl --user start juno-hook.service"]) {
      expect(upgrade, line).toContain(line);
    }
    expect(upgrade).not.toMatch(/rm -rf \/var\/lib\/juno-runner|rm -rf \/etc\/juno/);
  });

  // proves D-226 (review round 4 of PR #60): no step runs a root command that changes anything under the workspace,
  // which the Claude Code user controls and could send through a link; every such step runs as juno-agent
  it("never has root change anything under the workspace", () => {
    const changing = /^\s*sudo\s+(?!-u juno-agent\b)(?:env\s+\S+\s+)?(setfacl|chmod|chown|chgrp|rm|mv|cp|tee|install|mkdir|touch|ln)\b/;
    const offending = guide.split("\n").filter((line) => changing.test(line) && /\/srv\/juno-work|<folder>/.test(line) && !/install -d -o juno-agent -g juno-agent -m 0755 \/srv\/juno-work$/.test(line.trim()));
    expect(offending).toEqual([]);
    expect(guide).toContain("sudo -u juno-agent chmod u-s,g-s,o-t <folder>");
    expect(guide).not.toContain("with `sudo chmod u-s,g-s,o-t");
  });

  // proves item 2 of 1.5-field: the example session file names a reversible workspace, with a comment saying what it does
  it("gives the example session a reversible workspace and says how to undo", () => {
    const example = JSON.parse(readFileSync(new URL("../../docs/examples/session.example.json", import.meta.url), "utf8")) as { comments: string[]; session: { reversible_workspaces?: string[] } };
    expect(example.session.reversible_workspaces).toEqual(["/work/project"]);
    expect(example.comments.some((line) => line.startsWith("reversible_workspaces:") && line.includes("juno checkpoint restore"))).toBe(true);
  });
});

describe("1.5-ops: the upgrade's order, the incomplete copy, the stale lock, and the runner's environment (D-243, D-244)", () => {
  const upgrade = guide.slice(guide.indexOf("## Upgrading JUNO to a new commit"), guide.indexOf("## When something goes wrong"));
  const at = (text: string): number => {
    const index = upgrade.indexOf(text);
    expect(index, text).toBeGreaterThan(-1);
    return index;
  };

  // proves 1.5-ops item 2: every Check passes as written. The service is stopped and disabled before /opt/juno is touched;
  // enabled and started only after the new copy is checked complete and the new service file is in place; the
  // separation check, which needs the running service, comes after the start
  it("orders the upgrade so every Check passes as written, and nothing starts on a half-built copy", () => {
    const disabled = at("systemctl --user disable juno-hook.service");
    expect(at("systemctl --user stop juno-hook.service")).toBeLessThan(disabled);
    expect(disabled).toBeLessThan(at("rm -rf ~/juno"));
    expect(disabled).toBeLessThan(at("sudo rm -rf /opt/juno"));
    const complete = at("/opt/node22/bin/node /opt/juno/dist/runner/src/juno-build-check.js");
    expect(at("sudo env PATH=/opt/node22/bin:$PATH make build")).toBeLessThan(complete);
    const unit = at("cp /opt/juno/docs/examples/juno-hook.service ~/.config/systemd/user/juno-hook.service");
    expect(complete).toBeLessThan(unit);
    expect(at("juno-clear-stale-lock")).toBeLessThan(unit);
    const enabled = at("systemctl --user enable juno-hook.service");
    expect(unit).toBeLessThan(enabled);
    const started = at("systemctl --user start juno-hook.service");
    expect(enabled).toBeLessThan(started);
    expect(started).toBeLessThan(at("Part G step 4's `hook check`"));
    // The steps are numbered 1 to 10, once each, in order.
    const numbers = [...upgrade.matchAll(/^(\d+)\. \*\*/gm)].map((match) => Number(match[1]));
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(upgrade).toContain("about 10 minutes on a 7200 rpm hard disk");
    expect(guide).toContain("It takes about 10 minutes on a 7200 rpm hard disk (as on your machine)");
  });

  // proves D-244: the service file refuses to start JUNO from a copy that is not a finished build, before JUNO runs
  it("has the service file check the build before JUNO starts", () => {
    const unit = readFileSync(new URL("../../docs/examples/juno-hook.service", import.meta.url), "utf8");
    const lines = unit.split("\n");
    const section = (name: string): number => lines.indexOf(`[${name}]`);
    const index = (line: string): number => lines.indexOf(line);
    for (const path of ["/opt/juno/package.json", "/opt/juno/dist/build-manifest.json", "/opt/juno/dist/runner/src/juno-build-check.js"]) {
      expect(index(`AssertPathExists=${path}`), path).toBeGreaterThan(section("Unit"));
      expect(index(`AssertPathExists=${path}`), path).toBeLessThan(section("Service"));
    }
    const pre = index("ExecStartPre=/opt/node22/bin/node /opt/juno/dist/runner/src/juno-build-check.js");
    expect(pre).toBeGreaterThan(section("Service"));
    expect(pre).toBeLessThan(lines.findIndex((line) => line.startsWith("ExecStart=")));
  });

  // proves D-243: the guide says what a start does with a dead service's lock, removes the operator's stand-in, and
  // gives a remedy that names the real path and checks first that no JUNO process runs
  it("explains the lock take-over and removes the stand-in", () => {
    const wrong = guide.slice(guide.indexOf("## When something goes wrong"));
    expect(wrong).toContain("**The service was killed without a stop**");
    expect(wrong).toContain("pgrep -af 'juno[.]js (hook serve|checkpoint restore)|runner/src/main[.]js'");
    expect(wrong).toContain("rm /var/lib/juno-runner/journal/runner.lock");
    expect(wrong).not.toContain("/proc/self/fd");
    expect(upgrade).toContain("sudo grep -rlsI juno-clear-stale-lock /etc /usr/local /home/juno-runner/.config");
    expect(guide).toContain("JUNO's service stopped without releasing the journal's lock");
    expect(guide).toContain("with who did it (`by`");
  });

  // proves 1.5-ops item 3: the runner's environment lines sit after Ubuntu's non-interactive early return, and nothing
  // the guide or the service runs needs them outside an interactive shell: the service file sets its own
  it("needs the runner's ~/.bashrc only in an interactive shell", () => {
    expect(guide).toContain("after Ubuntu's line that stops reading the file in a shell that is not interactive");
    const unit = readFileSync(new URL("../../docs/examples/juno-hook.service", import.meta.url), "utf8");
    expect(unit).toContain("Environment=DOCKER_HOST=unix://%t/docker.sock");
    expect(unit).toContain("Environment=PATH=/opt/node22/bin:/usr/bin:/bin");
    expect(unit).toMatch(/^ExecStart=\/opt\/node22\/bin\/node /m);
    // Every runner command run from PowerShell names its program in full with --exec, so no shell starts.
    for (const line of guide.split("\n").filter((text) => /wsl(\.exe)? .*(-u|--user) juno-runner/.test(text) && !/^\s*-\s+\*\*Runner terminal/.test(text) && !/wsl -d Ubuntu-24.04 -u juno-runner` and press Enter/.test(text))) {
      expect(line, line).toMatch(/--exec \/usr\/bin\//);
    }
  });
});

describe("the names the refusals give are the names the guide installs (D-247)", () => {
  // proves D-247 item 1: the unit every service command names is the unit the guide installs, from the shipped file of
  // that name, and the juno.js every JUNO command names is where the guide's commands run it from
  it("names the unit the guide installs, and the juno.js its commands run", () => {
    expect(existsSync(new URL(`../../docs/examples/${HOOK_SERVICE_UNIT}`, import.meta.url))).toBe(true);
    const installs = guide.split("\n").filter((text) => text.includes("cp /opt/juno/docs/examples/") && text.includes("systemd/user"));
    expect(installs.length).toBeGreaterThan(0);
    for (const line of installs) expect(line.trim()).toBe(`cp /opt/juno/docs/examples/${HOOK_SERVICE_UNIT} ~/.config/systemd/user/${HOOK_SERVICE_UNIT}`);
    expect(guide).toContain(`systemctl --user enable --now ${HOOK_SERVICE_UNIT}`);
    // The build lays juno.js out at dist/runner/src/juno.js, where the guide runs it (/opt/juno/dist/runner/src/juno.js).
    expect(junoEntry().endsWith("/runner/src/juno.js")).toBe(true);
    expect(guide).toContain("/opt/node22/bin/node /opt/juno/dist/runner/src/juno.js hook admit");
  });
});

describe("1.5-field-2: the guide after the second field report (D-270 to D-273)", () => {
  const source = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

  // proves D-273 (finding 20): upgrade step 7's Windows search reads only scripts (.ps1, .cmd, .bat) and scheduled tasks,
  // never every file in the folder (the operator's own log and notes name the stand-in too). PowerShell cannot run here;
  // the line is asserted exactly
  it("searches only scripts and scheduled tasks for the stand-in on Windows", () => {
    const lines = guide.split("\n").map((line) => line.trim());
    expect(lines).toContain("Get-ChildItem -Recurse -File -Include *.ps1,*.cmd,*.bat $env:USERPROFILE\\juno-setup | Select-String -SimpleMatch juno-clear-stale-lock");
    expect(lines).toContain("Get-ScheduledTask | Where-Object { ($_.Actions | Out-String) -match 'juno-clear-stale-lock' } | Select-Object TaskName, TaskPath");
    for (const line of lines.filter((text) => text.includes("Get-ChildItem") && text.includes("juno-setup"))) expect(line).toContain("-Include *.ps1,*.cmd,*.bat ");
  });

  // proves D-271 (finding 21): the signing routine says signing never waits for a passphrase, and quotes the refusals in
  // the words the code prints
  it("says in the signing routine that grant sign refuses at once, never waiting for a passphrase", () => {
    const code = source("packages/enforcement/src/sshsig.ts");
    expect(guide).toContain("**never waits for a passphrase** (D-271)");
    for (const words of ["is not loaded in the OpenSSH agent, so nothing was signed", "JUNO could not ask the OpenSSH agent which keys it holds"]) {
      expect(guide).toContain(words);
      expect(code).toContain(words);
    }
  });

  // proves P3A-R7, which replaces D-272's retried start: no start waits for the public repository; the guide says how
  // the copies are tried again, in the words the service prints
  it("says how the copies to the public repository are tried again", () => {
    expect(guide).toContain("`the anchors could not be copied to your public repository` once, with the reason, tries again later and later (at most every 15 minutes)");
    expect(source("packages/enforcement/src/anchor-copy.ts")).toContain("the anchors could not be copied to your public repository: ");
    expect(ANCHOR_COPY_RETRY_SECONDS.default).toBe(15 * 60);
  });

  // proves D-270 (finding 19): the guide names the liveness pipe by the name the code makes, and the two reasons
  it("names the journal's liveness pipe and what its reasons mean", () => {
    expect(source("packages/journal/src/operator-names.ts")).toContain('export const LIVENESS_PIPE = "runner.lock.pipe";');
    expect(guide).toContain("`/var/lib/juno-runner/journal/runner.lock.pipe`");
    expect(guide).toContain("(`owner_pipe_closed`)");
    expect(guide).toContain("If a start says `owner_holds_pipe`, a JUNO process still uses the journal");
  });

  // proves D-273 (round 11 of PR #71, note 2), restated by D-457 (the gateway is a mode of the one service, D-459): the
  // guide says a gateway session is rebuilt when its session file is admitted again, which the one service does at
  // every start
  it("says when the gateway rebuilds its session", () => {
    expect(guide).not.toContain("exactly as the service rebuilds it when it starts");
    expect(guide).toContain("its gateway's session included, which it admits again from that session's file at every start (Part H step 2, D-457)");
  });
});
