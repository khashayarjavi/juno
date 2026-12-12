import { EffectiveParameters, type Parameter, ParameterRegistry, resolveParameters } from "../src/index.js";

/**
 * The config package's public test support (D-481): effective parameters for a test, resolved the one way a service
 * resolves them (`resolveParameters`), so a test's values are checked by the same rules as the operator's.
 */
export function parametersWith(parameters: readonly Parameter[], values: { readonly operator?: Readonly<Record<string, unknown>>; readonly kernel?: Readonly<Record<string, unknown>> } = {}): EffectiveParameters {
  const registry = new ParameterRegistry(parameters);
  const resolution = resolveParameters(registry, [...(values.operator === undefined ? [] : [{ layer: "operator" as const, source: "the test", values: values.operator }]), ...(values.kernel === undefined ? [] : [{ layer: "kernel" as const, source: "the test", values: values.kernel }])]);
  if (!resolution.ok) throw new Error(`the test's parameters are refused: ${JSON.stringify(resolution.refusals)}`);
  return resolution.parameters;
}

/** Every parameter at its declared default. */
export function defaultsOf(parameters: readonly Parameter[]): EffectiveParameters {
  return EffectiveParameters.defaults(new ParameterRegistry(parameters));
}
