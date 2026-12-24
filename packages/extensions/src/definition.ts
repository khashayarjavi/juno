import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";
import { AgentDefinition, AgentTool, ID, type PackageKind, ParameterValues, PluginDefinition, ServerDefinition } from "../../service/src/index.js";
import { plainLine } from "./hidden.js";
import { PackageRefusal } from "./refusal.js";
import { SYSTEM_FILE, type SystemDefinition, SystemFile } from "./system.js";
import { pathRefusal } from "./tree.js";

/**
 * What an agent, a profile, a tool server, a plugin or a system package holds (Phase 2 Increments 2.3 to 2.6), part of the package format: data only.
 *
 *   an agent     agent.jsonc  { role, engine?, model?, tools?, skills?, parameters? }, and agent.md, its prompt
 *   a profile    profile.jsonc  { values }
 *   a server     server.jsonc  { run: { program, file, args? }, network?, keys? } or { url, keys? } (Phase 2 Increment 2.4)
 *   a plugin     plugin.jsonc  { run: { program, file, args? }, network? } (Phase 2 Increment 2.5); where it plugs in is in its manifest
 *   a system     system.jsonc  { parts?, documents?, later? } (Phase 2 Increment 2.6; system.ts)
 */

export const AGENT_FILE = "agent.jsonc";
export const AGENT_PROMPT_FILE = "agent.md";
export const PROFILE_FILE = "profile.jsonc";
export const SERVER_FILE = "server.jsonc";
export const PLUGIN_FILE = "plugin.jsonc";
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

const [LocalServer, RemoteServer] = ServerDefinition.options;
const schemaLine = { $schema: z.string().max(500).optional() };
const Run = LocalServer.shape.run.extend({ args: LocalServer.shape.run.shape.args.default([]) });
const PluginFile = PluginDefinition.extend({ ...schemaLine, run: Run });
const ServerFile = z.union([
  LocalServer.extend({ ...schemaLine, run: Run, keys: LocalServer.shape.keys.default([]) }),
  RemoteServer.extend({ ...schemaLine, keys: RemoteServer.shape.keys.default([]) }),
]);
/** The variables a key may not be: they are the launcher's, say the way out, or change how a program starts. */
const TAKEN_VARIABLE = /^(HOME|USER|LOGNAME|PATH|SHELL|TMP|TEMP|TMPDIR|SYSTEMROOT|JUNO_.*|XDG_.*|LD_.*|DYLD_.*|NODE_.*|PYTHON.*|[A-Z]+_PROXY)$/;
/** The headers a key may not go in: they are the protocol's own. */
const TAKEN_HEADER = /^(host|connection|content-.*|accept.*|transfer-encoding|mcp-.*|cookie2?|origin|te|trailer|upgrade|expect|keep-alive|proxy-.*|sec-.*)$/i;

export type Definition = { readonly kind: "system"; readonly system: SystemDefinition } | { readonly kind: "plugin"; readonly plugin: PluginDefinition } | { readonly kind: "mcp-server"; readonly server: ServerDefinition } | { readonly kind: "agent"; readonly agent: AgentDefinition } | { readonly kind: "profile"; readonly values: Readonly<Record<string, unknown>> };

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
  if (kind === "mcp-server") return { kind, server: readServer(file) };
  if (kind === "plugin") {
    const { $schema: _schema, ...plugin } = read(PluginFile, PLUGIN_FILE, file(PLUGIN_FILE));
    void _schema;
    const { run } = plugin;
    showable(PLUGIN_FILE, [run.file, ...run.args], {});
    ownProgram(PLUGIN_FILE, run.file, file);
    return { kind, plugin };
  }
  if (kind === "system") return { kind, system: readSystem(file) };
  if (kind !== "agent") return null;
  const { role, engine, model, tools = null, skills = null, parameters } = read(AgentFile, AGENT_FILE, file(AGENT_FILE));
  showable(AGENT_FILE, [role, engine ?? "", model ?? ""], parameters);
  if (skills !== null && skills.length > 0 && tools?.includes("Read") === false) throw new PackageRefusal(`its ${AGENT_FILE} names skills, which it opens with Read, but does not name Read among its tools`);
  const prompt = file(AGENT_PROMPT_FILE)?.toString("utf8").replace(/^\uFEFF/, "") ?? "";
  if (prompt.trim() === "") throw new PackageRefusal(`it holds no ${AGENT_PROMPT_FILE} with the agent's instructions`);
  return { kind, agent: { role, prompt, prefers: engine === undefined || model === undefined ? null : { engine, model }, tools, skills, parameters } };
}

/** A system with no `system.jsonc` brings nothing. Its parts are judged as packages by package.ts. */
function readSystem(file: (path: string) => Buffer | null): SystemDefinition {
  const { $schema: _schema, ...system } = file(SYSTEM_FILE) === null ? SystemFile.parse({}) : read(SystemFile, SYSTEM_FILE, file(SYSTEM_FILE));
  void _schema;
  showable(SYSTEM_FILE, [...system.documents.flatMap(({ title, description }) => [title, description]), ...system.later.flatMap(({ title, description = "" }) => [title, description])], {});
  const paths = [...system.parts.map(({ folder }) => folder), ...system.documents.map((document) => document.file)];
  const odd = paths.find((path) => pathRefusal(path) !== null);
  if (odd !== undefined) throw new PackageRefusal(`its ${SYSTEM_FILE} names ${JSON.stringify(odd)}, which is no path inside the package`);
  if (paths.some((path, at) => paths.some((other, place) => place !== at && (path === other || path.startsWith(`${other}/`))))) throw new PackageRefusal(`its ${SYSTEM_FILE} names one place twice, or one inside another`);
  for (const { title, file: path } of system.documents) {
    const bytes = file(path);
    if (bytes === null) throw new PackageRefusal(`its document ${title} is not there (${path})`);
    if (documentText(bytes).trim() === "") throw new PackageRefusal(`its document ${title} is empty (${path})`);
  }
  return system;
}

/** THE text of a document (D-413): every character of the file, unchanged. A file that is not UTF-8 text is refused, never repaired. */
export function documentText(bytes: Buffer): string {
  try {
    if (!bytes.includes(0)) return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    // Refused below.
  }
  throw new PackageRefusal("a document of it is not plain UTF-8 text; save it as UTF-8");
}

/** A program's file is one of the package's own, so what runs is what he installed. */
function ownProgram(path: string, runs: string, file: (path: string) => Buffer | null): void {
  if (runs.startsWith("-") || runs.split("/").includes("..") || file(runs) === null) throw new PackageRefusal(`its ${path} runs ${runs}, which is no file of the package`);
}

const runWords = ({ program, file, args }: PluginDefinition["run"]): string => `run a program on this PC: ${program} ${[file, ...args].join(" ")}`;
const networkAsks = (network: readonly string[] = []): string[] => network.map((host) => `reach ${host} on the internet`);

function readServer(file: (path: string) => Buffer | null): ServerDefinition {
  const { $schema: _schema, ...server } = read(ServerFile, SERVER_FILE, file(SERVER_FILE));
  void _schema;
  showable(SERVER_FILE, [..."url" in server ? [server.url] : [server.run.file, ...server.run.args], ...server.keys.flatMap(({ says = "", prefix = "" }) => [says, prefix])], {});
  const names = new Set(server.keys.map(({ name }) => name));
  if (names.size !== server.keys.length) throw new PackageRefusal(`its ${SERVER_FILE} names a key twice`);
  if ("url" in server) {
    const { username, password, hash } = new URL(server.url);
    if (username !== "" || password !== "" || hash !== "") throw new PackageRefusal(`its ${SERVER_FILE} has a name, a password or a # part in its address`);
    const headers = server.keys.map(({ header }) => (header ?? "Authorization").toLowerCase());
    if (headers.some((header) => TAKEN_HEADER.test(header)) || new Set(headers).size !== headers.length) throw new PackageRefusal(`its ${SERVER_FILE} puts a key in a header that is taken`);
    return server;
  }
  if (server.keys.some(({ header, prefix }) => header !== undefined || prefix !== undefined)) throw new PackageRefusal(`its ${SERVER_FILE} names a header, which only a server at an address has`);
  const taken = server.keys.find(({ name }) => TAKEN_VARIABLE.test(name));
  if (taken !== undefined) throw new PackageRefusal(`its ${SERVER_FILE} names a key ${taken.name}, a name JUNO keeps for the program's own settings`);
  ownProgram(SERVER_FILE, server.run.file, file);
  return server;
}

/** What a definition asks for, in plain words; `asksOf` adds it to the manifest's. */
export function definitionAsks(definition: Definition): string[] {
  const sets = (values: Readonly<Record<string, unknown>>): string[] => Object.entries(values).map(([id, value]) => `set ${id} to ${JSON.stringify(value)} in its sessions`);
  if (definition.kind === "mcp-server") {
    const { server } = definition;
    const keys = server.keys.map(({ name, says }) => `be given a key you have for it, ${name}${says === undefined ? "" : ` (${says})`}`);
    return [...("url" in server ? [`use the tool server at ${server.url}`] : [runWords(server.run), ...networkAsks(server.network)]), ...keys];
  }
  if (definition.kind === "system") return definition.system.documents.map(({ title }) => `bring the reference document ${title}, which a session is given whole when it uses it`);
  if (definition.kind === "plugin") return [runWords(definition.plugin.run), ...networkAsks(definition.plugin.network)];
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
