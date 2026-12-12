import type { ParameterRegistry } from "./registry.js";
import { type EffectiveParameters, type LayerInput, type Refusal, changedParameters, refusalText, resolveParameters } from "./resolve.js";

/**
 * The service's effective parameters over time (spec/architecture.md §5.1, §5.2; D-484). A configuration that is refused
 * changes nothing: the store keeps the last valid one (fail closed). Each accepted change is told to every listener with
 * the ids it changed, so the journal records every change (architecture §5.2).
 */
export class ConfigRefusedError extends Error {
  override readonly name = "ConfigRefusedError";
  readonly refusals: readonly Refusal[];

  constructor(refusals: readonly Refusal[]) {
    super(`the configuration is refused (fail closed): ${refusals.map(refusalText).join("; ")}`);
    this.refusals = refusals;
  }
}

export type ParameterChange = (parameters: EffectiveParameters, changed: readonly string[]) => void;

export type Applied = { readonly ok: true; readonly changed: readonly string[] } | { readonly ok: false; readonly refusals: readonly Refusal[] };

export class ParameterStore {
  readonly #registry: ParameterRegistry;
  #current: EffectiveParameters;
  readonly #listeners = new Set<ParameterChange>();

  /** The first configuration must be valid: a service does not start on a configuration it refuses. */
  constructor(registry: ParameterRegistry, inputs: readonly LayerInput[]) {
    this.#registry = registry;
    const resolution = resolveParameters(registry, inputs);
    if (!resolution.ok) throw new ConfigRefusedError(resolution.refusals);
    this.#current = resolution.parameters;
  }

  /** The effective parameters now. */
  get current(): EffectiveParameters {
    return this.#current;
  }

  get registry(): ParameterRegistry {
    return this.#registry;
  }

  /**
   * Replaces the configuration with `inputs`, whole. Refused: nothing changes, and the refusals say where and why.
   * Accepted: the new set takes effect, and each listener is told what changed (nothing is told when nothing did).
   */
  apply(inputs: readonly LayerInput[]): Applied {
    const resolution = resolveParameters(this.#registry, inputs);
    if (!resolution.ok) return { ok: false, refusals: resolution.refusals };
    const changed = changedParameters(this.#current.snapshot(), resolution.parameters.snapshot());
    this.#current = resolution.parameters;
    if (changed.length > 0) for (const listener of this.#listeners) listener(resolution.parameters, changed);
    return { ok: true, changed };
  }

  /** Tells `listener` of every accepted change; returns its removal. */
  onChange(listener: ParameterChange): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}
