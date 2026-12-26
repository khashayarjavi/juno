import { type ProtectionLevel, platform } from "../../platform/src/index.js";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";
import { GRANT_TARGET_CHARACTERS, Grant, Integrity, SIDE_EFFECTS, Sensitivity, type WorkFolders, isHostPath } from "../../contracts/src/index.js";
import { type CheckpointIgnore, FIXED_COMMAND_CAPABILITY } from "../../enforcement/src/index.js";
import { canonicalJson } from "../../journal/src/index.js";
import { Reach, SearchHosts, type OwnAllowed, type ProjectAccess, type ProjectView, type SessionView, sessionSensitivity, grantCommand } from "./records.js";
import { type RunTool, shownInput } from "./tools.js";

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
  /** The commands that may reach an address while they run, each by the words it begins with, and the addresses (D-769). */
  reach: Reach.optional(),
  /** The search services the words of a web search may go to, by their host names, for every model but Claude, which has its provider's (D-771). */
  search: SearchHosts.optional(),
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
  readonly reach: { readonly commands: readonly string[]; readonly hosts: readonly string[] };
  readonly search: readonly string[];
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
      reach: { commands: [...new Set([...(parent?.reach.commands ?? []), ...(input.reach?.commands ?? [])])], hosts: [...new Set([...(parent?.reach.hosts ?? []), ...(input.reach?.hosts ?? [])])] },
      search: [...new Set([...(parent?.search ?? []), ...(input.search ?? [])])],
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
  /** What its commands may reach while they run (D-769); absent when that is nothing. */
  readonly reach?: Reach | undefined;
  /** The services its web searches may go to (D-771); absent when there is none. */
  readonly search?: readonly string[] | undefined;
  /** What he always allows in this project beside its level (D-764); absent when that is nothing. */
  readonly own?: OwnAllowed | undefined;
};

/** The access a level gives beyond its grant, in a fixed order, and what he allows beside it. */
export function accessOf(level: TrustLevel, own?: OwnAllowed): TrustAccess {
  return {
    level: level.name,
    names: Object.entries(level.names).sort(([a], [b]) => a.localeCompare(b)).map(([name, entry]) => ({ name, program: entry.program, side_effect: entry.effect })),
    fixed_programs: Object.entries(level.programs).sort(([a], [b]) => a.localeCompare(b)).map(([name, program]) => ({ name, program })),
    reversible: level.reversible,
    ...(level.reach.commands.length === 0 ? {} : { reach: { commands: [...level.reach.commands], hosts: [...level.reach.hosts] } }),
    ...(level.search.length === 0 ? {} : { search: [...level.search] }),
    ...(own === undefined || own.commands.length + own.web.length + (own.hosts?.length ?? 0) + (own.server_files?.length ?? 0) === 0 ? {} : { own }),
  };
}

/** The capability of opening one web address. */
export const WEB_CAPABILITY = "cc.webfetch";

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
export function draftGrant(input: { readonly project: string; readonly work: string; readonly level: TrustLevel; readonly own?: OwnAllowed | undefined; readonly now: Date; readonly days: number }): { readonly grant: Omit<Grant, "signature">; readonly access: TrustAccess } {
  const { project, work, level, now, days } = input;
  const access = accessOf(level, input.own);
  const commands = [...new Set([...level.commands, ...(access.own?.commands ?? [])])];
  const web = [...new Set([...level.web, ...(access.own?.web ?? [])])];
  const issued = new Date(Math.floor(now.getTime() / 1000) * 1000);
  const expires = new Date(issued.getTime() + days * 86_400_000);
  const enumerated = [
    ...commands.map((value) => ({ field: "command", value })),
    ...(commands.length > 0 ? [{ field: "cwd", value: work }] : []),
    ...web.map((value) => ({ field: "url", value })),
  ];
  const fields = {
    id: `${project}.${level.name}.${issued.getTime().toString(36)}${randomBytes(4).toString("hex")}.${accessHash(access)}`,
    principal: GRANT_PRINCIPAL,
    capability_selector: { capabilities: [...new Set([...level.capabilities, ...(commands.length > 0 ? [FIXED_COMMAND_CAPABILITY] : []), ...(web.length > 0 ? [WEB_CAPABILITY] : [])])] },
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
export function grantPlainWords(grant: Omit<Grant, "signature">, level: TrustLevel, folder: string, ignore: CheckpointIgnore, own?: { readonly now: OwnAllowed; readonly before: OwnAllowed }): string[] {
  const ends = own === undefined ? [] : [...own.before.commands.filter((each) => !own.now.commands.includes(each)), ...own.before.web.filter((each) => !own.now.web.includes(each)), ...(own.before.hosts ?? []).filter((each) => own.now.hosts?.includes(each) !== true), ...(own.before.server_files ?? []).filter((each) => own.now.server_files?.includes(each) !== true)];
  return [
    `Trust level "${level.name}" for the folder ${folder} (and everything under it), and nothing outside it.`,
    ...level.says,
    ...(level.commands.length === 0 ? [] : [`The allowed commands, exactly as written: ${level.commands.join(" | ")}.`]),
    ...(level.web.length === 0 ? [] : [`The allowed web addresses: ${level.web.join(" ")}.`]),
    ...(level.search.length === 0 ? [] : [`Where a model searches the web, the words of its search go to ${level.search.join(" or ")}: free search services of other companies, which JUNO needs no key for. JUNO tells you in the conversation which one it asks. Claude's searches go to Anthropic instead.`]),
    ...(level.reach.commands.length === 0 ? [] : [`Once such a command is allowed, and only while it runs, a command that begins with ${level.reach.commands.join(", ")} may reach ${level.reach.hosts.join(" ")} on the internet, over an encrypted connection. The programs of the packages it installs run then too, and what they send there leaves this computer. Nothing else on the internet is opened to a command.`]),
    ...(own === undefined || own.now.commands.length === 0 ? [] : [`You also always allow these commands here, exactly as written: ${own.now.commands.map(shownInput).join(" | ")}.`]),
    ...(own === undefined || own.now.web.length === 0 ? [] : [`You also always allow these web addresses here: ${own.now.web.map(shownInput).join(" ")}.`]),
    ...(own?.now.hosts === undefined || own.now.hosts.length === 0 ? [] : [`You also let those commands reach these addresses: ${own.now.hosts.join(" ")}.`]),
    ...(own?.now.server_files === undefined || own.now.server_files.length === 0 ? [] : [`The project's own web server may read these secret files: ${own.now.server_files.map(shownInput).join(" | ")}. No AI and no command of an AI may. But the server runs this project's code, which an AI may have written, and such code could copy what it reads into the project, where an AI can read it: keep only keys for testing in them.`]),
    ...(ends.length === 0 ? [] : [`What you always allowed here until now ends: ${ends.map(shownInput).join(" | ")}.`]),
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
 * `way`: what the operator can do about it, and the trust `level` it takes. `once` and `always` (D-764): whether he may
 * allow exactly this once, or always in this project; `why`: why no approval opens it, where JUNO never allows it.
 * `value` is the model's own text, as it is: a surface shows it as text, never as anything else.
 */
export type ParkFix = {
  readonly what: "outside" | "call" | "command" | "address" | "folder" | "tools" | "ability";
  readonly value: string | null;
  /** Its words for the kind of screen that was asked for (D-1013). */
  readonly shown?: string;
  readonly way: "renew" | "trust" | "approve_call" | "new_session" | "none";
  readonly level: string | null;
  readonly once: boolean;
  readonly always: boolean;
  readonly why?: string;
};

/** The parks that say only that his approval is missing: his signature on exactly this opens them, and no other. */
const APPROVAL_MISSING: readonly (string | null)[] = ["awaiting_grant", "integrity_floor"];

/** THE fix of a park (D-413; Increment 1.3 item 4, D-522), or null when it names nothing JUNO knows how to allow. */
export function parkFix(view: SessionView, project: ProjectView, levels: readonly TrustLevel[]): ParkFix | null {
  const park = view.park;
  if (park === null) return null;
  const { target } = park;
  const no = { once: false, always: false };
  const at = (what: ParkFix["what"], value: string, level: TrustLevel | undefined): Omit<ParkFix, "once" | "always"> => ({ what, value, way: level === undefined ? "none" : level.name === project.trust ? "renew" : "trust", level: level?.name ?? null });
  /** A command or an address: exactly this, by his approval alone (D-764). */
  const exactly = (what: "command" | "address", value: string, level: TrustLevel | undefined): ParkFix => {
    const [work] = project.grant?.grant.resource_scope.flatMap((selector) => (selector.kind === "path" ? [selector.prefix] : [])) ?? [];
    const why = target?.never ?? (value.length > GRANT_TARGET_CHARACTERS ? `it is longer than ${String(GRANT_TARGET_CHARACTERS)} characters, which is more than one approval can hold` : undefined);
    if (why !== undefined) return { what, value, way: "none", level: null, ...no, why };
    const once = APPROVAL_MISSING.includes(view.reason);
    const always = once && work !== undefined && (target?.cwd === undefined || target.cwd === work);
    const listed = at(what, value, level);
    return { ...listed, way: level === undefined && once ? "approve_call" : listed.way, once, always };
  };
  if (view.reason === "scope_violation") return { what: "outside", value: target?.value ?? null, way: "none", level: null, ...no };
  if (target?.field === "input") return { what: "call", value: target.value, way: "approve_call", level: null, once: true, always: false };
  if (target?.field === "command") return exactly("command", target.value, levels.find((level) => level.commands.includes(target.value)));
  if (target?.field === "url") return exactly("address", target.value, levels.find((level) => level.web.includes(target.value)));
  if (target?.field === "cwd") return { what: "folder", value: target.value, way: "none", level: null, ...no };
  const capability = park.tool;
  if (capability === null || !capability.includes(".")) return null;
  if (capability.startsWith("mcp.")) return { what: "tools", value: capability, way: "new_session", level: null, ...no };
  return { ...at("ability", capability, levels.find((level) => level.capabilities.includes(capability))), ...no };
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
    case "address": {
      const it = fix.what === "command" ? `The command \`${value ?? ""}\`` : `The address ${value ?? ""}`;
      if (fix.why !== undefined) return `${it} is one JUNO never allows: ${fix.why}. You can go on without it.`;
      if (level !== null) return `${it} is on the allowlist of trust level "${level}". ${at}${fix.once ? ". To allow only this one, type /approve" : ""}`;
      if (!fix.once) return null;
      return `${it} waits for you. In the JUNO app, type /approve to look at it and allow it once${fix.always ? ", or /approve always to always allow exactly this in this project" : ""}.`;
    }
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
export function sessionAccess(project: ProjectView): { readonly reach: Reach & { search: string[] }; readonly grants: readonly string[]; readonly name_map: ProjectAccess["names"]; readonly fixed_programs: ProjectAccess["fixed_programs"]; readonly reversible_workspaces: readonly string[] } {
  const none = { reach: { commands: [], hosts: [], search: [] }, grants: [], name_map: [], fixed_programs: [], reversible_workspaces: [] };
  if (project.grant === null) return none;
  const { grant, access } = project.grant;
  // D-520: the access is what the operator signed only when the grant's id carries its hash; otherwise none (fail closed).
  if (!accessMatches(grant.id, access)) return none;
  const work = grant.resource_scope.flatMap((selector) => (selector.kind === "path" ? [selector.prefix] : []));
  const reach = { commands: access.reach?.commands ?? [], hosts: [...new Set([...(access.reach?.hosts ?? []), ...(access.own?.hosts ?? [])])], search: [...(access.search ?? [])] };
  return { reach, grants: [grant.id], name_map: access.names, fixed_programs: access.fixed_programs, reversible_workspaces: access.reversible ? work : [] };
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
 * exactly run (D-689); every other parks. `heard`: the class of the work its conversation brings along (D-766).
 */
export function runRequest(level: ProtectionLevel, project: ProjectView, session: Pick<SessionView, "attended"> & Partial<Pick<SessionView, "agent">>, folders: WorkFolders, values: RunValues, tools: { readonly grants: readonly string[]; readonly offered: readonly RunTool[] } = { grants: [], offered: [] }, heard: Sensitivity = "public"): { readonly cwd: string; readonly session: Readonly<Record<string, unknown>> } {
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
      already_heard: heard,
      sources: [
        ...(work === null ? [] : [{ id: "project", selector: { kind: "path", prefix: work }, data_class: { sensitivity, integrity: "untrusted" } }]),
        { id: "internet", selector: { kind: "internet" }, data_class: { sensitivity: values.internet, integrity: "untrusted" } },
      ],
      name_map: [...namesAt(level, access.name_map)],
      fixed_programs: [...programsAt(level, access)],
      reach: access.reach,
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
