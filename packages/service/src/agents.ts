import { z } from "zod";
import type { LoadedPackage } from "./extensions.js";
import { ID, PACKAGE_HASH } from "./ids.js";

/**
 * Agents and profiles as a session has them (layers L3 and L5; Phase 2 Increment 2.3). Both are data from a package the
 * operator turned on. An agent only narrows what its session may do: the tools it names are a limit the kernel keeps
 * beside the project's grant, never a permission (architecture §5.4).
 */

const Line = (max: number) => z.string().min(1).max(max);
/** Parameter values by id. */
export const ParameterValues = z.record(z.string().min(1).max(200), z.unknown());
/** A tool's name, as the kernel names it; a name no engine has simply never matches a call. */
export const AgentTool = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,127}$/);

/** An agent as its package defines it. `tools` and `skills` are null when it names none: then every one there is stays. */
export const AgentDefinition = z.strictObject({
  role: Line(500),
  prompt: z.string().min(1),
  /** The engine and model it is started on when the operator picks none; both or neither. */
  prefers: z.strictObject({ engine: Line(256), model: Line(256) }).nullable(),
  tools: z.array(AgentTool).max(100).nullable(),
  skills: z.array(z.string().regex(ID)).max(100).nullable(),
  parameters: ParameterValues,
});
export type AgentDefinition = z.infer<typeof AgentDefinition>;

const Named = { name: z.string().regex(ID), title: Line(200), version: Line(100), hash: z.string().regex(PACKAGE_HASH) };

/** The agent a session was started as, whole and at its version: the session keeps it when the package changes. */
export const SessionAgent = z.strictObject({ ...Named, ...AgentDefinition.omit({ prefers: true }).shape });
export type SessionAgent = z.infer<typeof SessionAgent>;

/** A package's profile a session was started with, at its version. */
export const SessionProfile = z.strictObject({ ...Named, values: ParameterValues });
export type SessionProfile = z.infer<typeof SessionProfile>;

/** An agent, and a profile, of a package that is on in a project. */
export type LoadedAgent = LoadedPackage & { readonly agent: AgentDefinition };
export type LoadedProfile = LoadedPackage & { readonly values: Readonly<Record<string, unknown>> };

/** An agent as `agents.list` shows it; `refusal`: why it cannot be started in this project now, or null. */
export type AgentView = { readonly package: string; readonly title: string; readonly description: string; readonly version: string; readonly hash: string; readonly role: string; readonly prefers: AgentDefinition["prefers"]; readonly tools: readonly string[] | null; readonly skills: readonly string[] | null; readonly refusal: string | null };

/** A profile as `profiles.list` shows it; `package`: the version of the package it comes from, or null for the operator's own. */
export type ProfileView = { readonly name: string; readonly values: Readonly<Record<string, unknown>>; readonly title: string; readonly package: { readonly version: string; readonly hash: string } | null };
