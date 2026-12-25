import { type ProtectionLevel, platform } from "../../platform/src/index.js";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";
import { Grant, Integrity, SIDE_EFFECTS, Sensitivity, type WorkFolders, isHostPath } from "../../contracts/src/index.js";
import { type CheckpointIgnore, FIXED_COMMAND_CAPABILITY } from "../../enforcement/src/index.js";
import { canonicalJson } from "../../journal/src/index.js";
import { type ProjectAccess, type ProjectView, type SessionView, sessionSensitivity, grantCommand } from "./records.js";
import type { RunTool } from "./tools.js";

/**
 * Trust levels (layer L1, L0; Phase 1 Increment 1.3 item 1; D-519, D-520): each a named profile in configuration, from
 * which JUNO drafts a project's grant. Levels are data, never code: the shipped file is `trust/trust-levels.jsonc`, and
 * the operator's own file (`juno hook serve --trust-levels <file>`) replaces or adds levels by name. A level is no
 * authority until the operator signs the grant drafted from it (D-519).
 */

/** The shipped trust levels. */
export const SHIPPED_TRUST_LEVELS = fileURLToPath(new URL("../trust/trust-levels.jsonc", import.meta.url));

/** The trust-level file format's version. */
export const TRUST_SCHEMA_VERSION = 1;

const Name = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, "a level's name is lower-case letters, digits and -, starting with a letter");
const ShellName = z.string().regex(/^[a-z0-9][a-z0-9._+-]*$/);
const Program = z.string().refine((path) => /^\/[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/.test(path) || (!path.startsWith("/") && isHostPath(path)), "an absolute program path of plain characters");

const LevelInput = z.strictObject({
  extends: Name.optional(),
  says: z.string().min(1).max(1_000),
  capabilities: z.array(z.string().regex(/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/)).max(64).default([]),
  names: z.record(ShellName, z.strictObject({ program: Program, effect: z.enum(SIDE_EFFECTS) })).default({}),
  programs: z.record(ShellName, Program).default({}),
  commands: z.array(z.string().min(1).max(1_024)).max(200).default([]),
  web: z.array(z.url().max(2_048)).max(50).default([]),
  reversible: z.boolean().optional(),
  data: z.strictObject({ max_sensitivity: Sensitivity, min_integrity: Integrity }).optional(),
});

const TrustFile = z.strictObject({ $schema: z.string().optional(), schema: z.literal(TRUST_SCHEMA_VERSION), levels: z.record(Name, LevelInput) });

/** One trust level, its `extends` chain resolved: everything a grant drafted from it allows. */
export type TrustLevel = {
  readonly name: string;
  /** Plain words, the level's own last: what the operator reads before he signs. */
  readonly says: readonly string[];
  readonly capabilities: readonly string[];
  readonly names: Readonly<Record<string, { readonly program: string; readonly effect: (typeof SIDE_EFFECTS)[number] }>>;
  readonly programs: Readonly<Record<string, string>>;
  readonly commands: readonly string[];
  readonly web: readonly string[];
  readonly reversible: boolean;
  readonly data: { readonly max_sensitivity: Sensitivity; readonly min_integrity: Integrity };
};

export class TrustLevelError extends Error {
  override readonly name = "TrustLevelError";
}

/**
 * THE reading of the trust levels (D-413): the shipped file, then each operator file over it (a level of the same name
 * replaced whole), every `extends` chain resolved, in the order the levels were written. Refuses, with the file and the
 * field, anything it cannot read (fail closed).
 */
export function readTrustLevels(files: readonly { readonly source: string; readonly text: string }[]): TrustLevel[] {
  const inputs = new Map<string, z.infer<typeof LevelInput>>();
  for (const { source, text } of files) {
    const read = parseJsonc(text);
    if (!read.ok) throw new TrustLevelError(`${source}: ${read.reason}`);
    const parsed = TrustFile.safeParse(read.value);
    if (!parsed.success) throw new TrustLevelError(`${source}: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(file)"}: ${issue.message}`).join("; ")}`);
    for (const [name, level] of Object.entries(parsed.data.levels)) inputs.set(name, level);
  }
  const resolved = new Map<string, TrustLevel>();
  const resolve = (name: string, seen: readonly string[]): TrustLevel => {
    const done = resolved.get(name);
    if (done !== undefined) return done;
    if (seen.includes(name)) throw new TrustLevelError(`trust level ${name} extends itself (${[...seen, name].join(" > ")})`);
    const input = inputs.get(name);
    if (input === undefined) throw new TrustLevelError(`trust level ${seen.at(-1) ?? name} extends ${name}, which no file defines`);
    const parent = input.extends === undefined ? null : resolve(input.extends, [...seen, name]);
    const data = input.data ?? parent?.data;
    if (data === undefined) throw new TrustLevelError(`trust level ${name} names no data classes ("data"), and extends no level that does`);
    const level: TrustLevel = {
      name,
      says: [...(parent?.says ?? []), input.says],
      capabilities: [...new Set([...(parent?.capabilities ?? []), ...input.capabilities])],
      names: { ...parent?.names, ...input.names },
      programs: { ...parent?.programs, ...input.programs },
      commands: [...new Set([...(parent?.commands ?? []), ...input.commands])],
      web: [...new Set([...(parent?.web ?? []), ...input.web])],
      reversible: input.reversible ?? parent?.reversible ?? false,
      data,
    };
    for (const shell of Object.keys(level.programs)) if (level.names[shell] !== undefined) throw new TrustLevelError(`trust level ${name}: ${shell} is both a program and a name; it is one or the other`);
    resolved.set(name, level);
    return level;
  };
  return [...inputs.keys()].map((name) => resolve(name, []));
}

/** Reads the shipped levels, then the operator's file over them when he gives one. */
export function loadTrustLevels(operatorFile?: string): TrustLevel[] {
  const files = [{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }];
  if (operatorFile !== undefined) files.push({ source: operatorFile, text: readFileSync(operatorFile, "utf8") });
  return readTrustLevels(files).map((level) => onThisSystem(level));
}

/**
 * A level as this system can give it (D-708): each program of its allowlist where it is on this machine, and no command of
 * one that is not there, which the operator reads before he signs. A name of a read-only command stays only where its
 * program is the very one the level names, since the kernel judges the words of that one.
 */
export function onThisSystem(level: TrustLevel, find: (name: string, written: string) => string | null = (name, written) => platform().programs.find(name, written)): TrustLevel {
  const names = Object.fromEntries(Object.entries(level.names).filter(([name, { program }]) => find(name, program) === program));
  const placed = Object.entries(level.programs).map(([name, written]) => [name, find(name, written)] as const);
  const missing = placed.flatMap(([name, program]) => (program === null ? [name] : []));
  return {
    ...level,
    names,
    programs: Object.fromEntries(placed.filter((each): each is [string, string] => each[1] !== null)),
    commands: level.commands.filter((command) => !missing.includes(command.split(" ")[0] ?? "")),
    says: missing.length === 0 ? level.says : [...level.says, `Not on this computer, so no command of it is allowed: ${missing.join(", ")}.`],
  };
}

/** The grant's principal and issuer: the operator, as every Service API connection is (spec §3.6, D-277). */
export const GRANT_PRINCIPAL = "operator";

/**
 * What a grant drafted from a level also needs at each session, beyond the grant (D-520): the shell names and the fixed
 * programs, and whether the project is checkpointed. Hashed into the grant's id, so the operator's signature covers it.
 */
export type TrustAccess = {
  readonly level: string;
  readonly names: readonly { readonly name: string; readonly program: string; readonly side_effect: (typeof SIDE_EFFECTS)[number] }[];
  readonly fixed_programs: readonly { readonly name: string; readonly program: string }[];
  readonly reversible: boolean;
};

/** The access a level gives beyond its grant, in a fixed order. */
export function accessOf(level: TrustLevel): TrustAccess {
  return {
    level: level.name,
    names: Object.entries(level.names).sort(([a], [b]) => a.localeCompare(b)).map(([name, entry]) => ({ name, program: entry.program, side_effect: entry.effect })),
    fixed_programs: Object.entries(level.programs).sort(([a], [b]) => a.localeCompare(b)).map(([name, program]) => ({ name, program })),
    reversible: level.reversible,
  };
}

/** The short hash of a project's access that its grant's id carries (D-520). */
export function accessHash(access: TrustAccess): string {
  return createHash("sha256").update(canonicalJson(access)).digest("hex").slice(0, 16);
}

/**
 * THE draft of a project's grant at a trust level (D-413; plan item 1; D-520): the level's capabilities over the
 * project's folder only, its commands, web addresses and the project's folder as the exact targets of irreversible and
 * external effects, its data classes, issued now and expiring after `days`. The id names the project, the level, the
 * time with a random part (two drafts in one second differ), and the hash of the access the grant comes with.
 */
export function draftGrant(input: { readonly project: string; readonly work: string; readonly level: TrustLevel; readonly now: Date; readonly days: number }): { readonly grant: Omit<Grant, "signature">; readonly access: TrustAccess } {
  const { project, work, level, now, days } = input;
  const access = accessOf(level);
  const issued = new Date(Math.floor(now.getTime() / 1000) * 1000);
  const expires = new Date(issued.getTime() + days * 86_400_000);
  const enumerated = [
    ...level.commands.map((value) => ({ field: "command", value })),
    ...(level.commands.length > 0 ? [{ field: "cwd", value: work }] : []),
    ...level.web.map((value) => ({ field: "url", value })),
  ];
  const fields = {
    id: `${project}.${level.name}.${issued.getTime().toString(36)}${randomBytes(4).toString("hex")}.${accessHash(access)}`,
    principal: GRANT_PRINCIPAL,
    capability_selector: { capabilities: [...level.capabilities] },
    resource_scope: [{ kind: "path" as const, prefix: work }],
    data_class_bounds: { ...level.data },
    enumerated_targets: enumerated.length === 0 ? null : enumerated,
    issuance: "interactive" as const,
    issued_by: GRANT_PRINCIPAL,
    issued_at: issued.toISOString(),
    expires_at: expires.toISOString(),
    max_invocations: null,
    attenuation_parent: null,
    revoked_at: null,
  };
  const { signature: _signature, ...grant } = Grant.parse(fields);
  void _signature;
  return { grant, access };
}

/** Whether a grant's id carries the hash of this access (D-520): the operator's signature then covers the access too. */
export function accessMatches(grantId: string, access: TrustAccess): boolean {
  return grantId.endsWith(`.${accessHash(access)}`);
}

/**
 * THE plain words a grant is shown in before the operator signs it (D-413; plan item 2): the level's own words, the
 * folder, the allowlist and web addresses it names, and when it expires.
 */
export function grantPlainWords(grant: Omit<Grant, "signature">, level: TrustLevel, folder: string, ignore: CheckpointIgnore): string[] {
  return [
    `Trust level "${level.name}" for the folder ${folder} (and everything under it), and nothing outside it.`,
    ...level.says,
    ...(level.commands.length === 0 ? [] : [`The allowed commands, exactly as written: ${level.commands.join(" | ")}.`]),
    ...(level.web.length === 0 ? [] : [`The allowed web addresses: ${level.web.join(" ")}.`]),
    ...(level.reversible
      ? [
          "Each file is checkpointed before it is first changed (by an edit, a write or a command), so you can undo the changes file by file.",
          `These are left out of the checkpoint, never kept and never undone: ${ignore.patterns.join(" ")}${ignore.gitignore ? ", and whatever the project's .gitignore lists" : ""}. JUNO treats a change there as one it cannot undo.`,
        ]
      : ["It changes no file."]),
    `It is valid from ${grant.issued_at} until ${grant.expires_at}; JUNO warns you before then and renews it with one signature.`,
  ];
}

/**
 * What a park needs, as facts a surface can act on (D-1003): `what` stopped the call, with the exact `value`;
 * `way`: what the operator can do about it, and the trust `level` it takes. `list`: he has to add it to a level first.
 * `value` is the model's own text, as it is: a surface shows it as text, never as anything else.
 */
export type ParkFix = {
  readonly what: "outside" | "call" | "command" | "address" | "folder" | "tools" | "ability";
  readonly value: string | null;
  /** Its words for the kind of screen that was asked for (D-1013). */
  readonly shown?: string;
  readonly way: "renew" | "trust" | "list" | "approve_call" | "new_session" | "none";
  readonly level: string | null;
};

/** THE fix of a park (D-413; Increment 1.3 item 4, D-522), or null when it names nothing JUNO knows how to allow. */
export function parkFix(view: SessionView, project: ProjectView, levels: readonly TrustLevel[]): ParkFix | null {
  const park = view.park;
  if (park === null) return null;
  const { target } = park;
  const at = (what: ParkFix["what"], value: string, level: TrustLevel | undefined, without: ParkFix["way"]): ParkFix => ({ what, value, way: level === undefined ? without : level.name === project.trust ? "renew" : "trust", level: level?.name ?? null });
  if (view.reason === "scope_violation") return { what: "outside", value: target?.value ?? null, way: "none", level: null };
  if (target?.field === "input") return { what: "call", value: target.value, way: "approve_call", level: null };
  if (target?.field === "command") return at("command", target.value, levels.find((level) => level.commands.includes(target.value)), park.tool === FIXED_COMMAND_CAPABILITY ? "approve_call" : "list");
  if (target?.field === "url") return at("address", target.value, levels.find((level) => level.web.includes(target.value)), "list");
  if (target?.field === "cwd") return { what: "folder", value: target.value, way: "none", level: null };
  const capability = park.tool;
  if (capability === null || !capability.includes(".")) return null;
  if (capability.startsWith("mcp.")) return { what: "tools", value: capability, way: "new_session", level: null };
  return at("ability", capability, levels.find((level) => level.capabilities.includes(capability)), "none");
}

/** THE remedy of a park in the terminal app's words, from THE fix: how the operator allows its call, or null. */
export function parkRemedy(view: SessionView, project: ProjectView, levels: readonly TrustLevel[]): string | null {
  const fix = parkFix(view, project, levels);
  if (fix === null) return null;
  const { value, level } = fix;
  const at = fix.way === "renew" ? `It is allowed at this project's own level, "${level ?? ""}", so its grant needs renewing: ${grantCommand(`renew ${project.id}`)}` : `Trust level "${level ?? ""}" allows it: ${grantCommand(`trust ${project.id} ${level ?? ""}`)}`;
  switch (fix.what) {
    case "outside":
      return `It reaches outside the project's folder (${project.path}); no trust level allows that.`;
    case "call":
      return "That tool's call cannot be undone, so each one waits for you. In the JUNO app, type /approve to look at this call and approve it once.";
    case "command":
      if (level !== null) return `The command \`${value ?? ""}\` is on the allowlist of trust level "${level}". ${at}`;
      if (fix.way === "approve_call") return `No trust level lists the command \`${value ?? ""}\`. In the JUNO app, type /approve to look at it and allow it once. To allow it always, add it exactly to the "commands" allowlist of a level in your trust-levels file, then sign this project's grant again: ${grantCommand(`renew ${project.id}`)}`;
      return `No trust level lists the command \`${value ?? ""}\`. To allow it, add it exactly to the "commands" allowlist of a level in your trust-levels file (its first word must be one of that level's "programs"), then sign this project's grant again: ${grantCommand(`renew ${project.id}`)}`;
    case "address":
      if (level !== null) return `The address ${value ?? ""} is listed by trust level "${level}". ${at}`;
      return `No trust level lists the address ${value ?? ""}. To allow it, add it exactly to the "web" list of a level in your trust-levels file, then sign this project's grant again: ${grantCommand(`renew ${project.id}`)}`;
    case "folder":
      return `Allowed commands run only in the project's folder itself (${project.path}).`;
    case "tools":
      return "Your approval of that server's tools ended, or you changed it. Look at it in the JUNO app with /extensions, then start a new session.";
    case "ability":
      return level === null ? `No trust level allows ${value ?? ""}.` : `${value ?? ""} is allowed from trust level "${level}". ${at}`;
  }
}

/**
 * What a session on a project brings to the kernel from the project's signed grant (D-520): the grant, the shell names
 * and fixed programs its level gives, and the project's folder as a reversible workspace when the level is. Empty for a
 * project with no grant, so every call parks.
 */
export function sessionAccess(project: ProjectView): { readonly grants: readonly string[]; readonly name_map: ProjectAccess["names"]; readonly fixed_programs: ProjectAccess["fixed_programs"]; readonly reversible_workspaces: readonly string[] } {
  const none = { grants: [], name_map: [], fixed_programs: [], reversible_workspaces: [] };
  if (project.grant === null) return none;
  const { grant, access } = project.grant;
  // D-520: the access is what the operator signed only when the grant's id carries its hash; otherwise none (fail closed).
  if (!accessMatches(grant.id, access)) return none;
  const work = grant.resource_scope.flatMap((selector) => (selector.kind === "path" ? [selector.prefix] : []));
  return { grants: [grant.id], name_map: access.names, fixed_programs: access.fixed_programs, reversible_workspaces: access.reversible ? work : [] };
}

/** The values of the service's parameters a run's request is built from (D-550). */
export type RunValues = { readonly minutes: number; readonly toolCalls: number; readonly internet: Sensitivity };
/** The kernel's own names of commands it lets run with any words: none where nothing outside JUNO holds a command (architecture §5.6, Basic). */
const namesAt = (level: ProtectionLevel, names: ProjectAccess["names"]): ProjectAccess["names"] => (level === "basic" ? [] : names);
/** At Basic those programs' commands are judged by their exact words, as every other: each waits for his yes (D-760). */
const programsAt = (level: ProtectionLevel, { name_map: names, fixed_programs: fixed }: Pick<ReturnType<typeof sessionAccess>, "name_map" | "fixed_programs">): ProjectAccess["fixed_programs"] =>
  level === "basic" ? [...fixed, ...names.filter(({ name }) => fixed.every((one) => one.name !== name)).map(({ name, program }) => ({ name, program }))] : fixed;

/**
 * THE request one engine run of a session brings to the kernel (D-413; Phase 1 Increment 1.8, D-550; closes B-122 and
 * B-136, as D-537 placed them): the operator's mode C request, built from the project's signed grant alone
 * (`sessionAccess`), never from what a client sent. Its working folder is the project's; what it reads in the project is
 * counted at the highest class the grant lets it read (`sessionSensitivity`), as the router judged the model against
 * (D-540), and what it reads from the public internet at the class the operator set
 * (`service.run.internet_sensitivity`). It lasts `service.run.minutes` and makes at most `service.run.tool_calls` calls.
 * A project with no grant brings none, so every call parks. At protection level Basic only the commands the grant names
 * exactly run (D-689); every other parks.
 */
export function runRequest(level: ProtectionLevel, project: ProjectView, session: Pick<SessionView, "attended"> & Partial<Pick<SessionView, "agent">>, folders: WorkFolders, values: RunValues, tools: { readonly grants: readonly string[]; readonly offered: readonly RunTool[] } = { grants: [], offered: [] }): { readonly cwd: string; readonly session: Readonly<Record<string, unknown>> } {
  const access = sessionAccess(project);
  const sensitivity = sessionSensitivity(project);
  const work = folders.toWork(project.path);
  const ttl = values.minutes * 60_000;
  return {
    cwd: project.path,
    session: {
      principal: GRANT_PRINCIPAL,
      attendance: session.attended ? "gated" : "autonomous",
      ttl,
      grants: [...access.grants, ...tools.grants],
      budget: { tool_calls: values.toolCalls, wall_clock_ms: ttl },
      unmetered_accepted: true,
      provider_clearance: sensitivity,
      sources: [
        ...(work === null ? [] : [{ id: "project", selector: { kind: "path", prefix: work }, data_class: { sensitivity, integrity: "untrusted" } }]),
        { id: "internet", selector: { kind: "internet" }, data_class: { sensitivity: values.internet, integrity: "untrusted" } },
      ],
      name_map: [...namesAt(level, access.name_map)],
      fixed_programs: [...programsAt(level, access)],
      reversible_workspaces: [...access.reversible_workspaces],
      // Increment 1.10 (D-558): the project's files are kept as each is first changed, its ignored paths never.
      checkpoint: "files",
      // Phase 2 Increment 2.3: the tools its agent names limit the run, beside its grants.
      ...(session.agent?.tools == null ? {} : { tools: [...session.agent.tools] }),
      // Phase 2 Increment 2.4: the tool servers' tools he approved in this project, each with its capability.
      ...(tools.offered.length === 0 ? {} : { server_tools: [...tools.offered] }),
    },
  };
}
