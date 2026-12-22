import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LayerInput, ParameterRegistry, defineParameter, resolveParameters } from "../../config/src/index.js";
import type { ExtensionControl, InstallResult, NoteEntry, PackageView, ServiceJournal } from "../../service/src/index.js";
import type { FixtureFile } from "../src/conformance.js";
import { EXTENSIONS_PARAMETERS, hostExtensions, packZip, runExtensionsCli } from "../src/index.js";
import { DEFAULTS, LIMITS, fixture, secret } from "./support.js";

/** Phase 2 Increment 2.3: what an agent and a profile package hold, and what of it is refused at install. */

const common = { type: "integer", range: { min: 0, max: 100 }, default: 10, hot: true, owner: "test", doc: "A test's." } as const;
const REGISTRY = new ParameterRegistry([
  ...EXTENSIONS_PARAMETERS,
  defineParameter({ ...common, id: "test.free", scope: ["operator", "project", "agent", "session"], governance: "free" }),
  defineParameter({ ...common, id: "test.bounded", scope: ["operator", "agent", "session"], governance: "bounded" }),
  defineParameter({ ...common, id: "test.session_only", scope: ["session"], governance: "free" }),
  defineParameter({ ...common, id: "test.operators", scope: ["operator"], governance: "operator" }),
  defineParameter({ ...common, id: "test.kernels", scope: ["kernel"], governance: "kernel" }),
]);
/** The operator's own configuration: he narrowed one parameter. */
const BASE: readonly LayerInput[] = [{ layer: "operator", source: "operator.jsonc", bounds: { "test.bounded": { max: 20 } } }];

let dir: string;
let root: string;
let entries: NoteEntry[];
let extensions: ExtensionControl;

const journal: ServiceJournal = { record: (_record, note) => entries.push({ seq: entries.length, note }), read: () => entries };
const open = (): ExtensionControl => {
  const resolution = resolveParameters(REGISTRY, BASE);
  if (!resolution.ok) throw new Error("the test's configuration is refused");
  return hostExtensions({ keys: `${root}-keys`, local: null, root, journal, parameters: () => resolution.parameters, base: () => BASE, secret });
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-agents-"));
  root = join(dir, "store");
  entries = [];
  extensions = open();
});

afterEach(async () => {
  await extensions.close();
  entries = [];
  // A start with an empty journal clears the sealed content.
  open();
  rmSync(dir, { recursive: true, force: true });
});

async function install(files: readonly FixtureFile[]): Promise<Exclude<InstallResult, { outcome: "choose" }>> {
  let said = "";
  await runExtensionsCli(["receive", "--kind", "folder", "--place", "C:\\mine"], { root, parameters: DEFAULTS, stdin: Readable.from([packZip(files)]), out: (text) => (said += text), err: (text) => (said += text) });
  const result = await extensions.install({ upload: (JSON.parse(said) as { upload: string }).upload });
  if (result.outcome === "choose") throw new Error("a choice was asked");
  return result;
}

const manifest = (kind: string, version = "1.0.0"): FixtureFile => ({ path: "juno-package.jsonc", content: JSON.stringify({ format: 1, name: "thing", kind, version }) });
const agent = (file: Record<string, unknown>, prompt = "Do the work.\n", version?: string): FixtureFile[] => [manifest("agent", version), { path: "agent.jsonc", content: JSON.stringify({ role: "Works", ...file }) }, { path: "agent.md", content: prompt }];
const profile = (values: Record<string, unknown>, version?: string): FixtureFile[] => [manifest("profile", version), { path: "profile.jsonc", content: JSON.stringify({ values }) }];
const on = (view: PackageView): Promise<PackageView> => extensions.enable(view.name, view.hash, "app");

describe("Increment 2.3 item 1: an agent is data", () => {
  // proves item 1: its role, prompt, preferred engine and model, tools, skills and parameter values; only where it is on
  it("gives a project the agents that are on there, whole", async () => {
    const { package: view } = await install(agent({ engine: "open", model: "acme/one", tools: ["Read"], skills: ["tidy"], parameters: { "test.free": 5 } }));
    expect(extensions.agents("app")).toEqual([]);
    await on(view);
    expect(extensions.agents("app")).toMatchObject([{ name: "thing", hash: view.hash, agent: { role: "Works", prompt: "Do the work.\n", prefers: { engine: "open", model: "acme/one" }, tools: ["Read"], skills: ["tidy"], parameters: { "test.free": 5 } } }]);
    expect(extensions.agents("other")).toEqual([]);
    expect(extensions.profiles("app")).toEqual([]);
    expect(view.not_yet).toBeNull();
  });

  // proves item 1 with 2.1 item 5: he sees everything it asks for before it is on, and a claim is only shown
  it("says what it asks for in plain words", async () => {
    const { package: view } = await install(agent({ engine: "open", model: "acme/one", tools: ["Read", "Bash"], skills: ["tidy"], parameters: { "test.free": 5 } }));
    expect(view.asks).toEqual(["add an agent", "start on the model acme/one of open, unless you pick another", "use the tool Read", "use the tool Bash", "use the skill tidy", "set test.free to 5 in its sessions"]);
    await extensions.remove("thing");
    expect((await install(agent({}))).package.asks).toEqual(["add an agent", "use every tool your project's grant allows"]);
  });

  // proves item 1 with 2.1 item 6: a version that wants one more tool, or another value, waits for him; the one on stays
  it.each([["one more tool", { tools: ["Read", "Write"] }], ["another value", { tools: ["Read"], parameters: { "test.free": 6 } }], ["no limit on its tools", {}]])("makes a version with %s wait", async (_what, next) => {
    const { package: view } = await install(agent({ tools: ["Read"] }));
    await on(view);
    expect((await install(agent(next, "Do more.\n", "1.1.0"))).outcome).toBe("waiting");
    expect(extensions.agents("app")).toMatchObject([{ hash: view.hash, agent: { tools: ["Read"] } }]);
  });

  // proves item 1 fails closed: a file that is not an agent's is refused, with its reason, and nothing is kept
  it.each<[string, FixtureFile[], RegExp]>([
    ["no agent.jsonc", [manifest("agent"), { path: "agent.md", content: "x" }], /no agent\.jsonc/],
    ["no agent.md", [manifest("agent"), { path: "agent.jsonc", content: `{ "role": "x" }` }], /no agent\.md/],
    ["an empty prompt", agent({}, " \n"), /no agent\.md/],
    ["a field JUNO does not know", agent({ grants: ["all"] }), /agent\.jsonc is not one JUNO can read/],
    ["an engine and no model", agent({ engine: "open" }), /engine and a model together/],
    ["a role of two lines", agent({ role: "a\nb" }), /line break/],
    ["skills it could not open", agent({ tools: ["Grep"], skills: ["tidy"] }), /does not name Read/],
    ["a tool's name that is none", agent({ tools: ["Bash(rm *)"] }), /agent\.jsonc is not one JUNO can read/],
    ["a very long value", agent({ parameters: { "test.free": "x".repeat(2_000) } }), /more than 1000 characters/],
    ["a prompt past the bound", agent({}, "x".repeat(LIMITS.promptBytes + 1)), /extensions\.max_agent_prompt_bytes/],
  ])("refuses %s", async (_what, files, why) => {
    await expect(install(files)).rejects.toThrow(why);
    expect(extensions.list(null)).toEqual([]);
  });
});

describe("Increment 2.3 item 3: a profile brings parameter values, within their governance", () => {
  it("gives a project the profiles that are on there", async () => {
    const { package: view } = await install(profile({ "test.free": 3, "test.bounded": 20 }));
    await on(view);
    expect(extensions.profiles("app")).toMatchObject([{ name: "thing", hash: view.hash, values: { "test.free": 3, "test.bounded": 20 } }]);
    expect(extensions.agents("app")).toEqual([]);
    expect(view.asks).toEqual(["add a profile", "set test.free to 3 in its sessions", "set test.bounded to 20 in its sessions"]);
    expect(view.not_yet).toBeNull();
  });

  // proves item 3 ("a value outside its governance bounds is refused at install") by THE rule every layer has (D-484),
  // for a profile and for an agent alike
  it.each<[string, string, unknown, RegExp]>([
    ["past the operator's bounds", "test.bounded", 21, /test\.bounded: it must be within the operator's bounds/],
    ["out of its range", "test.free", 101, /test\.free: /],
    ["of another type", "test.free", "many", /test\.free: /],
    ["that is the operator's", "test.operators", 5, /test\.operators: /],
    ["that is the kernel's", "test.kernels", 5, /test\.kernels: /],
    ["no parameter has", "test.none", 5, /test\.none: no parameter has this id/],
  ])("refuses a value %s", async (_what, id, value, why) => {
    await expect(install(profile({ [id]: value }))).rejects.toThrow(why);
    await expect(install(agent({ parameters: { [id]: value } }))).rejects.toThrow(why);
    expect(extensions.list(null)).toEqual([]);
  });

  // proves item 1 with architecture §5.1: an agent sets only what the agent's layer may
  it("refuses an agent a value only a session may set", async () => {
    await expect(install(agent({ parameters: { "test.session_only": 5 } }))).rejects.toThrow(/test\.session_only: /);
    expect((await install(profile({ "test.session_only": 5 }))).outcome).toBe("installed");
  });

  it("refuses a package with no profile.jsonc", async () => {
    await expect(install([manifest("profile")])).rejects.toThrow(/no profile\.jsonc/);
  });

  // the fixtures of the conformance suite are read as they are
  it("reads the suite's own fixtures", async () => {
    await on((await install(fixture("agent", "v1"))).package);
    await on((await install(fixture("profile", "v1"))).package);
    expect(extensions.agents("app")).toMatchObject([{ name: "release-scribe", agent: { tools: ["Read", "Grep"] } }]);
    expect(extensions.profiles("app")).toMatchObject([{ name: "calm-review", values: {} }]);
  });
});
