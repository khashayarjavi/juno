/**
 * What an upgrade must keep, for scripts/rootless/upgrade-check.sh (Increment 2.8; D-655), read as root:
 *
 *   node kept.mjs take <file>      writes down what is there: each file's bytes (as a hash), owner and mode, the engines, the
 *                                  projects, how he approves, and the journal
 *   node kept.mjs compare <file>   exits 1, naming each difference, unless all of it is still so
 *   node kept.mjs held <file> <key>
 *                                  exits 1 unless what scripts/windows/earlier/read.mjs printed holds all of that (D-736)
 *
 * JUNO's own words for the projects and the approval method come in the variables PROJECTS and APPROVAL (one JSON line each).
 */
import { strict as assert } from "node:assert";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const STATE = "/var/lib/juno-runner";
/** Kept to the byte, with the same owner and mode. */
const SAME = [`${STATE}/providers`, `${STATE}/models.jsonc`, `${STATE}/grants`, `${STATE}/journal-key`, "/etc/juno/operator.pub", "/etc/juno/operator.jsonc", "/etc/juno/anchors.json", "/srv/juno-work/diary", "/home/juno-agent/.claude"];
/**
 * Kept, and only added to: what was in each file is still its beginning. Not a record's head.json, which names its newest
 * entry and is written again with each one; `juno doctor` checks every head with its entries and their anchors.
 */
const GROWS = [`${STATE}/journal`];

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function walk(path, each) {
  const facts = lstatSync(path);
  each(path, facts);
  if (facts.isDirectory()) for (const name of readdirSync(path).sort()) walk(join(path, name), each);
}

function take() {
  const same = {};
  for (const root of SAME) walk(root, (path, facts) => { same[path] = `${facts.uid}:${facts.gid} ${(facts.mode & 0o7777).toString(8)} ${facts.isFile() ? hash(readFileSync(path)) : "folder"}`; });
  const grows = {};
  for (const root of GROWS) walk(root, (path, facts) => { if (facts.isFile() && !/lock|\/head\.json$/.test(path)) grows[path] = { size: facts.size, hash: hash(readFileSync(path)) }; });
  const { engines } = JSON.parse(readFileSync("/etc/juno/engines.jsonc", "utf8").replace(/^\/\/.*$/gm, ""));
  return { same, grows, engines, projects: JSON.parse(process.env.PROJECTS), approval: JSON.parse(process.env.APPROVAL) };
}

const [what, file, key] = process.argv.slice(2);
if (what === "take") {
  const now = take();
  // The check must not pass because there was nothing to keep.
  const names = Object.keys(now.same);
  const has = (start) => names.some((name) => name.startsWith(start) && !now.same[name].endsWith("folder"));
  // An approved project's grant is in the journal and in JUNO's own list; the grants folder is for grants written by hand.
  const missing = SAME.filter((root) => !has(root) && root !== `${STATE}/grants`);
  if (now.projects.length === 0) missing.push("the projects");
  if (missing.length > 0 || Object.keys(now.grows).length === 0 || Object.keys(now.engines).length !== 2) throw new Error(`nothing to keep in: ${missing.join(", ")} (engines: ${Object.keys(now.engines).join(", ")})`);
  writeFileSync(file, JSON.stringify(now));
  process.stdout.write(`kept.mjs: projects ${JSON.stringify(now.projects)}\nkept.mjs: ${String(names.length)} files and folders, ${String(Object.keys(now.grows).length)} journal files, engines ${Object.keys(now.engines).join(" and ")}\n`);
} else if (what === "compare") {
  const before = JSON.parse(readFileSync(file, "utf8"));
  const now = take();
  const wrong = [];
  for (const [path, facts] of Object.entries(before.same)) if (now.same[path] !== facts) wrong.push(`${path}: was ${facts}, is ${now.same[path] ?? "gone"}`);
  for (const [path, was] of Object.entries(before.grows)) if (!existsSync(path) || hash(readFileSync(path).subarray(0, was.size)) !== was.hash) wrong.push(`${path}: what was in it is not there as it was`);
  for (const part of ["engines", "projects", "approval"]) if (JSON.stringify(before[part]) !== JSON.stringify(now[part])) wrong.push(`${part}: was ${JSON.stringify(before[part])}, is ${JSON.stringify(now[part])}`);
  if (wrong.length > 0) {
    process.stderr.write(`kept.mjs: the upgrade changed:\n  ${wrong.join("\n  ")}\n`);
    process.exitCode = 1;
  } else process.stdout.write(`kept.mjs: all ${String(Object.keys(before.same).length)} files and folders are the same, the journal only grew, and the engines, projects and approval method are as they were\n`);
} else if (what === "held") {
  const held = JSON.parse(readFileSync(file, "utf8"));
  const [diary, ...more] = held.projects;
  assert.deepEqual({ ...diary, loose: diary.loose.map(({ path, base64 }) => [path, Buffer.from(base64, "base64").toString()]) }, { id: "diary", trust: "build", git: false, head: null, loose: [["day-1.md", "my diary\n"]] });
  assert.deepEqual([more, held.packages], [[], []]);
  for (const [part, path] of [["settings", "/etc/juno/operator.jsonc"], ["models", `${STATE}/models.jsonc`], ["providers", `${STATE}/providers/providers.jsonc`]]) assert.equal(held[part], readFileSync(path, "utf8"), part);
  assert.deepEqual(held.keys.map((each) => each.key.trim() === readFileSync(key, "utf8").trim()), [true]);
  process.stdout.write("kept.mjs: the project, the settings, the models, the providers and their key are read whole\n");
} else {
  process.stderr.write("usage: kept.mjs take|compare|held <file>\n");
  process.exitCode = 2;
}
