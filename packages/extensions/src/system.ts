import { z } from "zod";
import { ID } from "../../service/src/index.js";
import { RANGE, inRange } from "./range.js";

/**
 * A system (Phase 2 Increment 2.6): one package that brings several, with reference documents. `system.jsonc` names them:
 *
 *   parts       { folder, works_with? }: a folder of this package that is a package itself (its own manifest, or a SKILL.md)
 *   documents   { name, title, description, version, file, works_with? }: a text a session is given whole when it uses it
 *   later       { title, description?, needs }: what waits for something JUNO does not have yet
 *
 * `works_with` names other parts, documents or packages, each with the versions this one works with (range.ts).
 */
export const SYSTEM_FILE = "system.jsonc";

export const WorksWith = z.record(z.string().regex(ID), z.string().max(500).regex(RANGE, "a range is written like >=1.2.0 <2.0.0"));

/** What a system may ask for that JUNO does not have yet, and the phase that brings it (spec/roadmap.md); an increment that brings one takes its line out. */
export const LATER = Object.freeze({
  memory: { what: "a memory of its own", phase: "Phase 4" },
  teams: { what: "agents that work as a team", phase: "Phase 4" },
});

const Line = (max: number) => z.string().min(1).max(max);
export const SystemFile = z.strictObject({
  $schema: z.string().max(500).optional(),
  parts: z.array(z.strictObject({ folder: Line(500), works_with: WorksWith.default({}) })).max(50).default([]),
  documents: z.array(z.strictObject({ name: z.string().regex(ID), title: Line(200), description: Line(500), version: z.string().max(100).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/), file: Line(500), works_with: WorksWith.default({}) })).max(20).default([]),
  later: z.array(z.strictObject({ title: Line(200), description: Line(500).optional(), needs: z.enum(Object.keys(LATER) as [keyof typeof LATER, ...(keyof typeof LATER)[]]) })).max(50).default([]),
});
export type SystemDefinition = Omit<z.output<typeof SystemFile>, "$schema">;

/** One package, part or document, as another may name it; `works_with`: each claim it makes. */
export type Member = { readonly name: string; readonly title: string; readonly version: string; readonly works_with: readonly Readonly<Record<string, string>>[] };

/** THE judgement whether these may stand beside those (D-413; plan item 3): the first of `beside` outside a range one of `members` names, in plain words, or null. */
export function misfit(members: readonly Member[], beside: readonly Member[] = members): string | null {
  for (const { title, version, works_with } of members) {
    for (const [named, range] of works_with.flatMap((claim) => Object.entries(claim))) {
      const outside = beside.find(({ name, version: here }) => name === named && !inRange(here, range));
      if (outside !== undefined) return `${title} ${version} works with ${outside.title} ${range}, and the one here is ${outside.version}`;
    }
  }
  return null;
}

/** What waits, and for which phase, in plain words (plan item 5). */
export function laterWords({ needs }: SystemDefinition["later"][number]): string {
  const { what, phase } = LATER[needs];
  return `it needs ${what}, which JUNO gets in ${phase}`;
}
