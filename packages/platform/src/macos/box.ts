import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { Boxer } from "../box/boxed.js";

/**
 * macOS's own sandbox (Seatbelt), with JUNO's own profile (Phase 3A Increment 3A.4): Microsoft's lets a refused file be
 * read after the folder above it is renamed (3A.0's attack). `sandbox-exec` is part of every macOS; what it starts, and
 * whatever that starts, stays in the profile for good.
 */

/** The system's own program for it. */
export const SANDBOX = "/usr/bin/sandbox-exec";

/** The first program of a box, and the part of every macOS that runs it (warden.pl). */
const PERL = "/usr/bin/perl";
export const WARDEN = fileURLToPath(new URL("./warden.pl", import.meta.url));

/** A path as a profile's own string. */
const quoted = (path: string): string => {
  if (/[\0\n\r]/.test(path)) throw new Error("a path with a line break cannot be held");
  return `"${path.replace(/[\\"]/g, (sign) => `\\${sign}`)}"`;
};
const under = (path: string): string => `(subpath ${quoted(path)})`;
/** The same place in any letter case: macOS's disk takes `.git/HOOKS` for `.git/hooks`, also where neither is there yet. */
const anyCase = (path: string): string => {
  quoted(path);
  const signs = path.replace(/[\\^$.|?*+()[\]{}"]/g, (sign) => (sign === '"' ? "." : `\\${sign}`)).replace(/[a-z]/gi, (letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`);
  return `(regex #"^${signs}(/|$)")`;
};
const exactly = (path: string): string => `(literal ${quoted(path)})`;
/** Every folder above `path`. */
const above = (path: string): string[] => (dirname(path) === path ? [] : [dirname(path), ...above(dirname(path))]);

/** What every program of macOS reads to run at all: the system's own files, which are the same on every Mac. */
const SYSTEM = ["/usr", "/bin", "/sbin", "/System", "/Library/Apple", "/Library/Developer", "/private/var/db/dyld", "/private/var/db/timezone", "/private/var/select", "/opt/homebrew"];
const SETTINGS = ["/private/etc/hosts", "/private/etc/localtime", "/private/etc/passwd", "/private/etc/protocols", "/private/etc/services", "/private/etc/shells", "/private/etc/ssl/openssl.cnf", "/private/etc/ssl/cert.pem", "/private/etc/zshenv", "/private/etc/zprofile", "/private/etc/zshrc", "/private/etc/bashrc", "/private/etc/profile", "/Library/Preferences/com.apple.networkd.plist"];
const DEVICES = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", "/dev/tty", "/dev/dtracehelper"];

/** The profile that holds one program: what it does not name is refused. `port`: the one the program's own bridge listens on. */
export function profile(port: number, files: { readonly write: readonly string[]; readonly read: readonly string[]; readonly refuse: readonly string[]; readonly keep: readonly string[] }): string {
  // A refused or kept file stays where it is: no folder above it in a folder the program may change can be moved or removed.
  const pinned = [...files.refuse, ...files.keep].flatMap((path) => above(path).filter((folder) => files.write.some((open) => folder === open || folder.startsWith(`${open}/`))));
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-exec*)",
    "(allow process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    // The numbers of what runs, and nothing about it: warden.pl's way to know that nothing of the sandbox is left.
    "(allow process-info-listpids)",
    "(allow sysctl-read)",
    "(allow pseudo-tty)",
    "(allow file-ioctl (literal \"/dev/tty\") (literal \"/dev/null\") (regex #\"^/dev/ttys[0-9]+$\"))",
    "(allow file-read* file-write* (literal \"/dev/ptmx\") (regex #\"^/dev/ttys[0-9]+$\"))",
    "(allow mach-lookup (global-name \"com.apple.system.opendirectoryd.libinfo\") (global-name \"com.apple.system.logger\") (global-name \"com.apple.system.notification_center\"))",
    "(allow ipc-posix-sem)",
    // Where a file is, never what it holds: a program cannot find its own folder without it.
    "(allow file-read-metadata)",
    `(allow file-read* ${exactly("/")} ${SYSTEM.map(under).join(" ")} ${[...SETTINGS, ...DEVICES].map(exactly).join(" ")})`,
    `(allow file-write-data ${DEVICES.map(exactly).join(" ")})`,
    `(allow file-read* ${[...files.read, ...files.write].map(under).join(" ")})`,
    `(allow file-write* ${files.write.map(under).join(" ")})`,
    // A program of it may serve on this machine (a project's own dev server, OpenCode); what it may call is its own bridge
    // alone, and the last word on every other address is the first line.
    `(allow network-bind network-inbound (local ip "localhost:*"))`,
    `(allow network-outbound (remote ip "localhost:${String(port)}"))`,
    ...(files.refuse.length === 0 ? [] : [`(deny file-read* file-write* ${files.refuse.map(under).join(" ")})`]),
    ...(files.keep.length === 0 ? [] : [`(deny file-write* ${files.keep.map(anyCase).join(" ")})`]),
    ...(pinned.length === 0 ? [] : [`(deny file-write-unlink ${[...new Set(pinned)].map(exactly).join(" ")})`]),
  ].join("\n");
}

/** A path as the system itself writes it, which is what a profile is held to; one that is not there yet, by its folder. */
const real = (path: string): string => (existsSync(path) || dirname(path) === path ? realpathSync.native(path) : join(real(dirname(path)), basename(path)));

export const macosBoxer: Boxer = {
  how: "macOS's own sandbox holds every program an AI starts: it reaches the project's folder, its own, and nothing else",
  // A program that leaves its parent goes on, still held; the box's first program, held with it, ends them all (D-704).
  endsWhole: false,
  sharesLoopback: true,
  box: (words, port, _cwd, given, { home, write, read, refuse, keep }) => {
    const temporary = join(home, "tmp");
    mkdirSync(temporary, { recursive: true });
    const bin = dirname(process.execPath);
    const tools = [bin, join(dirname(bin), "lib")].filter((folder) => existsSync(folder));
    const held = profile(port, { write: [home, ...write].map(real), read: [...tools, WARDEN, ...read].map(real), refuse: refuse.map(real), keep: keep.map(real) });
    return {
      program: SANDBOX,
      args: ["-p", held, PERL, WARDEN, ...words],
      env: { PATH: [bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"), HOME: home, TMPDIR: temporary, LANG: "en_US.UTF-8", ...given },
      release: () => undefined,
    };
  },
};
