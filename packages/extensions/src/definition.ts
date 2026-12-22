import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";
import { AgentDefinition, AgentTool, ID, type PackageKind, ParameterValues } from "../../service/src/index.js";
import { plainLine } from "./hidden.js";
import { PackageRefusal } from "./refusal.js";

/**
 * What an agent or a profile package holds (Phase 2 Increment 2.3 items 1 and 3), part of the package format: data only.
 *
 *   an agent     agent.jsonc  { role, engine?, model?, tools?, skills?, parameters? }, and agent.md, its prompt
 *   a profile    profile.jsonc  { values }
 */

export const AGENT_FILE = "agent.jsonc";
export const AGENT_PROMPT_FILE = "agent.md";
export const PROFILE_FILE = "profile.jsonc";
/** The most characters one value of a parameter may hold as JSON: part of the format, so every value can be shown whole. */
const VALUE_MAX = 1_000;

const AgentFile = z
  .strictObject({
    $schema: z.string().max(500).optional(),
    role: AgentDefinition.shape.role,
    engine: z.string().min(1).max(256).optional(),
    model: z.string().min(1).max(256).optional(),
    tools: z.array(AgentTool).max(100).optional(),
    skills: z.array(z.string().regex(ID)).max(100).optional(),
    parameters: ParameterValues.default({}),
  })
  .refine(({ engine, model }) => (engine === undefined) === (model === undefined), "it names an engine and a model together, or neither");
const ProfileFile = z.strictObject({ $schema: z.string().max(500).optional(), values: ParameterValues });

export type Definition = { readonly kind: "agent"; readonly agent: AgentDefinition } | { readonly kind: "profile"; readonly values: Readonly<Record<string, unknown>> };

function read<T>(schema: z.ZodType<T>, path: string, bytes: Buffer | null): T {
  if (bytes === null) throw new PackageRefusal(`it holds no ${path}`);
  const file = parseJsonc(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  if (!file.ok) throw new PackageRefusal(`its ${path} does not read: ${file.reason}`);
  const parsed = schema.safeParse(file.value);
  if (!parsed.success) throw new PackageRefusal(`its ${path} is not one JUNO can read: ${parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.map(String).join(".") || "the whole of it"}: ${issue.message}`).join("; ")}`);
  return parsed.data;
}

function showable(path: string, texts: readonly string[], values: Readonly<Record<string, unknown>>): void {
  const written = Object.entries(values).map(([id, value]) => `${id} ${JSON.stringify(value)}`);
  if (![...texts, ...written].every(plainLine)) throw new PackageRefusal(`its ${path} holds a character that does not show, or a line break where one line is wanted`);
  if (written.some((text) => text.length > VALUE_MAX)) throw new PackageRefusal(`its ${path} sets a parameter to more than ${String(VALUE_MAX)} characters`);
}

/** THE reading of what a package of this kind holds (D-413), from its files; null for a kind that holds none of these. */
export function readDefinition(kind: PackageKind, file: (path: string) => Buffer | null): Definition | null {
  if (kind === "profile") {
    const { values } = read(ProfileFile, PROFILE_FILE, file(PROFILE_FILE));
    showable(PROFILE_FILE, [], values);
    return { kind, values };
  }
  if (kind !== "agent") return null;
  const { role, engine, model, tools = null, skills = null, parameters } = read(AgentFile, AGENT_FILE, file(AGENT_FILE));
  showable(AGENT_FILE, [role, engine ?? "", model ?? ""], parameters);
  if (skills !== null && skills.length > 0 && tools?.includes("Read") === false) throw new PackageRefusal(`its ${AGENT_FILE} names skills, which it opens with Read, but does not name Read among its tools`);
  const prompt = file(AGENT_PROMPT_FILE)?.toString("utf8").replace(/^\uFEFF/, "") ?? "";
  if (prompt.trim() === "") throw new PackageRefusal(`it holds no ${AGENT_PROMPT_FILE} with the agent's instructions`);
  return { kind, agent: { role, prompt, prefers: engine === undefined || model === undefined ? null : { engine, model }, tools, skills, parameters } };
}

/** What a definition asks for, in plain words; `asksOf` adds it to the manifest's. */
export function definitionAsks(definition: Definition): string[] {
  const sets = (values: Readonly<Record<string, unknown>>): string[] => Object.entries(values).map(([id, value]) => `set ${id} to ${JSON.stringify(value)} in its sessions`);
  if (definition.kind === "profile") return ["add a profile", ...sets(definition.values)];
  const { prefers, tools, skills, parameters } = definition.agent;
  return [
    "add an agent",
    ...(prefers === null ? [] : [`start on the model ${prefers.model} of ${prefers.engine}, unless you pick another`]),
    ...(tools === null ? ["use every tool your project's grant allows"] : tools.map((tool) => `use the tool ${tool}`)),
    ...(skills ?? []).map((skill) => `use the skill ${skill}`),
    ...sets(parameters),
  ];
}
