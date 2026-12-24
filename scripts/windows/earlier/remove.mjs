// Takes a JUNO installed inside WSL away, after the JUNO on Windows has taken its place and he said yes (Phase 3A
// Increment 3A.7 item 5; D-736). `juno move` gives this file to Node.js there, on its standard input, as root. It removes
// what `juno install` and the guide made for JUNO (D-552) and nothing else: WSL, its Ubuntu, Docker's and Node.js's
// programs and every other account and file stay.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import process from "node:process";
import { promisify } from "node:util";

/** Whether it went well: a part that is not there is no failure, and what stays is said at the end. */
const run = (program, ...argv) => promisify(execFile)(program, argv).then(() => true, () => false);
const SYSTEMCTL = "/usr/bin/systemctl";
const accounts = ["juno-runner", "juno-agent", "juno-extension"];
const number = (name) => promisify(execFile)("/usr/bin/id", ["-u", name]).then(({ stdout }) => stdout.trim(), () => null);

await run(SYSTEMCTL, "--user", "-M", "juno-runner@", "disable", "--now", "juno-hook.service");
for (const unit of ["juno-agent-launcher.service", "juno-extension-launcher.service"]) {
  await run(SYSTEMCTL, "disable", "--now", unit);
  rmSync(`/etc/systemd/system/${unit}`, { force: true });
}
await run(SYSTEMCTL, "daemon-reload");
for (const account of accounts) {
  const uid = await number(account);
  if (uid === null) continue;
  await run("/usr/bin/loginctl", "disable-linger", account);
  // Its own Docker and every program of the account end here, and are waited for.
  await run(SYSTEMCTL, "stop", `user@${uid}.service`);
  await run("/usr/bin/pkill", "-KILL", "-U", uid);
  await run("/usr/sbin/userdel", "--remove", account);
}
await run("/usr/sbin/groupdel", "juno-hook");
// Claude Code's settings for the whole machine, only when they are the ones JUNO wrote.
const managed = "/etc/claude-code/managed-settings.json";
if (existsSync(managed) && readFileSync(managed, "utf8").includes("/opt/juno/")) rmSync(managed);
const places = ["/opt/juno", "/opt/juno.previous", "/opt/juno-setup", "/opt/opencode", "/opt/claude-code", "/opt/claude-agent-sdk", "/etc/juno", "/usr/local/bin/juno", "/var/lib/juno-runner", "/var/lib/juno-hook", "/var/lib/juno-engines", "/var/lib/juno-agent-homes", "/var/lib/juno-extensions", "/var/lib/juno-extension-homes", "/srv/juno-work", "/run/juno-agent-launcher", "/run/juno-extension-launcher"];
for (const place of places) rmSync(place, { recursive: true, force: true });
const left = places.filter((place) => existsSync(place));
for (const account of accounts) if ((await number(account)) !== null) left.push(account);
process.stdout.write(JSON.stringify({ left }));
