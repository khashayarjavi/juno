import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listRecords } from "../../journal/src/index.js";
import { Task } from "../../contracts/src/index.js";
import { CapabilityRegistry, WorkloadExecFileAdapter, loadRegistryEntry } from "../../registry/src/index.js";
import { GrantStore, type SessionLayer, type SessionLimits, operandPath } from "../src/index.js";
import { MemoryAnchorSink, testAnchoring, testJournalKey } from "./anchoring.js";
import { openTestLayer } from "./layer.js";
import { TEST_ANCHOR, signed } from "./test-keys.js";

/** D-793: what a record holds can be destroyed for good; its chain stands, and no grant gets a use back. */

const LIMITS: SessionLimits = { rejection_limit: 3, ttl: 3_600_000, budget: { tokens: 1, currency: 1, wall_clock_ms: 3_600_000, turns: 10 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" };
const CLASS = { sensitivity: "internal", integrity: "operator" } as const;
const WORD = "ZEBRAQUARTZ";
const SHARED = "both records say this";

let dir: string;
let layer: SessionLayer;
let sink: MemoryAnchorSink;
const journalKey = testJournalKey();
const open = (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [], anchoring: testAnchoring({ sink, journalKey }) });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-erase-"));
  sink = new MemoryAnchorSink();
  layer = await open();
});
afterEach(async () => {
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

const CAT = "/usr/bin/cat";
const grants = (): GrantStore => {
  const store = new GrantStore(TEST_ANCHOR);
  store.add(signed({ id: "grant-1", principal: "operator", capability_selector: { capabilities: ["shell.run"] }, resource_scope: [{ kind: "path", prefix: "/work" }], data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" }, issuance: "preissued", issued_by: "operator", issued_at: "2026-01-01T00:00:00Z", expires_at: "2099-01-01T00:00:00Z", max_invocations: null, attenuation_parent: null, revoked_at: null }));
  return store;
};

/** A session that runs one command under the grant, its argument and a note saying these words. */
function session(id: string, word: string): void {
  const made = layer.admit(id, LIMITS, { dataClass: CLASS, actor: "test", payload: { task: { grants: ["grant-1"] } } });
  const registry = new CapabilityRegistry();
  registry.register(loadRegistryEntry(fileURLToPath(new URL("../../registry/definitions/shell.run.json", import.meta.url))), [new WorkloadExecFileAdapter({ composeFile: resolve("/repo/containers/docker-compose.yml"), project: "juno-test", service: "workload" })]);
  const boundary = layer.boundary(registry, grants());
  const task = Task.parse({ id, principal: "operator", objective: "print a file", criterion: null, criterion_integrity: "operator", verification: null, closure_mode: "accepted", attendance: "autonomous", strategy: "direct", sensitivity_floor: "internal", context_ownership: "native", model_policy: { permitted_providers: ["fake-provider"], posture: "local", conversation_state: "any" }, budget: { tokens: 10_000, currency: 1, wall_clock_ms: 600_000, turns: 20 }, ttl: 3_600_000, grants: ["grant-1"], parent: null, state: "running", runtime_substate: "active", steer_capability: "none", trajectory: id });
  const context = { task, constants: { cat: { value: CAT, data_class: CLASS }, work: { value: "/work", data_class: CLASS } }, synthesis: { sensitivity: "internal" as const } };
  const call = { capability: "shell.run", arguments: { program: { class: "constant", slot: "cat" }, argv: [{ class: "synthesized", value: word }], cwd: { class: "constant", slot: "work" } } };
  const canonical = new Map(boundary.pathsToResolve(context, call).map((path) => [path, { ok: true as const, canonical: operandPath("/", path) }]));
  expect(boundary.authorize({ ...context, canonical }, call).outcome).toBe("proceed");
  made.record("note", CLASS, { type: "said", words: SHARED }, { actor: "test" });
}

/** Whether any file of the journal holds these bytes. */
const holds = (word: string): boolean => readdirSync(join(dir, "journal"), { recursive: true, withFileTypes: true }).some((entry) => entry.isFile() && readFileSync(join(entry.parentPath, entry.name)).includes(word));

describe("D-793: deleting what a journal record holds", () => {
  // proves D-793: the words go from the disk, a payload another record names stays, every chain verifies, the grant's
  // uses are still counted, and all of it holds after a restart, when the record takes no further entry
  it("destroys the payloads, keeps the chains and keeps counting the grant's uses", async () => {
    session("gone", WORD);
    session("kept", "HERONTEAPOT");
    expect(layer.grantUse().get("grant-1")).toBe(2);
    expect(holds(WORD)).toBe(true);
    layer.erase(["gone"]);
    const check = (): void => {
      expect(holds(WORD)).toBe(false);
      expect(holds("HERONTEAPOT")).toBe(true);
      expect(holds(SHARED)).toBe(true);
      expect(listRecords(join(dir, "journal")).filter((record) => !record.verdict.ok)).toEqual([]);
      expect(layer.grantUse().get("grant-1")).toBe(2);
      expect(layer.erased("gone")).toBe(true);
      expect(layer.verifiedRecord("gone")).toBeNull();
      expect(() => layer.append("gone", "note", CLASS, { type: "said" }, { actor: "test" })).toThrow(/was deleted/);
    };
    check();
    await layer.close();
    layer = await open();
    check();
  });

  // proves D-793 against a removal cut short: the journal says what was deleted before anything is removed, so the next
  // start finishes it
  it("finishes a removal that was cut short", async () => {
    session("gone", WORD);
    const blob = readdirSync(join(dir, "journal"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).find((path) => readFileSync(path).includes(WORD)) ?? "";
    const bytes = readFileSync(blob);
    layer.erase(["gone"]);
    await layer.close();
    writeFileSync(blob, bytes);
    layer = await open();
    expect(holds(WORD)).toBe(false);
  });
});
