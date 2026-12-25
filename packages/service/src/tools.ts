import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { CapabilityId, Grant, SIDE_EFFECTS, Sensitivity, type SideEffect } from "../../contracts/src/index.js";
import { canonicalJson } from "../../journal/src/index.js";
import type { LoadedPackage } from "./extensions.js";
import { ID, PACKAGE_HASH } from "./ids.js";

/**
 * Tool servers as the service knows them (layers L5 and L1; Phase 2 Increment 2.4): what a server's package defines,
 * what a tool is, the class the operator gives it, and the grant his approval is. The service speaks no MCP: the
 * extensions package starts a server, lists its tools and passes a call on, behind `ToolConnection`.
 */

/** The one name JUNO's tools have in an engine: Claude Code calls a tool of it `mcp__juno__<offered name>`. */
export const TOOL_DOOR = "juno";
/** The start of an offered tool's name, as the kernel hears it from every engine. */
export const DOOR_TOOL_PREFIX = `mcp__${TOOL_DOOR}__`;

/** What a tool may be classed as, from the least strict to the strictest. */
export const TOOL_CLASSES = ["reads", "changes", "final"] as const;
export type ToolClass = (typeof TOOL_CLASSES)[number];

/**
 * THE meaning of a class to the kernel (D-413; spec §2.2.2): its effect, and what a call's input is to that effect. JUNO
 * cannot tell which part of a tool's input chooses what is affected, so an input is a target; by classing a tool
 * `changes` the operator declares that the model may choose its input, and only then is it a payload.
 */
export const CLASS_EFFECT: Readonly<Record<ToolClass, { readonly side_effect: SideEffect; readonly input: "target" | "payload" }>> = Object.freeze({
  reads: { side_effect: "read", input: "target" },
  changes: { side_effect: "external", input: "payload" },
  final: { side_effect: "irreversible", input: "target" },
});

/** The classes in the operator's words. */
export const CLASS_WORDS: Readonly<Record<ToolClass, string>> = Object.freeze({
  reads: "only reads; the model uses it without asking you",
  changes: "changes something; the model uses it without asking you, with any input it chooses",
  final: "cannot be undone; each call waits for you",
});

/** A server as its package defines it: a program JUNO starts, or an https address. */
const ServerKey = z.strictObject({
  /** What JUNO calls the key: the variable a local program finds it in. */
  name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  says: z.string().min(1).max(200).optional(),
  /** For a remote server: the header the key goes in, and what comes before it there. */
  header: z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/).optional(),
  prefix: z.string().max(32).regex(/^[\x20-\x7e]*$/).optional(),
});
/**
 * A host a package's program may reach (P3A-R5): a whole name of the internet, or `*.` and one for all below it. Never an
 * address, a name of this machine or its network, or a whole top-level domain.
 */
export const DeclaredHost = z.string().max(253).regex(/^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/, "it is no name of a host, such as api.example.com or *.example.com");
export const ServerDefinition = z.union([
  z.strictObject({ network: z.array(DeclaredHost).max(20).optional(), run: z.strictObject({ program: z.enum(["node", "python3"]), file: z.string().min(1).max(500), args: z.array(z.string().max(1_000)).max(50) }), keys: z.array(ServerKey).max(20) }),
  z.strictObject({ url: z.url().startsWith("https://").max(2_000), keys: z.array(ServerKey).max(20) }),
]);
export type ServerDefinition = z.infer<typeof ServerDefinition>;
/** A server that is on, with where its package came from. */
export type LoadedServer = LoadedPackage & { readonly server: ServerDefinition; /** What holds its program here, in plain words; none for one at an address. */ readonly holds: readonly string[]; readonly source: { readonly kind: string; readonly place: string } };
/** What tells one server from another. */
export type ServerOrigin = Pick<LoadedServer, "name" | "server" | "source">;

/**
 * THE identity of a server (D-413, D-630, D-631): its package's name, where the package came from, and its address or how
 * its program is started. What the operator gave one server, a key or an approval, is no other identity's.
 */
export function serverIdentity({ name, server, source }: ServerOrigin): string {
  return short(canonicalJson({ name, from: { kind: source.kind, place: source.place }, at: "url" in server ? { url: server.url } : { run: server.run } }), 32);
}

/** A tool as its server lists it now, and the class JUNO proposes for it. */
export type ServerTool = { readonly name: string; readonly description: string; readonly input_schema: Readonly<Record<string, unknown>>; readonly proposed: ToolClass };
export type ToolAnswer = { readonly content: readonly unknown[]; readonly isError: boolean };

/** What a server lists: the tools, and the ones JUNO does not take, each with why. */
export type ListedTools = { readonly tools: readonly ServerTool[]; readonly refused: readonly { readonly name: string; readonly reason: string }[] };

/**
 * THE tools JUNO takes of a server's list, to show, to approve and to run. One named `__proto__` could be given no class: an
 * object's key of that name is its prototype, and a request leaves it out, so he could never turn it off.
 */
export function takenTools({ tools, refused }: ListedTools): ListedTools {
  const unsaid = ({ name }: ServerTool): boolean => name === "__proto__";
  return { tools: tools.filter((tool) => !unsaid(tool)), refused: [...refused, ...tools.filter(unsaid).map(({ name }) => ({ name, reason: "JUNO does not take a tool of this name" }))] };
}

/** One connection to a tool server, started on its first use. Every failure is thrown, its message in plain words. */
export interface ToolConnection {
  tools(): Promise<ListedTools>;
  call(tool: ServerTool, input: Readonly<Record<string, unknown>>): Promise<ToolAnswer>;
  close(): void;
}

/** A tool he approved: its own name, the name a model calls it by, its class, and the capability his grant names. */
export const ApprovedTool = z.strictObject({ name: z.string().min(1).max(128), offered: z.string().regex(/^[A-Za-z0-9_-]{1,48}$/), class: z.enum(TOOL_CLASSES), capability: CapabilityId });
export type ApprovedTool = z.infer<typeof ApprovedTool>;

/** What an engine run brings to the kernel for each tool offered to it. */
export const RunTool = z.strictObject({ tool: z.string().regex(/^mcp__juno__[A-Za-z0-9_-]{1,48}$/), capability: CapabilityId, side_effect: z.enum(SIDE_EFFECTS), input: z.enum(["target", "payload"]), max_sensitivity: Sensitivity });
export type RunTool = z.infer<typeof RunTool>;

export function runTool(tool: ApprovedTool, sensitivity: Sensitivity): RunTool {
  return { tool: `${DOOR_TOOL_PREFIX}${tool.offered}`, capability: tool.capability, ...CLASS_EFFECT[tool.class], max_sensitivity: sensitivity };
}

const short = (text: string, length: number): string => createHash("sha256").update(text).digest("hex").slice(0, length);

/**
 * THE capability of a tool at a class (D-413; plan item 4): it carries the hash of the server's identity, the tool's
 * name, its description, its inputs and the class, so a grant for it covers that tool of that server as he saw it and no
 * other. A tool whose words or inputs changed, and every tool of another server, has another capability, which no grant
 * of his names.
 */
export function toolCapability(server: ServerOrigin, tool: Pick<ServerTool, "name" | "description" | "input_schema">, as: ToolClass): string {
  const slug = tool.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 20);
  return `mcp.${server.name.replaceAll("-", "_").slice(0, 40)}.t_${slug}.h${short(canonicalJson({ server: serverIdentity(server), name: tool.name, description: tool.description, input_schema: tool.input_schema, class: as }), 32)}`;
}

/** The names a model calls a server's tools by: the package's and the tool's, shortened with a hash when they must be. */
export function offeredName(server: string, tool: string): string {
  const plain = `${server}__${tool}`;
  if (plain.length <= 48 && /^[A-Za-z0-9_-]+$/.test(tool)) return plain;
  return `${plain.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 39)}_${short(plain, 8)}`;
}

/** THE approval of tools as he decides it: each tool listed now, at the class he gave it; one left off is not there. */
export function approvedTools(server: ServerOrigin, tools: readonly ServerTool[], classes: Readonly<Record<string, ToolClass | "off">>): ApprovedTool[] {
  return tools.flatMap((tool) => {
    const as = Object.hasOwn(classes, tool.name) ? classes[tool.name] : tool.proposed;
    return as === undefined || as === "off" ? [] : [{ name: tool.name, offered: offeredName(server.name, tool.name), class: as, capability: toolCapability(server, tool, as) }];
  });
}

/** THE mark of what he was shown (a server's tools; a session's changes): his answer names it, and is refused when it is another by then. */
export function seenHash(shown: unknown): string {
  return short(canonicalJson(shown), 32);
}

/** A call's input as he reads it: every character that does not show is written out. */
export function shownInput(input: string): string {
  return input.replace(/[^\P{C}]|\p{Default_Ignorable_Code_Point}|[\u2028\u2029]/gu, (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`);
}

/** THE judgement whether a tool, as its server lists it now, is the one he approved (plan item 4). */
export function isApproved(server: ServerOrigin, approved: ApprovedTool, now: ServerTool | undefined): boolean {
  return now !== undefined && now.name === approved.name && toolCapability(server, now, approved.class) === approved.capability;
}

/** The tools he approved of one server in one project, with the grant that is his approval. */
export const ToolsApproval = z.strictObject({ package: z.string().regex(ID), hash: z.string().regex(PACKAGE_HASH), tools: z.array(ApprovedTool).min(1).max(1_000) });
export type ToolsApproval = z.infer<typeof ToolsApproval>;
export type ProjectTools = ToolsApproval & { readonly grant: Grant; readonly superseded: readonly string[] };

/** The hash of an approval that its grant's id carries, so his signature covers which tool each capability is. */
export function approvalHash(approval: ToolsApproval): string {
  return short(canonicalJson(approval), 16);
}

type Made = { readonly principal: string; readonly project: string; readonly work: string; readonly now: Date; readonly sensitivity: Sensitivity };

function unsigned(made: Made, id: string, fields: Pick<Grant, "capability_selector" | "enumerated_targets" | "max_invocations">, expires: number): Omit<Grant, "signature"> {
  const issued = Math.floor(made.now.getTime() / 1000) * 1000;
  const { signature: _signature, ...grant } = Grant.parse({
    id,
    principal: made.principal,
    resource_scope: [{ kind: "path", prefix: made.work }],
    data_class_bounds: { max_sensitivity: made.sensitivity, min_integrity: "untrusted" },
    issuance: "interactive",
    issued_by: made.principal,
    issued_at: new Date(issued).toISOString(),
    expires_at: new Date(issued + expires).toISOString(),
    attenuation_parent: null,
    revoked_at: null,
    ...fields,
  });
  void _signature;
  return grant;
}

const stamp = (now: Date): string => `${now.getTime().toString(36)}${randomBytes(4).toString("hex")}`;

/** THE draft of the grant that is his approval of a server's tools in a project (D-413; plan item 3). */
export function draftToolsGrant(made: Made & { readonly approval: ToolsApproval; readonly days: number }): Omit<Grant, "signature"> {
  const { approval } = made;
  return unsigned(made, `${made.project}.tools.${approval.package}.${stamp(made.now)}.${approvalHash(approval)}`, { capability_selector: { capabilities: approval.tools.map(({ capability }) => capability) }, enumerated_targets: null, max_invocations: null }, made.days * 86_400_000);
}

/** THE draft of a grant for one call that cannot be undone, with exactly what he was shown: a tool's input, or a command and the folder it runs in. */
export function draftCallGrant(made: Made & { readonly capability: string; readonly exactly: Grant["enumerated_targets"]; readonly minutes: number }): Omit<Grant, "signature"> {
  return unsigned(made, `${made.project}.call.${stamp(made.now)}`, { capability_selector: { capabilities: [made.capability] }, enumerated_targets: made.exactly, max_invocations: 1 }, made.minutes * 60_000);
}

/** What holds a package's program on this machine now: a box of its own, the one account they all share, or nothing, so none starts. */
export type ProgramHold = "own" | "shared" | { readonly refused: string };

/** THE words what holds a tool server's or a plugin's program (D-413; P3A-R5), at the level in force. */
export function holdWords(hold: ProgramHold, network: readonly string[]): string[] {
  if (typeof hold === "object") return [`It does not run here: ${hold.refused}.`];
  if (hold === "own") {
    return [
      "JUNO runs it in a box of its own: it reads its own files, writes only in a folder that goes when it ends, and reaches none of your projects, your files, another package or JUNO's keys.",
      network.length === 0 ? "It reaches nothing of the internet." : `Of the internet it reaches ${network.join(", ")} and nothing else; what it is given, it can send there.`,
    ];
  }
  return [
    "JUNO does NOT control what the program itself does: it can use the network, and read and write whatever its own account (juno-extension) may.",
    "That account cannot read JUNO's keys, Claude Code's sign-in, or your projects. All your local tool servers and plugins share it, so one could read another's key.",
  ];
}

/** THE words what a server is and what JUNO does not confine of it, shown before anything of it runs (plan item 7). */
export function serverWords({ server, holds }: Pick<LoadedServer, "server" | "holds">): string[] {
  if ("url" in server) {
    return [
      `It is a server at ${server.url}. JUNO connects to it as itself; what you or the model sends it leaves this PC.`,
      "What it does with what it is sent is its own business: JUNO decides only which calls it gets.",
    ];
  }
  return [
    `It is a program that runs on this PC: ${server.run.program} ${[server.run.file, ...server.run.args].join(" ")}.`,
    "JUNO decides which of its tools are called.",
    ...holds,
  ];
}

/** THE plain words of an approval, shown before he signs it. */
export function toolsWords(grant: Omit<Grant, "signature">, title: string, folder: string, approval: ToolsApproval, server: Pick<LoadedServer, "server" | "holds">): string[] {
  const by = (as: ToolClass): string[] => {
    const named = approval.tools.filter((tool) => tool.class === as).map(({ name }) => name);
    return named.length === 0 ? [] : [`${named.join(", ")}: ${CLASS_WORDS[as]}.`];
  };
  return [`The tools of ${title}, in the project ${folder} only.`, ...TOOL_CLASSES.flatMap(by), ...serverWords(server), "A tool that changes later is off until you look at it again.", `It is valid from ${grant.issued_at} until ${grant.expires_at}.`];
}
