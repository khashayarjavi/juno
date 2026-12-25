// `make pack`: JUNO's downloads, one archive for each kind of machine, with the two setup scripts and the list that JUNO
// updates itself from (Phase 3A Increment 3A.7; DECISIONS.md D-735). It runs after `make build`, on Linux, for every kind
// of machine at once: nothing of theirs is run here. Everything that is fetched is checked against a sum in the
// repository. No shell: programs are started by their argument lists.
//
// The app's window is compiled on each system (Phase 3B Increment 3B.6; DECISIONS.md D-1021): what lies in
// build/windows/<target>/ goes along. A download without one opens JUNO in a terminal, and that is said here.
//
//   node tools/pack.mjs <where JUNO is published> <version: the commit> [<target> ...]
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const OUT = join("build", "pack");
const [from = "", version = "", ...asked] = process.argv.slice(2);
if (!/^https:\/\//.test(from) || !/^[0-9a-f]{40}$/.test(version)) throw new Error("usage: node tools/pack.mjs <https address> <commit> [<target> ...]");
const plan = JSON.parse(readFileSync(join("tools", "pack.json"), "utf8"));
const sum = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const whole = { maxBuffer: 256 * 1024 * 1024 };

/** The packages a folder's lockfile names, for another kind of machine; npm checks each against its sum there. */
async function installed(folder, [os, cpu], into) {
  mkdirSync(into, { recursive: true });
  for (const file of ["package.json", "package-lock.json"]) cpSync(join(folder, file), join(into, file));
  await run("npm", ["ci", "--prefix", into, "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev", "--os", os, "--cpu", cpu], whole);
  return join(into, "node_modules");
}

/** Node.js with its npm, and nothing else of its download. */
async function node({ node: name, sha256 }, into, scratch) {
  const file = `node-${plan.node.version}-${name}`;
  const archive = join(scratch, file);
  await run("curl", ["-fsSL", "--retry", "3", "-o", archive, new URL([plan.node.version, file].join("/"), [plan.node.from, "/"].join("")).href], whole);
  if (sum(archive) !== sha256) throw new Error(`${file} is not what tools/pack.json names`);
  const zip = name.endsWith(".zip");
  await (zip ? run("unzip", ["-q", archive, "-d", scratch], whole) : run("tar", ["-xzf", archive, "-C", scratch], whole));
  const all = join(scratch, file.replace(/\.(?:zip|tar\.gz)$/, ""));
  mkdirSync(join(into, "node_modules"), { recursive: true });
  for (const each of zip ? ["node.exe", "npm.cmd", "npx.cmd", "LICENSE"] : [join("bin", "node"), "LICENSE"]) cpSync(join(all, each), join(into, each.split("/").at(-1)));
  cpSync(join(all, ...(zip ? [] : ["lib"]), "node_modules", "npm"), join(into, "node_modules", "npm"), { recursive: true });
  // JUNO's folder of Node.js is one flat folder on every system.
  if (!zip) for (const each of ["npm", "npx"]) symlinkSync(`node_modules/npm/bin/${each}-cli.js`, join(into, each));
}

/** The program of the app's window where setup looks for it (`PlatformSetup.window`), with JUNO's mark. */
function windowPlaced([os], target, app) {
  const [compiled, own, to] = [join("build", "windows", target), join("packages", "app", "shell", "icon"), join(app, "dist", "app", "window")];
  const name = os === "win32" ? "juno-window.exe" : "juno-window";
  if (!existsSync(join(compiled, name))) return process.stdout.write(`${target}: no window was compiled for it, so this download opens JUNO in a terminal\n`);
  const contents = join(to, "JUNO.app", "Contents");
  const files = os === "darwin" ? [[own, "Info.plist", contents], [own, "juno.icns", join(contents, "Resources")]] : os === "linux" ? [[own, "juno.png", to]] : [];
  for (const [where, file, into] of [...files, [compiled, name, os === "darwin" ? join(contents, "MacOS") : to]]) {
    mkdirSync(into, { recursive: true });
    cpSync(join(where, file), join(into, file));
    chmodSync(join(into, file), file === name ? 0o755 : 0o644);
  }
}

async function pack(target) {
  const wanted = plan.targets[target];
  const [scratch, root] = [join(OUT, "scratch", target), join(OUT, "scratch", target, "juno")];
  const app = join(root, "app");
  mkdirSync(app, { recursive: true });
  cpSync("dist", join(app, "dist"), { recursive: true });
  windowPlaced(wanted.npm, target, app);
  await installed(".", wanted.npm, app);
  writeFileSync(join(app, "release.json"), `${JSON.stringify({ version, from })}\n`);
  mkdirSync(join(app, "docs"));
  cpSync(join("docs", "using-juno.md"), join(app, "docs", "using-juno.md"));
  await node(wanted, join(root, "node"), scratch);
  if (wanted.npm[0] === "win32") {
    cpSync(join("scripts", "windows"), join(app, "scripts", "windows"), { recursive: true });
    // Only this kind of machine's own programs of Windows' sandbox.
    const bins = join(await installed(join("packages", "platform", "parts"), wanted.npm, join(app, "parts")), "@microsoft", "mxc-sdk", "bin");
    for (const each of readdirSync(bins)) if (each !== wanted.npm[1]) rmSync(join(bins, each), { recursive: true });
  }
  if (existsSync(join("packages", "open", "program"))) {
    const folder = join(await installed(join("packages", "open", "program"), wanted.npm, join(scratch, "opencode")), "@opencode", wanted.opencode);
    mkdirSync(join(root, "opencode"));
    for (const each of readdirSync(join(folder, "bin"))) cpSync(join(folder, "bin", each), join(root, "opencode", each));
    for (const each of readdirSync(folder)) if (/^licen[cs]e/i.test(each)) cpSync(join(folder, each), join(root, "opencode", each));
    for (const each of readdirSync(join(root, "opencode"))) if (/^opencode/.test(each)) chmodSync(join(root, "opencode", each), 0o755);
  }
  await run("chmod", ["-R", "go-w", root]);
  const unpacked = readdirSync(root, { recursive: true, withFileTypes: true }).reduce((all, each) => all + (each.isFile() ? statSync(join(each.parentPath, each.name)).size : 0), 0);
  const archive = join(OUT, `${target}.tar.gz`);
  await run("tar", ["-czf", archive, "--owner=0", "--group=0", "-C", root, ...readdirSync(root)], whole);
  const sha256 = sum(archive);
  // Named by what it holds: an older list never points at a newer file.
  const file = `juno-${target}-${sha256.slice(0, 16)}.tar.gz`;
  renameSync(archive, join(OUT, file));
  rmSync(scratch, { recursive: true });
  process.stdout.write(`${file}: ${Math.round(statSync(join(OUT, file)).size / 1e6)} MB\n`);
  // What fetching it and putting it in place take at most (D-750): it is unpacked, and then copied to its place.
  return [target, { file, sha256, room: statSync(join(OUT, file)).size + 2 * unpacked }];
}

rmSync(OUT, { recursive: true, force: true });
const targets = Object.fromEntries(await Promise.all((asked.length === 0 ? Object.keys(plan.targets) : asked).map(pack)));
writeFileSync(join(OUT, "juno.json"), `${JSON.stringify({ version, targets }, null, 2)}\n`);
const size = Math.max(...Object.values(targets).map(({ file }) => Math.ceil(statSync(join(OUT, file)).size / 1e7) * 10));
const room = Math.ceil(Math.max(...Object.values(targets).map((target) => target.room)) / 1e7) * 10;
for (const name of ["juno-setup.cmd", "juno-setup.sh"]) {
  const text = readFileSync(join("scripts", "setup", name), "utf8")
    .replace(/@(FROM|SIZE|ROOM|FILE-([a-z0-9-]+)|SUM-([a-z0-9-]+))@/g, (_all, what, file, sha) => (what === "FROM" ? from : what === "SIZE" ? String(size) : what === "ROOM" ? String(room) : file !== undefined ? (targets[file]?.file ?? "none") : (targets[sha]?.sha256 ?? "none")));
  // A command file with Unix's line ends is not read right.
  writeFileSync(join(OUT, name), name.endsWith(".cmd") ? text.replace(/\r?\n/g, "\r\n") : text, { mode: 0o755 });
}
rmSync(join(OUT, "scratch"), { recursive: true, force: true });
