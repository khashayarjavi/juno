import { closeSync, fstatSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createContext, Script } from "node:vm";
import { platform } from "../../platform/src/index.js";
import { CallFailed, type ProjectFiles, textOf } from "./files.js";
import { ofCall } from "./words.js";

/** Finding files by name and searching in them (Phase 3A Increment 3A.9), held folder by held folder: no link is followed, and no file an AI may not have is opened or named. */

/** Whether one name fits one part of a pattern: `*`, `?` and `[...]`. It goes back only to the last `*`, so no pattern can make it slow. */
function fitsName(name: string, part: string): boolean {
  const signs = [...part.matchAll(/\[(!|\^)?([^\]]+)\]|\*+|[\s\S]/gu)].map(([sign, not, set]): ((letter: string) => boolean) | "any" => {
    if (sign.startsWith("*")) return "any";
    if (sign === "?") return () => true;
    if (set === undefined) return (letter) => letter === sign;
    const ranges = [...set.matchAll(/([\s\S])-([\s\S])|([\s\S])/gu)].map(([, from, to, one]) => [from ?? one ?? "", to ?? one ?? ""] as const);
    return (letter) => ranges.some(([from, to]) => letter >= from && letter <= to) !== (not !== undefined);
  });
  const letters = [...name];
  let [at, sign, star, from] = [0, 0, -1, 0];
  while (at < letters.length) {
    const wanted = signs[sign];
    if (wanted === "any") [star, from, sign] = [sign, at, sign + 1];
    else if (wanted?.(letters[at] ?? "") === true) [at, sign] = [at + 1, sign + 1];
    else if (star >= 0) [from, at, sign] = [from + 1, from + 1, star + 1];
    else return false;
  }
  while (signs[sign] === "any") sign += 1;
  return sign === signs.length;
}

const MOST_WAYS = 200;
/** `{a,b}` written out: every way to read the pattern. */
function ways(pattern: string): readonly string[] {
  let all = [pattern];
  for (;;) {
    const next = all.flatMap((each) => {
      const found = /\{([^{}]*)\}/.exec(each);
      return found?.[1] === undefined ? [each] : found[1].split(",").map((one) => each.slice(0, found.index) + one + each.slice(found.index + found[0].length));
    });
    if (next.length > MOST_WAYS) throw new CallFailed(ofCall("slow_pattern"));
    if (next.every((each, index) => each === all[index]) && next.length === all.length) return next;
    all = next;
  }
}

/** THE reading of a file pattern: whether a path, its names joined by `/`, fits it. */
export function globbed(pattern: string): (path: string) => boolean {
  const read = ways(pattern.replace(/^\.\//, "")).map((each) => each.split("/").filter((part) => part !== ""));
  const fits = (names: readonly string[], parts: readonly string[]): boolean => {
    // From the end: which rests of the names fit the rest of the pattern.
    let rests = Array.from({ length: names.length + 1 }, (_, at) => at === names.length);
    for (const part of [...parts].reverse()) {
      const next = new Array<boolean>(names.length + 1).fill(false);
      for (let at = names.length; at >= 0; at -= 1) next[at] = part === "**" ? rests[at] === true || next[at + 1] === true : at < names.length && rests[at + 1] === true && fitsName(names[at] ?? "", part);
      rests = next;
    }
    return rests[0] === true;
  };
  return (path) => {
    const names = path.split("/");
    return read.some((parts) => fits(names, parts));
  };
}

export type SearchLimits = {
  /** Folders whose files are packages or made by programs: passed over unless the search starts in one. */
  readonly skipped: (name: string) => boolean;
  /** Files no AI may have, by their whole path. */
  readonly refused: (path: string) => boolean;
  readonly bytes: number;
  readonly seconds: number;
  readonly signal: AbortSignal;
  readonly now: () => number;
};
type Seen = { readonly path: string; readonly name: string; readonly folder: number };

/** Hands each file under `path` to `see`, by its path from there. It lets JUNO do other work between folders. */
async function eachFile(files: ProjectFiles, path: string, hidden: boolean, limits: SearchLimits, until: number, see: (file: Seen) => boolean): Promise<void> {
  const system = platform().files;
  const walk = async (folder: number, way: string): Promise<boolean> => {
    await new Promise((resolve) => setImmediate(resolve));
    if (limits.signal.aborted) return false;
    if (limits.now() > until) throw new CallFailed(ofCall("failed", { why: `the search took more than ${String(limits.seconds)} s; look in a smaller folder` }));
    const entries = readdirSync(system.held(folder), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      if (!hidden && entry.name.startsWith(".")) continue;
      const at = way === "" ? entry.name : `${way}/${entry.name}`;
      if (limits.refused(join(path, at))) continue;
      if (entry.isFile()) {
        if (!see({ path: at, name: entry.name, folder })) return false;
      } else if (entry.isDirectory() && !limits.skipped(entry.name)) {
        let inner: number;
        try {
          inner = system.openFolder(system.held(folder, entry.name));
        } catch {
          // Gone, closed to JUNO or a link by now: nothing of it is searched.
          continue;
        }
        try {
          if (!(await walk(inner, at))) return false;
        } finally {
          system.closeFolder(inner);
        }
      }
    }
    return true;
  };
  // The start is held while the walk goes on.
  const start = files.within(path, (folder, name) => {
    if (name === undefined) return system.openFolder(path);
    const facts = lstatSync(system.held(folder, name), { throwIfNoEntry: false });
    if (facts === undefined) throw new CallFailed(ofCall("failed", { why: `there is nothing at ${path}` }));
    if (facts.isDirectory()) return system.openFolder(system.held(folder, name));
    if (facts.isFile() && !limits.refused(path)) see({ path: name, name, folder });
    return null;
  });
  if (start === null) return;
  try {
    await walk(start, "");
  } finally {
    system.closeFolder(start);
  }
}

export async function findFiles(files: ProjectFiles, path: string, asked: { readonly pattern: string; readonly hidden: boolean; readonly limit: number }, limits: SearchLimits): Promise<{ readonly paths: readonly string[]; readonly more: boolean }> {
  const fits = globbed(asked.pattern);
  const found: { path: string; changed: number }[] = [];
  await eachFile(files, path, asked.hidden || /(^|\/)\./.test(asked.pattern), limits, limits.now() + limits.seconds * 1000, ({ path: at, name, folder }) => {
    if (fits(at)) found.push({ path: at, changed: lstatSync(platform().files.held(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 });
    return true;
  });
  found.sort((a, b) => b.changed - a.changed || (a.path < b.path ? -1 : 1));
  return { paths: found.slice(0, asked.limit).map(({ path: at }) => at), more: found.length > asked.limit };
}

/** The pattern runs apart, under a clock: one that would take forever is given up (Node's own regular expressions have no limit). */
const FIND = new Script("(() => { const regex = new RegExp(pattern, flags); const out = []; const lines = content.split('\\n'); for (let i = 0; i < lines.length && out.length < most; i += 1) if (regex.test(lines[i])) out.push(i); return out.join(','); })()");

export type Asked = { readonly pattern: string; readonly literal: boolean; readonly ignoreCase: boolean; readonly glob: string | null; readonly before: number; readonly after: number; readonly mode: "content" | "files_with_matches" | "count"; readonly limit: number; readonly offset: number; readonly lineChars: number };

export async function searchFiles(files: ProjectFiles, path: string, asked: Asked, limits: SearchLimits): Promise<{ readonly lines: readonly string[]; readonly more: boolean }> {
  const pattern = asked.literal ? asked.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : asked.pattern;
  const flags = asked.ignoreCase ? "iu" : "u";
  let spoken = flags;
  try {
    new RegExp(pattern, flags);
  } catch {
    // Written for a reader that is less strict of a needless \.
    spoken = asked.ignoreCase ? "i" : "";
    try {
      new RegExp(pattern, spoken);
    } catch (error: unknown) {
      throw new CallFailed(ofCall("failed", { why: error instanceof Error ? error.message : "that is no regular expression" }));
    }
  }
  const context = createContext(Object.assign(Object.create(null) as Record<string, unknown>, { pattern, flags: spoken, content: "", most: 0 }));
  const until = limits.now() + limits.seconds * 1000;
  const fits = asked.glob === null ? null : globbed(asked.glob);
  const wanted = asked.offset + asked.limit;
  const lines: string[] = [];
  const cut = (line: string): string => (line.length > asked.lineChars ? `${line.slice(0, asked.lineChars)}${ofCall("long_line", { chars: line.length })}` : line);
  await eachFile(files, path, true, limits, until, ({ path: at, name, folder }) => {
    // A pattern without a folder is for the name alone, as every search tool reads it.
    if (fits !== null && !fits(asked.glob?.includes("/") === true ? at : name)) return true;
    let content: string | null;
    try {
      const fd = platform().files.open(platform().files.held(folder, name), "read-at-once");
      try {
        const facts = fstatSync(fd);
        content = facts.isFile() && facts.size <= limits.bytes ? textOf(readFileSync(fd)) : null;
      } finally {
        closeSync(fd);
      }
    } catch {
      return true;
    }
    if (content === null) return true;
    context["content"] = content.replaceAll("\r\n", "\n");
    context["most"] = asked.mode === "files_with_matches" ? 1 : asked.mode === "count" ? Number.MAX_SAFE_INTEGER : wanted + 1;
    let found: string;
    try {
      found = String(FIND.runInContext(context, { timeout: Math.max(1, until - limits.now()) }));
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") throw new CallFailed(ofCall("slow_pattern"));
      throw error;
    }
    if (found === "") return true;
    const hits = found.split(",").map(Number);
    if (asked.mode === "files_with_matches") lines.push(at);
    else if (asked.mode === "count") lines.push(`${at}:${String(hits.length)}`);
    else {
      const all = String(context["content"]).split("\n");
      const matched = new Set(hits);
      let last = -1;
      for (const hit of hits) {
        for (let index = Math.max(last + 1, hit - asked.before); index <= Math.min(all.length - 1, hit + asked.after); index += 1) {
          if (last >= 0 && index > last + 1 && asked.before + asked.after > 0) lines.push("--");
          lines.push(`${at}${matched.has(index) ? ":" : "-"}${String(index + 1)}${matched.has(index) ? ":" : "-"}${cut(all[index] ?? "")}`);
          last = index;
        }
      }
    }
    return lines.length <= wanted;
  });
  return { lines: lines.slice(asked.offset, wanted), more: lines.length > wanted };
}
