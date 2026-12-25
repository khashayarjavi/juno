import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type LayerInput, type Parameter, ParameterRegistry, type Resolution, SOURCE_LAYERS, configSchema, readConfigFile, resolveParameters } from "../../packages/config/src/index.js";
import { DIGEST_MAX_BATCH, DIGEST_MINUTE_OF_DAY, ENFORCEMENT_PARAMETERS, ESCALATION_TTL_SHARE, ESTATE_RECOVERY_FRACTION, INTERRUPTION_BUDGET, SCAN_DEADLINE } from "../../packages/enforcement/src/index.js";
import { OWN_LOOP_MAX_TASKS } from "../../packages/runner/src/index.js";
import { packageSources } from "../support/shared-sources.js";
import { definitions, readsOutsideRegistry, unreadParameters } from "../support/parameter-rules.js";

/**
 * Phase 0 Increment 0.2 (spec/architecture.md §5.2; D-485, D-487): the Parameter Registry's structural rules, each shown
 * holding on the real tree and failing on a planted source that breaks it ("the tests above fail when their rule is
 * broken (show each one)").
 */

const ROOT = new URL("../../", import.meta.url);

/**
 * Every parameter JUNO declares today: each package's own list (D-485), the `*_PARAMETERS` export of every package
 * present, found through the run's one read of the source tree (D-472). Found, not named, so this test imports no
 * optional module and passes with any of them removed (R1, D-509; spec/architecture.md §5.3).
 */
async function declaredParameters(): Promise<readonly Parameter[]> {
  const names = [...new Set(packageSources().map(([path]) => /^packages\/([^/]+)\/src\/index\.ts$/.exec(path)?.[1]).filter((name) => name !== undefined))].sort();
  const found = new Set<Parameter>();
  for (const name of names) {
    const module = (await import(new URL(`packages/${name}/src/index.ts`, ROOT).href)) as Record<string, unknown>;
    for (const [key, value] of Object.entries(module)) if (key.endsWith("_PARAMETERS") && Array.isArray(value)) for (const parameter of value as Parameter[]) found.add(parameter);
  }
  return [...found];
}
const ALL: readonly Parameter[] = await declaredParameters();
const REGISTRY = new ParameterRegistry(ALL);

describe("Increment 0.2 item 4: the existing tunables are registered, with their defaults unchanged", () => {
  // proves item 4: each tunable the plan names is a registered parameter holding the value its constant had
  // (QUEUE_DEFAULTS, RUNNER_MAX_TASKS, recoveryFraction ?? 0.5, SCAN_DEADLINE_MS), and the kernel's safety limits are
  // `governance: kernel`
  it("registers the interruption budget, the digest, the escalation, the concurrency limit, the recovery fraction and the scan deadline", () => {
    const expected: [Parameter, unknown, string][] = [
      [INTERRUPTION_BUDGET, 5, "operator"],
      [DIGEST_MINUTE_OF_DAY, 18 * 60, "operator"],
      [DIGEST_MAX_BATCH, 10, "operator"],
      [ESCALATION_TTL_SHARE, 0.1, "operator"],
      [OWN_LOOP_MAX_TASKS, 4, "operator"],
      [ESTATE_RECOVERY_FRACTION, 0.5, "kernel"],
      [SCAN_DEADLINE, 5_000, "kernel"],
    ];
    for (const [parameter, value, governance] of expected) {
      expect(REGISTRY.holds(parameter), parameter.id).toBe(true);
      expect([parameter.default, parameter.governance], parameter.id).toEqual([value, governance]);
      expect(parameter.doc.length, parameter.id).toBeGreaterThan(20);
    }
    expect(REGISTRY.all().map((parameter) => parameter.id)).toEqual([...ALL.map((parameter) => parameter.id)].sort());
  });

  // proves item 4 and D-485: the owner a parameter names is the package that declares it
  it("names as each parameter's owner the package that declares it", () => {
    const found = definitions(packageSources()).found;
    for (const parameter of ALL) expect(found.find((definition) => definition.id === parameter.id)?.path.split("/")[1], parameter.id).toBe(parameter.owner);
  });
});

describe("Increment 0.2 item 6 (D-487): the registry's structural rules hold, and each fails when broken", () => {
  const sources = packageSources();
  const { found, findings } = definitions(sources);

  // proves item 6, rule 1: one definition per parameter: every declaration's id is read from the tree, none twice, and
  // the declarations in the tree are exactly the parameters the packages register
  it("has one definition per parameter", () => {
    expect(findings).toEqual([]);
    expect(found.map((definition) => definition.id).sort()).toEqual(ALL.map((parameter) => parameter.id).sort());
  });

  // proves item 6, rule 1 fails when broken: an id declared twice, and a declaration written so its id cannot be read
  it("fails rule 1 on a parameter defined twice, and on a declaration it cannot read", () => {
    const twice: [string, string][] = [
      ["packages/a/src/one.ts", 'export const ONE = defineParameter({ id: "x.y", type: "integer" });'],
      ["packages/b/src/two.ts", 'export const TWO = defineParameter({ id: "x.y", type: "integer" });'],
    ];
    expect(definitions(twice).findings.join("\n")).toMatch(/x\.y is defined 2 times/);
    const hidden: [string, string][] = [["packages/a/src/one.ts", 'const id = "x.y";\nexport const ONE = defineParameter({ type: "integer", id });']];
    expect(definitions(hidden).findings.join("\n")).toMatch(/cannot be read/);
  });

  // proves item 6, rule 2: every registered parameter is read only through the registry: product code touches each
  // handle only to read it, and names no parameter's id as a string outside its declaration
  it("reads every registered parameter only through the registry", () => {
    expect(readsOutsideRegistry(sources, found)).toEqual([]);
  });

  // proves item 6, rule 2 fails when broken: the default read straight off the handle, the handle handed to other
  // code, and the id used as a string key (a raw reading beside the registry)
  it("fails rule 2 on a default read off the handle, a handle handed elsewhere, and an id read as a string", () => {
    const declaration: [string, string] = ["packages/a/src/parameters.ts", 'export const LIMIT = defineParameter({ id: "a.limit", type: "integer" });\nexport const A_PARAMETERS = Object.freeze([LIMIT]);'];
    const planted: [string, string][] = [
      ["packages/a/src/default.ts", 'import { LIMIT } from "./parameters.js";\nconst limit = LIMIT.default;'],
      ["packages/a/src/handed.ts", 'import { LIMIT } from "./parameters.js";\nconst limit = clamp(LIMIT, 3);'],
      ["packages/a/src/string.ts", 'const limit = Number(process.env["a.limit"] ?? 4);'],
    ];
    const { found: plantedFound } = definitions([declaration]);
    const reported = readsOutsideRegistry([declaration, ...planted], plantedFound).join("\n");
    expect(reported).toMatch(/default\.ts:2: LIMIT \(a\.limit\) is used other than through the registry's read/);
    expect(reported).toMatch(/handed\.ts:2: LIMIT \(a\.limit\) is used other than through the registry's read/);
    expect(reported).toMatch(/string\.ts: names the parameter id "a\.limit" as a string/);
    // A read through the registry, an import list and the package's own list are not findings.
    expect(readsOutsideRegistry([declaration, ["packages/a/src/ok.ts", 'import { LIMIT } from "./parameters.js";\nconst limit = parameters.read(LIMIT);']], plantedFound)).toEqual([]);
  });

  // proves item 6, rule 3: no unread parameter: every registered parameter is read somewhere in product code
  it("has no unread parameter", () => {
    expect(unreadParameters(sources, found)).toEqual([]);
  });

  // proves item 6, rule 3 fails when broken: a parameter declared and never read, and one read only in a test
  it("fails rule 3 on a parameter never read, and on one read only by a test", () => {
    const declaration: [string, string] = ["packages/a/src/parameters.ts", 'export const IDLE = defineParameter({ id: "a.idle", type: "integer" });'];
    const { found: plantedFound } = definitions([declaration]);
    expect(unreadParameters([declaration], plantedFound).join("\n")).toMatch(/a\.idle .* is registered but never read/);
    expect(unreadParameters([declaration, ["packages/a/test/idle.test.ts", "parameters.read(IDLE);"]], plantedFound).join("\n")).toMatch(/never read/);
    expect(unreadParameters([declaration, ["packages/a/src/use.ts", "parameters.read(IDLE);"]], plantedFound)).toEqual([]);
  });
});

/**
 * Rule 4 (item 6): a `kernel` parameter cannot be raised from any layer but the kernel's. For every kernel parameter
 * of JUNO and every configuration layer, a value above its default (or, at its range's top, any other value) is refused
 * by `resolve`, naming the field, and the effective value stays the default; the kernel's own source sets it.
 */
function kernelRaises(resolve: (registry: ParameterRegistry, inputs: readonly LayerInput[]) => Resolution): string[] {
  const violations: string[] = [];
  for (const parameter of REGISTRY.all().filter((candidate) => candidate.governance === "kernel")) {
    if (parameter.type !== "integer" && parameter.type !== "number") continue;
    const raised = parameter.default < parameter.range.max ? parameter.range.max : parameter.range.min + (parameter.range.minExclusive === true ? (parameter.range.max - parameter.range.min) / 2 : 0);
    for (const layer of SOURCE_LAYERS.filter((candidate) => candidate !== "kernel")) {
      const resolution = resolve(REGISTRY, [{ layer, source: `planted ${layer} file`, values: { [parameter.id]: raised } }]);
      if (resolution.ok) violations.push(`${parameter.id} was set to ${String(raised)} from the ${layer} layer (effective ${String(resolution.parameters.read(parameter))})`);
      else if (!resolution.refusals.some((refusal) => refusal.field === `parameters.${parameter.id}` && /kernel/.test(refusal.reason))) violations.push(`${parameter.id} from the ${layer} layer was refused for another reason: ${JSON.stringify(resolution.refusals)}`);
    }
    const kernel = resolve(REGISTRY, [{ layer: "kernel", source: "the kernel's configuration", values: { [parameter.id]: raised } }]);
    if (!kernel.ok || kernel.parameters.read(parameter) !== raised) violations.push(`${parameter.id} could not be set by the kernel's own configuration`);
  }
  return violations;
}

describe("Increment 0.2 item 6, rule 4: a kernel parameter cannot be raised from any layer but the kernel's", () => {
  // proves item 6, rule 4: every kernel parameter, from each of operator, project, agent, session and request, is refused
  // with its field and a reason naming the kernel; only the kernel's own configuration sets it
  it("refuses a kernel parameter from every configuration layer", () => {
    expect(REGISTRY.all().filter((parameter) => parameter.governance === "kernel").map((parameter) => parameter.id)).toEqual(["kernel.content_scan.deadline_ms", "kernel.estate.recovery_fraction"]);
    expect(kernelRaises(resolveParameters)).toEqual([]);
  });

  // proves item 6, rule 4 fails when broken: a resolver that lets a configuration layer act as the kernel's is caught on
  // every kernel parameter at every layer
  it("fails rule 4 when a configuration layer may act as the kernel's", () => {
    const broken = (registry: ParameterRegistry, inputs: readonly LayerInput[]): Resolution => resolveParameters(registry, inputs.map((input) => ({ ...input, layer: "kernel" })));
    expect(kernelRaises(broken)).toHaveLength(2 * 5);
  });
});

describe("Increment 0.2 items 1 and 7: the published schema and the example profile", () => {
  // proves item 1 (D-483): the published schema is the one the registry generates, so it can never drift from it
  it("publishes the schema the registry generates", () => {
    const file = new URL("packages/config/schema/juno-config.schema.json", ROOT);
    // A parameter added or changed: regenerate the file with JUNO_WRITE_CONFIG_SCHEMA=1 on this one test, and commit it.
    if (process.env["JUNO_WRITE_CONFIG_SCHEMA"] === "1") writeFileSync(file, `${JSON.stringify(configSchema(REGISTRY), null, 2)}\n`);
    const published = JSON.parse(readFileSync(file, "utf8")) as unknown;
    expect(published, "the published schema differs from the registry's: regenerate it with JUNO_WRITE_CONFIG_SCHEMA=1 npx vitest run test/evidence/parameter-registry.test.ts (D-483)").toEqual(configSchema(REGISTRY));
  });

  // proves item 7 (D-488): the example operator file, with its example profile, loads under the service's registry
  // (the hook service's own parameters), and the profile's values take effect at the operator layer
  it("loads the example operator configuration and applies its example profile", () => {
    const service = new ParameterRegistry(ENFORCEMENT_PARAMETERS);
    const parsed = readConfigFile(fileURLToPath(new URL("docs/examples/operator-config.example.jsonc", ROOT)), "operator", service);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.refusals));
    const resolution = resolveParameters(service, [parsed.input]);
    if (!resolution.ok) throw new Error(JSON.stringify(resolution.refusals));
    expect(resolution.parameters.read(INTERRUPTION_BUDGET)).toBe(3);
    expect(resolution.parameters.read(DIGEST_MINUTE_OF_DAY)).toBe(19 * 60);
    expect(resolution.parameters.read(DIGEST_MAX_BATCH)).toBe(20);
    expect(resolution.parameters.origin(INTERRUPTION_BUDGET)).toMatchObject({ layer: "operator", profile: "quiet-day" });
    expect(resolution.parameters.origin(ESCALATION_TTL_SHARE)).toMatchObject({ layer: "operator" });
    expect(resolution.parameters.origin(SCAN_DEADLINE)).toMatchObject({ layer: "defaults" });
  });
});
