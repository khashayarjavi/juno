/**
 * The Parameter Registry's definitions (spec/architecture.md §5.2; Phase 0 Increment 0.2; D-484).
 *
 * Every tunable behaviour of JUNO is a registered parameter, declared once by the module that owns it with
 * `defineParameter`. A module reads its value only through the effective parameters (`EffectiveParameters.read`), never
 * from a constant of its own (spec/north-star.md §4 rule 1).
 */

/** The configuration layers, lowest precedence first (architecture §5.1). `defaults` is the declarations themselves. */
export const CONFIG_LAYERS = ["defaults", "operator", "project", "agent", "session", "request"] as const;
export type ConfigLayer = (typeof CONFIG_LAYERS)[number];

/**
 * Where a value can come from: a configuration layer above the defaults, or the kernel's own configuration, the only
 * source a `kernel` parameter accepts (architecture §5.2). The kernel's source ranks above every layer.
 */
export const SOURCE_LAYERS = ["operator", "project", "agent", "session", "request", "kernel"] as const;
export type SourceLayer = (typeof SOURCE_LAYERS)[number];

/** The four governance classes (architecture §5.2). */
export const GOVERNANCE_CLASSES = ["free", "bounded", "operator", "kernel"] as const;
export type Governance = (typeof GOVERNANCE_CLASSES)[number];

/** A numeric range; a bound is inclusive unless marked exclusive. */
export type NumericRange = { readonly min: number; readonly max: number; readonly minExclusive?: boolean; readonly maxExclusive?: boolean };

type Common = {
  /** Stable dotted name, such as `supervision.interruption_budget`. */
  readonly id: string;
  /** The layers at which it may be set (its governance class may narrow them further). */
  readonly scope: readonly SourceLayer[];
  readonly governance: Governance;
  /** Whether a change applies to a running session (true) or only to the next one (false). */
  readonly hot: boolean;
  /** The module that declared it: the package under `packages/`. */
  readonly owner: string;
  /** One plain sentence for the future control-plane UI. */
  readonly doc: string;
  /** The unit, in plain words, where there is one. */
  readonly unit?: string;
};

export type IntegerDefinition = Common & { readonly type: "integer"; readonly range: NumericRange; readonly default: number };
export type NumberDefinition = Common & { readonly type: "number"; readonly range: NumericRange; readonly default: number };
export type BooleanDefinition = Common & { readonly type: "boolean"; readonly default: boolean };
export type EnumDefinition = Common & { readonly type: "enum"; readonly values: readonly string[]; readonly default: string };
/**
 * A name the operator writes (Phase 1 Increment 1.6; D-538): an engine's or a model's, open-ended where an enum cannot
 * list every value. `pattern` (a regular expression's source, anchored by the declaration) and `max_length` bound it.
 */
export type StringDefinition = Common & { readonly type: "string"; readonly pattern: string; readonly max_length: number; readonly default: string };
export type ParameterDefinition = IntegerDefinition | NumberDefinition | BooleanDefinition | EnumDefinition | StringDefinition;

/** The value type a definition declares. */
export type ValueOf<D extends ParameterDefinition> = D["default"];

declare const PARAMETER: unique symbol;
/** A registered parameter's handle: its definition, frozen, made only by `defineParameter`. */
export type Parameter<D extends ParameterDefinition = ParameterDefinition> = D & { readonly [PARAMETER]: true };

/** Every parameter `defineParameter` made, so a handle cannot be forged from a plain object. */
const made = new WeakSet<object>();

export class ParameterDefinitionError extends Error {
  override readonly name = "ParameterDefinitionError";
}

const ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/**
 * THE rule whether a value for `parameter` may come from `layer` (architecture §5.2), or null when it may: the reason
 * when it may not. Governance first: a `kernel` parameter only from the kernel's own configuration, never from any
 * configuration layer; an `operator` parameter only from the operator layer; then the parameter's declared scope.
 */
export function layerRefusal(parameter: Pick<ParameterDefinition, "governance" | "scope">, layer: SourceLayer): string | null {
  if (parameter.governance === "kernel" && layer !== "kernel") return "a kernel parameter is set only by the kernel's own configuration, never from a configuration layer (architecture §5.2)";
  if (parameter.governance !== "kernel" && layer === "kernel") return "only a kernel parameter is set by the kernel's configuration";
  if (parameter.governance === "operator" && layer !== "operator") return "an operator parameter is set only at the operator layer (architecture §5.2)";
  if (!parameter.scope.includes(layer)) return `it may be set only at ${parameter.scope.length === 0 ? "no layer" : parameter.scope.join(", ")}, not at ${layer}`;
  return null;
}

/** Whether `value` lies in `range`. */
export function inRange(value: number, range: NumericRange): boolean {
  const aboveMin = range.minExclusive === true ? value > range.min : value >= range.min;
  const belowMax = range.maxExclusive === true ? value < range.max : value <= range.max;
  return aboveMin && belowMax;
}

/** A range in plain words. */
export function rangeText(range: NumericRange): string {
  return `${range.minExclusive === true ? "above" : "at least"} ${String(range.min)} and ${range.maxExclusive === true ? "below" : "at most"} ${String(range.max)}`;
}

/** THE check of a value against its definition's type, range or values: null when valid, else the reason. */
export function valueRefusal(definition: ParameterDefinition, value: unknown): string | null {
  switch (definition.type) {
    case "integer":
      if (typeof value !== "number" || !Number.isSafeInteger(value)) return "it must be a whole number";
      return inRange(value, definition.range) ? null : `it must be ${rangeText(definition.range)}`;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return "it must be a number";
      return inRange(value, definition.range) ? null : `it must be ${rangeText(definition.range)}`;
    case "boolean":
      return typeof value === "boolean" ? null : "it must be true or false";
    case "enum":
      return typeof value === "string" && definition.values.includes(value) ? null : `it must be one of ${definition.values.join(", ")}`;
    case "string":
      if (typeof value !== "string") return "it must be text";
      if (value.length > definition.max_length) return `it must be at most ${String(definition.max_length)} characters`;
      return new RegExp(definition.pattern, "u").test(value) ? null : `it must match ${definition.pattern}`;
  }
}

/** THE check of a parameter's declaration (D-413), JUNO's own or a package's (Phase 2 Increment 2.1): why it is refused, or null. */
export function definitionRefusal(definition: ParameterDefinition): string | null {
  const problems: string[] = [];
  if (!ID.test(definition.id)) problems.push("its id must be a dotted lower-case name of at least two parts");
  if (!(GOVERNANCE_CLASSES as readonly string[]).includes(definition.governance)) problems.push("its governance must be free, bounded, operator or kernel");
  if (definition.scope.length === 0) problems.push("its scope must name at least one layer");
  for (const layer of definition.scope) {
    if (!(SOURCE_LAYERS as readonly string[]).includes(layer)) problems.push(`its scope names an unknown layer ${String(layer)}`);
    else {
      const refusal = layerRefusal(definition, layer);
      if (refusal !== null) problems.push(`its scope names ${layer}, which its governance forbids: ${refusal}`);
    }
  }
  if (new Set(definition.scope).size !== definition.scope.length) problems.push("its scope names a layer twice");
  if (definition.governance === "bounded" && definition.type !== "integer" && definition.type !== "number") problems.push("only a numeric parameter can be bounded");
  if (definition.governance === "bounded" && !definition.scope.includes("operator")) problems.push("a bounded parameter's scope must include the operator layer, which sets its bounds");
  if ((definition.type === "integer" || definition.type === "number") && !(Number.isFinite(definition.range.min) && Number.isFinite(definition.range.max) && definition.range.min <= definition.range.max)) problems.push("its range must be finite, its minimum not above its maximum");
  if (definition.type === "enum" && (definition.values.length === 0 || new Set(definition.values).size !== definition.values.length)) problems.push("its values must be listed, each once");
  if (definition.type === "string") {
    if (!definition.pattern.startsWith("^") || !definition.pattern.endsWith("$")) problems.push("its pattern must be anchored: ^...$");
    else {
      try {
        new RegExp(definition.pattern, "u");
      } catch {
        problems.push("its pattern must be a regular expression");
      }
    }
    if (!Number.isSafeInteger(definition.max_length) || definition.max_length < 1 || definition.max_length > 4_096) problems.push("its max_length must be a whole number from 1 to 4096");
  }
  if (definition.doc.trim().length === 0 || !/[.!?]$/.test(definition.doc.trim())) problems.push("its doc must be one plain sentence");
  if (definition.owner.trim().length === 0) problems.push("its owner must be named");
  if (typeof definition.hot !== "boolean") problems.push("hot must be true or false");
  if (problems.length === 0) {
    const refusal = valueRefusal(definition, definition.default);
    if (refusal !== null) problems.push(`its default is not valid: ${refusal}`);
  }
  return problems.length === 0 ? null : `the parameter ${definition.id} is not declared correctly: ${problems.join("; ")}`;
}

/** Declares a parameter: checked, frozen, and marked as made here. A malformed declaration stops the module loading. */
export function defineParameter<D extends ParameterDefinition>(definition: D): Parameter<D> {
  const refusal = definitionRefusal(definition);
  if (refusal !== null) throw new ParameterDefinitionError(refusal);
  const frozen = Object.freeze({ ...definition, scope: Object.freeze([...definition.scope]), ...("range" in definition ? { range: Object.freeze({ ...definition.range }) } : {}), ...("values" in definition ? { values: Object.freeze([...definition.values]) } : {}) });
  made.add(frozen);
  return frozen as unknown as Parameter<D>;
}

/** Whether `value` is a parameter `defineParameter` made. */
export function isParameter(value: unknown): value is Parameter {
  return typeof value === "object" && value !== null && made.has(value);
}
