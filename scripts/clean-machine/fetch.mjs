// JUNO's downloads for this machine from their real public address, each checked against its sum, for the test that sets
// JUNO up from there (D-747, D-761). The certificate for the scripted Claude model is the run's own.
//
//   node scripts/clean-machine/fetch.mjs <address> <commit> <folder>
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { Buffer } from "node:buffer";

const [address, commit, folder] = process.argv.slice(2);
const target = `${{ win32: "windows", darwin: "macos" }[process.platform] ?? "linux"}-${process.arch}`;
mkdirSync(folder, { recursive: true });
const fetched = async (name) => {
  const answer = await globalThis.fetch(`${address}/${name}`);
  if (!answer.ok) throw new Error(`${address}/${name}: HTTP ${answer.status}`);
  return Buffer.from(await answer.arrayBuffer());
};
const list = JSON.parse((await fetched("juno.json")).toString("utf8"));
if (list.version !== commit) throw new Error(`the address gives JUNO of ${list.version}, not of ${commit}`);
const sums = new Map((await fetched("SHA256SUMS")).toString("utf8").trim().split("\n").map((line) => line.split("  ").reverse()));
for (const name of [list.targets[target].file, `juno-whole-${target}.${target.startsWith("windows") ? "zip" : "sh"}`, `juno-setup.${target.startsWith("windows") ? "cmd" : "sh"}`]) {
  const bytes = await fetched(name);
  if (createHash("sha256").update(bytes).digest("hex") !== sums.get(name)) throw new Error(`${name} is not what SHA256SUMS says`);
  writeFileSync(join(folder, name), bytes);
  process.stdout.write(`${name}: ${bytes.length} bytes\n`);
}
