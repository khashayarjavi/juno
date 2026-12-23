#!/usr/local/bin/node
// Test-only stand-in for git in the anchor path (D-198, D-208), for containers whose image has no git (D-001: nothing
// is downloaded into an image). JUNO's GitAnchorSink runs `git init <dir>` and `git -C <repo> -c ... <command> ...`,
// always naming the pinned address itself (D-208). Here the pinned address is a folder standing for the destination:
//   - `ls-remote -- <address> <ref>` says whether the destination holds anything (and that a local clone holds no
//     commit, so this stand-in never compares a clone: the real git does, in packages/journal/test/git-sink.test.ts);
//   - what a repository's commit holds stands in `.git/juno-objects`, as git's objects do: `fetch` copies every anchor
//     file the destination holds there, `update-ref` puts HEAD on it, `reset` writes them out as files, `pull` does all;
//   - `add` succeeds, and `commit` takes the anchor files of the folder into what the commit holds;
//   - `push -- <address> ...` copies every anchor file the commit holds to the destination, append-only: an anchor
//     already there with other content fails the push, as the protected `juno-anchors` repository refuses a rewrite;
//   - `log` (the history check, D-204) prints nothing: this stand-in keeps no history and never removes an anchor.
//   - `init --template= <dir>` writes the configuration the real git writes, which JUNO compares before every command
//     in that repository (D-213);
//   - a commit's id here is a digest of the anchor files held, so the repository and the destination name the same id
//     exactly when they hold the same anchors: JUNO's read-back (`ls-remote` with no repository, then `rev-parse`,
//     `ls-tree -l` and `show` in the clone; D-213, D-699) is answered from the files really held.
// It is root's own file in the runner image (/opt/juno-test/git), where the image's test pin names it (D-211, D-213).
// It protects nothing; the real destination is the operator's repository.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
let repo = null;
const rest = [];
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "-C") repo = args[(index += 1)];
  else if (args[index] === "-c") index += 1;
  else rest.push(args[index]);
}
const command = rest[0];
const fail = (text, code = 2) => {
  process.stderr.write(`fake git: ${text}\n`);
  process.exit(code);
};
/** The first argument after `--`: the address a command names. */
const address = () => {
  const at = rest.indexOf("--");
  return at < 0 ? undefined : rest[at + 1];
};
const tasks = (dir) => (existsSync(dir) ? readdirSync(dir).filter((name) => /^[0-9a-f]{64}$/.test(name)).sort() : []);
/** Every anchor file a folder holds, as `task/file`, sorted. */
const anchors = (dir) => tasks(dir).flatMap((task) => readdirSync(join(dir, task)).filter((file) => /^[0-9]{12}\.json$/.test(file)).sort().map((file) => `${task}/${file}`));
/** The id of the "commit" a folder is at: a digest of every anchor it holds. */
const commitOf = (dir) => {
  const hash = createHash("sha1");
  for (const path of anchors(dir)) hash.update(`${path}\0`).update(readFileSync(join(dir, path))).update("\0");
  return hash.digest("hex");
};
/** The id git gives a file's bytes. */
const blobOf = (bytes) => createHash("sha1").update(`blob ${String(bytes.length)}\0`).update(bytes).digest("hex");
/** Copies every anchor file from one folder to another; an anchor already there with other content is refused. */
const copyAnchors = (from, to) => {
  for (const path of anchors(from)) {
    const source = join(from, path);
    const target = join(to, path);
    mkdirSync(join(to, path.slice(0, 64)), { recursive: true, mode: 0o755 });
    if (existsSync(target)) {
      if (readFileSync(target, "utf8") !== readFileSync(source, "utf8")) fail(`the destination refuses to rewrite ${path}`, 1);
      continue;
    }
    copyFileSync(source, target);
  }
};
/** What a destination's pinned branch is at: nothing until it holds an anchor. A local clone (it has a .git folder) is reported as holding no commit. */
const lsRemote = () => {
  const target = address();
  if (!existsSync(join(target, ".git")) && anchors(target).length > 0) process.stdout.write(`${commitOf(target)}\trefs/heads/main\n`);
};

if (command === "init") {
  const dir = rest.at(-1);
  mkdirSync(join(dir, ".git"), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n");
  process.exit(0);
}
if (repo === null) {
  // With no repository, only the question JUNO asks of the pinned address itself.
  if (command !== "ls-remote") fail(`unsupported ${JSON.stringify(args)}`);
  lsRemote();
  process.exit(0);
}
const objects = join(repo, ".git", "juno-objects");
const committed = join(repo, ".git", "juno-committed");
switch (command) {
  case "ls-remote":
    lsRemote();
    break;
  case "fetch":
    copyAnchors(address(), objects);
    break;
  case "update-ref":
    writeFileSync(committed, "");
    break;
  case "reset":
    copyAnchors(objects, repo);
    break;
  case "pull":
    copyAnchors(address(), objects);
    copyAnchors(objects, repo);
    writeFileSync(committed, "");
    break;
  case "rev-parse":
    if (!rest.some((part) => part.startsWith("refs/juno/remote")) && !existsSync(committed)) process.exit(1);
    process.stdout.write(`${commitOf(objects)}\n`);
    break;
  case "cat-file": {
    // `cat-file blob <commit>:<path>`: the file as the repository holds it.
    const path = rest.at(-1).slice(rest.at(-1).indexOf(":") + 1);
    if (!existsSync(join(objects, path))) fail(`no such file ${path}`, 128);
    process.stdout.write(readFileSync(join(objects, path)));
    break;
  }
  case "ls-tree": {
    // `ls-tree -l --full-tree <commit> -- <paths>`: an anchor, or what is in a task's folder (`<task>/`).
    const asked = rest.slice(rest.indexOf("--") + 1);
    for (const path of anchors(objects)) {
      const bytes = readFileSync(join(objects, path));
      if (asked.some((one) => (one.endsWith("/") ? path.startsWith(one) : path === one))) process.stdout.write(`100644 blob ${blobOf(bytes)} ${String(bytes.length).padStart(7)}\t${path}\n`);
    }
    break;
  }
  case "show": {
    // `show <blob ids>`: their bytes, one after the other.
    const held = new Map(anchors(objects).map((path) => readFileSync(join(objects, path))).map((bytes) => [blobOf(bytes), bytes]));
    for (const id of rest.slice(1)) process.stdout.write(held.get(id) ?? fail(`no such object ${id}`, 128));
    break;
  }
  case "add":
  case "log":
    break;
  case "commit":
    copyAnchors(repo, objects);
    writeFileSync(committed, "");
    break;
  case "push":
    mkdirSync(address(), { recursive: true, mode: 0o755 });
    copyAnchors(objects, address());
    break;
  default:
    fail(`unsupported ${JSON.stringify(args)}`);
}
process.exit(0);
