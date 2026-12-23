import { join } from "node:path";
import type { Sensitivity } from "../../contracts/src/index.js";
import type { LoadedPackage } from "./extensions.js";

/** Skills as a session gets them (layers L2 and L5; Phase 2 Increment 2.2), whichever engine runs it. */

/**
 * What a path is to the skills on in a session's project now: a file of one of them, whose content was just checked
 * against its hash, or why a path of the packages' store may not be read.
 */
export type SkillReading =
  | { readonly ok: true; readonly skill: string; readonly version: string; readonly hash: string; readonly file: string; readonly sensitivity: Sensitivity }
  | { readonly ok: false; readonly reason: string };

/** The file of a skill that holds its instructions, by its absolute path. */
export function skillFile(skill: LoadedPackage): string {
  return join(skill.folder, "SKILL.md");
}

/** The skills a model is told of, one line each, and the ones the bound left off. */
export type SkillList = { readonly lines: readonly string[]; readonly listed: readonly LoadedPackage[]; readonly left_off: readonly LoadedPackage[] };

/**
 * THE list of skills a model starts with (D-413; plan item 2): each skill's name, description and file on a line of its
 * own, in the packages' order, within `bytes` (UTF-8). One that does not fit is left off, whole; a shorter one after it
 * may still fit.
 */
export function skillList(packages: readonly LoadedPackage[], bytes: number, line: (skill: { readonly name: string; readonly description: string; readonly file: string }) => string): SkillList {
  const lines: string[] = [];
  const listed: LoadedPackage[] = [];
  const left: LoadedPackage[] = [];
  let used = 0;
  for (const skill of packages.filter(({ kind }) => kind === "skill")) {
    const text = line({ name: skill.name, description: skill.description.replace(/\s+/g, " ").trim(), file: skillFile(skill) });
    const size = Buffer.byteLength(text, "utf8") + 1;
    if (used + size > bytes) {
      left.push(skill);
      continue;
    }
    used += size;
    lines.push(text);
    listed.push(skill);
  }
  return { lines, listed, left_off: left };
}
