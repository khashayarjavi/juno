import { FRONT_CHARACTERS, type Manifest, judgeManifest } from "./manifest.js";
import { PackageRefusal } from "./refusal.js";

/**
 * A plain Agent Skills folder as a package (plan item 1): the folder installs unchanged, and JUNO writes the manifest
 * around it from what SKILL.md's front matter says. The same SKILL.md always gives the same manifest.
 */

/** The package format a written manifest names: the first, so the same skill keeps its content hash when the format grows. */
const WRITTEN_FORMAT = "1.0.0";

type Front = { readonly values: ReadonlyMap<string, string>; readonly lists: ReadonlyMap<string, readonly string[]> };

function unquote(text: string): string {
  const value = text.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      return String(JSON.parse(value));
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value.replace(/\s#[^]*$/, "").trimEnd();
}

/** The parts of YAML that skills' front matter uses: `key: value`, quoted, folded or block text, lists, and one nested table (`metadata.version`). */
export function readFront(text: string): Front {
  const values = new Map<string, string>();
  const lists = new Map<string, string[]>();
  // One character more than the format takes: enough to know that it is too long.
  const start = text.replace(/^\uFEFF/, "").slice(0, FRONT_CHARACTERS + 1);
  const lines = start.split(/\r?\n/);
  if (lines[0]?.trimEnd() !== "---") return { values, lists };
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (end === -1 && start.length > FRONT_CHARACTERS) throw new PackageRefusal(`the part between the --- lines at the top of its SKILL.md is longer than ${String(FRONT_CHARACTERS)} characters, the most the package format takes`);
  let table = "";
  let key = "";
  let block: string | null = null;
  for (const line of lines.slice(1, end === -1 ? 1 : end)) {
    const indented = /^\s/.test(line);
    if (block !== null && (indented || line.trim() === "")) {
      values.set(key, `${values.get(key) ?? ""}${(values.get(key) ?? "") === "" ? "" : block}${line.trim()}`);
      continue;
    }
    block = null;
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const item = /^\s*-\s([^]*)$/.exec(line);
    if (item !== null && key !== "") {
      lists.set(key, [...(lists.get(key) ?? []), unquote(item[1] ?? "")]);
      continue;
    }
    const pair = /^\s*([A-Za-z0-9_-]+):(?:\s([^]*))?$/.exec(line);
    if (pair === null) {
      // A plain value going on over the next, indented, line.
      if (indented && key !== "" && values.has(key)) values.set(key, `${values.get(key) ?? ""} ${line.trim()}`.trim());
      continue;
    }
    const [, name = "", after = ""] = pair;
    const rest = after.trim();
    if (!indented) table = rest === "" ? name : "";
    key = indented && table !== "" ? `${table}.${name}` : name;
    if (/^[|>][+-]?\d?$/.test(rest)) {
      block = rest.startsWith("|") ? "\n" : " ";
      values.set(key, "");
    } else if (rest.startsWith("[") && rest.endsWith("]")) {
      lists.set(key, rest.slice(1, -1).split(",").map(unquote).filter((entry) => entry !== ""));
    } else if (rest !== "") {
      values.set(key, unquote(rest));
    }
  }
  return { values, lists };
}

/** Splits `Read, Bash(git add:*) Grep` at its commas and spaces, never inside parentheses. */
function toolNames(text: string): string[] {
  const names: string[] = [];
  let name = "";
  let inside = false;
  for (const char of text) {
    if (!inside && /[\s,]/.test(char)) {
      names.push(name);
      name = "";
      continue;
    }
    if (char === "(") inside = true;
    else if (char === ")") inside = false;
    name += char;
  }
  return [...names, name].filter((each) => each !== "");
}

/** THE package name made from any name (D-413): lower-case letters, digits and -, starting with a letter. */
export function packageName(text: string): string {
  const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "");
  return /^[a-z]/.test(slug) ? slug : `skill${slug === "" ? "" : `-${slug}`}`;
}

/** The manifest JUNO writes around a skill; `folder` names it when its front matter does not. */
export function skillManifest(text: string, folder: string): Manifest {
  const { values, lists } = readFront(text);
  const said = values.get("name") ?? "";
  const name = packageName(said === "" ? folder : said);
  const version = values.get("metadata.version") ?? values.get("version") ?? "";
  const tools = [...new Set([...(lists.get("allowed-tools") ?? []), ...toolNames(values.get("allowed-tools") ?? "")])];
  return judgeManifest({
    format: 1,
    name,
    ...(said === "" || said === name ? {} : { title: said.slice(0, 200) }),
    description: (values.get("description") ?? "").slice(0, 2_000),
    kind: "skill",
    version: /^\d{1,9}(\.\d{1,9}){0,2}$/.test(version) ? [...version.split("."), "0", "0"].slice(0, 3).map((part) => String(Number(part))).join(".") : "0.0.0",
    extension_points: [{ point: "skills", hook: "provide" }],
    capabilities: tools.map((tool) => ({ name: tool, why: "" })),
    needs: { package: WRITTEN_FORMAT },
  });
}
