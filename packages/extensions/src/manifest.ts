import { z } from "zod";
import { type ParameterDefinition, definitionRefusal, parseJsonc } from "../../config/src/index.js";
import { ENGINE_CONTRACT_VERSION } from "../../engine/src/index.js";
import { ID, PACKAGE_KINDS, PLUGIN_POINTS, type PackageKind, type PluginPoint, SERVICE_API_VERSION } from "../../service/src/index.js";
import { type Definition, definitionAsks } from "./definition.js";
import { hiddenCharacter, plainLine } from "./hidden.js";
import { PLUGIN_CONTRACT_VERSION } from "./plugin.js";
import { PackageRefusal } from "./refusal.js";
import { WorksWith } from "./system.js";

/**
 * The package format, version 1 (architecture §7; Phase 2 Increment 2.1 item 1): a folder with `juno-package.jsonc`,
 * against the schema published at packages/extensions/schema/juno-package.schema.json. What a manifest says it wants is
 * a claim, shown to the operator and never permission (P2-R2, D-601).
 */

/** The manifest's file names; a package has one of them. */
export const MANIFEST_FILES = ["juno-package.jsonc", "juno-package.json"] as const;
/** The most a manifest, and a skill's front matter, may hold: part of the format, so no text in one can keep JUNO busy. */
export const MANIFEST_BYTES = 262_144;
export const FRONT_CHARACTERS = 16_384;
/** The file that makes a folder an Agent Skill. */
export const SKILL_FILE = "SKILL.md";

/** The package format's own version, and every contract a package may need, each at the version this JUNO has. */
export const PACKAGE_CONTRACT_VERSION = "1.2.0";
export const CONTRACTS: Readonly<Record<string, string>> = Object.freeze({ package: PACKAGE_CONTRACT_VERSION, "service-api": SERVICE_API_VERSION, engine: ENGINE_CONTRACT_VERSION, plugin: PLUGIN_CONTRACT_VERSION });

/** What a hook at a point may do (architecture §5.4: a hook never widens what is allowed). */
export const HOOK_KINDS = ["provide", "observe", "transform", "restrict"] as const;
export type HookKind = (typeof HOOK_KINDS)[number];

/** THE extension points a package may plug into, each with the hook kinds it takes and what that means for the operator. */
export const EXTENSION_POINTS: Readonly<Record<string, Readonly<Partial<Record<HookKind, string>>>>> = Object.freeze({
  skills: { provide: "add a skill the model can read" },
  agents: { provide: "add an agent" },
  profiles: { provide: "add a profile" },
  tools: { provide: "add tools from its own program" },
  packages: { provide: "bring other packages with it" },
  "session.events": { observe: "read what happens in a session" },
  "prompt.system": { transform: "add to the model's standing instructions" },
  "tool.result.display": { transform: "change how a tool's result is shown to you" },
  "tool.call.before": { restrict: "look at a tool call before it runs, and stop it or hold it for you" },
});

const Line = (max: number) => z.string().min(1).max(max);
const Version = z.string().max(100).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/);
const Scope = z.array(z.enum(["operator", "project", "agent", "session", "request"])).min(1).max(5);
const ParameterCommon = {
  id: Line(200),
  scope: Scope,
  hot: z.boolean(),
  doc: Line(500),
  unit: Line(50).optional(),
};
const Range = z.strictObject({ min: z.number(), max: z.number() });
/** A parameter a package adds: numbers, yes or no, or one of a list; free or bounded, never the operator's or the kernel's. */
const PackageParameter = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("integer"), ...ParameterCommon, governance: z.enum(["free", "bounded"]), range: Range, default: z.number() }),
  z.strictObject({ type: z.literal("number"), ...ParameterCommon, governance: z.enum(["free", "bounded"]), range: Range, default: z.number() }),
  z.strictObject({ type: z.literal("boolean"), ...ParameterCommon, governance: z.literal("free"), default: z.boolean() }),
  z.strictObject({ type: z.literal("enum"), ...ParameterCommon, governance: z.literal("free"), values: z.array(Line(100)).min(1).max(100), default: Line(100) }),
]);

export const Manifest = z.strictObject({
  $schema: z.string().max(500).optional(),
  format: z.literal(1).describe("The package format's version."),
  name: z.string().regex(ID).describe("The package's name: lower-case letters, digits and -, starting with a letter."),
  title: Line(200).optional().describe("The name as people read it."),
  description: z.string().max(2_000).default("").describe("What it is for, in plain words."),
  kind: z.enum(PACKAGE_KINDS),
  version: Version,
  extension_points: z.array(z.strictObject({ point: Line(100), hook: Line(20) })).max(50).default([]).describe("Where it plugs into JUNO, and what its hook does there."),
  capabilities: z.array(z.strictObject({ name: Line(500), why: z.string().max(500).default("") })).max(100).default([]).describe("What it wants to be allowed. Shown to the operator; it gives the package nothing."),
  // Optional, never defaulted: a package that has none keeps the content hash it had.
  works_with: WorksWith.optional().describe("Other packages by name, each with the versions this one works with, such as >=1.2.0 <2.0.0. JUNO refuses it beside another version of them."),
  parameters: z.array(PackageParameter).max(100).default([]).describe("The parameters it adds, each under package.<its name>."),
  needs: z.record(z.string(), z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)(\.(0|[1-9]\d*))?$/)).default({}).describe("The JUNO contracts it needs, each at the lowest version that will do."),
});
export type Manifest = Omit<z.output<typeof Manifest>, "$schema">;

/** The published schema of the manifest, generated from the one definition above. */
export function manifestSchema(): Record<string, unknown> {
  return { $id: "https://juno.local/schema/juno-package.schema.json", title: "JUNO package manifest", ...(z.toJSONSchema(Manifest, { io: "input" }) as Record<string, unknown>) };
}

/** THE rule whether this JUNO has a contract at the version a package needs (D-413): the same major, and at least it. */
function contractRefusal(name: string, needed: string): string | null {
  const have = Object.hasOwn(CONTRACTS, name) ? CONTRACTS[name] : undefined;
  if (have === undefined) return `it needs a part of JUNO this copy does not have (${name} ${needed})`;
  const [major = 0, minor = 0, patch = 0] = needed.split(".").map(Number);
  const [haveMajor = 0, haveMinor = 0, havePatch = 0] = have.split(".").map(Number);
  if (major === haveMajor && (haveMinor > minor || (haveMinor === minor && havePatch >= patch))) return null;
  return `it needs ${name} ${needed}, and this copy of JUNO has ${have}`;
}

/** THE points JUNO asks a plugin at (D-413): the ones its manifest declares. */
export function pluginPoints({ extension_points }: Pick<Manifest, "extension_points">): PluginPoint[] {
  return PLUGIN_POINTS.filter((wanted) => extension_points.some(({ point }) => point === wanted));
}

/** The start of every parameter id a package may add. */
export function parameterPrefix(name: string): string {
  return `package.${name.replaceAll("-", "_")}.`;
}

/** THE judgement of a manifest (D-413): the parsed manifest, or a refusal with its reason. */
export function judgeManifest(value: unknown): Manifest {
  const parsed = Manifest.safeParse(value);
  if (!parsed.success) throw new PackageRefusal(`its manifest is not one JUNO can read: ${parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.map(String).join(".") || "the whole of it"}: ${issue.message}`).join("; ")}`);
  const manifest = { ...parsed.data };
  delete manifest.$schema;
  for (const text of [manifest.title ?? "", ...manifest.capabilities.flatMap(({ name, why }) => [name, why]), ...manifest.parameters.flatMap((parameter) => [parameter.doc, parameter.unit ?? "", ...("values" in parameter ? parameter.values : [])])]) {
    if (!plainLine(text)) throw new PackageRefusal("its manifest holds a character that does not show, or a line break where one line is wanted");
  }
  if (hiddenCharacter(manifest.description) !== null || /[^\P{Cc}\n\r\t]/u.test(manifest.description)) throw new PackageRefusal("its description holds a character that does not show");
  for (const { point, hook } of manifest.extension_points) {
    const known = Object.hasOwn(EXTENSION_POINTS, point) ? EXTENSION_POINTS[point] : undefined;
    if (known === undefined) throw new PackageRefusal(`it plugs into a place JUNO does not have (${point})`);
    if (!Object.hasOwn(known, hook)) throw new PackageRefusal(`it wants to ${hook} at ${point}, where JUNO only lets a package ${Object.keys(known).join(" or ")}`);
  }
  for (const [name, needed] of Object.entries(manifest.needs)) {
    const refusal = contractRefusal(name, needed);
    if (refusal !== null) throw new PackageRefusal(refusal);
  }
  if (manifest.kind === "plugin" && pluginPoints(manifest).length === 0) throw new PackageRefusal(`it is a plugin that plugs into none of the places JUNO asks one at (${PLUGIN_POINTS.join(", ")})`);
  const ids = new Set<string>();
  for (const parameter of manifest.parameters) {
    if (!parameter.id.startsWith(parameterPrefix(manifest.name))) throw new PackageRefusal(`its parameter ${parameter.id} must be named ${parameterPrefix(manifest.name)}...`);
    if (ids.has(parameter.id)) throw new PackageRefusal(`its parameter ${parameter.id} is there twice`);
    ids.add(parameter.id);
    const refusal = definitionRefusal({ ...parameter, owner: manifest.name } as ParameterDefinition);
    if (refusal !== null) throw new PackageRefusal(refusal);
  }
  return manifest;
}

export function readManifest(text: string): Manifest {
  const read = parseJsonc(text.replace(/^\uFEFF/, ""));
  if (!read.ok) throw new PackageRefusal(`its manifest does not read: ${read.reason}`);
  return judgeManifest(read.value);
}

/**
 * THE things a package asks for, in plain words (D-413; plan item 5): what an install shows, what turning it on records,
 * and what an upgrade is compared by. A system asks for what each of its parts does, under the part's title.
 */
/** A part as its asks name it: two parts may have one title, never one name. */
function asked({ name, title }: Pick<Manifest, "name" | "title">): string {
  return title === undefined || title === name ? name : `${title} (${name})`;
}

export function asksOf(manifest: Manifest, definition: Definition | null = null, parts: readonly { readonly manifest: Manifest; readonly definition: Definition | null }[] = []): string[] {
  const points = manifest.extension_points.map(({ point, hook }) => EXTENSION_POINTS[point]?.[hook as HookKind] ?? `${hook} at ${point}`);
  const wants = manifest.capabilities.map(({ name, why }) => (why === "" ? `use ${name}` : `use ${name} (${why})`));
  return [...new Set([...points, ...(definition === null ? [] : definitionAsks(definition)), ...wants, ...parts.flatMap((part) => asksOf(part.manifest, part.definition).map((ask) => `${asked(part.manifest)}: ${ask}`))])];
}

/** How the asks begin that reach furthest: what runs, what leaves the machine, what is given a key. They are said first. */
const FURTHEST = ["run ", "use the tool server at ", "reach ", "be given a key", "use every tool", "look at a tool call"];

/**
 * A package's asks as few lines (D-666): what several of its parts ask for is one line that counts them, and what reaches
 * furthest comes first. `asks` (`asksOf`) stays the whole list, which turning it on records.
 */
export function groupedAsks(asks: readonly string[], parts: readonly { readonly name: string; readonly title: string }[]): string[] {
  const starts = parts.map((part) => `${asked(part)}: `);
  const groups = new Map<string, number>();
  for (const ask of asks) {
    const plain = ask.slice(starts.find((start) => ask.startsWith(start))?.length ?? 0);
    groups.set(plain, (groups.get(plain) ?? 0) + 1);
  }
  const rank = (ask: string): number => {
    const at = FURTHEST.findIndex((start) => ask.startsWith(start));
    return at === -1 ? FURTHEST.length : at;
  };
  return [...groups].sort(([a], [b]) => rank(a) - rank(b)).map(([ask, count]) => (count === 1 ? ask : `${ask} (${String(count)} times: once for each part that does)`));
}

/** What JUNO does not do with a kind yet; an increment that brings a kind takes its line out. */
const NOT_YET: Readonly<Partial<Record<PackageKind, string>>> = {};

export function notYet(kind: PackageKind): string | null {
  return NOT_YET[kind] ?? null;
}
