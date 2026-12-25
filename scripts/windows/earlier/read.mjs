// Reads what a JUNO installed inside WSL holds, for the JUNO that takes its place on Windows (Phase 3A Increment 3A.7
// item 5; D-736). `juno move` gives this file to that JUNO's own Node.js, on its standard input, as its service's account;
// it changes nothing, and prints one JSON object. The provider keys are in it: it goes from program to program, never to
// a file or a log. The places are those of `juno install` (D-552), which made that installation.
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";

const STATE = "/var/lib/juno-runner";
/** What is brought over of files no commit holds, at most, for each project. */
const MOST = 200 * 1024 * 1024;
const git = async (...argv) => (await promisify(execFile)("/usr/bin/git", argv, { encoding: "utf8", maxBuffer: MOST })).stdout;
const text = (path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
const { connectService } = await import("file:///opt/juno/dist/service/src/index.js");

/** Every file below `folder`, by its path in it; a link is none. */
function files(folder, skip = [], at = "") {
  return readdirSync(join(folder, at), { withFileTypes: true }).flatMap((entry) => {
    const path = at === "" ? entry.name : `${at}/${entry.name}`;
    if (entry.isDirectory()) return skip.includes(entry.name) ? [] : files(folder, skip, path);
    return entry.isFile() ? [path] : [];
  });
}

/** What git sees as changed or new in `folder`, by a git folder of this script's own: the project's settings can name programs to run. */
async function changed(folder) {
  const own = mkdtempSync(join(tmpdir(), "juno-read-"));
  try {
    await git("init", "--quiet", "--bare", own);
    for (const part of ["index", "info/exclude"]) if (existsSync(join(folder, ".git", part))) copyFileSync(join(folder, ".git", part), join(own, part));
    return (await git("-c", "core.bare=false", "--git-dir", own, "--work-tree", folder, "-C", folder, "ls-files", "-z", "--modified", "--others", "--exclude-standard")).split("\0").filter((name) => name !== "" && name !== ".git" && !name.startsWith(".git/"));
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
}

/** The files of a project that no commit holds: they are in this folder alone. Null when they are more than JUNO brings. */
async function loose(folder) {
  const names = existsSync(join(folder, ".git")) ? await changed(folder) : files(folder, ["node_modules"]);
  const there = [...new Set(names)].filter((name) => lstatSync(join(folder, name), { throwIfNoEntry: false })?.isFile() === true);
  if (there.reduce((sum, name) => sum + lstatSync(join(folder, name)).size, 0) > MOST) return null;
  return there.map((path) => ({ path, base64: readFileSync(join(folder, path)).toString("base64") }));
}

/** The commit a project stands on; null when it has none. */
async function head(folder) {
  if (!existsSync(join(folder, ".git"))) return null;
  return git("-c", `safe.directory=${folder}`, "-C", folder, "rev-parse", "--verify", "HEAD").then((commit) => commit.trim(), () => null);
}

const client = await connectService(join(STATE, "api.sock"));
const ask = async (op) => {
  const answer = await client.request(op);
  if (answer.ok !== true) throw new Error(`${op}: ${answer.error?.message}`);
  return answer.result;
};
const projects = [];
for (const { id, path, trust } of await ask("projects.list")) if (existsSync(path)) projects.push({ id, trust, git: existsSync(join(path, ".git")), head: await head(path), loose: await loose(path) });
const packages = ((await ask("extensions.list")).packages ?? []).filter(({ damaged }) => damaged === null).map(({ name, title, hash, on }) => {
  const folder = join("/var/lib/juno-extensions/kept", hash, "files");
  return { name, title, everywhere: on.everywhere, projects: on.projects, files: files(folder).map((path) => ({ path, base64: readFileSync(join(folder, path)).toString("base64") })) };
});
client.close();

const providers = text(join(STATE, "providers", "providers.jsonc"));
const named = providers === null ? {} : (JSON.parse(providers.replace(/^\s*\/\/.*$/gm, "")).keys ?? {});
const keys = Object.entries(named).filter(([, path]) => existsSync(path)).map(([variable, path]) => ({ variable, path, key: readFileSync(path, "utf8") }));
process.stdout.write(JSON.stringify({ projects, packages, settings: text("/etc/juno/operator.jsonc"), models: text(join(STATE, "models.jsonc")), providers, keys }));
