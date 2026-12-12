import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TrajectoryEntry } from "../../contracts/src/index.js";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { DIGEST_MAX_BATCH, ENFORCEMENT_PARAMETERS, INTERRUPTION_BUDGET, LAYER_ACTOR, type SessionLayer, journalParameters, ownRecordEntry } from "../src/index.js";
import { openTestLayer } from "./layer.js";

/**
 * Phase 0 Increment 0.2 item 5 (spec/architecture.md §5.2; D-486): the service's effective parameters are journalled in
 * the journal's own record at its start and at every change, each value with the layer and source it came from.
 */

let dir: string;
let layer: SessionLayer;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-parameters-"));
  mkdirSync(join(dir, "work"));
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [join(dir, "work")] });
});

afterEach(() => {
  layer.releaseLock();
  rmSync(dir, { recursive: true, force: true });
});

function own(): { readonly entry: TrajectoryEntry; readonly payload: Record<string, unknown> }[] {
  return readTrajectory(join(dir, "journal"), layer.journalRecord).map((entry) => {
    const blob = readPayload(join(dir, "journal"), entry.payload_ref);
    return { entry, payload: blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {} };
  });
}

const parameterNotes = (): Record<string, unknown>[] => own().filter(({ payload }) => payload["type"] === "parameters").map(({ payload }) => payload);

describe("D-486: effective parameters are journalled at the start and on every change", () => {
  // proves item 5: at the start, the whole effective set, each value with its layer and source; at each accepted change,
  // the whole set again with the ids that changed; a refused change journals nothing, and nothing after the stop
  it("journals the whole set at the start and at each accepted change, and nothing for a refused one", () => {
    const registry = new ParameterRegistry(ENFORCEMENT_PARAMETERS);
    const store = new ParameterStore(registry, [{ layer: "operator", source: "/etc/juno/operator.jsonc", values: { [INTERRUPTION_BUDGET.id]: 3 } }]);
    const stop = journalParameters(layer, store);
    const [start] = parameterNotes();
    expect(start).toMatchObject({ type: "parameters", reason: "service_start", changed: [] });
    expect((start?.["values"] as Record<string, unknown>)[INTERRUPTION_BUDGET.id]).toEqual({ value: 3, layer: "operator", source: "/etc/juno/operator.jsonc" });
    expect((start?.["values"] as Record<string, unknown>)[DIGEST_MAX_BATCH.id]).toEqual({ value: 10, layer: "defaults", source: "the parameter's declaration" });
    expect(Object.keys(start?.["values"] as object)).toEqual(registry.all().map((parameter) => parameter.id));

    expect(store.apply([{ layer: "operator", source: "/etc/juno/operator.jsonc", values: { [INTERRUPTION_BUDGET.id]: 100 } }]).ok).toBe(false);
    expect(parameterNotes()).toHaveLength(1);
    expect(store.apply([{ layer: "operator", source: "/etc/juno/operator.jsonc", values: { [INTERRUPTION_BUDGET.id]: 4, [DIGEST_MAX_BATCH.id]: 12 } }]).ok).toBe(true);
    const changed = parameterNotes()[1];
    expect(changed).toMatchObject({ type: "parameters", reason: "changed", changed: [DIGEST_MAX_BATCH.id, INTERRUPTION_BUDGET.id] });
    expect((changed?.["values"] as Record<string, unknown>)[INTERRUPTION_BUDGET.id]).toMatchObject({ value: 4 });

    stop();
    store.apply([]);
    expect(parameterNotes()).toHaveLength(2);
  });

  // proves D-486 with D-202: the note is the layer's own (its actor), and the journal's own-record rule knows it, so a
  // start and `juno journal report` read it as JUNO's own note
  it("writes the note as the layer's own, which the own-record rule recognises", () => {
    journalParameters(layer, new ParameterStore(new ParameterRegistry(ENFORCEMENT_PARAMETERS), []));
    const note = own().find(({ payload }) => payload["type"] === "parameters");
    expect(note?.entry.actor).toBe(LAYER_ACTOR);
    expect(note === undefined ? null : ownRecordEntry(note.entry, note.payload)).toEqual({ kind: "journal_note" });
  });
});
