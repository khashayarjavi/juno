// The licence text of every part that is in JUNO's downloads (Phase 3A, step 3; the director's order of 2026-12-25, D-747;
// DECISIONS.md D-761). A part whose text is not to be had stops the making of the downloads. The texts in tools/licences are
// the SPDX project's (https://github.com/spdx/license-list-data): for the few parts that name a licence and bring no file.
//
//   node tools/licences.mjs <a program's folder> <a kind of machine, as Rust names it> <file>
//
// writes what one of JUNO's own programs is compiled from, with each text, for `make pack` to put beside the others.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import process from "node:process";
import { URL, fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const OWN_FILE = /^(?:licen[cs]e|copying|copyright|notice|unlicen[cs]e|ofl)/i;
const STANDARD = fileURLToPath(new URL("licences/", import.meta.url));

/** What a compiler makes, and a linker takes in: in a crate it is somebody's program without its source. */
const COMPILED = /\.(?:lib|a|o|obj|dll|so|dylib|exe)$/i;
/** These crates' compiled files only name what Windows itself brings; nothing of them gets into a program. */
const NAMES_ONLY = /^(?:windows_|winapi-)[a-z0-9_-]+$/;
/** Another maker's compiled part that a crate brings and a linker puts into JUNO's program, with its own terms, by the crate it is in. */
const BROUGHT = new Map([
  // Compared byte for byte with Microsoft's own package of that version (nuget.org, Microsoft.Web.WebView2), where the two texts come from.
  ["webview2-com-sys 0.39.1", { name: "Microsoft's WebView2 loader", version: "1.0.3800.47", licence: "BSD-3-Clause", by: "Microsoft Corporation", texts: "webview2-loader" }],
]);

/** @typedef {{ name: string, version: string, licence: string, by: string }} Part */
/** @typedef {{ name: string, version: string, licence: string, text: string }} Licenced */

/**
 * What a part's own folder says of its licence, or, where it says nothing, the standard text of the first licence it names that JUNO has one of.
 * @param {Part} part
 * @param {string} folder
 * @returns {Licenced}
 */
export function textOf({ name, version, licence, by }, folder) {
  const files = existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).filter((each) => each.isFile() && OWN_FILE.test(each.name)).map((each) => each.name).sort() : [];
  const own = files.map((file) => readFileSync(join(folder, file), "utf8").trim()).filter((text) => text !== "");
  if (own.length > 0) return { name, version, licence, text: own.join("\n\n") };
  const named = licence.split(/ OR | AND |\/|[()]/).map((each) => each.trim()).find((each) => /^[A-Za-z0-9.-]+$/.test(each) && existsSync(join(STANDARD, `${each}.txt`)));
  if (named === undefined) throw new Error(`${name} ${version} brings no text of its licence (${licence || "it names none"}), and tools/licences has none`);
  const standard = readFileSync(join(STANDARD, `${named}.txt`), "utf8").trim();
  return { name, version, licence, text: `${name} is by ${by || `the authors of ${name}`}, and is given under this licence:\n\n${standard.replace(/^Copyright.*<.*$/m, `Copyright (c) ${by || `the authors of ${name}`}`)}` };
}

/**
 * The folders within a package that have a licence of their own: another maker's part that it brings along.
 * @param {string} folder
 * @returns {string[]}
 */
const within = (folder) =>
  readdirSync(folder, { withFileTypes: true }).filter((each) => each.isDirectory() && each.name !== "node_modules").flatMap(({ name }) => {
    const at = join(folder, name);
    return [...(readdirSync(at, { withFileTypes: true }).some((each) => each.isFile() && OWN_FILE.test(each.name) && !/\.[cm]?[jt]s$/.test(each.name)) ? [at] : []), ...within(at)];
  });

/**
 * Every package in a folder of packages, and in theirs.
 * @param {string} folder
 * @returns {Licenced[]}
 */
export function packagesIn(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).filter((each) => each.isDirectory() && !each.name.startsWith(".")).flatMap(({ name }) => {
    const at = join(folder, name);
    if (name.startsWith("@")) return packagesIn(at);
    if (!existsSync(join(at, "package.json"))) return [];
    const said = JSON.parse(readFileSync(join(at, "package.json"), "utf8"));
    const by = typeof said.author === "string" ? said.author : (said.author?.name ?? "");
    return [textOf({ name: said.name, version: said.version, licence: typeof said.license === "string" ? said.license : "", by }, at), ...within(at).map((part) => textOf({ name: [said.name, ...relative(at, part).split(sep)].join("/"), version: said.version, licence: "", by }, part)), ...packagesIn(join(at, "node_modules"))];
  });
}

/**
 * What a crate brings compiled, by its own terms. A crate that brings some and is not known here stops the making of the downloads.
 * @param {string} name
 * @param {string} version
 * @param {string} folder
 * @returns {Licenced[]}
 */
export function broughtBy(name, version, folder) {
  if (NAMES_ONLY.test(name) || !readdirSync(folder, { recursive: true, withFileTypes: true }).some((file) => file.isFile() && COMPILED.test(file.name) && statSync(join(file.parentPath, file.name)).size > 0)) return [];
  const part = BROUGHT.get(`${name} ${version}`);
  if (part === undefined) throw new Error(`${name} ${version} brings a compiled part of somebody's: find whose it is and its terms, and name it in tools/licences.mjs`);
  return [textOf(part, join(STANDARD, part.texts))];
}

/**
 * Everything one of JUNO's own programs is compiled from, on one kind of machine; Rust's own library is in each.
 * @param {string} folder
 * @param {string} target
 * @returns {Promise<Licenced[]>}
 */
export async function cratesOf(folder, target) {
  const options = { cwd: folder, maxBuffer: 256 * 1024 * 1024 };
  const [tree, all, rust] = await Promise.all([
    run("cargo", ["tree", "--locked", "--target", target, "--edges", "normal,build", "--prefix", "none", "--format", "{p}"], options),
    run("cargo", ["metadata", "--locked", "--format-version", "1"], options),
    run("rustc", ["--version"], options),
  ]);
  const inIt = new Set([...tree.stdout.matchAll(/^(\S+) v(\S+)/gm)].map(([, name, version]) => `${name} ${version}`));
  /** @type {{ name: string, version: string, source: string | null, license: string | null, authors: string[], manifest_path: string }[]} */
  const packages = JSON.parse(all.stdout).packages;
  const parts = packages.filter(({ name, version, source }) => source !== null && inIt.has(`${name} ${version}`));
  return [
    textOf({ name: "Rust's standard library", version: rust.stdout.split(" ")[1] ?? "", licence: "MIT OR Apache-2.0", by: "The Rust Project contributors" }, ""),
    ...parts.flatMap(({ name, version, license, authors, manifest_path: at }) => [textOf({ name, version, licence: license ?? "", by: authors.join(", ") }, dirname(at)), ...broughtBy(name, version, dirname(at))]),
  ];
}

/**
 * The one file: each part by its name, and each text once, under the names of those it is for.
 * @param {readonly Licenced[]} parts
 * @returns {string}
 */
export function page(parts) {
  /** @type {Map<string, Set<string>>} */
  const texts = new Map();
  for (const { name, version, licence, text } of parts) texts.set(text, new Set([...(texts.get(text) ?? []), `${name} ${version} (${licence || "see the text"})`]));
  const line = "=".repeat(78);
  return [
    "What JUNO is made of, and the licence of each part. Each has the terms below, which its makers ask to be passed on with it.",
    ...[...texts].map(([text, names]) => [line, ...[...names].sort(), line, "", text.replace(/\r\n/g, "\n")].join("\n")),
  ].join("\n\n") + "\n";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [folder, target, file] = process.argv.slice(2);
  if (folder === undefined || target === undefined || file === undefined) throw new Error("usage: node tools/licences.mjs <folder> <kind of machine> <file>");
  writeFileSync(file, `${JSON.stringify(await cratesOf(folder, target))}\n`);
}
