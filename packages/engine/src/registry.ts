import { ENGINE_CONTRACT_VERSION, type Engine, type EngineDescription, contractMajor } from "./contract.js";
import { type ConformanceReport, issuedReport } from "./conformance.js";

/**
 * The engines a JUNO service may run sessions on (spec/architecture.md §4.1; D-491). An engine is registered only with
 * a passing conformance report that `runConformance` made for that very engine (its name, version and contract), and
 * only for this contract's major version. "An engine that fails is not registered."
 */
export type Registration = { readonly registered: true } | { readonly registered: false; readonly refusals: readonly string[] };

/** An engine that is listed while its proof runs. `gate`: the same engine on another kernel, held by the same proof. */
export type Proving = { readonly proven: () => Promise<Registration>; readonly gate: (engine: Engine) => Engine };

/** THE judgement of a report for the engine it describes (D-491): why it may not be registered; none when it may. */
function refusalsOf(description: EngineDescription, report: ConformanceReport): string[] {
  const refusals: string[] = [];
  if (!issuedReport(report)) refusals.push("the report was not made by the conformance suite");
  if (report.engine.name !== description.name || report.engine.version !== description.version || report.engine.contract !== description.contract) {
    refusals.push(`the report is for ${report.engine.name} ${report.engine.version} (contract ${report.engine.contract}), not ${description.name} ${description.version} (contract ${description.contract})`);
  }
  if (contractMajor(description.contract) !== contractMajor(ENGINE_CONTRACT_VERSION)) refusals.push(`contract ${description.contract} is not this service's (${ENGINE_CONTRACT_VERSION})`);
  for (const result of report.results) if (!result.passed) refusals.push(`${result.property}: ${result.detail}`);
  if (!report.passed && refusals.length === 0) refusals.push("the report did not pass");
  return refusals;
}

export class EngineRegistry {
  readonly #engines = new Map<string, Engine>();

  register(engine: Engine, report: ConformanceReport): Registration {
    const description = engine.describe();
    const refusals = refusalsOf(description, report);
    if (this.#engines.has(description.name)) refusals.push(`an engine named ${description.name} is already registered`);
    if (refusals.length > 0) return { registered: false, refusals };
    this.#engines.set(description.name, engine);
    return { registered: true };
  }

  /**
   * Lists an engine whose conformance suite is still to run (D-786): the service answers at once, and no session starts on
   * the engine before the report that `register` would ask for is in. `conformance` runs once, at the first `proven` or
   * the first start. One that does not pass is taken off the list, and every start on it says why.
   */
  prove(engine: Engine, conformance: () => Promise<ConformanceReport>): Proving {
    const description = engine.describe();
    if (this.#engines.has(description.name)) throw new Error(`an engine named ${description.name} is already registered`);
    let proof: Promise<Registration> | null = null;
    const run = async (): Promise<Registration> => {
      let refusals: string[];
      try {
        refusals = refusalsOf(engine.describe(), await conformance());
      } catch (error: unknown) {
        refusals = [error instanceof Error ? error.message : String(error)];
      }
      if (refusals.length === 0) return { registered: true };
      this.#engines.delete(description.name);
      return { registered: false, refusals };
    };
    const proven = (): Promise<Registration> => (proof ??= run());
    const gate = (of: Engine): Engine => ({
      describe: () => of.describe(),
      // Contract 1.10: forgetting destroys the engine's record and runs nothing, so it waits for no proof.
      ...(of.forget === undefined ? {} : { forget: (names: readonly string[]) => (of.forget as NonNullable<Engine["forget"]>).call(of, names) }),
      start: async (session) => {
        const judged = await proven();
        if (!judged.registered) throw new Error(`engine ${description.name} is not registered: ${judged.refusals.join("; ")} (architecture §4.1)`);
        return of.start(session);
      },
    });
    this.#engines.set(description.name, gate(engine));
    return { proven, gate };
  }

  /** The registered engine of this name, if any. */
  engine(name: string): Engine | undefined {
    return this.#engines.get(name);
  }

  names(): readonly string[] {
    return [...this.#engines.keys()].toSorted();
  }
}
