import { readFileSync } from "node:fs";
import { parseJsonc } from "./jsonc.js";
import type { SourceLayer } from "./parameter.js";
import type { ParameterRegistry } from "./registry.js";
import type { LayerInput, OperatorBounds, Refusal } from "./resolve.js";

/**
 * JUNO's configuration files (spec/architecture.md §5.1; D-483: JSON with comments, `.jsonc`). A file is human-editable
 * text with comments:
 *
 *   {
 *     "$schema": "../schema/juno-config.schema.json", // optional: lets an editor check the file as it is written
 *     "schema": 1,                       // the file format's version
 *     "profile": "quiet-day",            // optional: a profile to apply at this file's layer
 *     "parameters": { "supervision": { "interruption_budget": 4 } },
 *     "bounds": { "some.bounded.parameter": { "min": 1, "max": 8 } },   // operator layer only
 *     "profiles": { "quiet-day": { "supervision.digest.minute_of_day": 1140 } }
 *   }
 *
 * A parameter is named by its dotted id, written whole (`"supervision.interruption_budget": 4`) or nested by its parts.
 * The published schema is `packages/config/schema/juno-config.schema.json`, generated from the registry (`configSchema`).
 */

/** The configuration file format's version. A later format ships a migration from this one (architecture §5.1). */
export const CONFIG_SCHEMA_VERSION = 1;

/**
 * Migrations from each earlier format version to the next, applied in order before a file is read. Version 1 is the
 * first, so there are none yet; a format change adds its step here.
 */
export const CONFIG_MIGRATIONS: ReadonlyMap<number, (document: Record<string, unknown>) => Record<string, unknown>> = new Map();

const TOP_LEVEL = new Set(["$schema", "schema", "profile", "parameters", "bounds", "profiles"]);

export type ParsedConfig = { readonly ok: true; readonly input: LayerInput } | { readonly ok: false; readonly refusals: readonly Refusal[] };

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parameters an earlier JUNO had and this one does not: a file that still sets one is read, and that line is passed over (D-758). */
const RETIRED: ReadonlySet<string> = new Set(["engine.open.start_deadline"]);

/**
 * A table of dotted parameter ids, flattened: `{ "supervision": { "interruption_budget": 4 } }` is
 * `"supervision.interruption_budget": 4`. A key that names no parameter and holds none is refused, and so is one id
 * written twice (whole and nested).
 */
function flatten(table: Record<string, unknown>, registry: ParameterRegistry, field: string, refuse: (field: string, reason: string) => void, prefix = ""): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(table)) {
    const id = prefix === "" ? key : `${prefix}.${key}`;
    if (RETIRED.has(id)) continue;
    if (registry.get(id) !== undefined) {
      if (Object.hasOwn(out, id)) refuse(`${field}.${id}`, "it is written twice in this file; write it once");
      else out[id] = value;
    } else if (isTable(value) && registry.isTable(id)) {
      for (const [inner, held] of Object.entries(flatten(value, registry, field, refuse, id))) {
        if (Object.hasOwn(out, inner)) refuse(`${field}.${inner}`, "it is written twice in this file; write it once");
        else out[inner] = held;
      }
    } else refuse(`${field}.${id}`, "no parameter has this id");
  }
  return out;
}

/** THE reading of one configuration file's text for `layer`: its input, or every refusal with its field and reason. */
export function parseConfigText(text: string, origin: { readonly layer: SourceLayer; readonly source: string }, registry: ParameterRegistry): ParsedConfig {
  const refusals: Refusal[] = [];
  const refuse = (field: string, reason: string): void => {
    refusals.push({ source: origin.source, layer: origin.layer, field, reason });
  };
  const read = parseJsonc(text);
  if (!read.ok) {
    refuse("(file)", read.reason);
    return { ok: false, refusals };
  }
  if (!isTable(read.value)) {
    refuse("(file)", "a configuration file is one JSON object, { ... }");
    return { ok: false, refusals };
  }
  let document: Record<string, unknown> = read.value;
  const version = document["schema"];
  if (version === undefined) refuse("schema", `the file must say its format version: "schema": ${String(CONFIG_SCHEMA_VERSION)}`);
  else if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1 || version > CONFIG_SCHEMA_VERSION) refuse("schema", `this JUNO reads format versions 1 to ${String(CONFIG_SCHEMA_VERSION)}, not ${String(version)}`);
  else {
    for (let step = version; step < CONFIG_SCHEMA_VERSION; step += 1) {
      const migrate = CONFIG_MIGRATIONS.get(step);
      if (migrate === undefined) {
        refuse("schema", `no migration from format version ${String(step)}`);
        break;
      }
      document = migrate(document);
    }
  }
  for (const key of Object.keys(document)) if (!TOP_LEVEL.has(key)) refuse(key, "a configuration file holds only $schema, schema, profile, parameters, bounds and profiles");
  const schemaLink = document["$schema"];
  if (schemaLink !== undefined && typeof schemaLink !== "string") refuse("$schema", "it must be the schema file's path or address, in quotes");

  const profile = document["profile"];
  if (profile !== undefined && typeof profile !== "string") refuse("profile", "it must be a profile's name, in quotes");

  const parametersTable = document["parameters"];
  let values: Record<string, unknown> = {};
  if (parametersTable !== undefined) {
    if (!isTable(parametersTable)) refuse("parameters", "it must be a table of parameter values");
    else values = flatten(parametersTable, registry, "parameters", refuse);
  }

  const boundsTable = document["bounds"];
  const bounds: Record<string, OperatorBounds> = {};
  if (boundsTable !== undefined) {
    if (!isTable(boundsTable)) refuse("bounds", "it must be a table of bounds");
    else {
      for (const [id, bound] of Object.entries(flatten(boundsTable, registry, "bounds", refuse))) {
        if (!isTable(bound) || Object.keys(bound).some((key) => key !== "min" && key !== "max")) refuse(`bounds.${id}`, 'bounds are written { "min": <value>, "max": <value> }');
        else {
          const min = bound["min"];
          const max = bound["max"];
          if ((min !== undefined && typeof min !== "number") || (max !== undefined && typeof max !== "number")) refuse(`bounds.${id}`, "each bound must be a number");
          else bounds[id] = { ...(typeof min === "number" ? { min } : {}), ...(typeof max === "number" ? { max } : {}) };
        }
      }
    }
  }

  const profilesTable = document["profiles"];
  const profiles: Record<string, Record<string, unknown>> = {};
  if (profilesTable !== undefined) {
    if (!isTable(profilesTable)) refuse("profiles", "it must be a table of profiles");
    else {
      for (const [name, table] of Object.entries(profilesTable)) {
        if (!isTable(table)) refuse(`profiles.${name}`, "a profile is a table of parameter values");
        else profiles[name] = flatten(table, registry, `profiles.${name}`, refuse);
      }
    }
  }

  if (refusals.length > 0) return { ok: false, refusals };
  return {
    ok: true,
    input: {
      layer: origin.layer,
      source: origin.source,
      values,
      ...(Object.keys(bounds).length > 0 ? { bounds } : {}),
      ...(typeof profile === "string" ? { profile } : {}),
      ...(Object.keys(profiles).length > 0 ? { profiles } : {}),
    },
  };
}

/** Reads and parses one configuration file; a file that cannot be read is refused like one that cannot be parsed. */
export function readConfigFile(path: string, layer: SourceLayer, registry: ParameterRegistry): ParsedConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error: unknown) {
    return { ok: false, refusals: [{ source: path, layer, field: "(file)", reason: `it cannot be read: ${error instanceof Error ? error.message : String(error)}` }] };
  }
  return parseConfigText(text, { layer, source: path }, registry);
}
