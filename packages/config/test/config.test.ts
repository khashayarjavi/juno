import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EffectiveParameters, type LayerInput, ParameterDefinitionError, ParameterReadError, ParameterRegistry, ParameterStore, ConfigRefusedError, changedParameters, defineParameter, parseConfigText, parseJsonc, resolveParameters } from "../src/index.js";

/**
 * Phase 0 Increment 0.2 (spec/architecture.md §5.1, §5.2; D-483, D-484): the configuration file format, layered
 * configuration, the Parameter Registry's fields and its four governance classes, refusal with field and reason, and
 * keeping the last valid configuration.
 */

const FREE = defineParameter({ id: "test.free.level", type: "integer", range: { min: 0, max: 100 }, default: 10, scope: ["operator", "project", "agent", "session", "request"], governance: "free", hot: true, owner: "config", doc: "A free test parameter." });
const BOUNDED = defineParameter({ id: "test.bounded.width", type: "number", range: { min: 0, max: 10 }, default: 2, unit: "units", scope: ["operator", "project", "session"], governance: "bounded", hot: false, owner: "config", doc: "A bounded test parameter." });
const OPERATOR = defineParameter({ id: "test.operator.mode", type: "enum", values: ["calm", "busy"], default: "calm", scope: ["operator"], governance: "operator", hot: false, owner: "config", doc: "An operator test parameter." });
const KERNEL = defineParameter({ id: "test.kernel.limit", type: "integer", range: { min: 1, max: 1_000 }, default: 50, scope: ["kernel"], governance: "kernel", hot: false, owner: "config", doc: "A kernel test parameter." });
const FLAG = defineParameter({ id: "test.free.flag", type: "boolean", default: false, scope: ["operator", "request"], governance: "free", hot: true, owner: "config", doc: "A boolean test parameter." });
const REGISTRY = new ParameterRegistry([FREE, BOUNDED, OPERATOR, KERNEL, FLAG]);

const at = (layer: LayerInput["layer"], values: Record<string, unknown>, extra: Partial<LayerInput> = {}): LayerInput => ({ layer, source: `${layer}.jsonc`, values, ...extra });

function resolved(inputs: readonly LayerInput[]): EffectiveParameters {
  const resolution = resolveParameters(REGISTRY, inputs);
  if (!resolution.ok) throw new Error(JSON.stringify(resolution.refusals));
  return resolution.parameters;
}

function refusals(inputs: readonly LayerInput[]): { field: string; reason: string; source: string }[] {
  const resolution = resolveParameters(REGISTRY, inputs);
  if (resolution.ok) throw new Error("expected a refusal");
  return resolution.refusals.map(({ field, reason, source }) => ({ field, reason, source }));
}

describe("D-484: a parameter is declared once, with every field the registry needs", () => {
  // proves architecture §5.2: a declaration carries id, type, range or values, default, unit, scope, governance, hot,
  // owner and doc, and a malformed one stops the module loading
  it("refuses a malformed declaration", () => {
    const base = { id: "test.x.y", type: "integer", range: { min: 0, max: 10 }, default: 1, scope: ["operator"], governance: "operator", hot: false, owner: "config", doc: "A test." } as const;
    expect(FREE).toMatchObject({ id: "test.free.level", type: "integer", default: 10, governance: "free", hot: true, owner: "config", doc: "A free test parameter." });
    expect(Object.isFrozen(FREE)).toBe(true);
    for (const [change, reason] of [
      [{ id: "nodots" }, /dotted/],
      [{ default: 11 }, /default is not valid/],
      [{ default: 1.5 }, /whole number/],
      [{ governance: "kernel" }, /governance forbids/],
      [{ scope: [] }, /at least one layer/],
      [{ doc: "" }, /plain sentence/],
      [{ range: { min: 5, max: 1 } }, /minimum not above/],
    ] as const) {
      expect(() => defineParameter({ ...base, ...change } as never), JSON.stringify(change)).toThrow(reason);
    }
    expect(() => defineParameter({ ...base, type: "boolean", default: true, governance: "bounded" } as never)).toThrow(/only a numeric parameter can be bounded/);
  });

  // proves D-413 for parameters: two definitions with one id cannot share a registry, and no id may hold another
  it("refuses two definitions of one id, and an id that would hold another", () => {
    const twin = defineParameter({ ...FREE });
    expect(() => new ParameterRegistry([FREE, twin])).toThrow(ParameterDefinitionError);
    expect(() => new ParameterRegistry([FREE, FREE])).not.toThrow();
    const holder = defineParameter({ ...FREE, id: "test.free" });
    expect(() => new ParameterRegistry([FREE, holder])).toThrow(/would hold/);
    expect(() => new ParameterRegistry([{ ...FREE } as never])).toThrow(/made by defineParameter/);
  });
});

describe("D-538: a string parameter holds a name the operator writes, within its pattern and length", () => {
  const NAME = defineParameter({ id: "test.name.engine", type: "string", pattern: "^(|[a-z][a-z0-9-]*)$", max_length: 16, default: "", scope: ["operator", "project"], governance: "free", hot: false, owner: "config", doc: "A string test parameter." });
  const NAMES = new ParameterRegistry([NAME]);

  // proves D-538: a value outside the pattern, too long or not text is refused with its reason; a matching one is read
  it("reads a matching value and refuses any other, with the reason", () => {
    const read = resolveParameters(NAMES, [at("project", { "test.name.engine": "open" })]);
    expect(read.ok && read.parameters.read(NAME)).toBe("open");
    for (const [value, reason] of [
      ["Open", /must match/],
      ["a".repeat(17), /at most 16 characters/],
      [3, /must be text/],
    ] as const) {
      const refused = resolveParameters(NAMES, [at("project", { "test.name.engine": value })]);
      expect(refused.ok, String(value)).toBe(false);
      if (!refused.ok) expect(refused.refusals[0]?.reason).toMatch(reason);
    }
  });

  // proves D-538: an unanchored or broken pattern, a bad length, or a default outside the pattern stops the module loading
  it("refuses a malformed string declaration", () => {
    const base = { id: "test.name.other", type: "string", pattern: "^[a-z]*$", max_length: 8, default: "", scope: ["operator"], governance: "operator", hot: false, owner: "config", doc: "A test." } as const;
    expect(() => defineParameter(base)).not.toThrow();
    for (const [change, reason] of [
      [{ pattern: "[a-z]*" }, /anchored/],
      [{ pattern: "^([a-z]$" }, /regular expression/],
      [{ max_length: 0 }, /max_length/],
      [{ default: "ABC" }, /default is not valid/],
    ] as const) {
      expect(() => defineParameter({ ...base, ...change } as never), JSON.stringify(change)).toThrow(reason);
    }
  });
});

describe("D-484: layered configuration, lowest precedence first", () => {
  // proves architecture §5.1: defaults, then operator, project, agent, session and request, whatever order they come in
  it("lets each higher layer override the lower ones", () => {
    expect(resolved([]).read(FREE)).toBe(10);
    const inputs = [at("request", { [FREE.id]: 60 }), at("operator", { [FREE.id]: 20 }), at("session", { [FREE.id]: 50 }), at("project", { [FREE.id]: 30 }), at("agent", { [FREE.id]: 40 })];
    const parameters = resolved(inputs);
    expect(parameters.read(FREE)).toBe(60);
    expect(parameters.origin(FREE)).toEqual({ layer: "request", source: "request.jsonc" });
    for (let drop = 4; drop >= 1; drop -= 1) {
      const kept = inputs.slice(1, drop + 1);
      const top = [...kept].sort((a, b) => ["operator", "project", "agent", "session", "request"].indexOf(b.layer) - ["operator", "project", "agent", "session", "request"].indexOf(a.layer))[0];
      expect(resolved(kept).read(FREE)).toBe(top?.values?.[FREE.id]);
    }
    expect(resolved([at("operator", { [FLAG.id]: true })]).read(FLAG)).toBe(true);
  });

  // proves architecture §5.2 (operator): an operator parameter is set at the operator layer, refused at every other
  it("sets an operator parameter only at the operator layer", () => {
    expect(resolved([at("operator", { [OPERATOR.id]: "busy" })]).read(OPERATOR)).toBe("busy");
    for (const layer of ["project", "agent", "session", "request"] as const) expect(refusals([at(layer, { [OPERATOR.id]: "busy" })])).toEqual([{ field: `parameters.${OPERATOR.id}`, reason: expect.stringMatching(/only at the operator layer/) as unknown as string, source: `${layer}.jsonc` }]);
  });

  // proves architecture §5.2 (bounded): above the operator layer a bounded value must lie within the operator's bounds
  // (the declared range when none are set); bounds come from the operator layer only, within the declared range
  it("keeps a bounded parameter within the operator's bounds", () => {
    expect(resolved([at("project", { [BOUNDED.id]: 9.5 })]).read(BOUNDED)).toBe(9.5);
    const bounds = at("operator", {}, { bounds: { [BOUNDED.id]: { min: 1, max: 4 } } });
    expect(resolved([bounds, at("session", { [BOUNDED.id]: 3.5 })]).read(BOUNDED)).toBe(3.5);
    expect(refusals([bounds, at("session", { [BOUNDED.id]: 4.5 })])).toEqual([{ field: `parameters.${BOUNDED.id}`, reason: "it must be within the operator's bounds: at least 1 and at most 4", source: "session.jsonc" }]);
    expect(refusals([at("project", {}, { bounds: { [BOUNDED.id]: { max: 4 } } })])[0]?.reason).toMatch(/only at the operator layer/);
    expect(refusals([at("operator", {}, { bounds: { [BOUNDED.id]: { max: 40 } } })])[0]?.reason).toMatch(/each bound must be a valid value/);
    expect(refusals([at("operator", {}, { bounds: { [FREE.id]: { max: 4 } } })])[0]?.reason).toMatch(/only a bounded parameter takes bounds/);
    // The effective value, the default included, must lie within the bounds the operator sets.
    expect(refusals([at("operator", {}, { bounds: { [BOUNDED.id]: { min: 3 } } })])[0]).toMatchObject({ field: `bounds.${BOUNDED.id}`, reason: expect.stringMatching(/effective value 2 \(from defaults\) is outside/) as unknown as string });
  });

  // proves architecture §5.2 (kernel): a kernel parameter is set only by the kernel's own configuration, and a kernel
  // source sets nothing else
  it("sets a kernel parameter only from the kernel's own configuration", () => {
    expect(resolved([at("kernel", { [KERNEL.id]: 900 })]).read(KERNEL)).toBe(900);
    for (const layer of ["operator", "project", "agent", "session", "request"] as const) expect(refusals([at(layer, { [KERNEL.id]: 900 })])[0]?.reason).toMatch(/kernel parameter is set only by the kernel's own configuration/);
    expect(refusals([at("kernel", { [FREE.id]: 1 })])[0]?.reason).toMatch(/only a kernel parameter/);
  });

  // proves architecture §5.1: a refusal names the source, the field and the reason, and nothing of the configuration
  // takes effect (fail closed): an unknown id, a wrong type, out of range, out of scope, set twice at one layer
  it("refuses with the field and the reason, and applies nothing", () => {
    expect(refusals([at("operator", { "test.free.lvl": 3 })])).toEqual([{ field: "parameters.test.free.lvl", reason: "no parameter has this id", source: "operator.jsonc" }]);
    expect(refusals([at("operator", { [FREE.id]: "ten" })])[0]?.reason).toBe("it must be a whole number");
    expect(refusals([at("operator", { [FREE.id]: 101 })])[0]?.reason).toBe("it must be at least 0 and at most 100");
    expect(refusals([at("project", { [FLAG.id]: true })])[0]?.reason).toBe("it may be set only at operator, request, not at project");
    expect(refusals([at("operator", { [FREE.id]: 1 }), { layer: "operator", source: "--flag", values: { [FREE.id]: 2 } }])[0]).toEqual({ field: `parameters.${FREE.id}`, reason: "it is also set at the operator layer by operator.jsonc; set it once", source: "--flag" });
    // One bad value refuses the whole configuration: its good values do not apply either.
    expect(resolveParameters(REGISTRY, [at("operator", { [FREE.id]: 7, [OPERATOR.id]: "wild" })]).ok).toBe(false);
  });
});

describe("D-488: profiles are named bundles of parameter values, loaded from configuration", () => {
  const profiles = { careful: { [FREE.id]: 5, [OPERATOR.id]: "busy" } };

  // proves architecture §5.2 (profiles): a profile named by a layer applies at that layer, below that layer's own values
  it("applies a profile at the layer that names it, below that layer's own values", () => {
    const parameters = resolved([at("operator", { [FREE.id]: 9 }, { profiles, profile: "careful" })]);
    expect(parameters.read(OPERATOR)).toBe("busy");
    expect(parameters.origin(OPERATOR)).toEqual({ layer: "operator", source: "operator.jsonc", profile: "careful" });
    expect(parameters.read(FREE)).toBe(9);
    expect(resolved([at("operator", {}, { profiles: { light: { [FREE.id]: 5 } } }), at("request", {}, { profile: "light" })]).read(FREE)).toBe(5);
  });

  // proves the monotonic rule for profiles: a profile gives a layer no authority it does not have
  it("checks a profile's values against the layer that names it", () => {
    expect(refusals([at("operator", {}, { profiles }), at("request", {}, { profile: "careful" })])).toEqual([{ field: `profile (careful: ${OPERATOR.id})`, reason: "an operator parameter is set only at the operator layer (architecture §5.2)", source: "request.jsonc" }]);
    expect(refusals([at("operator", {}, { profile: "absent" })])[0]?.reason).toBe("no profile named absent is defined");
    expect(refusals([at("operator", {}, { profiles }), at("operator", {}, { profiles })])[0]?.reason).toMatch(/defined twice/);
    // Review round 1 of PR #104: a higher layer cannot write a lower layer's values by defining the profile it names,
    // nor can it make the operator's configuration fail by defining a profile of the same name; the kernel's source
    // names no profile, so no profile can set a kernel value.
    expect(refusals([at("operator", {}, { profile: "p" }), at("request", {}, { profiles: { p: { [FREE.id]: 99 } } })]).map(({ field, reason }) => ({ field, reason }))).toEqual([
      { field: "profiles.p", reason: "profiles are defined only at the operator layer (architecture §5.4: a layer never writes another's values)" },
      { field: "profile", reason: "no profile named p is defined" },
    ]);
    for (const layer of ["project", "agent", "session", "request"] as const) expect(refusals([at(layer, {}, { profiles })])[0]?.reason, layer).toMatch(/only at the operator layer/);
    expect(refusals([at("operator", {}, { profiles: { strict: { [KERNEL.id]: 900 } } }), at("kernel", {}, { profile: "strict" })]).map(({ reason }) => reason)).toEqual(["the kernel's own configuration names no profile"]);
  });
});

describe("D-484: the store keeps the last valid configuration, and tells every change", () => {
  // proves architecture §5.1 (keep the last valid configuration) and item 5's source of changes: a refused configuration
  // changes nothing and tells nothing; an accepted one tells its listeners the ids that changed, once
  it("keeps the last valid set on a refusal, and tells each accepted change with its ids", () => {
    const store = new ParameterStore(REGISTRY, [at("operator", { [FREE.id]: 20 })]);
    const told: string[][] = [];
    const stop = store.onChange((_parameters, changed) => told.push([...changed]));
    expect(store.apply([at("operator", { [FREE.id]: 500 })])).toMatchObject({ ok: false, refusals: [{ field: `parameters.${FREE.id}` }] });
    expect(store.current.read(FREE)).toBe(20);
    expect(store.apply([at("operator", { [FREE.id]: 20 })])).toEqual({ ok: true, changed: [] });
    expect(store.apply([at("operator", { [FREE.id]: 30, [FLAG.id]: true })])).toEqual({ ok: true, changed: [FREE.id, FLAG.id].sort() });
    expect(store.current.read(FREE)).toBe(30);
    expect(told).toEqual([[FREE.id, FLAG.id].sort()]);
    stop();
    store.apply([]);
    expect(told).toHaveLength(1);
    expect(() => new ParameterStore(REGISTRY, [at("project", { [OPERATOR.id]: "busy" })])).toThrow(ConfigRefusedError);
  });

  // proves D-484: effective parameters are made only by the resolver, and read only parameters their registry holds
  it("reads only registered parameters, and cannot be made but by resolving", () => {
    const other = defineParameter({ ...FREE, id: "test.other.level" });
    expect(() => resolved([]).read(other)).toThrow(ParameterReadError);
    expect(() => new EffectiveParameters(Symbol("forged"), REGISTRY, new Map())).toThrow(/made only by resolveParameters/);
    expect(changedParameters(resolved([]).snapshot(), resolved([at("operator", { [FREE.id]: 11 })]).snapshot())).toEqual([FREE.id]);
  });
});

describe("D-483: the configuration file is JSON with comments, checked field by field", () => {
  const read = (text: string, layer: LayerInput["layer"] = "operator") => parseConfigText(text, { layer, source: "juno.jsonc" }, REGISTRY);

  // proves item 1 (D-483): comments, whole or nested ids, a profile, bounds and profiles are read into one layer's input
  it("reads a commented file into one layer's input", () => {
    const parsed = read(`// The operator's file.
{
  "$schema": "./juno-config.schema.json",
  "schema": 1, /* the format */
  "profile": "careful",
  "parameters": { "test": { "free": { "level": 12 } }, "test.operator.mode": "busy" }, // nested, and whole
  "bounds": { "test.bounded.width": { "min": 1, "max": 3 } },
  "profiles": { "careful": { "test.free.flag": true } }
}`);
    expect(parsed).toEqual({ ok: true, input: { layer: "operator", source: "juno.jsonc", values: { [FREE.id]: 12, [OPERATOR.id]: "busy" }, bounds: { [BOUNDED.id]: { min: 1, max: 3 } }, profile: "careful", profiles: { careful: { [FLAG.id]: true } } } });
  });

  // proves item 2 (D-484): a file is refused with its field and reason: not JSON (with the line and column), a key
  // written twice, an unknown or missing field, an id written twice, a later format version
  it("refuses a file with the field and the reason", () => {
    const reasons = (text: string): { field: string; reason: string }[] => {
      const parsed = read(text);
      if (parsed.ok) throw new Error("expected a refusal");
      return parsed.refusals.map(({ field, reason }) => ({ field, reason }));
    };
    expect(reasons('{\n  "schema": 1,\n  "parameters": { "test.free.level": 3, }\n}')[0]).toMatchObject({ field: "(file)", reason: expect.stringMatching(/line 3, column/) as unknown as string });
    expect(reasons('{ "schema": 1, "schema": 1 }')[0]?.reason).toMatch(/written twice in one object/);
    expect(reasons('{ "schema": 1, "params": {} }')).toEqual([{ field: "params", reason: "a configuration file holds only $schema, schema, profile, parameters, bounds and profiles" }]);
    expect(reasons('{ "parameters": {} }')[0]?.field).toBe("schema");
    expect(reasons('{ "schema": 2 }')[0]?.reason).toBe("this JUNO reads format versions 1 to 1, not 2");
    expect(reasons('{ "schema": 1, "parameters": { "test.free.level": 1, "test": { "free": { "level": 2 } } } }')).toEqual([{ field: "parameters.test.free.level", reason: "it is written twice in this file; write it once" }]);
    expect(reasons('{ "schema": 1, "parameters": { "test": { "fre": { "level": 2 } } } }')).toEqual([{ field: "parameters.test.fre", reason: "no parameter has this id" }]);
    expect(reasons('{ "schema": 1 /* open')[0]?.reason).toMatch(/never ends/);
    expect(reasons("[1]")[0]?.reason).toMatch(/one JSON object/);
  });

  // proves D-483: comments are only comments: any JSON value, written with comments between its lines and with
  // comment markers inside its strings, reads back as the same value
  it("reads any JSON value back unchanged, whatever comments surround it (property)", () => {
    const comment = fc.string({ maxLength: 20 }).map((text) => text.replace(/[\r\n]/g, " ").replace(/\*\//g, "* /"));
    fc.assert(
      fc.property(fc.jsonValue(), fc.array(fc.tuple(fc.boolean(), comment), { maxLength: 12 }), (value, comments) => {
        const lines = JSON.stringify(value, null, 2).split("\n");
        const text = lines.map((line, index) => {
          const added = comments[index];
          if (added === undefined) return line;
          return added[0] ? `${line} // ${added[1]}` : `/* ${added[1]} */ ${line}`;
        }).join("\n");
        const parsed = parseJsonc(text);
        expect(parsed).toEqual({ ok: true, value: JSON.parse(JSON.stringify(value)) as unknown });
      }),
      { numRuns: 300 },
    );
    expect(parseJsonc('{ "url": "https://example.org/a//b", "c": "/* not a comment */" }')).toEqual({ ok: true, value: { url: "https://example.org/a//b", c: "/* not a comment */" } });
  });
});

describe("D-758: a parameter JUNO no longer has", () => {
  // proves D-758: a settings file that still sets one is read, without it; any other unknown name stays refused
  it("is passed over, however it is written", () => {
    const kept = defineParameter({ ...FREE, id: "engine.open.kept" });
    const registry = new ParameterRegistry([kept]);
    for (const parameters of ['{ "engine.open.start_deadline": 9000, "engine.open.kept": 3 }', '{ "engine": { "open": { "start_deadline": 9000, "kept": 3 } } }']) {
      const parsed = parseConfigText(`{ "schema": 1, "parameters": ${parameters} }`, { layer: "operator", source: "operator.jsonc" }, registry);
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.refusals));
      expect(parsed.input.values).toEqual({ "engine.open.kept": 3 });
    }
    expect(refusals([at("operator", { "engine.open.start_deadlines": 1 })])[0]?.field).toBe("parameters.engine.open.start_deadlines");
  });
});
