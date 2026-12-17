import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parametersWith } from "../../config/test/index.js";
import { SENSITIVITY_LEVELS, type Sensitivity, compareSensitivity } from "../../contracts/src/index.js";
import { CLAUDE_SDK_UNATTENDED_ALLOWED, type ModelCatalogue, ModelCatalogueError, ROUTER_FALLBACK_POLICY, ROUTER_PARAMETERS, ROUTER_UNLISTED_CEILING, type RouteContext, choiceOf, keyOf, loadModelCatalogue, modelRefusal, readModelCatalogue, route } from "../src/index.js";

/**
 * Phase 1 Increment 1.6 item 3 (spec/architecture.md §6; spec §10; R3, D-508): the router v1 applies the operator's choice,
 * refuses a model whose data-class ceiling is below the session's data, enforces R3, and falls back only by the
 * configured policy (D-539, D-540).
 */

const CATALOGUE: ModelCatalogue = readModelCatalogue([
  {
    source: "test.jsonc",
    text: JSON.stringify({
      schema: 1,
      models: {
        "claude-sdk/claude": { says: "Claude.", ceiling: "internal", fallback: ["open/free/small"] },
        "open/local/big": { says: "A local model.", ceiling: "secret", fallback: [] },
        "open/free/small": { says: "A free model.", ceiling: "public", fallback: ["open/local/big"] },
      },
    }),
  },
]);

const OFFERED: Record<string, readonly string[]> = { "claude-sdk": ["claude"], open: ["free/small", "local/big", "free/unlisted"] };

function context(overrides: { readonly operator?: Record<string, unknown>; readonly attended?: boolean; readonly sensitivity?: Sensitivity } = {}): RouteContext {
  return { offered: (engine) => OFFERED[engine] ?? null, catalogue: CATALOGUE, parameters: parametersWith(ROUTER_PARAMETERS, { operator: overrides.operator ?? {} }), attended: overrides.attended ?? true, sensitivity: overrides.sensitivity ?? "internal" };
}

describe("D-539: the router applies the operator's choice, by one rule", () => {
  // proves plan item 3 ("apply the operator's choice"): a model that may serve the session is the route, not a fallback
  it("routes the asked model when it may serve the session", () => {
    const decided = route({ engine: "claude-sdk", model: "claude" }, context());
    expect(decided).toMatchObject({ chosen: { engine: "claude-sdk", model: "claude" }, fallback: false, ceiling: "internal", refusals: [] });
  });

  // proves D-539: an engine that is not registered, or a model it does not offer, is refused with its reason
  it("refuses an engine that is not registered and a model the engine does not offer", () => {
    expect(modelRefusal({ engine: "native", model: "x" }, context())).toMatch(/no engine named native/);
    expect(modelRefusal({ engine: "open", model: "free/none" }, context())).toMatch(/has no model free\/none/);
  });

  // proves spec §10 (plan item 3): a model whose ceiling is below the session's data is refused, whatever the levels
  it("refuses exactly the models whose ceiling is below the session's data (property)", () => {
    const level = fc.constantFrom(...SENSITIVITY_LEVELS);
    fc.assert(
      fc.property(level, level, (ceiling, data) => {
        const parameters = { [ROUTER_UNLISTED_CEILING.id]: ceiling };
        const refusal = modelRefusal({ engine: "open", model: "free/unlisted" }, context({ operator: parameters, sensitivity: data }));
        expect(refusal === null).toBe(compareSensitivity(ceiling, data) >= 0);
      }),
    );
  });

  // proves D-540: a model the catalogue lists takes its own ceiling; an unlisted one the operator's, public by default
  it("reads a listed model's ceiling from the catalogue and an unlisted model's from the parameter, public by default", () => {
    expect(ROUTER_UNLISTED_CEILING.default).toBe("public");
    expect(modelRefusal({ engine: "open", model: "local/big" }, context({ sensitivity: "secret" }))).toBeNull();
    expect(modelRefusal({ engine: "open", model: "free/unlisted" }, context({ sensitivity: "internal" }))).toMatch(/up to public.*admits internal/);
    expect(modelRefusal({ engine: "open", model: "free/unlisted" }, context({ sensitivity: "public" }))).toBeNull();
  });
});

describe("D-508 (R3): engine claude-sdk is for sessions the operator attends", () => {
  // proves R3: an unattended session is refused claude-sdk unless the operator allows it; an attended one never is
  it("refuses claude-sdk to an unattended session unless the operator's parameter allows it", () => {
    expect(CLAUDE_SDK_UNATTENDED_ALLOWED).toMatchObject({ default: false, governance: "operator" });
    const claude = { engine: "claude-sdk", model: "claude" };
    expect(modelRefusal(claude, context({ attended: false }))).toMatch(/R3/);
    expect(modelRefusal(claude, context({ attended: false, operator: { [CLAUDE_SDK_UNATTENDED_ALLOWED.id]: true } }))).toBeNull();
    expect(modelRefusal(claude, context({ attended: true }))).toBeNull();
    expect(modelRefusal({ engine: "open", model: "local/big" }, context({ attended: false }))).toBeNull();
  });
});

describe("D-539: a fallback happens only by the configured policy, and is never silent", () => {
  // proves plan item 3: under the default policy, `never`, a refused model is refused, with no fallback tried
  it("refuses, and tries nothing else, under the default policy", () => {
    expect(ROUTER_FALLBACK_POLICY.default).toBe("never");
    const decided = route({ engine: "claude-sdk", model: "claude" }, context({ attended: false }));
    expect(decided.chosen).toBeNull();
    expect(decided.refusals).toHaveLength(1);
  });

  // proves plan item 3 and architecture §6: under `listed`, the catalogue's fallbacks are tried in order, each judged by
  // the same rule, and the route says it fell back
  it("falls back, under listed, to the first listed model that passes every rule, and says so", () => {
    const listed = { [ROUTER_FALLBACK_POLICY.id]: "listed" };
    const decided = route({ engine: "claude-sdk", model: "claude" }, context({ attended: false, sensitivity: "public", operator: listed }));
    expect(decided).toMatchObject({ chosen: { engine: "open", model: "free/small" }, fallback: true, policy: "listed" });
    expect(decided.refusals.map(keyOf)).toEqual(["claude-sdk/claude"]);
    // A fallback is judged as the asked model is: at internal data the public fallback is refused too.
    const none = route({ engine: "claude-sdk", model: "claude" }, context({ attended: false, sensitivity: "internal", operator: listed }));
    expect(none.chosen).toBeNull();
    expect(none.refusals.map(keyOf)).toEqual(["claude-sdk/claude", "open/free/small"]);
  });

  // proves D-539: only the asked model's own fallbacks are tried (no chain through a fallback's fallbacks)
  it("tries only the asked model's own fallback list", () => {
    const decided = route({ engine: "claude-sdk", model: "claude" }, context({ attended: false, sensitivity: "secret", operator: { [ROUTER_FALLBACK_POLICY.id]: "listed" } }));
    expect(decided.chosen).toBeNull();
    expect(decided.refusals.map(keyOf)).toEqual(["claude-sdk/claude", "open/free/small"]);
  });
});

describe("D-540: the model catalogue is data, read fail closed", () => {
  // proves D-540: the shipped catalogue reads, and lists claude-sdk's model at internal
  it("reads the shipped catalogue", () => {
    expect(loadModelCatalogue().get("claude-sdk/claude")).toMatchObject({ ceiling: "internal", fallback: [] });
  });

  // proves D-540: the operator's file replaces an entry of the same key and adds new ones
  it("lets the operator's file replace and add entries by key", () => {
    const over = readModelCatalogue([
      { source: "shipped", text: JSON.stringify({ schema: 1, models: { "open/a/b": { says: "A.", ceiling: "public" } } }) },
      { source: "mine", text: JSON.stringify({ schema: 1, models: { "open/a/b": { says: "Mine.", ceiling: "confidential" }, "open/c/d": { says: "New.", ceiling: "internal" } } }) },
    ]);
    expect([...over.values()].map((entry) => [entry.key, entry.ceiling])).toEqual([
      ["open/a/b", "confidential"],
      ["open/c/d", "internal"],
    ]);
  });

  // proves D-540 (fail closed): a file that does not read is refused with its source and field
  it("refuses a catalogue it cannot read, with the file and the field", () => {
    for (const [models, field] of [
      [{ nokey: { says: "x", ceiling: "public" } }, /models\.nokey/],
      [{ "open/a": { says: "x", ceiling: "top" } }, /ceiling/],
      [{ "open/a": { says: "x", ceiling: "public", fallback: ["open/a"] } }, /itself/],
      [{ "open/a": { says: "x", ceiling: "public", extra: 1 } }, /extra/],
    ] as const) {
      expect(() => readModelCatalogue([{ source: "bad.jsonc", text: JSON.stringify({ schema: 1, models }) }]), JSON.stringify(models)).toThrow(ModelCatalogueError);
      expect(() => readModelCatalogue([{ source: "bad.jsonc", text: JSON.stringify({ schema: 1, models }) }])).toThrow(field);
    }
  });

  // proves D-539: a key splits at its first slash, the engine's name having none
  it("reads a key as <engine>/<model>, the model keeping its own slashes", () => {
    expect(choiceOf("open/groq/llama-3.3-70b")).toEqual({ engine: "open", model: "groq/llama-3.3-70b" });
    expect(choiceOf("claude")).toBeNull();
  });
});
