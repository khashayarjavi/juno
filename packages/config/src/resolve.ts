import { type Parameter, type ParameterDefinition, type SourceLayer, type ValueOf, SOURCE_LAYERS, inRange, layerRefusal, rangeText, valueRefusal } from "./parameter.js";
import type { ParameterRegistry } from "./registry.js";

/**
 * Layered configuration (spec/architecture.md §5.1, §5.2; D-484): the defaults, then each layer's values, lowest
 * precedence first, each within the bounds its parameter's governance class allows. One function decides the effective
 * value of every parameter (`resolveParameters`, D-413); a refusal names the source, the field and the reason, and
 * nothing of a refused configuration takes effect (fail closed).
 */

/** Bounds the operator sets on a `bounded` parameter, within its declared range. */
export type OperatorBounds = { readonly min?: number; readonly max?: number };

/** One layer's configuration: a file, a command-line option, or a value a caller passes. */
export type LayerInput = {
  readonly layer: SourceLayer;
  /** Where it came from, for the operator: a file's path, an option's name. */
  readonly source: string;
  /** Parameter values by id. */
  readonly values?: Readonly<Record<string, unknown>>;
  /** The operator layer only: bounds on `bounded` parameters, by id. */
  readonly bounds?: Readonly<Record<string, OperatorBounds>>;
  /** A profile to apply at this layer, below this layer's own values. */
  readonly profile?: string;
  /** Profiles this configuration defines: named bundles of parameter values (architecture §5.2). */
  readonly profiles?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
};

/** Why a configuration was refused: where, which field, and why. */
export type Refusal = { readonly source: string; readonly layer: SourceLayer; readonly field: string; readonly reason: string };

/** Where an effective value came from. */
export type Origin = { readonly layer: "defaults" | SourceLayer; readonly source: string; readonly profile?: string };

/** The effective parameter set as the journal records it: each id's value and origin, by id order. */
export type ParameterSnapshot = Readonly<Record<string, { readonly value: unknown; readonly layer: Origin["layer"]; readonly source: string; readonly profile?: string }>>;

export type Resolution = { readonly ok: true; readonly parameters: EffectiveParameters } | { readonly ok: false; readonly refusals: readonly Refusal[] };

export class ParameterReadError extends Error {
  override readonly name = "ParameterReadError";
}

const MADE = Symbol("EffectiveParameters");
const PROFILE_NAME = /^[a-z][a-z0-9_-]*$/;

/** The source a shipped default comes from. */
export const DEFAULTS_SOURCE = "the parameter's declaration";

/**
 * The effective value of every parameter of one registry, as `resolveParameters` decided it. The one way a module reads
 * a parameter (`read`); it cannot be built any other way.
 */
export class EffectiveParameters {
  readonly #registry: ParameterRegistry;
  readonly #values: ReadonlyMap<string, { readonly value: unknown; readonly origin: Origin }>;

  constructor(token: symbol, registry: ParameterRegistry, values: ReadonlyMap<string, { readonly value: unknown; readonly origin: Origin }>) {
    if (token !== MADE) throw new ParameterReadError("effective parameters are made only by resolveParameters (D-484)");
    this.#registry = registry;
    this.#values = values;
  }

  /** Every parameter of `registry` at its declared default. */
  static defaults(registry: ParameterRegistry): EffectiveParameters {
    const resolution = resolveParameters(registry, []);
    if (!resolution.ok) throw new ParameterReadError("the declared defaults do not resolve");
    return resolution.parameters;
  }

  /** THE read of a parameter's effective value. Refused for a parameter this set's registry does not hold. */
  read<D extends ParameterDefinition>(parameter: Parameter<D>): ValueOf<D> {
    const held = this.#registry.holds(parameter) ? this.#values.get(parameter.id) : undefined;
    if (held === undefined) throw new ParameterReadError(`the parameter ${parameter.id} is not registered with this service, so it has no effective value`);
    return held.value as ValueOf<D>;
  }

  /** Where `parameter`'s effective value came from. */
  origin(parameter: Parameter): Origin {
    const held = this.#registry.holds(parameter) ? this.#values.get(parameter.id) : undefined;
    if (held === undefined) throw new ParameterReadError(`the parameter ${parameter.id} is not registered with this service`);
    return held.origin;
  }

  get registry(): ParameterRegistry {
    return this.#registry;
  }

  /** The whole set, as the journal records it (architecture §5.2: every run records its effective parameters). */
  snapshot(): ParameterSnapshot {
    const out: Record<string, ParameterSnapshot[string]> = {};
    for (const parameter of this.#registry.all()) {
      const held = this.#values.get(parameter.id);
      if (held !== undefined) out[parameter.id] = { value: held.value, layer: held.origin.layer, source: held.origin.source, ...(held.origin.profile === undefined ? {} : { profile: held.origin.profile }) };
    }
    return out;
  }
}

/** The ids whose value or origin differs between two snapshots, by id order. */
export function changedParameters(before: ParameterSnapshot, after: ParameterSnapshot): string[] {
  const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return ids.filter((id) => JSON.stringify(before[id]) !== JSON.stringify(after[id]));
}

function rank(layer: SourceLayer): number {
  return SOURCE_LAYERS.indexOf(layer);
}

function own<T>(record: Readonly<Record<string, T>> | undefined): [string, T][] {
  return record === undefined ? [] : Object.entries(record);
}

/** The bounds a `bounded` parameter's value must lie in: the operator's, else its declared range. */
function boundsOf(parameter: ParameterDefinition, operator: OperatorBounds | undefined): { readonly min: number; readonly max: number; readonly minExclusive?: boolean; readonly maxExclusive?: boolean } | null {
  if (parameter.type !== "integer" && parameter.type !== "number") return null;
  if (operator === undefined) return parameter.range;
  return { min: operator.min ?? parameter.range.min, max: operator.max ?? parameter.range.max, ...(operator.min === undefined && parameter.range.minExclusive === true ? { minExclusive: true } : {}), ...(operator.max === undefined && parameter.range.maxExclusive === true ? { maxExclusive: true } : {}) };
}

/**
 * THE effective value of every parameter of `registry` (D-413): the declared defaults, then `inputs` in layer order
 * (`operator` → `project` → `agent` → `session` → `request`, then the kernel's own), each value checked by its type and
 * range, its governance class and scope (`layerRefusal`), and, for a `bounded` parameter, the operator's bounds. Any
 * refusal refuses the whole configuration.
 */
export function resolveParameters(registry: ParameterRegistry, inputs: readonly LayerInput[]): Resolution {
  const refusals: Refusal[] = [];
  const refuse = (input: LayerInput, field: string, reason: string): void => {
    refusals.push({ source: input.source, layer: input.layer, field, reason });
  };

  // Profiles (D-488, review round 1 of PR #104): defined at the operator layer only, each name once. A profile's values
  // apply with the authority of the layer that names it, so a profile defined at a higher layer and named by a lower
  // one would let the higher layer write the lower one's values (the monotonic rule, architecture §5.4).
  const profiles = new Map<string, { readonly values: Readonly<Record<string, unknown>>; readonly input: LayerInput }>();
  for (const input of inputs) {
    for (const [name, values] of own(input.profiles)) {
      if (input.layer !== "operator") refuse(input, `profiles.${name}`, "profiles are defined only at the operator layer (architecture §5.4: a layer never writes another's values)");
      else if (!PROFILE_NAME.test(name)) refuse(input, `profiles.${name}`, "a profile's name must be lower-case letters, digits, - or _");
      else if (profiles.has(name)) refuse(input, `profiles.${name}`, `the profile ${name} is defined twice (also in ${profiles.get(name)?.input.source ?? "?"})`);
      else profiles.set(name, { values, input });
      for (const id of Object.keys(values)) if (registry.get(id) === undefined) refuse(input, `profiles.${name}.${id}`, "no parameter has this id");
    }
  }

  // The operator's bounds on bounded parameters.
  const bounds = new Map<string, OperatorBounds>();
  for (const input of inputs) {
    for (const [id, bound] of own(input.bounds)) {
      const field = `bounds.${id}`;
      const parameter = registry.get(id);
      if (input.layer !== "operator") refuse(input, field, "bounds are set only at the operator layer (architecture §5.2)");
      else if (parameter === undefined) refuse(input, field, "no parameter has this id");
      else if (parameter.governance !== "bounded" || (parameter.type !== "integer" && parameter.type !== "number")) refuse(input, field, `only a bounded parameter takes bounds; this one is ${parameter.governance}`);
      else if (bounds.has(id)) refuse(input, field, "its bounds are set twice at the operator layer");
      else {
        const problems = [bound.min, bound.max].filter((edge): edge is number => edge !== undefined).map((edge) => valueRefusal(parameter, edge)).filter((problem): problem is string => problem !== null);
        if (bound.min === undefined && bound.max === undefined) refuse(input, field, "bounds need a min, a max or both");
        else if (problems.length > 0) refuse(input, field, `each bound must be a valid value: ${problems.join("; ")}`);
        else if (bound.min !== undefined && bound.max !== undefined && bound.min > bound.max) refuse(input, field, "its min is above its max");
        else bounds.set(id, bound);
      }
    }
  }

  // The values, layer by layer; a profile's values at the layer that names it, below that layer's own.
  const values = new Map<string, { readonly value: unknown; readonly origin: Origin }>();
  for (const parameter of registry.all()) values.set(parameter.id, { value: parameter.default, origin: { layer: "defaults", source: DEFAULTS_SOURCE } });
  const setAt = new Map<string, { readonly layer: SourceLayer; readonly source: string }>();
  const ordered = inputs.map((input, index) => ({ input, index })).sort((a, b) => rank(a.input.layer) - rank(b.input.layer) || a.index - b.index);
  for (const { input } of ordered) {
    const contributions: { readonly id: string; readonly value: unknown; readonly field: string; readonly profile?: string }[] = [];
    if (input.profile !== undefined) {
      const profile = profiles.get(input.profile);
      // The kernel's own source never takes a profile: a profile is the operator's, and would set kernel values.
      if (input.layer === "kernel") refuse(input, "profile", "the kernel's own configuration names no profile");
      else if (profile === undefined) refuse(input, "profile", `no profile named ${input.profile} is defined`);
      else for (const [id, value] of Object.entries(profile.values)) contributions.push({ id, value, field: `profile (${input.profile}: ${id})`, profile: input.profile });
    }
    for (const [id, value] of own(input.values)) contributions.push({ id, value, field: `parameters.${id}` });
    const ownIds = new Set(own(input.values).map(([id]) => id));
    for (const { id, value, field, profile } of contributions) {
      const parameter = registry.get(id);
      if (parameter === undefined) {
        if (profile === undefined) refuse(input, field, "no parameter has this id");
        continue;
      }
      // This input's own value replaces its profile's; the profile's is still checked, so a profile is never half valid.
      const replaced = profile !== undefined && ownIds.has(id);
      const problem = layerRefusal(parameter, input.layer) ?? valueRefusal(parameter, value);
      if (problem !== null) {
        refuse(input, field, problem);
        continue;
      }
      if (parameter.governance === "bounded") {
        const range = boundsOf(parameter, bounds.get(id));
        if (range !== null && typeof value === "number" && !inRange(value, range)) {
          refuse(input, field, `it must be within the operator's bounds: ${rangeText(range)}`);
          continue;
        }
      }
      if (replaced) continue;
      const earlier = setAt.get(id);
      if (profile === undefined && earlier !== undefined && earlier.layer === input.layer && earlier.source !== input.source) {
        refuse(input, field, `it is also set at the ${input.layer} layer by ${earlier.source}; set it once`);
        continue;
      }
      if (profile === undefined) setAt.set(id, { layer: input.layer, source: input.source });
      values.set(id, { value, origin: { layer: input.layer, source: input.source, ...(profile === undefined ? {} : { profile }) } });
    }
  }

  // A bounded parameter's effective value lies within the operator's bounds, wherever it came from.
  for (const [id, bound] of bounds) {
    const parameter = registry.get(id);
    const held = values.get(id);
    const range = parameter === undefined ? null : boundsOf(parameter, bound);
    if (range !== null && held !== undefined && typeof held.value === "number" && !inRange(held.value, range)) {
      const input = inputs.find((candidate) => candidate.layer === "operator" && candidate.bounds?.[id] !== undefined);
      if (input !== undefined) refuse(input, `bounds.${id}`, `the effective value ${String(held.value)} (from ${held.origin.layer}) is outside these bounds; set a value within them at the operator layer`);
    }
  }

  if (refusals.length > 0) return { ok: false, refusals };
  return { ok: true, parameters: new EffectiveParameters(MADE, registry, values) };
}

/** A refusal in one plain line, for the operator. */
export function refusalText(refusal: Refusal): string {
  return `${refusal.source} (${refusal.layer} layer), ${refusal.field}: ${refusal.reason}`;
}
