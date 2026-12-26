import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { Boxer } from "../box/boxed.js";
import { holdsRoot, ledTo } from "../box/links.js";
import { ownFolder } from "../box/own-folder.js";
import { unheldBoxer } from "../box/unheld.js";
import { LAUNCH_MARK } from "../linux/agent-launcher.mjs";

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

/**
 * Says "found" when program `pid` was started with `word` in its words or its environment and this one can read it, else
 * "closed" (KERN_PROCARGS2). A box that leaves it open on this version of macOS is no box (boxRefusal).
 */
export const PEEK: readonly string[] = [
  PERL,
  "-e",
  "my ($pid, $word) = @ARGV; my $name = pack 'i3', 1, 49, $pid; my $room = \"\\0\" x 1_048_576; my $long = pack 'Q', length $room; print syscall(202, $name, 3, $room, $long, 0, 0) == 0 && index($room, $word) >= 0 ? 'found' : 'closed'",
];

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

/**
 * What every program of macOS reads to run at all: the system's own files, and the programs the person installed. The
 * two places those go hold data and settings of theirs too (`var`, `etc`): only the parts that are programs are open. Of
 * `/System` only parts are named, because `/System/Volumes/Data` is the person's own disk.
 */
const INSTALLED = ["/opt/homebrew", "/usr/local"].flatMap((place) => ["bin", "sbin", "lib", "opt", "Cellar", "Frameworks", "include", "share", "etc/openssl@3/openssl.cnf", "etc/openssl@3/cert.pem", "etc/ca-certificates"].map((part) => `${place}/${part}`));
/**
 * The folder of Apple's developer tools the person chose (`xcode-select`): Xcode's, or the command line tools alone. Null:
 * neither is there, or the choice leads to a folder that is neither. Only an administrator changes it.
 */
export const developerTools = (chosen: string): string | null => (/^\/Library\/Developer\/CommandLineTools$|\/[^/]+\.app\/Contents\/Developer$/.test(chosen) ? chosen : null);
const DEVELOPER = ((): string | null => {
  try {
    return developerTools(realpathSync.native("/private/var/db/xcode_select_link"));
  } catch {
    return null;
  }
})();
/**
 * THE git of this computer (D-413). macOS's own `/usr/bin/git` only looks for the one in the chosen tools, so JUNO names
 * that one itself, unless its path has a sign the kernel writes into no command, such as a space.
 */
export function gitIn(tools: string | null, there: (path: string) => boolean = existsSync): string {
  const git = tools === null ? "" : join(tools, "usr", "bin", "git");
  return /^[A-Za-z0-9._+/-]+$/.test(git) && there(git) ? git : "/usr/bin/git";
}
export const GIT_PROGRAM = gitIn(DEVELOPER);
const SYSTEM = [...(DEVELOPER === null ? [] : [DEVELOPER]), "/usr/bin", "/usr/lib", "/usr/libexec", "/usr/sbin", "/usr/share", ...INSTALLED, "/bin", "/sbin", "/System/Library", "/System/Cryptexes", "/System/Volumes/Preboot/Cryptexes", "/Library/Apple", "/Library/Developer", "/private/var/db/dyld", "/private/var/db/timezone", "/private/var/select"];
const SETTINGS = ["/private/etc/hosts", "/private/etc/localtime", "/private/etc/passwd", "/private/etc/protocols", "/private/etc/services", "/private/etc/shells", "/private/etc/ssl/openssl.cnf", "/private/etc/ssl/cert.pem", "/private/etc/zshenv", "/private/etc/zprofile", "/private/etc/zshrc", "/private/etc/bashrc", "/private/etc/profile", "/Library/Preferences/com.apple.networkd.plist"];
const DEVICES = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", "/dev/dtracehelper"];

/** The profile that holds one program: what it does not name is refused. `port`: the one the program's own bridge listens on. */
export function profile(port: number, files: { readonly write: readonly string[]; readonly read: readonly string[]; readonly refuse: readonly string[]; readonly keep: readonly string[] }): string {
  // A refused or kept file stays where it is: no folder above it in a folder the program may change can be moved or removed.
  const inside = (roots: readonly string[], paths: readonly string[]): string[] => [...new Set(paths.flatMap((path) => above(path).filter((folder) => roots.some((open) => folder === open || folder.startsWith(`${open}/`)))))];
  // And so does each of those folders itself: a link in its place would open what it leads to, to the next box (B-691).
  const pinned = [...new Set([...files.write, ...inside(files.write, [...files.refuse, ...files.keep])])];
  // The disk copies a whole folder in one step (clonefile) and asks of no file in it: none that holds a refused file is.
  const whole = inside([...files.write, ...files.read], files.refuse);
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-exec*)",
    "(allow process-fork)",
    "(allow signal (target same-sandbox))",
    // The words and the environment another program was started with (a key among them) are its own (D-711): macOS gives
    // them by either way. A program of the same group stays open to the second even so: a box is a session of its own.
    "(deny process-info* (target others))",
    "(allow process-info* (target same-sandbox))",
    // The numbers of what runs, and nothing about it: warden.pl's way to know that nothing of the sandbox is left.
    "(allow process-info-listpids)",
    "(allow sysctl-read)",
    "(deny sysctl-read (sysctl-name-prefix \"kern.procargs\"))",
    "(allow pseudo-tty)",
    // A terminal is the program's only when it made it: every other one is the person's, where they type (D-710).
    "(allow file-ioctl (literal \"/dev/null\"))",
    "(allow file-read* file-write* file-ioctl (literal \"/dev/ptmx\") (require-all (regex #\"^/dev/ttys[0-9]+$\") (extension \"com.apple.sandbox.pty\")))",
    "(allow mach-lookup (global-name \"com.apple.system.opendirectoryd.libinfo\") (global-name \"com.apple.system.logger\") (global-name \"com.apple.system.notification_center\"))",
    "(allow ipc-posix-sem)",
    // Where a file is, never what it holds: a program cannot find its own folder without it.
    "(allow file-read-metadata)",
    `(allow file-read* ${exactly("/")} ${SYSTEM.map(under).join(" ")} ${[...SETTINGS, ...DEVICES].map(exactly).join(" ")})`,
    `(allow file-write-data ${DEVICES.map(exactly).join(" ")})`,
    `(allow file-read* ${[...files.read, ...files.write].map(under).join(" ")})`,
    `(allow file-write* ${files.write.map(under).join(" ")})`,
    // A program of it may serve on this machine (a project's own dev server); what it may call is its own bridge
    // alone, and the last word on every other address is the first line.
    `(allow network-bind network-inbound (local ip "localhost:*"))`,
    `(allow network-outbound (remote ip "localhost:${String(port)}"))`,
    ...(files.refuse.length === 0 ? [] : [`(deny file-read* file-write* ${files.refuse.map(under).join(" ")})`]),
    ...(files.keep.length === 0 ? [] : [`(deny file-write* ${files.keep.map(anyCase).join(" ")})`]),
    ...(whole.length === 0 ? [] : [`(deny file-clone ${whole.map(exactly).join(" ")})`]),
    ...(pinned.length === 0 ? [] : [`(deny file-write-unlink ${pinned.map(exactly).join(" ")})`]),
  ].join("\n");
}

/** A path as the system itself writes it, which is what a profile is held to; one that is not there yet, by its folder. */
const real = (path: string): string => (existsSync(path) || dirname(path) === path ? realpathSync.native(path) : join(real(dirname(path)), basename(path)));

/** What a path the box may not have or not change stands for: itself, or each link on its way that the box could change, and what they lead to. */
function places(path: string, write: readonly string[]): readonly string[] {
  const { links, end } = ledTo(path);
  return [...links.filter((link) => write.some((root) => link.startsWith(`${root}/`))), end];
}

/** What every program JUNO starts here is told, held or not. */
const plain = (home: string): Readonly<Record<string, string>> => ({ PATH: [dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"), HOME: home, TMPDIR: ownFolder(home, "tmp"), LANG: "en_US.UTF-8" });

/** The programs alive that carry `mark` in their environment, as the system's own list shows it of this account's programs. */
const marked = (mark: string): Promise<readonly number[]> =>
  new Promise((resolve) => {
    try {
      execFile("/bin/ps", ["-xEww", "-o", "pid=,command="], { maxBuffer: Infinity }, (_error, stdout) => {
        resolve(stdout.split("\n").filter((line) => line.split(" ").includes(`${LAUNCH_MARK}=${mark}`)).map((line) => Number(line.trim().split(" ")[0])));
      });
    } catch {
      // Where JUNO itself runs in a sandbox, macOS starts no program with an administrator's rights, and the list has them: nothing is told then.
      resolve([]);
    }
  });

/** Level Basic (D-760). */
export const macosUnheld = unheldBoxer(plain, marked);

export const macosBoxer: Boxer = {
  how: "macOS's own sandbox can hold a program an AI starts: of your files it reaches the project's folder and its own, and beside them only the system's and your installed programs",
  // A program that leaves its parent goes on, still held; the box's first program, held with it, ends them all (D-704).
  endsWhole: false,
  sharesLoopback: true,
  onePort: true,
  peek: PEEK,
  box: (words, port, _cwd, given, { home, write, read, refuse, keep }) => {
    const bin = dirname(process.execPath);
    const tools = [bin, join(dirname(bin), "lib")].filter((folder) => existsSync(folder));
    const writable = [home, ...write].map(real);
    const held = profile(port, { write: writable, read: [...tools, WARDEN, ...read].map(real), refuse: refuse.flatMap((path) => places(path, writable)).filter((path) => !holdsRoot(path, writable)), keep: keep.flatMap((path) => places(path, writable)) });
    return {
      program: SANDBOX,
      args: ["-p", held, PERL, WARDEN, ...words],
      env: { ...plain(home), ...given },
      release: () => undefined,
    };
  },
};
