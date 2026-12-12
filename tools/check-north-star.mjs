// The pull request North Star check (docs/plans/phase-0-reset.md, Increment 0.1 item 2; CLAUDE.md §0 rule 3 and §4;
// spec/north-star.md §6 rule 3; DECISIONS.md D-480).
//
// A pull request's description must contain, each on a line of its own:
//
//   Layer: L<n>[, L<n>...]          the layers of spec/architecture.md §2 it advances (L0 to L8), none twice
//   North Star: <one sentence>      how it moves JUNO toward the mothership
//
// Lines inside a fenced code block or an HTML comment do not count: neither is the description's own statement (a
// pasted template, or text GitHub does not show). A placeholder left from the template (`<...>`) does not count.
//
// Usage:
//   node tools/check-north-star.mjs               reads the pull request from $GITHUB_EVENT_PATH (GitHub's event file)
//   node tools/check-north-star.mjs --self-test   proves the check rejects every description it must reject
//
// The description is read from the event file, never interpolated into a command: it is untrusted text (D-260).

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import console from "node:console";
import process from "node:process";

const LAYER_LINE = /^Layer:[ \t]+(L[0-8](?:,[ \t]*L[0-8])*)[ \t]*$/;
const NORTH_STAR_LINE = /^North Star:[ \t]+(.+?)[ \t]*$/;

/**
 * The description's own lines: without HTML comments, without fenced code blocks, CRLF read as LF.
 * @param {string} body
 * @returns {string[]}
 */
function ownLines(body) {
  const uncommented = body.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  /** @type {string[]} */
  const lines = [];
  let fence = null;
  for (const line of uncommented.split("\n")) {
    const marker = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null && marker !== undefined) {
      fence = marker;
      continue;
    }
    if (fence !== null) {
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null;
      continue;
    }
    lines.push(line);
  }
  return lines;
}

/**
 * What is wrong with a pull request description, as plain sentences; empty when it passes.
 * @param {unknown} body
 * @returns {string[]}
 */
export function northStarProblems(body) {
  if (typeof body !== "string" || body.trim() === "") {
    return ["The description is empty. It needs a 'Layer: L<n>' line and a 'North Star: <one sentence>' line."];
  }
  const lines = ownLines(body);
  /** @type {string[]} */
  const problems = [];

  const layers = lines.map((line) => LAYER_LINE.exec(line)?.[1]).filter((value) => value !== undefined);
  if (layers.length === 0) {
    problems.push("No 'Layer: L<n>[, L<n>...]' line naming the layers of spec/architecture.md §2 (L0 to L8).");
  } else if (layers.length > 1) {
    problems.push("More than one 'Layer:' line. Name every layer on one line.");
  } else {
    const named = (layers[0] ?? "").split(",").map((layer) => layer.trim());
    if (new Set(named).size !== named.length) problems.push("The 'Layer:' line names a layer twice.");
  }

  const stars = lines.map((line) => NORTH_STAR_LINE.exec(line)?.[1]).filter((value) => value !== undefined);
  if (stars.length === 0) {
    problems.push("No 'North Star: <one sentence>' line saying how this moves JUNO toward the mothership.");
  } else if (stars.length > 1) {
    problems.push("More than one 'North Star:' line. State the purpose in one sentence on one line.");
  } else {
    const sentence = stars[0] ?? "";
    if (/^<.*>$/.test(sentence) || /<one sentence/i.test(sentence)) {
      problems.push("The 'North Star:' line is still the template's placeholder.");
    } else if (sentence.split(/\s+/).length < 4 || !/[.!?]$/.test(sentence)) {
      problems.push("The 'North Star:' line must be one full sentence, ending with a full stop.");
    }
  }
  return problems;
}

const GOOD = [
  "## Phase 0, Increment 0.1: Adoption",
  "",
  "Layer: L0",
  "North Star: The charter becomes binding in the repository, so every later change is measured against the mothership.",
  "",
].join("\n");

/** Every case the check must decide, with the verdict it must give. */
const CASES = /** @type {const} */ ([
  ["a full description", GOOD, true],
  ["several layers", GOOD.replace("Layer: L0", "Layer: L0, L2, L3"), true],
  ["CRLF line ends", GOOD.replace(/\n/g, "\r\n"), true],
  ["no description at all", null, false],
  ["an empty description", "  \n", false],
  ["no Layer line", GOOD.replace("Layer: L0\n", ""), false],
  ["no North Star line", GOOD.replace(/North Star:.*\n/, ""), false],
  ["a layer that does not exist", GOOD.replace("Layer: L0", "Layer: L9"), false],
  ["the template's Layer placeholder", GOOD.replace("Layer: L0", "Layer: L<n>[, L<n>...]"), false],
  ["a layer named twice", GOOD.replace("Layer: L0", "Layer: L2, L2"), false],
  ["two Layer lines", GOOD.replace("Layer: L0", "Layer: L0\nLayer: L2"), false],
  ["text after the layers", GOOD.replace("Layer: L0", "Layer: L0 and more"), false],
  ["the template's North Star placeholder", GOOD.replace(/North Star:.*\n/, "North Star: <one sentence: how this moves JUNO toward the mothership>\n"), false],
  ["an empty North Star line", GOOD.replace(/North Star:.*\n/, "North Star: \n"), false],
  ["a North Star fragment, not a sentence", GOOD.replace(/North Star:.*\n/, "North Star: process\n"), false],
  ["the lines only inside a code fence", "```\nLayer: L0\nNorth Star: The charter becomes binding in the repository today.\n```\n", false],
  ["the lines only inside an HTML comment", "<!--\nLayer: L0\nNorth Star: The charter becomes binding in the repository today.\n-->\n", false],
  ["the lines indented, not their own", GOOD.replace("Layer: L0", "  Layer: L0"), false],
]);

/** @returns {string[]} the cases the check decided wrongly */
export function selfTestFailures() {
  return CASES.filter(([, body, passes]) => (northStarProblems(body).length === 0) !== passes).map(([name]) => name);
}

function main() {
  if (process.argv[2] === "--self-test") {
    const failures = selfTestFailures();
    if (failures.length > 0) {
      console.error(`north star check self-test FAILED on: ${failures.join("; ")}`);
      process.exit(1);
    }
    console.log(`north star check self-test: ${String(CASES.length)} cases decided as required`);
    return;
  }
  const eventPath = process.env["GITHUB_EVENT_PATH"];
  if (eventPath === undefined || eventPath === "") {
    console.error("north star check: GITHUB_EVENT_PATH is not set; this check runs on a pull request event.");
    process.exit(1);
  }
  const event = JSON.parse(readFileSync(eventPath, "utf8"));
  const pullRequest = event?.pull_request;
  if (pullRequest === undefined || pullRequest === null) {
    console.error("north star check: the event is not a pull request.");
    process.exit(1);
  }
  const problems = northStarProblems(pullRequest.body);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`::error::${problem}`);
    console.error("See CLAUDE.md §4 for the description every pull request needs.");
    process.exit(1);
  }
  console.log("north star check: the description names its layers and its North Star purpose.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
