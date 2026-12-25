// The setup scripts as they are published: the repository's, with what JUNO is and where filled in (DECISIONS.md D-735,
// D-755). What JUNO itself decides (how patient a download is, how Windows names its proxy) comes from JUNO with `own`, and is
// never written here again.
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * @typedef {Record<string, string | number>} Taken
 * @typedef {{ from: string, size: number, room: number, targets: Record<string, { file: string, sha256: string }>, taken: Taken, whole?: string }} Values
 */

/**
 * What the scripts take from JUNO itself: the modules `own-download` and `platform`.
 * @param {Pick<typeof import("../packages/runner/src/own-download.js"), "DOWNLOAD_PAUSE_SECONDS" | "DOWNLOAD_STALL_SECONDS" | "DOWNLOAD_TRIES">} downloads
 * @param {Pick<typeof import("../packages/platform/src/index.js"), "DRIVERS">} platform
 * @returns {Taken}
 */
export function own({ DOWNLOAD_PAUSE_SECONDS, DOWNLOAD_STALL_SECONDS, DOWNLOAD_TRIES }, { DRIVERS }) {
  /** @type {readonly string[]} */
  const argv = DRIVERS.win32?.setup.proxy("").argv ?? [];
  return { STALL: DOWNLOAD_STALL_SECONDS.default, PAUSE: DOWNLOAD_PAUSE_SECONDS.default, TRIES: DOWNLOAD_TRIES.default, PROXY: argv[argv.indexOf("-Command") + 1] ?? "" };
}

/**
 * `scripts/setup/<name>` filled in. `targets`: what `juno.json` says of each; `taken`: as `own` answers; `whole`: the byte
 * at which JUNO itself begins in the script.
 * @param {string} name
 * @param {Values} values
 */
export function setupScript(name, { from, size, room, targets, taken, whole = "0" }) {
  /** @type {Taken} */
  const values = { FROM: from, SIZE: size, ROOM: room, WHOLE: whole, ...taken };
  const text = readFileSync(join("scripts", "setup", name), "utf8").replace(/@(?:FILE-([a-z0-9-]+)|SUM-([a-z0-9-]+)|([A-Z]+))@/g, (_all, file, sum, value) => (file !== undefined ? (targets[file]?.file ?? "none") : sum !== undefined ? (targets[sum]?.sha256 ?? "none") : String(values[value])));
  // A command file with Unix's line ends is not read right.
  return name.endsWith(".cmd") ? text.replace(/\r?\n/g, "\r\n") : text;
}

/**
 * juno-setup.sh with the whole JUNO behind it.
 * @param {Values} values
 * @param {string} archive
 */
export function wholeSh(values, archive) {
  // As long as what takes its place, so that the script's length does not change. No zero stands before the number: macOS'
  // tail reads such a one as octal.
  /** @param {string} whole */
  const at = (whole) => Buffer.from(setupScript("juno-setup.sh", { ...values, whole }));
  const { length } = at("0000000000");
  return Buffer.concat([at(String(length + 1).padEnd(10)), readFileSync(archive)]);
}
