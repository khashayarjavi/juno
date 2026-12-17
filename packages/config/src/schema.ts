import { CONFIG_SCHEMA_VERSION } from "./file.js";
import type { Parameter } from "./parameter.js";
import type { ParameterRegistry } from "./registry.js";

/**
 * The published schema of a configuration file (spec/architecture.md §5.1; D-483), generated from the registry: the one
 * source of each parameter's type, range and doc. An editor that reads JSON Schema (a file's `"$schema"` names it)
 * checks and explains a file as it is written. JUNO itself validates with the
 * registry (`parseConfigText`, `resolveParameters`), which also applies what a schema cannot: governance and layers.
 */

type Schema = Record<string, unknown>;

function leaf(parameter: Parameter): Schema {
  const about = { description: `${parameter.doc} Governance: ${parameter.governance}. Layers: ${parameter.scope.join(", ")}.${parameter.unit === undefined ? "" : ` Unit: ${parameter.unit}.`}`, default: parameter.default };
  switch (parameter.type) {
    case "integer":
    case "number":
      return {
        type: parameter.type,
        ...(parameter.range.minExclusive === true ? { exclusiveMinimum: parameter.range.min } : { minimum: parameter.range.min }),
        ...(parameter.range.maxExclusive === true ? { exclusiveMaximum: parameter.range.max } : { maximum: parameter.range.max }),
        ...about,
      };
    case "boolean":
      return { type: "boolean", ...about };
    case "enum":
      return { enum: [...parameter.values], ...about };
    case "string":
      return { type: "string", pattern: parameter.pattern, maxLength: parameter.max_length, ...about };
  }
}

/** A table of parameters: each written whole by its dotted id, or nested by its id's parts. */
function nested(parameters: readonly Parameter[], value: (parameter: Parameter) => Schema): Schema {
  const root: Schema = { type: "object", additionalProperties: false, properties: {} };
  for (const parameter of parameters) {
    const parts = parameter.id.split(".");
    let table = root;
    for (const part of parts.slice(0, -1)) {
      const properties = table["properties"] as Record<string, Schema>;
      properties[part] ??= { type: "object", additionalProperties: false, properties: {} };
      table = properties[part];
    }
    (table["properties"] as Record<string, Schema>)[parts.at(-1) ?? parameter.id] = value(parameter);
    (root["properties"] as Record<string, Schema>)[parameter.id] = value(parameter);
  }
  return root;
}

/** THE JSON Schema of a configuration file for `registry`. */
export function configSchema(registry: ParameterRegistry): Schema {
  const all = registry.all();
  const bounded = all.filter((parameter) => parameter.governance === "bounded");
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "JUNO configuration file",
    description: "One layer of JUNO's configuration (operator, project, agent, session or request). JSON with comments.",
    type: "object",
    additionalProperties: false,
    required: ["schema"],
    properties: {
      $schema: { type: "string", description: "The path or address of this schema, for an editor." },
      schema: { const: CONFIG_SCHEMA_VERSION, description: "The file format's version." },
      profile: { type: "string", pattern: "^[a-z][a-z0-9_-]*$", description: "A profile to apply at this file's layer, below this file's own values." },
      parameters: { ...nested(all, leaf), description: "Parameter values, by their dotted ids." },
      bounds: { ...nested(bounded, () => ({ type: "object", additionalProperties: false, properties: { min: { type: "number" }, max: { type: "number" } } })), description: "Operator layer only: bounds on bounded parameters." },
      profiles: { type: "object", propertyNames: { pattern: "^[a-z][a-z0-9_-]*$" }, additionalProperties: nested(all, leaf), description: "Profiles: named bundles of parameter values." },
    },
  };
}
