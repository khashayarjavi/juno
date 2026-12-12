import { type Parameter, ParameterDefinitionError, isParameter } from "./parameter.js";

/**
 * The Parameter Registry (spec/architecture.md §5.2; D-484): the set of parameters one service knows, each by exactly
 * one definition (D-413). It is assembled from the declarations of the modules the service hosts, so removing a module
 * removes its parameters with it (spec/north-star.md §4 rule 4).
 */
export class ParameterRegistry {
  readonly #byId = new Map<string, Parameter>();

  constructor(parameters: readonly Parameter[]) {
    for (const parameter of parameters) {
      if (!isParameter(parameter)) throw new ParameterDefinitionError("a registry holds only parameters made by defineParameter");
      const existing = this.#byId.get(parameter.id);
      // One definition per parameter: the same handle listed twice is one parameter; two handles with one id are two.
      if (existing !== undefined && existing !== parameter) throw new ParameterDefinitionError(`the parameter ${parameter.id} is defined twice (D-413: one definition per parameter)`);
      this.#byId.set(parameter.id, parameter);
    }
    // A configuration file nests dotted ids as tables, so no id may be a table of another (`a.b` beside `a.b.c`).
    const ids = [...this.#byId.keys()].sort();
    for (const id of ids) {
      const inside = ids.find((other) => other.startsWith(`${id}.`));
      if (inside !== undefined) throw new ParameterDefinitionError(`the parameter ${id} would hold the parameter ${inside} in a configuration file; rename one`);
    }
  }

  /** Every parameter, by id order. */
  all(): Parameter[] {
    return [...this.#byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** The parameter with `id`, if this registry holds it. */
  get(id: string): Parameter | undefined {
    return this.#byId.get(id);
  }

  /** Whether this registry holds exactly this parameter (by its handle, not only its id). */
  holds(parameter: Parameter): boolean {
    return this.#byId.get(parameter.id) === parameter;
  }

  /** Whether `prefix` names a table of parameter ids (`supervision` holds `supervision.digest.max_batch`). */
  isTable(prefix: string): boolean {
    return [...this.#byId.keys()].some((id) => id.startsWith(`${prefix}.`));
  }
}
