import { existsSync, readFileSync } from "node:fs";
import { homedir, release } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import type { PlatformPlaces, PlatformSetup } from "../contract.js";
import { junoCommand, targetOf, unpack, windowIn } from "../posix-setup.js";
import { quoteArgument } from "../text.js";
import { BUBBLEWRAP } from "./box.js";

/** Linux's own parts of JUNO's setup (Phase 3A Increment 3A.7; D-733). */

/** How each family of distributions installs bubblewrap. Debian's needs its list of packages first. */
const INSTALLERS: readonly { readonly program: string; readonly steps: readonly (readonly string[])[] }[] = [
  { program: "/usr/bin/apt-get", steps: [["update", "--quiet"], ["install", "--yes", "--quiet", "bubblewrap"]] },
  { program: "/usr/bin/dnf", steps: [["install", "--assumeyes", "bubblewrap"]] },
  { program: "/usr/bin/zypper", steps: [["--non-interactive", "install", "bubblewrap"]] },
  { program: "/usr/bin/pacman", steps: [["-S", "--noconfirm", "--needed", "bubblewrap"]] },
];

/** Where Ubuntu says that a program needs a profile to make a sandbox of its own, and where JUNO's goes. */
const ASKS_FOR_PROFILE = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const PROFILE = "/etc/apparmor.d/juno-bwrap";
const SUDO = "/usr/bin/sudo";
const DESKTOP_SETTINGS = "/usr/bin/gsettings";

const asksForProfile = (): boolean => {
  try {
    return readFileSync(ASKS_FOR_PROFILE, "utf8").trim() === "1";
  } catch {
    return false;
  }
};

/** One text of a `.desktop` file, as its rules have it quoted (https://specifications.freedesktop.org/desktop-entry-spec/latest/exec-variables.html). */
const quotedForMenu = (text: string): string =>
  // Its two rules in one step: a backslash before each of these four, and every backslash then written twice.
  `"${text.replace(/["\\`$%]/g, (sign) => (sign === "%" ? "%%" : sign === "\\" ? "\\\\\\\\" : `\\\\${sign}`))}"`;
const commandFile = (): string => join(homedir(), ".local", "bin", "juno");
const menuFile = (): string => join(process.env["XDG_DATA_HOME"] ?? join(homedir(), ".local", "share"), "applications", "juno.desktop");

export const linuxSetup: PlatformSetup = {
  target: targetOf("linux"),
  npm: ["linux", process.arch],
  // Node.js itself asks for the C library of 2018 (2.28), and the kernel of that year.
  refusal: () => {
    const [major = 0, minor = 0] = release().split(".").map(Number);
    return major > 4 || (major === 4 && minor >= 18) ? null : `JUNO needs Linux 4.18 or later, and this is ${release()}`;
  },
  before: [],
  administrator: (at: PlatformPlaces) => {
    const installer = existsSync(BUBBLEWRAP) ? undefined : INSTALLERS.find(({ program }) => existsSync(program));
    if (!existsSync(BUBBLEWRAP) && installer === undefined) return null;
    const steps: (readonly string[])[] = installer === undefined ? [] : installer.steps.map((words) => [installer.program, ...words]);
    const says = installer === undefined ? [] : ["installs bubblewrap, your distribution's own program for sandboxes"];
    if (asksForProfile() && !existsSync(PROFILE)) {
      steps.push(["/usr/bin/install", "-m", "0644", join(at.code, "dist", "platform", "src", "linux", "bwrap.apparmor"), PROFILE], ["/usr/sbin/apparmor_parser", "-r", PROFILE]);
      says.push("lets bubblewrap, and no other program, make sandboxes without an administrator (one AppArmor profile)");
    }
    if (steps.length === 0) return null;
    const root = process.getuid?.() === 0;
    return root || existsSync(SUDO) ? { says: `It ${says.join(", and ")}.`, steps: steps.map((step) => (root ? step : [SUDO, ...step])) } : null;
  },
  window: (code) => windowIn(code, "juno-window"),
  files: (at, opens) => [
    junoCommand(at, dirname(at.code)),
    // Where a person's own commands lie, which most distributions put on their path.
    { path: commandFile(), mode: 0o755, text: `#!/bin/sh\n# JUNO. JUNO Setup writes this file.\nexec ${quoteArgument(at.command)} "$@"\n` },
    { path: menuFile(), mode: 0o644, text: `[Desktop Entry]\nType=Application\nName=JUNO\nComment=Your AI mothership\nExec=${quotedForMenu(opens === "window" ? linuxSetup.window(at.code) : at.command)}\nIcon=${windowIn(at.code, "juno.png")}\nTerminal=${String(opens === "terminal")}\nCategories=Development;\n` },
  ],
  outside: () => [commandFile(), menuFile()],
  menu: () => null,
  approver: () => null,
  // The desktop's own setting, where there is one (GNOME and those built on it). Elsewhere the environment says it.
  proxy: () => ({
    argv: [DESKTOP_SETTINGS, "list-recursively", "org.gnome.system.proxy"],
    read: (stdout) => {
      const said = (schema: string, key: string): string => new RegExp(`^org\\.gnome\\.system\\.proxy${schema} ${key} '?([^'\\s]*)'?$`, "m").exec(stdout)?.[1] ?? "";
      const [host, port] = [said("\\.https", "host"), said("\\.https", "port")];
      return /^org\.gnome\.system\.proxy mode 'manual'$/m.test(stdout) && host !== "" && port !== "0" ? `http://${host}:${port}` : null;
    },
  }),
  earlier: () => null,
  unpack,
  opens: { window: "open JUNO from your programs", terminal: "open JUNO from your programs, or type `juno` in a terminal" },
};
