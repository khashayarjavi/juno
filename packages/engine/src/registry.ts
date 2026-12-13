import { ENGINE_CONTRACT_VERSION, type Engine, contractMajor } from "./contract.js";
import { type ConformanceReport, issuedReport } from "./conformance.js";

/**
 * The engines a JUNO service may run sessions on (spec/architecture.md §4.1; D-491). An engine is registered only with
 * a passing conformance report that `runConformance` made for that very engine (its name, version and contract), and
 * only for this contract's major version. "An engine that fails is not registered."
 */
export type Registration = { readonly registered: true } | { readonly registered: false; readonly refusals: readonly string[] };

export class EngineRegistry {
  readonly #engines = new Map<string, Engine>();

  register(engine: Engine, report: ConformanceReport): Registration {
    const description = engine.describe();
    const refusals: string[] = [];
    if (!issuedReport(report)) refusals.push("the report was not made by the conformance suite");
    if (report.engine.name !== description.name || report.engine.version !== description.version || report.engine.contract !== description.contract) {
      refusals.push(`the report is for ${report.engine.name} ${report.engine.version} (contract ${report.engine.contract}), not ${description.name} ${description.version} (contract ${description.contract})`);
    }
    if (contractMajor(description.contract) !== contractMajor(ENGINE_CONTRACT_VERSION)) refusals.push(`contract ${description.contract} is not this service's (${ENGINE_CONTRACT_VERSION})`);
    for (const result of report.results) if (!result.passed) refusals.push(`${result.property}: ${result.detail}`);
    if (!report.passed && refusals.length === 0) refusals.push("the report did not pass");
    if (this.#engines.has(description.name)) refusals.push(`an engine named ${description.name} is already registered`);
    if (refusals.length > 0) return { registered: false, refusals };
    this.#engines.set(description.name, engine);
    return { registered: true };
  }

  /** The registered engine of this name, if any. */
  engine(name: string): Engine | undefined {
    return this.#engines.get(name);
  }

  names(): readonly string[] {
    return [...this.#engines.keys()].toSorted();
  }
}
