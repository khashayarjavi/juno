// Puts JUNO's downloads at their public address: the release `next` of this repository (the director's order of 2026-12-25,
// D-747; DECISIONS.md D-761). Run by .github/workflows/publish.yml alone, on a push to main, once every job of that commit is
// green, with the downloads those jobs made and used. The list and the two setup scripts go last, so that no computer is
// ever pointed at a file that is not there; the archives of the JUNO before stay, for who is fetching one at that moment.
//
//   node tools/publish.mjs <folder made by `make pack`> <commit> <owner/repository>
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const TAG = "next";
const ARCHIVE = /^juno-(?:windows|macos|linux)-(?:x64|arm64)-[0-9a-f]{16}\.tar\.gz$/;
const WHOLE = /^juno-whole-(?:windows-(?:x64|arm64)\.zip|(?:macos|linux)-(?:x64|arm64)\.sh)$/;
const LAST = ["juno-setup.cmd", "juno-setup.sh", "juno.json"];

/**
 * What is put up, in its order, from what is in the folder: nothing but the downloads, each as its list says it is.
 * @param {readonly string[]} names the files in the folder
 * @param {{ version: string, targets: Record<string, { file: string, sha256: string }> }} list juno.json
 * @param {string} commit
 * @param {(name: string) => string} sum the SHA-256 of a file of the folder
 * @returns {string[]}
 */
export function wanted(names, list, commit, sum) {
  if (list.version !== commit) throw new Error(`these downloads were made from ${list.version}, not from ${commit}`);
  const archives = Object.values(list.targets);
  if (archives.length !== 6) throw new Error(`there are downloads for ${archives.length} kinds of machine, not for 6`);
  for (const { file, sha256 } of archives) if (!ARCHIVE.test(file) || !names.includes(file) || sum(file) !== sha256) throw new Error(`${file} is not what the list says`);
  const whole = names.filter((name) => WHOLE.test(name)).sort();
  if (whole.length !== 6) throw new Error(`there are ${whole.length} whole downloads, not 6`);
  for (const name of LAST) if (!names.includes(name)) throw new Error(`${name} is missing`);
  return [...archives.map(({ file }) => file).sort(), ...whole, ...LAST];
}

/**
 * The archives at the address that nobody needs any more: neither the new list nor the one before it names them.
 * @param {readonly string[]} there
 * @param {readonly string[]} needed
 * @returns {string[]}
 */
export const old = (there, needed) => there.filter((name) => ARCHIVE.test(name) && !needed.includes(name));

/**
 * Whether an archive is at the address in full: its name says what it holds, but not that an upload came to its end.
 * @param {{ size: number, state: string } | undefined} asset
 * @param {number} size
 * @returns {boolean}
 */
export const arrived = (asset, size) => asset !== undefined && asset.state === "uploaded" && asset.size === size;

async function main(/** @type {string} */ folder, /** @type {string} */ commit, /** @type {string} */ repository) {
  const gh = async (/** @type {string[]} */ ...words) => (await run("gh", words, { maxBuffer: 64 * 1024 * 1024 })).stdout;
  // A push that came after this one publishes its own; an older JUNO never takes a newer one's place.
  const now = (await gh("api", `repos/${repository}/commits/main`, "--jq", ".sha")).trim();
  if (now !== commit) {
    process.stdout.write(`main has gone on to ${now}, which is published by its own run: nothing was changed\n`);
    return;
  }
  const sum = (/** @type {string} */ name) => createHash("sha256").update(readFileSync(join(folder, name))).digest("hex");
  const files = wanted(readdirSync(folder), JSON.parse(readFileSync(join(folder, "juno.json"), "utf8")), commit, sum);
  writeFileSync(join(folder, "SHA256SUMS"), files.map((name) => `${sum(name)}  ${name}\n`).join(""));
  /** @type {{ tag_name: string, id: number }[]} */
  const releases = JSON.parse(await gh("api", `repos/${repository}/releases?per_page=100`));
  const words = ["--title", "JUNO", "--notes", `JUNO, made and tested from commit ${commit}. How to set it up: docs/using-juno.md. The sum of each file is in SHA256SUMS.`];
  if (!releases.some(({ tag_name: tag }) => tag === TAG)) await gh("release", "create", TAG, "--repo", repository, "--target", commit, ...words);
  /** @type {{ assets: { name: string, size: number, state: string }[] }} */
  const { assets } = JSON.parse(await gh("release", "view", TAG, "--repo", repository, "--json", "assets"));
  const there = assets.map(({ name }) => name);
  /** @type {string[]} */
  let before = [];
  if (there.includes("juno.json")) before = Object.values(/** @type {{ targets: Record<string, { file: string }> }} */ (JSON.parse(await gh("release", "download", TAG, "--repo", repository, "--pattern", "juno.json", "--output", "-"))).targets).map(({ file }) => file);
  for (const name of [...files.filter((each) => !LAST.includes(each)), "SHA256SUMS", ...LAST]) {
    if (ARCHIVE.test(name) && arrived(assets.find((asset) => asset.name === name), statSync(join(folder, name)).size)) continue;
    await gh("release", "upload", TAG, join(folder, name), "--clobber", "--repo", repository);
    process.stdout.write(`${name} is at its address\n`);
  }
  await gh("api", "-X", "PATCH", `repos/${repository}/git/refs/tags/${TAG}`, "-f", `sha=${commit}`, "-F", "force=true");
  await gh("release", "edit", TAG, "--repo", repository, ...words);
  // For the jobs that set JUNO up from the address.
  if (process.env["GITHUB_OUTPUT"] !== undefined) appendFileSync(process.env["GITHUB_OUTPUT"], "published=yes\n");
  for (const name of old(there, [...files, ...before])) await gh("release", "delete-asset", TAG, name, "--yes", "--repo", repository);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [folder, commit, repository] = process.argv.slice(2);
  if (folder === undefined || commit === undefined || repository === undefined) throw new Error("usage: node tools/publish.mjs <folder> <commit> <owner/repository>");
  await main(folder, commit, repository);
}
