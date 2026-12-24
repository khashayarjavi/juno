import { GIT } from "../../../test/support/programs.js";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { packageSources, sharedSources } from "../../../test/support/shared-sources.js";
import { parseSource } from "../../../test/support/source-tree.js";
import { GrantStore, type HostIo, HostPathResolver, type LayerOpened, SERVICES, type ServiceName, SessionLayer, StartupRefused, Workspace, anchoringState, execFileScript, anchoringOf } from "../../enforcement/src/index.js";
import { executeOutbound } from "../../registry/src/index.js";
import { MemoryAnchorSink, testAnchoring, testJournalKey } from "../../enforcement/test/index.js";
import { ordinaryHost, openTestLayer } from "../../enforcement/test/index.js";
import { TEST_ANCHOR, signed } from "../../enforcement/test/index.js";
import { type JournalKey, JournalWriter, anchorOf, anchorPath, checkAnchors, listRecords, readPayload, readTrajectory, taskDigest, verifyTrajectory } from "../../journal/src/index.js";
import { blobFile, entriesFile, taskDir } from "../../journal/src/index.js";
import { systemFilesystemIo } from "../../mediated/src/index.js";
import { MCP_REVISION, McpGateway, type Upstream } from "../../mediated/src/index.js";
import { GatewayService, ToolDoorService } from "../../mediated/src/index.js";
import { HookService } from "../../mediated/src/index.js";
import { ConsoleService } from "../../mediated/src/index.js";
import { EngineRegistry } from "../../engine/src/index.js";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { SERVICE_PARAMETERS, ServiceApiServer, SessionManager, layerJournal } from "../../service/src/index.js";
import { PhoneService } from "../../mediated/src/index.js";
import { HookAdmissionService } from "../../mediated/src/index.js";
import { type HookServeIo, runHookAdmitCli, runHookServeCli } from "../../mediated/src/index.js";
import { MediatedSessions, PathMap } from "../../mediated/src/index.js";
import { ENTRY_POINTS } from "../src/entry-points.js";
import { runRunnerMain } from "../src/runner-main.js";
import { Runner } from "../src/runner.js";
import { harness, request as runnerRequest, turn } from "./helpers.js";

/**
 * Operator ruling D-193 (DECISIONS.md D-194): every CLI command and entry point that starts a JUNO service or admits a
 * session goes through THE shared start-up check and THE shared session layer. This test takes the entry points from the
 * one registry (`ENTRY_POINTS`, which the `juno` command dispatches from), never from a list of its own, and:
 *   A. reads the source tree and fails on any program, service or session class, journal writer, boundary or layer
 *      opener the registry does not account for (so a new entry point cannot be added beside it);
 *   B. runs every registered entry that starts a service against each thing the shared check refuses (root; JUNO's
 *      state in a workspace; state others could change; an unverified anchor; an open socket folder) and requires the
 *      refusal to be the shared check's own (seen through `SessionLayer.observe`), with nothing opened or served;
 *   C. requires every registered class to refuse any layer but one the shared check opened for its service and its
 *      workspace;
 *   D. drives every registered mode that admits sessions (own loop, hook, gateway) and requires the shared layer to hold
 *      the session, count its rejections to the limit and park it there, and count its calls to the budget.
 *   E. requires every mode's journal to be anchored through the shared layer (D-198);
 *   F. restarts every registered service on its own journal (operator ruling D-201): it starts again and forgets
 *      nothing, and it refuses to start, opening no layer, when the journal was changed, cut, replaced or deleted, when
 *      an anchor disagrees, when a record was planted, or when the anchors cannot be read.
 * Every entry the registry says starts a service or admits a session must have a probe here, or the test fails.
 */

// ------------------------------------------------------------------------------------------------------------------
// A. The registry accounts for every entry point in the source tree.
// ------------------------------------------------------------------------------------------------------------------

/** Every package's own TypeScript source, repository-relative, sorted: the run's one read (D-468 item 5). */
function sourceFiles(): string[] {
  return packageSources()
    .map(([path]) => path)
    .sort();
}

type Facts = {
  /** It runs code at module top level that reads `process.argv`, `process.env` or sets `process.exitCode`: a program. */
  readonly program: boolean;
  /** Classes that admit sessions (an `admit` method) or serve (`createServer`). */
  readonly serviceClasses: readonly string[];
  readonly opensLayer: boolean;
  readonly opensJournal: boolean;
  readonly newBoundary: boolean;
  readonly appendsToJournal: boolean;
  readonly requiresLayer: readonly string[];
  readonly exports: readonly string[];
  readonly imports: readonly string[];
};

function factsOf(file: string): Facts {
  // D-468 item 5: read and parsed through the structural tests' one cache.
  const source = parseSource(file, sharedSources().get(file));
  const journalNames = new Set<string>();
  const imports: string[] = [];
  const exports: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      imports.push(statement.moduleSpecifier.text);
      const bindings = statement.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) if ((element.propertyName ?? element.name).text === "JournalWriter") journalNames.add(element.name.text);
      }
    }
    const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
    if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name !== undefined) exports.push(statement.name.text);
      if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name)) exports.push(declaration.name.text);
    }
  }
  let program = false;
  let opensLayer = false;
  let opensJournal = false;
  let newBoundary = false;
  let appendsToJournal = false;
  const serviceClasses: string[] = [];
  const requiresLayer: string[] = [];
  const isProcessAccess = (node: ts.Node): boolean =>
    ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "process" && ["argv", "env", "exitCode"].includes(node.name.text);
  const visit = (node: ts.Node, topLevel: boolean, inClass: string | null): void => {
    if (topLevel && isProcessAccess(node)) program = true;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const target = node.expression.expression.getText(source);
      const method = node.expression.name.text;
      if (target === "SessionLayer" && method === "open") opensLayer = true;
      if (journalNames.has(target) && method === "open") opensJournal = true;
      if (method === "append" && /journal|writer/i.test(target)) appendsToJournal = true;
      if (target === "SessionLayer" && method === "require" && inClass !== null) requiresLayer.push(inClass);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "createServer" && inClass !== null) serviceClasses.push(inClass);
    if (ts.isNewExpression(node) && node.expression.getText(source) === "EnforcementBoundary") newBoundary = true;
    if (ts.isClassDeclaration(node) && node.name !== undefined) {
      const name = node.name.text;
      if (node.members.some((member) => ts.isMethodDeclaration(member) && member.name.getText(source) === "admit")) serviceClasses.push(name);
      ts.forEachChild(node, (child) => visit(child, false, name));
      return;
    }
    const nested = ts.isFunctionLike(node) ? false : topLevel;
    ts.forEachChild(node, (child) => visit(child, nested, inClass));
  };
  ts.forEachChild(source, (child) => visit(child, true, null));
  return { program, serviceClasses: [...new Set(serviceClasses)], opensLayer, opensJournal, newBoundary, appendsToJournal, requiresLayer: [...new Set(requiresLayer)], exports, imports };
}

const LAYER_MODULE = "packages/enforcement/src/session-layer.ts";
/**
 * D-503: an engine's private channel to the plugin inside the program it rents (engine open's `GovernorChannel`). It
 * admits no session and judges nothing: it hands each call to its engine, whose kernel (`MediatedSessions`, registered
 * above) judges it on the shared layer. It lives in an optional module the registry must not import (North Star §4 rule
 * 4), so it is listed here, and held below to touching neither the journal nor the kernel.
 */
// D-511: engine open's provider gateway serves OpenCode as the governor channel does, and is held to the same;
// so is JUNO's one address of a box (3A.5), which listens nowhere.
const ENGINE_CHANNELS: ReadonlySet<string> = new Set(["packages/open/src/governor.ts#GovernorChannel", "packages/open/src/gateway.ts#ProviderGateway", "packages/open/src/scripted-model.ts#ScriptedModel", "packages/engine/src/door.ts#Door", "packages/runner/src/project-servers.ts#BoxedProjectServers"]);
/** The boundary journals its own decisions; only the layer builds it (checked below). */
const BOUNDARY_MODULE = "packages/enforcement/src/boundary.ts";
const operatorWriters = new Set(ENTRY_POINTS.filter((entry) => entry.operatorJournalWrite !== undefined).map((entry) => entry.module));
const serviceEntries = ENTRY_POINTS.filter((entry) => entry.service !== null);

describe("D-194 A: the registry accounts for every entry point, service, session class and journal writer", () => {
  const files = sourceFiles();
  const facts = new Map(files.map((file) => [file, factsOf(file)]));

  // proves D-193: one registry, every entry named once, and each points at code that exists
  it("names each entry once, at a module that exists and exports it", () => {
    expect(new Set(ENTRY_POINTS.map((entry) => entry.id)).size).toBe(ENTRY_POINTS.length);
    for (const entry of ENTRY_POINTS) {
      const found = facts.get(entry.module);
      expect(found, `${entry.id}: ${entry.module}`).toBeDefined();
      if (entry.kind !== "command") expect(found?.exports, entry.id).toContain(entry.name);
      if (entry.kind === "program") expect(entry.program !== undefined && facts.get(entry.program)?.program === true, `${entry.id}: its program file runs at top level`).toBe(true);
      if (entry.service === null) expect(entry.why, `${entry.id} starts no service and must say why`).toBeTruthy();
      if (entry.kind === "class") expect((entry.implementation as { name?: string }).name).toBe(entry.name);
    }
  });

  // proves D-193: a program of its own (anything run with node) is a registered program
  it("has no program the registry does not list", () => {
    const programs = files.filter((file) => facts.get(file)?.program === true);
    const registered = new Set(ENTRY_POINTS.flatMap((entry) => (entry.program === undefined ? [] : [entry.program])));
    expect(programs.filter((file) => !registered.has(file))).toEqual([]);
  });

  // proves D-193: the `juno` command runs only what the registry lists
  it("has a juno command that imports nothing but the registry", () => {
    expect(facts.get("packages/runner/src/juno.ts")?.imports).toEqual(["./entry-points.js"]);
  });

  // proves D-193: every class that admits sessions or serves a socket is a registered class, and checks its layer
  it("has no service or session class the registry does not list, and each requires the shared layer", () => {
    // The shared layer itself admits every session; it is what the others must go through.
    const found = files.filter((file) => file !== LAYER_MODULE).flatMap((file) => (facts.get(file)?.serviceClasses ?? []).map((name) => `${file}#${name}`));
    const registered = ENTRY_POINTS.filter((entry) => entry.kind === "class").map((entry) => `${entry.module}#${String(entry.name)}`);
    expect(found.filter((name) => !registered.includes(name) && !ENGINE_CHANNELS.has(name))).toEqual([]);
    for (const entry of ENTRY_POINTS.filter((candidate) => candidate.kind === "class")) {
      expect(facts.get(entry.module)?.requiresLayer, `${entry.id} calls SessionLayer.require in its own body`).toContain(entry.name);
    }
  });

  // proves D-503: an engine channel imports nothing of the journal, the enforcement boundary or the session layer, and
  // admits nothing: it can only hand a call to its engine
  it("holds each engine channel to handing calls to its engine", () => {
    // An engine's package is optional (R1, D-509): a channel is checked whenever its package is present, and must then
    // be found; with the package removed there is no channel to check.
    const present = (name: string): boolean => [...sharedSources().keys()].some((path) => path.startsWith(name.slice(0, name.indexOf("/src/") + 1)));
    for (const name of [...ENGINE_CHANNELS].filter(present)) {
      const module = name.slice(0, name.indexOf("#"));
      const found = facts.get(module);
      expect(found, module).toBeDefined();
      expect(found?.imports.filter((path) => /journal|enforcement|mediated|contracts/.test(path)), module).toEqual([]);
      expect([found?.opensLayer, found?.opensJournal, found?.appendsToJournal, found?.newBoundary], module).toEqual([false, false, false, false]);
    }
  });

  // proves D-193 "no mode may ... pass a call except through it": the journal is opened, appended to and given to a
  // boundary only by the shared layer (and the journal package itself); an operator action recorded in the journal is
  // registered as such
  it("writes the journal only through the shared layer", () => {
    const outside = (predicate: (fact: Facts) => boolean, allowed: (file: string) => boolean): string[] =>
      files.filter((file) => predicate(facts.get(file) as Facts) && !allowed(file));
    const journalPackage = (file: string): boolean => file.startsWith("packages/journal/src/");
    expect(outside((fact) => fact.opensJournal, (file) => file === LAYER_MODULE || journalPackage(file) || operatorWriters.has(file))).toEqual([]);
    expect(outside((fact) => fact.newBoundary, (file) => file === LAYER_MODULE)).toEqual([]);
    expect(outside((fact) => fact.appendsToJournal, (file) => file === LAYER_MODULE || file === BOUNDARY_MODULE || journalPackage(file) || operatorWriters.has(file))).toEqual([]);
  });

  // proves D-193: a layer is opened (so the shared check run) only by a registered service entry, and every registered
  // command or program that starts a service opens one
  it("opens a session layer only in a registered service entry, and in each of them", () => {
    const openers = files.filter((file) => facts.get(file)?.opensLayer === true && file !== LAYER_MODULE);
    const starting = serviceEntries.filter((entry) => entry.kind !== "class").map((entry) => entry.module);
    expect(openers.filter((file) => !starting.includes(file))).toEqual([]);
    for (const module of starting) expect(openers, module).toContain(module);
  });
});

// ------------------------------------------------------------------------------------------------------------------
// The fixture every probe starts from: a workspace, JUNO's state beside it, a protected anchor, a socket folder.
// ------------------------------------------------------------------------------------------------------------------

type Fixture = {
  dir: string; work: string; journal: string; anchor: string; session: string; grant: string; sockets: string; socket: string; keys: string; clone: string;
  /** The anchor pin (D-208): under a folder the test host reports as root's own. */
  pin: string;
  /** A local bare repository standing for the pinned `juno-anchors`, for the tests that anchor with the real git. */
  remote: string;
  /** When true, the entry anchors with the real git to `remote`, through the pin, as the operator's service does. */
  real?: boolean;
  /** The session file the hook probe admits, in place of its default. */
  hookSession?: Record<string, unknown>;
};

/** Writes the anchor pin as the operator would, as root: the repository, and the journal folders that may anchor there (D-208). */
function writePin(journals: readonly { readonly path: string; readonly recovery_epoch: string }[], options: { readonly path?: string; readonly url?: string } = {}): void {
  const path = options.path ?? fx.pin;
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o755 });
  writeFileSync(path, JSON.stringify({ url: options.url ?? fx.remote, branch: "main", host_key_fingerprint: null, known_hosts: null, push_key: null, git: GIT, journals }), { mode: 0o644 });
  chmodSync(path, 0o644);
}
/** Long before any grant these tests sign. */
const FIRST_EPOCH = "2020-01-01T00:00:00Z";

let fx: Fixture;
/** The anchor destination every probe's layer uses (D-198); a fresh one per test. */
let sink: MemoryAnchorSink;
/** The journal key every probe's service uses; one per test, kept across a service's restarts (D-201). */
let journalKey: JournalKey;
let events: LayerOpened[];
let stopObserving: () => void;

const PRINCIPAL = "alireza";
const SEND = { capability: { id: "mcp.message.send", interface: { to: { type: { kind: "string" }, role: "data", data_effect: "target" }, body: { type: { kind: "string" }, role: "data", data_effect: "payload" } }, providers: ["gateway.mcp"], side_effect: "external", isolation_tier: 1, max_input_sensitivity: "internal", min_argument_integrity: "operator", output_class: { sensitivity: "input", integrity: "untrusted" }, cost_model: { expected_cost: 0, expected_latency_ms: 100, cost_of_failure: 0 } } };
const SOURCE = { id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } } as const;

function gatewayGrant(): Record<string, unknown> {
  return signed({ id: "g", principal: PRINCIPAL, capability_selector: { capabilities: ["mcp.message.send"] }, resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" }, issuance: "preissued", issued_by: PRINCIPAL, issued_at: new Date(Date.now() - 60_000).toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(), max_invocations: 50, attenuation_parent: null, revoked_at: null, enumerated_targets: [{ field: "to", value: "ops@example.com" }] });
}

function gatewaySession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { session_id: "probe", principal: PRINCIPAL, attendance: "autonomous", ttl: 3_600_000, grants: ["g"], budget: { tool_calls: 4, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources: [SOURCE], tools: [{ tool: "message.send", entry: SEND }], rejection_limit: 2, ...overrides };
}

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), "juno-entry-"));
  fx = { dir, work: join(dir, "work"), journal: join(dir, "journal"), anchor: join(dir, "anchor", "operator.pub"), session: join(dir, "session.json"), grant: join(dir, "grant.json"), sockets: join(dir, "sock"), socket: join(dir, "sock", "service.sock"), keys: join(dir, "journal-key"), clone: join(dir, "juno-anchors"), pin: join(dir, "root-owned", "anchors.json"), remote: join(dir, "pinned-juno-anchors.git") };
  writePin([{ path: fx.journal, recovery_epoch: FIRST_EPOCH }]);
  sink = new MemoryAnchorSink();
  journalKey = testJournalKey();
  mkdirSync(join(fx.work, "project"), { recursive: true });
  writeFileSync(join(fx.work, "project", "notes.txt"), "notes\n");
  mkdirSync(fx.sockets, { mode: 0o700 });
  mkdirSync(join(dir, "anchor"));
  writeFileSync(fx.anchor, TEST_ANCHOR.export({ type: "spki", format: "pem" }), { mode: 0o444 });
  chmodSync(fx.anchor, 0o444);
  chmodSync(join(dir, "anchor"), 0o555);
  writeFileSync(fx.session, JSON.stringify({ session: gatewaySession(), upstream: { program: process.execPath, argv: [fileURLToPath(new URL("../../../test/mcp/test-server.mjs", import.meta.url)), fx.work, join(dir, "record.jsonl")] } }), { mode: 0o644 });
  writeFileSync(fx.grant, JSON.stringify(gatewayGrant()), { mode: 0o644 });
  events = [];
  stopObserving = SessionLayer.observe((event) => events.push(event));
});

afterEach(() => {
  stopObserving();
  chmodSync(join(fx.dir, "anchor"), 0o755);
  rmSync(fx.dir, { recursive: true, force: true });
});

// ------------------------------------------------------------------------------------------------------------------
// B. Every registered command or program that starts a service refuses what the shared check refuses.
// ------------------------------------------------------------------------------------------------------------------

type Run = { readonly code: number; readonly said: string };
type CommandProbe = {
  /** Runs the registered implementation with this host, and these overrides of the fixture's paths. */
  readonly run: (implementation: unknown, host: HostIo, paths: Partial<Fixture>) => Promise<Run>;
  /** Makes one piece of the entry's own state changeable by others. */
  readonly loosenState: () => void;
  readonly socket: boolean;
  /** The positive control's extra check, on the layer the entry opened. */
  readonly admitted?: (layer: SessionLayer) => void;
};

const COMMAND_PROBES: Readonly<Record<string, CommandProbe>> = {
  // D-457 (restating D-191's probe): the gateway is a mode of the one service, started by `juno hook serve` with its
  // gateway options; the session file and grant file it names are the service's state, judged by the same check.
  "hook.serve+gateway": {
    run: async (implementation, host, paths) => {
      const at = { ...fx, ...paths };
      const said: string[] = [];
      const io: HookServeIo = {
        host,
        filesystem: systemFilesystemIo(),
        runtime: () => Promise.resolve({ cgroupDriver: "systemd", cgroupVersion: "2", rootless: true }),
        ...(at.real === true ? {} : { anchoring: testAnchoring({ sink, journalKey }) }),
        stopped: () => Promise.resolve(),
        out: (text) => said.push(text),
        err: (text) => said.push(text),
      };
      const code = await (implementation as typeof runHookServeCli)(["--socket", at.socket, "--control", join(at.sockets, "admit.sock"), "--journal", at.journal, "--anchor", at.anchor, "--workspace", at.work, "--checkpoints", join(fx.dir, "checkpoints"), "--journal-key", at.keys, "--anchors", at.clone, "--anchor-pin", at.pin, "--gateway-session", at.session, "--gateway-socket", join(at.sockets, "gateway.sock"), "--gateway-grant", at.grant], io);
      return { code, said: said.join("") };
    },
    loosenState: () => chmodSync(fx.session, 0o666),
    socket: true,
    admitted: (layer) => expect(layer.sessions().map((session) => [session.id, session.mode])).toEqual([["gateway-probe", "gateway"]]),
  },
  "hook.serve": {
    run: async (implementation, host, paths) => {
      const at = { ...fx, ...paths };
      const said: string[] = [];
      const control = join(at.sockets, "admit.sock");
      const sessionFile = join(fx.dir, "hook-session.json");
      writeFileSync(sessionFile, JSON.stringify(at.hookSession ?? { session: hookRequest("probe"), grants: [] }), { mode: 0o644 });
      let admitting: Promise<number> | null = null;
      const io: HookServeIo = {
        host,
        filesystem: systemFilesystemIo(),
        runtime: () => Promise.resolve({ cgroupDriver: "systemd", cgroupVersion: "2", rootless: true }),
        ...(at.real === true ? {} : { anchoring: testAnchoring({ sink, journalKey }) }),
        // Once it serves, the operator admits a session through the admission socket, then it stops.
        ready: () => {
          admitting = runHookAdmitCli(["--control", control, sessionFile], { out: (text) => said.push(text), err: (text) => said.push(text) });
        },
        stopped: async () => {
          await admitting;
        },
        out: (text) => said.push(text),
        err: (text) => said.push(text),
      };
      const code = await (implementation as typeof runHookServeCli)(["--socket", at.socket, "--control", control, "--journal", at.journal, "--anchor", at.anchor, "--workspace", at.work, "--checkpoints", join(fx.dir, "checkpoints"), "--journal-key", at.keys, "--anchors", at.clone, "--anchor-pin", at.pin], io);
      return { code, said: said.join("") };
    },
    loosenState: () => {
      mkdirSync(join(fx.dir, "checkpoints"), { mode: 0o777 });
      chmodSync(join(fx.dir, "checkpoints"), 0o777);
    },
    socket: true,
    admitted: (layer) => expect(layer.sessions().map((session) => [session.id, session.mode])).toEqual([["session-probe", "hook"]]),
  },
  "runner.process": {
    run: async (implementation, host, paths) => {
      const at = { ...fx, ...paths };
      const said: string[] = [];
      const code = await (implementation as typeof runRunnerMain)({ JUNO_JOURNAL_DIR: at.journal, JUNO_WORK_DIR: at.work, JUNO_TRUST_ANCHOR: at.anchor, JUNO_JOURNAL_KEY_DIR: at.keys, JUNO_ANCHOR_CLONE: at.clone, JUNO_ANCHOR_PIN: at.pin }, { host, ...(at.real === true ? {} : { anchoring: testAnchoring({ sink, journalKey }) }), out: (text) => said.push(text), err: (text) => said.push(text) });
      return { code, said: said.join("") };
    },
    loosenState: () => {
      mkdirSync(fx.journal, { mode: 0o777 });
      chmodSync(fx.journal, 0o777);
    },
    socket: false,
  },
};

/**
 * D-457: the entries that start a service, each with every mode it can be started in: `juno hook serve` alone, and with
 * its gateway mode (the gateway is a mode of the one service, no entry of its own). Each is probed as its own start.
 */
function probedStarts<T extends { readonly id: string }>(entries: readonly T[]): T[] {
  return entries.flatMap((entry) => (entry.id === "hook.serve" ? [entry, { ...entry, id: "hook.serve+gateway" }] : [entry]));
}

type Refusal = { readonly name: string; readonly arrange: (probe: CommandProbe) => { host?: HostIo; paths?: Partial<Fixture> } | null; readonly text: RegExp };

const REFUSALS: readonly Refusal[] = [
  { name: "it runs as root", arrange: () => ({ host: { ...ordinaryHost(), uid: 0 } }), text: /must not run as root/ },
  { name: "the journal lies in the workspace", arrange: () => ({ paths: { journal: join(fx.work, "project", ".journal") } }), text: /overlaps the workspace/ },
  { name: "the workspace holds JUNO's state", arrange: () => ({ paths: { work: fx.dir } }), text: /overlaps the workspace/ },
  { name: "a piece of its state could be changed by others", arrange: (probe) => { probe.loosenState(); return {}; }, text: /writable by group or others/ },
  { name: "the trust anchor is not verified", arrange: () => { chmodSync(join(fx.dir, "anchor"), 0o755); chmodSync(fx.anchor, 0o666); chmodSync(join(fx.dir, "anchor"), 0o555); return {}; }, text: /trust anchor .*(not protected|writable by group or others)/ },
  { name: "the journal key lies in the workspace (D-198)", arrange: () => ({ paths: { keys: join(fx.work, "project", ".journal-key") } }), text: /journal key folder .*overlaps the workspace/ },
  { name: "the anchor clone lies in the workspace (D-198)", arrange: () => ({ paths: { clone: join(fx.work, "project", "juno-anchors") } }), text: /anchor repository clone .*overlaps the workspace/ },
  // D-206 item 2 (D-208): the anchor pin is root's own file, and it names the journal.
  { name: "there is no anchor pin (D-208)", arrange: () => { rmSync(fx.pin); return {}; }, text: /the anchor pin .* does not exist/ },
  { name: "the anchor pin is the runner's own file, not root's (D-208)", arrange: () => { const pin = join(fx.dir, "runner-owned", "anchors.json"); writePin([{ path: fx.journal, recovery_epoch: FIRST_EPOCH }], { path: pin }); return { paths: { pin } }; }, text: /the anchor pin .* is owned by uid [0-9]+, not root/ },
  { name: "the anchor pin could be changed by others (D-208)", arrange: () => { chmodSync(fx.pin, 0o666); return {}; }, text: /the anchor pin .* is writable by group or others/ },
  { name: "the anchor pin's folder could be changed by others (D-208)", arrange: () => { chmodSync(join(fx.dir, "root-owned"), 0o777); return {}; }, text: /the folder of the anchor pin .* is writable by group or others/ },
  { name: "the anchor pin cannot be read as a pin (D-208)", arrange: () => { writeFileSync(fx.pin, "{}"); return {}; }, text: /the anchor pin .* cannot be used/ },
  { name: "the anchor pin does not name the journal (D-208)", arrange: () => { writePin([{ path: join(fx.dir, "another-journal"), recovery_epoch: FIRST_EPOCH }]); return {}; }, text: /is not a journal folder the anchor pin .* names/ },
  { name: "its socket folder could be changed by others", arrange: (probe) => { if (!probe.socket) return null; chmodSync(fx.sockets, 0o777); return {}; }, text: /writable by group or others/ },
];

describe("D-194 B: every command or program that starts a service runs the shared start-up check", () => {
  const starting = serviceEntries.filter((entry) => entry.kind !== "class");

  // proves D-193: the test covers what the registry lists, not a list of its own
  it("has a probe for every registered command or program that starts a service", () => {
    expect(starting.map((entry) => entry.id).filter((id) => COMMAND_PROBES[id] === undefined)).toEqual([]);
    expect(starting.length).toBeGreaterThanOrEqual(2);
  });

  for (const entry of probedStarts(starting)) {
    const probe = COMMAND_PROBES[entry.id];
    if (probe === undefined) continue;
    // proves D-193 (positive control): with nothing to refuse, the entry starts through the shared check and its layer
    it(`${entry.id}: starts through the shared check when nothing is wrong`, async () => {
      const run = await probe.run(entry.implementation, ordinaryHost(), {});
      expect(run, run.said).toMatchObject({ code: 0 });
      const opened = events.filter((event) => event.spec.service === entry.service);
      expect(opened).toHaveLength(1);
      expect(opened[0]?.refusals).toEqual([]);
      const layer = opened[0]?.layer;
      expect(layer).toBeInstanceOf(SessionLayer);
      if (layer !== null && layer !== undefined) {
        probe.admitted?.(layer);
        // proves §3.4.1 (D-198): the service anchors through its layer: every record it wrote is anchored by the time it
        // stops, and each record's chain agrees with its anchors
        for (const session of layer.sessions()) {
          const anchors = await sink.list(taskDigest(session.id));
          expect(anchors.length, session.id).toBeGreaterThan(0);
          expect(checkAnchors(session.id, verifyTrajectory(layer.root, session.id), anchors, layer.anchoring.journalKey.publicKey)).toMatchObject({ ok: true, unanchored: 0 });
        }
      }
    }, 30_000);

    // proves §3.4.1 (D-198): a service named without its journal key or anchor destination does not start, and opens nothing
    it(`${entry.id}: will not start without a journal key and an anchor destination`, async () => {
      const run = await probe.run(entry.implementation, ordinaryHost(), { keys: "", clone: "" });
      expect(run.code).not.toBe(0);
      expect(events.filter((event) => event.layer !== null)).toEqual([]);
      expect(existsSync(join(fx.journal, "tasks"))).toBe(false);
    });

    for (const refusal of REFUSALS) {
      // proves D-193 / §3.2 / §3.4.1 / D-148 / D-173 / D-116: the entry refuses exactly what the shared check refuses, with
      // its words, and opens, serves and journals nothing
      it(`${entry.id}: refuses when ${refusal.name}`, async () => {
        const arranged = refusal.arrange(probe);
        if (arranged === null) return;
        const run = await probe.run(entry.implementation, arranged.host ?? ordinaryHost(), arranged.paths ?? {});
        expect(run.code).toBe(1);
        const checked = events.filter((event) => event.spec.service === entry.service);
        expect(checked, "the entry ran the shared check").toHaveLength(1);
        expect(checked[0]?.layer ?? null).toBeNull();
        expect(checked[0]?.refusals.join("\n")).toMatch(refusal.text);
        for (const line of checked[0]?.refusals ?? []) expect(run.said).toContain(line);
        expect(existsSync(fx.socket)).toBe(false);
        expect(existsSync(join(fx.journal, "tasks"))).toBe(false);
        expect(existsSync(join(fx.work, "project", ".journal"))).toBe(false);
      });
    }
  }
});

// ------------------------------------------------------------------------------------------------------------------
// C. Every registered class refuses any layer but one the shared check opened for its service and its workspace.
// ------------------------------------------------------------------------------------------------------------------

const upstream = (): Upstream => ({
  request: (method) => Promise.resolve(method === "initialize" ? { protocolVersion: MCP_REVISION, capabilities: { tools: {} } } : { tools: [] }),
  notify: () => undefined,
  close: () => undefined,
});

const view = (root: string): Workspace => new Workspace(execFileScript(process.execPath, []), "/work", root);
const grantsOf = (...grants: readonly Record<string, unknown>[]): GrantStore => {
  const store = new GrantStore(TEST_ANCHOR);
  for (const grant of grants) store.add(grant);
  return store;
};

type ClassProbe = {
  /** Builds the class on `layer` with the fixture's workspace; for a service, listens on `socket`. */
  readonly build: (layer: unknown, socket?: string) => Promise<unknown>;
  /** The state a layer for it must judge (its socket, for a service). */
  readonly state: readonly { what: string; path: string; kind: "socket" }[];
  /** Why the start-up check cannot judge the place this class serves, and which test holds it instead. None for a class it judges. */
  readonly unjudged?: string;
};

function sessionsOn(layer: unknown, work = fx.work): MediatedSessions {
  return new MediatedSessions({ layer: layer as SessionLayer, grants: grantsOf(), paths: new PathMap([work]), resolver: new HostPathResolver(work), view: view(work), filesystem: systemFilesystemIo() });
}
function gatewayOn(layer: unknown, work = fx.work): McpGateway {
  return new McpGateway({ layer: layer as SessionLayer, grants: grantsOf(gatewayGrant()), resolver: new HostPathResolver(work), view: view(work), filesystem: systemFilesystemIo(), upstream });
}
async function runnerOn(layer: unknown, work = fx.work): Promise<Runner> {
  const h = await harness();
  try {
    return new Runner({ layer: layer as SessionLayer, registry: h.registry, grants: h.grants, providers: [], sources: [], resolver: new HostPathResolver(work) });
  } finally {
    h.cleanup();
  }
}

const CLASS_PROBES: Readonly<Record<string, ClassProbe>> = {
  "class.Runner": { build: async (layer) => runnerOn(layer), state: [] },
  "class.MediatedSessions": { build: async (layer) => Promise.resolve(sessionsOn(layer)), state: [] },
  "class.McpGateway": { build: async (layer) => Promise.resolve(gatewayOn(layer)), state: [] },
  "class.HookAdmissionService": {
    build: async (layer, socket = fx.socket) => {
      const service = new HookAdmissionService(SessionLayer.genuine(layer) ? sessionsOn(layer) : ({ layer } as unknown as MediatedSessions), grantsOf());
      await service.listen(socket);
      await service.close();
      return service;
    },
    state: [{ what: "the socket", path: join("<dir>", "sock", "service.sock"), kind: "socket" }],
  },
  "class.HookService": {
    build: async (layer, socket = fx.socket) => {
      const service = new HookService(SessionLayer.genuine(layer) ? sessionsOn(layer) : ({ layer } as unknown as MediatedSessions));
      await service.listen(socket);
      await service.close();
      return service;
    },
    state: [{ what: "the socket", path: join("<dir>", "sock", "service.sock"), kind: "socket" }],
  },
  "class.ConsoleService": {
    build: async (layer, socket = fx.socket) => {
      const service = new ConsoleService(layer);
      await service.listen(socket);
      await service.close();
      return service;
    },
    state: [{ what: "the socket", path: join("<dir>", "sock", "service.sock"), kind: "socket" }],
  },
  "class.ServiceApiServer": {
    build: async (layer, socket = fx.socket) => {
      const registry = new ParameterRegistry([...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
      const store = new ParameterStore(registry, []);
      const manager = SessionLayer.genuine(layer) ? SessionManager.open({ journal: layerJournal(layer), engines: new EngineRegistry(), settings: () => ({}), registry, base: () => [] }) : ({} as unknown as SessionManager);
      const service = new ServiceApiServer(layer, { manager, parameters: () => store.current });
      await service.listen(socket);
      await service.close();
      return service;
    },
    state: [{ what: "the socket", path: join("<dir>", "sock", "service.sock"), kind: "socket" }],
  },
  "class.PhoneService": {
    build: async (layer, socket = fx.socket) => {
      const service = new PhoneService(layer, { console: new ConsoleService(layer), chatId: 1, userId: 1, principal: "probe", group: process.getgid?.() ?? 0, now: () => Date.now() });
      await service.listen(socket);
      await service.close();
      return service;
    },
    state: [{ what: "the socket", path: join("<dir>", "sock", "service.sock"), kind: "socket" }],
  },
  // Phase 2 Increment 2.4: the door of a run's tool servers, one socket per run in the exchange folder.
  "class.ToolDoorService": {
    build: async (layer) => {
      const service = new ToolDoorService(layer, { exchange: fx.dir, take: () => false });
      (await service.open("probe", { list: () => Promise.resolve([]), call: () => Promise.reject(new Error("no call")) })).close();
      return service;
    },
    state: [],
    // One new folder for each engine run, in the exchange folder (as the engines' own channels, D-511), so none is there
    // when the service starts; packages/mediated/test/tool-door.test.ts holds who may enter it and that it goes.
    unjudged: "a new folder for each engine run",
  },
  "class.GatewayService": {
    build: async (layer, socket = fx.socket) => {
      const service = new GatewayService(SessionLayer.genuine(layer) ? gatewayOn(layer) : ({ layer } as unknown as McpGateway));
      await service.listen(socket);
      await service.close();
      return service;
    },
    state: [{ what: "the socket", path: join("<dir>", "sock", "service.sock"), kind: "socket" }],
  },
};

// D-457: two services remain (the runner's own program and the one service that hosts every mode). The Runner runs on
// either (D-454), so no other service is left for it to refuse; what it may run on is proven below instead.
const OTHER: Readonly<Record<ServiceName, ServiceName | null>> = { runner: null, hook: "runner" };

describe("D-194 C: every registered class runs only on a layer the shared check opened for it", () => {
  const classes = ENTRY_POINTS.filter((entry) => entry.kind === "class");
  const stateOf = (probe: ClassProbe) => probe.state.map((item) => ({ ...item, path: item.path.replace("<dir>", fx.dir) }));

  // proves D-193: the test covers what the registry lists
  it("has a probe for every registered class", () => {
    expect(classes.map((entry) => entry.id).filter((id) => CLASS_PROBES[id] === undefined)).toEqual([]);
  });

  // proves D-194: no code can make a layer without the shared check
  it("cannot make a layer except by SessionLayer.open", () => {
    const Raw = SessionLayer as unknown as new (...args: unknown[]) => unknown;
    expect(() => new Raw(Symbol("forged"), {}, null, ordinaryHost(), () => new Date(), {})).toThrow(/made only by SessionLayer.open/);
  });

  for (const entry of classes) {
    const probe = CLASS_PROBES[entry.id];
    if (probe === undefined || entry.service === null) continue;
    const service = entry.service;
    // proves D-194 (positive control): on a layer the check opened for its service and workspace, it starts
    it(`${entry.id}: starts on a layer opened for the ${service} service`, async () => {
      const layer = await openTestLayer(service, { journal: fx.journal, workspaces: [fx.work], state: stateOf(probe) });
      await expect(probe.build(layer)).resolves.toBeDefined();
    });

    // proves D-193: an object shaped like a layer, but not opened by the shared check, is refused
    it(`${entry.id}: refuses a layer the shared check did not open`, async () => {
      const forged: unknown = Object.create(SessionLayer.prototype);
      await expect(probe.build(forged)).rejects.toThrow(/not given a session layer opened by the shared start-up check/);
    });

    // proves D-193: a layer opened for another service is refused. D-457 (restated): for the Runner, which runs on a layer
    // of either service (D-454), the start-up check knows no other service, so none is left to refuse.
    const otherService = OTHER[service];
    if (otherService === null) {
      it(`${entry.id}: refuses a layer opened for another service (the check knows no service it does not run on, D-457)`, () => {
        expect([...SERVICES].sort()).toEqual(["hook", "runner"]);
      });
    } else {
      it(`${entry.id}: refuses a layer opened for another service`, async () => {
        const other = await openTestLayer(otherService, { journal: fx.journal, workspaces: [fx.work], state: stateOf(probe) });
        await expect(probe.build(other)).rejects.toThrow(/was opened for the .* service, not the/);
      });
    }

    // proves D-454 (operator ruling): the Runner, and only the Runner, also runs on a layer opened for the hook service
    if (entry.id === "class.Runner") {
      it(`${entry.id}: starts on a layer opened for the hook service (D-454)`, async () => {
        const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work], state: stateOf(probe) });
        await expect(probe.build(layer)).resolves.toBeDefined();
      });
    } else if (service !== "hook") {
      it(`${entry.id}: refuses a layer opened for the hook service (D-454 widens the Runner alone)`, async () => {
        const other = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work], state: stateOf(probe) });
        await expect(probe.build(other)).rejects.toThrow(/was opened for the .* service, not the/);
      });
    }

    if (probe.unjudged !== undefined) {
      it(`${entry.id}: is the only class whose place the start-up check cannot judge (${probe.unjudged})`, () => {
        expect(Object.entries(CLASS_PROBES).filter(([, { unjudged }]) => unjudged !== undefined).map(([id]) => id)).toEqual(["class.ToolDoorService"]);
      });
      continue;
    }

    // proves D-148 / D-194: a layer whose check did not judge the workspace (or socket) this class uses is refused
    it(`${entry.id}: refuses a workspace or socket the shared check did not judge`, async () => {
      const elsewhere = join(fx.dir, "elsewhere");
      const layer = await openTestLayer(service, { journal: fx.journal, workspaces: [elsewhere] });
      await expect(probe.build(layer)).rejects.toThrow(/not a workspace the start-up check judged|not one the start-up check judged/);
    });
  }
});

// ------------------------------------------------------------------------------------------------------------------
// D. Every mode that admits sessions does so, and passes calls, only through the shared session layer.
// ------------------------------------------------------------------------------------------------------------------

type Parks = () => readonly Record<string, unknown>[];
const parksIn = (root: string, id: string): Parks => () =>
  readTrajectory(root, id).filter((entry) => entry.kind === "park").map((entry) => {
    const blob = readPayload(root, entry.payload_ref);
    return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
  });

type ModeDriver = {
  /**
   * Admits one session with a rejection limit of 2 and drives two rejected calls through the mode's own public surface;
   * returns the layer, the session id and how to read its parks, plus a step after the first rejection.
   */
  readonly rejections: (afterFirst: (layer: SessionLayer, id: string) => void) => Promise<{ layer: SessionLayer; id: string; parks: Parks }>;
  /** Admits one session with a budget of `calls` calls (or turns) and makes one more; returns as above. */
  readonly budget: (calls: number) => Promise<{ layer: SessionLayer; id: string; parks: Parks }>;
};

let hookIds = 0;
const hookCall = (session: string, tool: string): unknown => {
  hookIds += 1;
  return { session_id: session, hook_event_name: "PreToolUse", tool_name: tool, tool_input: {}, tool_use_id: `toolu_${String(hookIds)}`, cwd: join(fx.work, "project") };
};
const hookRequest = (id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({ session_id: id, principal: PRINCIPAL, attendance: "gated", ttl: 3_600_000, grants: [], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources: [SOURCE], rejection_limit: 2, ...overrides });

const gatewayCall = (gateway: McpGateway, name: string, id: number) => gateway.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });
async function openedGateway(layer: SessionLayer, overrides: Record<string, unknown> = {}): Promise<McpGateway> {
  const gateway = gatewayOn(layer);
  expect(await gateway.admit(gatewaySession(overrides))).toMatchObject({ admitted: true });
  await gateway.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_REVISION, capabilities: {}, clientInfo: { name: "probe", version: "1" } } });
  return gateway;
}

const unknownCall = (n: number): unknown => ({ id: `bad-${String(n)}`, capability: "fs.nothing", arguments: {} });

/** D-457: the session mode each registered mode opens its sessions in. */
const MODE_OF_ENTRY: Readonly<Record<string, string>> = { "class.Runner": "own_loop", "class.MediatedSessions": "hook", "class.HookAdmissionService": "hook", "class.McpGateway": "gateway" };

/** D-457: the driver of a registered mode. The admission socket admits hook sessions through the hook sessions, as before. */
function driverId(id: string): string {
  return id === "class.HookAdmissionService" ? "class.MediatedSessions" : id;
}

const MODE_DRIVERS: Readonly<Record<string, ModeDriver>> = {
  "class.Runner": {
    rejections: async (afterFirst) => {
      const h = await harness();
      const { runner } = h.runner([turn([unknownCall(1)]), turn([unknownCall(2)])]);
      expect(await runner.admit(runnerRequest({ rejection_limit: 2 }))).toMatchObject({ admitted: true });
      await runner.run("task-1");
      afterFirst(h.layer, "task-1");
      return { layer: h.layer, id: "task-1", parks: parksIn(h.journal.root, "task-1") };
    },
    budget: async (calls) => {
      const h = await harness();
      const { runner } = h.runner(Array.from({ length: calls + 1 }, (_, index) => turn([unknownCall(100 + index)])));
      expect(await runner.admit(runnerRequest({ rejection_limit: 10, budget: { tokens: 1_000_000, currency: 100, wall_clock_ms: 3_600_000, turns: calls } }))).toMatchObject({ admitted: true });
      await runner.run("task-1");
      return { layer: h.layer, id: "task-1", parks: parksIn(h.journal.root, "task-1") };
    },
  },
  "class.MediatedSessions": {
    rejections: async (afterFirst) => {
      const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work] });
      const sessions = sessionsOn(layer);
      expect(await sessions.admit(hookRequest("probe"))).toMatchObject({ admitted: true });
      await sessions.preToolUse(hookCall("probe", "Frobnicate"));
      afterFirst(layer, "session-probe");
      await sessions.preToolUse(hookCall("probe", "Frobnicate"));
      return { layer, id: "session-probe", parks: parksIn(layer.root, "session-probe") };
    },
    budget: async (calls) => {
      const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work] });
      const sessions = sessionsOn(layer);
      expect(await sessions.admit(hookRequest("budget", { rejection_limit: 10, budget: { tool_calls: calls, wall_clock_ms: 3_600_000 } }))).toMatchObject({ admitted: true });
      for (let index = 0; index <= calls; index += 1) await sessions.preToolUse(hookCall("budget", "Frobnicate"));
      return { layer, id: "session-budget", parks: parksIn(layer.root, "session-budget") };
    },
  },
  // D-457: the gateway mode, on the one service's (hook) layer.
  "class.McpGateway": {
    rejections: async (afterFirst) => {
      const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work] });
      const gateway = await openedGateway(layer);
      await gatewayCall(gateway, "admin.wipe", 2);
      afterFirst(layer, "gateway-probe");
      await gatewayCall(gateway, "admin.wipe", 3);
      return { layer, id: "gateway-probe", parks: parksIn(layer.root, "gateway-probe") };
    },
    budget: async (calls) => {
      const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work] });
      const gateway = await openedGateway(layer, { session_id: "budget", rejection_limit: 10, budget: { tool_calls: calls, wall_clock_ms: 3_600_000 } });
      for (let index = 0; index <= calls; index += 1) await gatewayCall(gateway, "admin.wipe", 10 + index);
      return { layer, id: "gateway-budget", parks: parksIn(layer.root, "gateway-budget") };
    },
  },
};

describe("D-194 D: every mode admits, counts and parks its sessions through the shared session layer", () => {
  const admitting = ENTRY_POINTS.filter((entry) => entry.admits && entry.kind === "class");

  // proves D-193: the test covers every mode the registry says admits sessions
  it("has a driver for every registered mode that admits sessions", () => {
    expect(admitting.map((entry) => entry.id).filter((id) => MODE_DRIVERS[driverId(id)] === undefined)).toEqual([]);
    // D-457: the three modes (own loop, hook, gateway); the hook and gateway modes both belong to the one service.
    expect(new Set(admitting.map((entry) => MODE_OF_ENTRY[entry.id]))).toEqual(new Set(["own_loop", "hook", "gateway"]));
    expect(new Set(admitting.map((entry) => entry.service))).toEqual(new Set(["runner", "hook"]));
  });

  for (const entry of admitting) {
    const service = entry.service;
    if (service === null) continue;
    const driver = MODE_DRIVERS[driverId(entry.id)];
    if (driver === undefined) continue;
    // proves §2.7.1 A4 in every mode, held by the shared layer: it holds the session, counts the first rejection, and
    // at the limit journals one rejection_limit park (overridable) and clears the count
    it(`${entry.id}: the shared layer holds the session and owns its rejection limit`, async () => {
      let counted = -1;
      const { layer, id, parks } = await driver.rejections((at, sessionId) => {
        counted = at.session(sessionId)?.rejections.length ?? -1;
      });
      expect(layer.sessions().map((session) => session.id)).toContain(id);
      // D-457: each session's mode is the mode that opened it (the service hosts several): its own loop, hook or gateway.
      expect(layer.session(id)?.mode).toBe(MODE_OF_ENTRY[entry.id]);
      expect(layer.service).toBe(service);
      expect(parks().filter((park) => park["reason"] === "rejection_limit")).toEqual([expect.objectContaining({ overridable: true })]);
      expect(layer.session(id)?.rejections).toEqual([]);
      if (service !== "runner") expect(counted).toBe(1);
    });

    // proves §3.1 / §4.3 in every mode, held by the shared layer: every call (or turn) counts, and the one past the
    // budget parks budget_exceeded
    it(`${entry.id}: the shared layer owns its budget`, async () => {
      const { layer, id, parks } = await driver.budget(3);
      expect(layer.session(id)?.spent().turns).toBe(3);
      expect(parks().filter((park) => park["reason"] === "budget_exceeded")).toHaveLength(1);
    });
  }
});

// ------------------------------------------------------------------------------------------------------------------
// E (D-198). Every mode's journal is anchored through the shared session layer (§3.4.1).
// ------------------------------------------------------------------------------------------------------------------

type AnchorDriver = {
  /** Admits one session on a layer anchoring to `anchors` every `intervalMs`, makes one call; returns the layer and id. */
  readonly drive: (anchors: MemoryAnchorSink, intervalMs: number) => Promise<{ layer: SessionLayer; id: string }>;
  /** Admits one session, then makes the destination unreachable and makes calls; answers how many calls proceeded after. */
  readonly cutOff: (anchors: MemoryAnchorSink) => Promise<{ layer: SessionLayer; id: string; proceededAfter: number; admitted: boolean }>;
};

const noteTypes = (root: string, id: string): string[] =>
  readTrajectory(root, id).filter((entry) => entry.kind === "note").map((entry) => {
    const blob = readPayload(root, entry.payload_ref);
    return blob.status === "present" ? String((JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>)["type"]) : "";
  });

/** Calls that went on after the first one stopped for the anchor; -1 when none stopped (which fails the test). */
const proceededAfterStop = (stops: readonly boolean[]): number => {
  const first = stops.indexOf(true);
  return first === -1 ? -1 : stops.slice(first).filter((stopped) => !stopped).length;
};

const ANCHOR_DRIVERS: Readonly<Record<string, AnchorDriver>> = {
  "class.Runner": {
    drive: async (anchors, intervalMs) => {
      const h = await harness(undefined, { anchoring: { sink: anchors, intervalMs } });
      const { runner } = h.runner([turn([unknownCall(1)]), turn([])]);
      expect(await runner.admit(runnerRequest())).toMatchObject({ admitted: true });
      await runner.run("task-1");
      return { layer: h.layer, id: "task-1" };
    },
    cutOff: async (anchors) => {
      const h = await harness(undefined, { anchoring: { sink: anchors, intervalMs: 1 } });
      const { runner, provider } = h.runner([
        () => {
          anchors.unreachable = "the destination is gone";
          h.now.value = new Date(h.now.value.getTime() + 10);
          return turn([unknownCall(1)]);
        },
        turn([unknownCall(2)]),
        turn([]),
      ]);
      expect(await runner.admit(runnerRequest())).toMatchObject({ admitted: true });
      const outcome = await runner.run("task-1");
      expect(outcome).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
      return { layer: h.layer, id: "task-1", proceededAfter: provider.requests.length - 1, admitted: true };
    },
  },
  "class.MediatedSessions": {
    drive: async (anchors, intervalMs) => {
      const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work], anchoring: testAnchoring({ sink: anchors, intervalMs }) });
      const sessions = sessionsOn(layer);
      expect(await sessions.admit(hookRequest("anchored"))).toMatchObject({ admitted: true });
      await sessions.preToolUse(hookCall("anchored", "Frobnicate"));
      return { layer, id: "session-anchored" };
    },
    cutOff: async (anchors) => {
      // D-465: the layer's clock is the test's; the anchoring interval passes on it, never by waiting.
      const clock = { now: Date.now() };
      const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work], anchoring: testAnchoring({ sink: anchors, intervalMs: 1 }), clock: () => new Date(clock.now) });
      const sessions = sessionsOn(layer);
      const admitted = (await sessions.admit(hookRequest("cut"))).admitted;
      anchors.unreachable = "the destination is gone";
      clock.now += 5;
      // A call whose entries before it are all anchored may go on (nothing new needed copying); the first call that finds
      // its head cannot be anchored stops the session, and no call after it goes on.
      const stops: boolean[] = [];
      for (let index = 0; index < 3; index += 1) {
        const answer = (await sessions.preToolUse(hookCall("cut", "Read"))) as { decision: string; reason?: string };
        stops.push(answer.decision === "deny" && /off the host|is failed/.test(answer.reason ?? ""));
        clock.now += 2;
      }
      return { layer, id: "session-cut", proceededAfter: proceededAfterStop(stops), admitted };
    },
  },
  // D-457: the gateway mode, on the one service's (hook) layer.
  "class.McpGateway": {
    drive: async (anchors, intervalMs) => {
      const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work], anchoring: testAnchoring({ sink: anchors, intervalMs }) });
      const gateway = await openedGateway(layer);
      await gatewayCall(gateway, "admin.wipe", 2);
      return { layer, id: "gateway-probe" };
    },
    cutOff: async (anchors) => {
      // D-465: the layer's clock is the test's; the anchoring interval passes on it, never by waiting.
      const clock = { now: Date.now() };
      const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work], anchoring: testAnchoring({ sink: anchors, intervalMs: 1 }), clock: () => new Date(clock.now) });
      const gateway = await openedGateway(layer);
      anchors.unreachable = "the destination is gone";
      clock.now += 5;
      const stops: boolean[] = [];
      for (let index = 0; index < 3; index += 1) {
        const reply = (await gateway.handle({ jsonrpc: "2.0", id: 10 + index, method: "tools/call", params: { name: "message.send", arguments: { to: "ops@example.com", body: "hello" } } })) as { result?: { isError?: boolean; content?: { text?: string }[] } } | null;
        stops.push(reply?.result?.isError === true && /off the host|is failed/.test(reply.result.content?.[0]?.text ?? ""));
        clock.now += 2;
      }
      return { layer, id: "gateway-probe", proceededAfter: proceededAfterStop(stops), admitted: true };
    },
  },
};

describe("D-198 E: every mode's journal is anchored through the shared session layer (§3.4.1)", () => {
  const admitting = ENTRY_POINTS.filter((entry) => entry.admits && entry.kind === "class");

  // proves D-198: the test covers every mode the registry says admits sessions
  it("has an anchoring driver for every registered mode that admits sessions", () => {
    expect(admitting.map((entry) => entry.id).filter((id) => ANCHOR_DRIVERS[driverId(id)] === undefined)).toEqual([]);
  });

  // proves §3.4.1 (D-198): no service gets a layer, and so a journal, without an anchor destination and a journal key;
  // the refusal is the shared check's own and nothing is opened
  for (const service of SERVICES) {
    it(`${service}: the shared layer will not open without anchoring`, async () => {
      const spec = { service, journal: fx.journal, workspaces: [fx.work], state: [], anchor: null };
      await expect(SessionLayer.open(spec, { host: ordinaryHost() } as unknown as Parameters<typeof SessionLayer.open>[1])).rejects.toThrow(StartupRefused);
      await expect(SessionLayer.open(spec, { host: ordinaryHost(), anchoring: { ...testAnchoring(), intervalMs: 0 } })).rejects.toThrow(/interval/);
      expect(events.map((event) => event.layer)).toEqual([null, null]);
      expect(existsSync(fx.journal)).toBe(false);
    });
  }

  // proves §3.4.1 (D-198): the shared layer refuses the operator's grant-signing key as the journal key in every service
  for (const service of SERVICES) {
    it(`${service}: the shared layer refuses the operator's key as the journal key`, async () => {
      const { TEST_OPERATOR_KEY } = await import("../../enforcement/test/index.js");
      const spec = { service, journal: fx.journal, workspaces: [fx.work], state: [], anchor: fx.anchor };
      await expect(SessionLayer.open(spec, { host: ordinaryHost(), anchoring: testAnchoring({ journalKey: { privateKey: TEST_OPERATOR_KEY, publicKey: TEST_ANCHOR } }) })).rejects.toThrow(/operator's grant-signing key/);
    });
  }

  for (const entry of admitting) {
    const service = entry.service;
    if (service === null) continue;
    const driver = ANCHOR_DRIVERS[driverId(entry.id)];
    if (driver === undefined) continue;

    // proves §3.4.1 (D-198): in every mode the session's journal records the interval and the journal key, and its
    // chain agrees with the anchors the layer took, with nothing left unanchored once the layer closes
    it(`${entry.id}: the session's journal is anchored and agrees with its anchors`, async () => {
      const anchors = new MemoryAnchorSink();
      const { layer, id } = await driver.drive(anchors, 3_600_000);
      expect(await layer.close()).toEqual([]);
      expect(noteTypes(layer.root, id)).toContain("anchoring");
      const stored = await anchors.list(taskDigest(id));
      expect(stored.length).toBeGreaterThan(0);
      expect(checkAnchors(id, verifyTrajectory(layer.root, id), stored, layer.anchoring.journalKey.publicKey)).toMatchObject({ ok: true, unanchored: 0 });
    });

    // proves §3.4.1 (D-198): in every mode a session whose head cannot be anchored stops: no call proceeds after, and
    // the failure is journalled
    it(`${entry.id}: a session whose head cannot be anchored stops`, async () => {
      const anchors = new MemoryAnchorSink();
      const { layer, id, proceededAfter } = await driver.cutOff(anchors);
      expect(proceededAfter).toBe(0);
      expect(noteTypes(layer.root, id)).toContain("anchor_failed");
      expect(layer.session(id)?.stopped ?? "anchor_unavailable").toBe("anchor_unavailable");
    });

    // proves §3.4.1 (D-198, D-203): when the interval's background anchoring finds the destination gone, the failure is
    // journalled in every record it could not copy, the journal's own record included, nothing is thrown, and every
    // session stops for good, with the stop in its journal (so a restart finds it)
    it(`${entry.id}: a failed background anchor is journalled, the journal's own record included, and stops every session in the journal`, async () => {
      const anchors = new MemoryAnchorSink();
      const { layer, id } = await driver.drive(anchors, 3_600_000);
      anchors.unreachable = "the destination is gone";
      const failed = await layer.anchorPending();
      expect(failed).toContain(layer.journalRecord);
      expect(noteTypes(layer.root, layer.journalRecord)).toContain("anchor_failed");
      expect(layer.sessions().map((session) => session.stopped)).toEqual(layer.sessions().map(() => "anchor_unavailable"));
      expect(layer.sessions().length).toBeGreaterThan(0);
      expect(noteTypes(layer.root, id)).toContain("stopped");
      // A service's last act anchors what is pending: it answers what it could not copy, and does not throw either.
      expect(await layer.close()).toContain(layer.journalRecord);
    });

    // proves §3.4.1 (D-198): a session whose head cannot be anchored at admission is never run
    it(`${entry.id}: a session that cannot be anchored when it starts never runs a call`, async () => {
      const anchors = new MemoryAnchorSink();
      // D-201: a service whose anchor destination cannot be read does not start at all (part F). So the destination is
      // lost after the service started and before the session does.
      const lost = (): void => {
        anchors.unreachable = "no destination";
      };
      if (entry.id === "class.Runner") {
        const h = await harness(undefined, { anchoring: { sink: anchors } });
        lost();
        const { runner, provider } = h.runner([turn([unknownCall(1)])]);
        expect(await runner.admit(runnerRequest())).toMatchObject({ admitted: true });
        expect(await runner.run("task-1")).toMatchObject({ state: "failed", reason: "anchor_unavailable" });
        expect(provider.requests.length).toBe(0);
        return;
      }
      if (driverId(entry.id) === "class.MediatedSessions") {
        const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work], anchoring: testAnchoring({ sink: anchors }) });
        lost();
        const sessions = sessionsOn(layer);
        expect(await sessions.admit(hookRequest("never"))).toMatchObject({ admitted: false });
        expect(await sessions.preToolUse(hookCall("never", "Read"))).toMatchObject({ decision: "deny" });
        expect(noteTypes(layer.root, "session-never")).toContain("anchor_failed");
        return;
      }
      const layer = await openTestLayer("hook", { journal: fx.journal, workspaces: [fx.work], anchoring: testAnchoring({ sink: anchors }) });
      lost();
      const gateway = gatewayOn(layer);
      expect(await gateway.admit(gatewaySession())).toMatchObject({ admitted: false });
      expect(noteTypes(layer.root, "gateway-probe")).toContain("anchor_failed");
    });
  }
});

// ------------------------------------------------------------------------------------------------------------------
// F. Operator ruling D-201: at start, after the start-up check, every service verifies the journal chain and its off-host
//    anchors, and refuses to start if either fails; only then is anything rebuilt.
// ------------------------------------------------------------------------------------------------------------------

/** The record each service's first run leaves in its journal, beside the journal's own record. */
const RECORD_OF: Readonly<Record<string, string>> = { "hook.serve+gateway": "gateway-probe", "hook.serve": "session-probe", "runner.process": "task-1" };

/** One way the journal or its anchors can be wrong when a service starts again. */
type Tamper = { readonly name: string; readonly arrange: (record: string) => void; readonly text: RegExp };

const journalAbs = (): string => fx.journal;
const forgedEntry = { kind: "note" as const, actor: "someone", provider: null, data_class: { sensitivity: "internal" as const, integrity: "derived" as const }, cost: { tokens_in: 0, tokens_out: 0, tokens_cached: 0, currency: 0, duration_ms: 0 } };

const TAMPERS: readonly Tamper[] = [
  {
    // One character of one stored entry is changed: the chain no longer verifies (§3.4.2).
    name: "an entry of the journal was changed",
    arrange: (record) => {
      const file = entriesFile(journalAbs() as never, record);
      const text = readFileSync(file, "utf8");
      writeFileSync(file, text.replace(/"actor":"[^"]+"/, '"actor":"someone-else"'));
    },
    text: /does not verify/,
  },
  {
    // The record is replaced by a different one whose chain verifies on its own: only the anchors show it (§3.4.1).
    name: "a record was rewritten wholesale, with every hash recomputed",
    arrange: (record) => {
      const length = readTrajectory(journalAbs(), record).length;
      rmSync(taskDir(journalAbs() as never, record), { recursive: true });
      const writer = JournalWriter.open(journalAbs());
      for (let seq = 0; seq < length; seq += 1) writer.append(record, forgedEntry, new TextEncoder().encode(JSON.stringify({ type: "admission", outcome: "rejected", forged: seq })));
    },
    text: /disagrees with its anchors: .*rewritten/,
  },
  {
    // The record's folder is deleted: the journal's own record names it and its anchors are off the host.
    name: "a record was deleted",
    arrange: (record) => rmSync(taskDir(journalAbs() as never, record), { recursive: true }),
    text: /disagrees with its anchors: .*entries were removed/,
  },
  {
    // The whole journal is deleted, as if the service had never run: the anchors of its own record remain.
    name: "the whole journal was deleted",
    arrange: () => rmSync(journalAbs(), { recursive: true }),
    text: /disagrees with its anchors: .*entries were removed/,
  },
  {
    // The destination holds an anchor, signed with the journal key, that names another head at an anchored entry.
    name: "an anchor disagrees with the journal",
    arrange: (record) => {
      const verdict = verifyTrajectory(journalAbs(), record);
      if (!verdict.ok) throw new Error("the record does not verify before the test changes anything");
      const path = [...sink.stored.keys()].find((key) => key.startsWith(`${taskDigest(record)}/`));
      const stored = path === undefined ? undefined : sink.stored.get(path);
      if (path === undefined || stored === undefined) throw new Error("the record has no anchor");
      sink.stored.set(path, anchorOf(record, { seq: stored.seq, hash: `sha256:${"0".repeat(64)}` }, new Date(stored.at), journalKey.privateKey));
      expect(anchorPath(stored.task, stored.seq)).toBe(path);
    },
    text: /disagrees with its anchors: .*rewritten/,
  },
  {
    // An anchor of the record was not signed with this journal's key.
    name: "an anchor does not carry the journal key's signature",
    arrange: (record) => {
      const path = [...sink.stored.keys()].find((key) => key.startsWith(`${taskDigest(record)}/`));
      const stored = path === undefined ? undefined : sink.stored.get(path);
      if (path === undefined || stored === undefined) throw new Error("the record has no anchor");
      sink.stored.set(path, anchorOf(record, { seq: stored.seq, hash: stored.head }, new Date(stored.at), testJournalKey().privateKey));
    },
    text: /disagrees with its anchors: .*signature/,
  },
  {
    // A record JUNO did not write is planted in the journal: an admission nobody made.
    name: "a record was planted in the journal",
    arrange: () => {
      JournalWriter.open(journalAbs()).append("session-planted", forgedEntry, new TextEncoder().encode(JSON.stringify({ type: "admission", outcome: "admitted" })));
    },
    text: /not named by the journal's own record/,
  },
  {
    // The payload one entry names is removed from the blob store: the chain and the anchors still agree, but what the
    // entry records can no longer be rebuilt (D-204).
    name: "a stored payload was removed",
    arrange: (record) => {
      const entry = readTrajectory(journalAbs(), record).at(-1);
      if (entry === undefined) throw new Error("the record has no entry");
      rmSync(blobFile(journalAbs() as never, entry.payload_ref));
    },
    text: /has no readable payload/,
  },
  {
    // The anchors cannot be read, so nothing can be verified.
    name: "the anchor destination cannot be read",
    arrange: () => {
      sink.unreachable = "the destination is down";
    },
    text: /anchor destination could not be read/,
  },
];

/** The service's first run: it starts, admits what its probe admits, and stops, leaving a journal and its anchors. */
async function firstRun(entry: (typeof ENTRY_POINTS)[number]): Promise<string> {
  const probe = COMMAND_PROBES[entry.id];
  const record = RECORD_OF[entry.id];
  if (probe === undefined || record === undefined) throw new Error(`no restart probe for ${entry.id}`);
  if (entry.id === "runner.process") {
    // The runner process admits nothing itself; the Runner class writes its journal, through a layer on the same
    // journal, anchors and journal key.
    // The runner's journal is started under the anchor pin, like every service's (D-208).
    const layer = await SessionLayer.open({ service: "runner", journal: fx.journal, workspaces: [fx.work], state: [{ what: "the anchor pin", path: fx.pin, kind: "pin" }], anchor: fx.anchor }, { host: ordinaryHost(), anchoring: testAnchoring({ sink, journalKey }) });
    const h = await harness();
    try {
      const runner = new Runner({ layer, registry: h.registry, grants: h.grants, providers: [], sources: [], resolver: new HostPathResolver(fx.work) });
      // A refused admission is a record too: journalled under the task's id and anchored.
      expect(await runner.admit(runnerRequest())).toMatchObject({ admitted: false });
      runner.close();
    } finally {
      h.cleanup();
    }
    expect(await layer.close()).toEqual([]);
  } else {
    const run = await probe.run(entry.implementation, ordinaryHost(), {});
    expect(run, run.said).toMatchObject({ code: 0 });
  }
  expect(listRecords(fx.journal).map((item) => item.taskId)).toContain(record);
  expect((await sink.list(taskDigest(record))).length).toBeGreaterThan(0);
  events.length = 0;
  return record;
}


describe("D-201 F: every service verifies its journal and its anchors before it starts, and forgets nothing", () => {
  const starting = serviceEntries.filter((entry) => entry.kind !== "class");

  // proves D-203 with D-201 (D-205): an outage of the anchor destination while a new record waits for its first anchor
  // leaves an `anchor_failed` note in the journal's own record. That note is JUNO's own: once the destination is back,
  // the service starts again on the same journal, and what was admitted is still admitted.
  for (const service of SERVICES) {
    it(`${service}: starts again after an outage that reached the journal's own record`, async () => {
      const spec = { service, journal: fx.journal, workspaces: [fx.work], state: [], anchor: fx.anchor };
      const open = (): Promise<SessionLayer> => SessionLayer.open(spec, { host: ordinaryHost(), anchoring: testAnchoring({ sink, journalKey }) });
      const layer = await open();
      const limits = { rejection_limit: 2, ttl: 3_600_000, budget: { tokens: 0, currency: 0, wall_clock_ms: 3_600_000, turns: 5 }, metered: ["turns", "wall_clock_ms"] as const, clock: "from_admission" as const };
      layer.admit("session-kept", limits, { dataClass: { sensitivity: "internal", integrity: "operator" }, payload: { admitted_at: new Date().toISOString() }, actor: "test" });
      sink.unreachable = "the destination is down";
      expect(await layer.close()).toContain(layer.journalRecord);
      expect(noteTypes(fx.journal, layer.journalRecord)).toContain("anchor_failed");
      // While the destination is down, nothing starts.
      await expect(open()).rejects.toThrow(/anchor destination could not be read/);
      sink.unreachable = null;
      const again = await open();
      expect(again.admitted("session-kept")).toBe(true);
      expect(() => again.admit("session-kept", limits, { dataClass: { sensitivity: "internal", integrity: "operator" }, payload: {}, actor: "test" })).toThrow(/admitted once/);
      // And a second restart is as good as the first.
      expect(await again.close()).toEqual([]);
      expect((await open()).admitted("session-kept")).toBe(true);
    });
  }

  // proves D-193's rule for this part: every registered service that starts has a restart probe
  it("has a restart probe for every registered command or program that starts a service", () => {
    expect(starting.map((entry) => entry.id).filter((id) => RECORD_OF[id] === undefined || COMMAND_PROBES[id] === undefined)).toEqual([]);
  });

  for (const entry of probedStarts(starting)) {
    const probe = COMMAND_PROBES[entry.id];
    if (probe === undefined) continue;

    // proves D-201 (positive control): on an untouched journal the service starts again; the session it admitted is
    // still open and is not admitted a second time (§5: an id is admitted once)
    it(`${entry.id}: starts again on its own journal, and admits nothing twice`, async () => {
      const record = await firstRun(entry);
      const before = readTrajectory(fx.journal, record).length;
      const run = await probe.run(entry.implementation, ordinaryHost(), {});
      expect(run, run.said).toMatchObject({ code: 0 });
      const opened = events.filter((event) => event.spec.service === entry.service);
      expect(opened.map((event) => event.refusals)).toEqual([[]]);
      // No second admission was journalled under the id.
      const admissions = readTrajectory(fx.journal, record).filter((item) => {
        const blob = readPayload(fx.journal, item.payload_ref);
        const payload = blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
        return payload["type"] === "admission";
      });
      expect(admissions).toHaveLength(1);
      expect(readTrajectory(fx.journal, record).length).toBe(before);
      if (entry.id === "hook.serve") expect(run.said).toMatch(/1 session\(s\) admitted before this start go on from the journal[^]*session probe is already admitted/);
      if (entry.id === "hook.serve+gateway") expect(run.said).toMatch(/goes on from its journal/);
      if (entry.admits) expect(opened[0]?.layer?.sessions().map((session) => session.id)).toEqual([record]);
    }, 30_000);

    for (const tamper of TAMPERS) {
      // proves D-201: the service refuses to start (fail-closed); the refusal is the shared layer's own, no layer is
      // handed out, and so nothing is rebuilt, admitted or served
      it(`${entry.id}: refuses to start when ${tamper.name}`, async () => {
        const record = await firstRun(entry);
        tamper.arrange(record);
        const run = await probe.run(entry.implementation, ordinaryHost(), {});
        expect(run.code, run.said).toBe(1);
        expect(run.said).toMatch(tamper.text);
        const opened = events.filter((event) => event.spec.service === entry.service);
        expect(opened).toHaveLength(1);
        expect(opened[0]?.layer).toBeNull();
        expect(opened[0]?.refusals.join("\n")).toMatch(tamper.text);
        expect(run.said).not.toMatch(/serving|ready/);
      }, 30_000);
    }
  }
});

// ------------------------------------------------------------------------------------------------------------------
// G. Recovery, and the pinned anchor repository (operator ruling D-206; DECISIONS.md D-207, D-208).
// ------------------------------------------------------------------------------------------------------------------

async function realGit(args: readonly string[]): Promise<void> {
  const result = await executeOutbound({ file: GIT, args: ["-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "init.defaultBranch=main", ...args] });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString("utf8")}`);
}

/** The pinned `juno-anchors`, as the operator made it: a protected repository with a first commit. */
async function pinnedRepository(path = fx.remote): Promise<void> {
  await realGit(["init", "--bare", "--quiet", path]);
  await realGit(["-C", path, "config", "receive.denyNonFastForwards", "true"]);
  await realGit(["-C", path, "config", "receive.denyDeletes", "true"]);
  const seed = `${path}.seed`;
  await realGit(["clone", "--quiet", path, seed]);
  // Its first commit names the repository, so two repositories made in the same second never share a commit.
  writeFileSync(join(seed, "README.md"), `JUNO journal anchors (${path})\n`);
  await realGit(["-C", seed, "add", "README.md"]);
  await realGit(["-C", seed, "commit", "--quiet", "-m", "start"]);
  await realGit(["-C", seed, "push", "--quiet", "origin", "HEAD:main"]);
}

const pinState = (path = fx.pin) => [{ what: "the anchor pin", path, kind: "pin" as const }];
const notesOf = (root: string, id: string): Record<string, unknown>[] =>
  readTrajectory(root, id).map((entry) => {
    const blob = readPayload(root, entry.payload_ref);
    return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
  });
const ownRecordOf = (root: string): string => listRecords(root).map((item) => item.taskId ?? "").find((id) => id.startsWith("juno.journal.")) ?? "";

describe("D-206 G: recovery, and the pinned anchor repository, through every registered service", () => {
  const starting = serviceEntries.filter((entry) => entry.kind !== "class");

  // proves D-193's rule for this part: every registered service that starts is covered below
  it("covers every registered command or program that starts a service", () => {
    expect(starting.map((entry) => entry.id).filter((id) => RECORD_OF[id] === undefined || COMMAND_PROBES[id] === undefined)).toEqual([]);
  });

  /**
   * The ids a service uses after a manual recovery. An id anchored once in the pinned repository is never anchored
   * again from another journal (its anchor is already there and is never replaced, §3.4.1), so a recovered journal
   * needs new session and task ids; `recoveredPaths` gives the probes theirs.
   */
  const RECOVERED_RECORD: Readonly<Record<string, string>> = { "hook.serve+gateway": "gateway-probe-r", "hook.serve": "session-probe-r", "runner.process": "task-r" };
  function recoveredPaths(journal: string): Partial<Fixture> {
    writeFileSync(fx.session, JSON.stringify({ ...(JSON.parse(readFileSync(fx.session, "utf8")) as Record<string, unknown>), session: gatewaySession({ session_id: "probe-r" }) }), { mode: 0o644 });
    return { journal, real: true, hookSession: { session: hookRequest("probe-r"), grants: [] } };
  }

  /** The service's first run with the real git, through the pin, as the operator's service runs. */
  async function realFirstRun(entry: (typeof starting)[number], paths: Partial<Fixture> = {}, record = RECORD_OF[entry.id]): Promise<string> {
    const probe = COMMAND_PROBES[entry.id];
    if (probe === undefined || record === undefined) throw new Error(`no probe for ${entry.id}`);
    const at = { ...fx, ...paths };
    if (entry.id === "runner.process") {
      const config = { journalKeyDir: at.keys, anchorClone: at.clone, intervalMs: 60_000, pin: at.pin };
      const layer = await SessionLayer.open({ service: "runner", journal: at.journal, workspaces: [fx.work], state: anchoringState(config), anchor: fx.anchor }, { host: ordinaryHost(), anchoring: (root, pin) => anchoringOf(config, root, pin) });
      const h = await harness();
      try {
        const runner = new Runner({ layer, registry: h.registry, grants: h.grants, providers: [], sources: [], resolver: new HostPathResolver(fx.work) });
        expect(await runner.admit(runnerRequest({ id: record }))).toMatchObject({ admitted: false });
        runner.close();
      } finally {
        h.cleanup();
      }
      expect(await layer.close()).toEqual([]);
    } else {
      const run = await probe.run(entry.implementation, ordinaryHost(), { ...paths, real: true });
      expect(run, run.said).toMatchObject({ code: 0 });
    }
    expect(listRecords(at.journal).map((item) => item.taskId)).toContain(record);
    events.length = 0;
    return record;
  }

  /** The run must have been refused by the shared layer, with nothing opened, served or written at `journal`. */
  function expectRefused(entry: (typeof starting)[number], run: Run, text: RegExp): void {
    expect(run.code, run.said).toBe(1);
    expect(run.said).toMatch(text);
    const opened = events.filter((event) => event.spec.service === entry.service);
    expect(opened).toHaveLength(1);
    expect(opened[0]?.layer).toBeNull();
    expect(run.said).not.toMatch(/serving|ready/);
  }

  for (const entry of probedStarts(starting)) {
    const probe = COMMAND_PROBES[entry.id];
    if (probe === undefined) continue;

    // proves D-206 item 1 with §3.4.1, §3.4.2: after a power loss that left the last entry incomplete, the service
    // starts; the incomplete entry is gone, a `recovered_truncation` entry records it in the journal's own record and
    // in the record that lost it, the journal verifies against its anchors again, and every grant the open session
    // holds is exhausted in the grant store of the mode that starts on it
    it(`${entry.id}: recovers a torn final write, records it, and exhausts the open session's grants`, async () => {
      const record = await firstRun(entry);
      const file = entriesFile(fx.journal as never, record);
      const before = readFileSync(file, "utf8");
      writeFileSync(file, `${before}{"actor":"juno.session","cost":{"curr`);
      const run = await probe.run(entry.implementation, ordinaryHost(), {});
      expect(run, run.said).toMatchObject({ code: 0 });
      const layer = events.find((event) => event.spec.service === entry.service)?.layer;
      const recovery = layer?.recovery;
      expect(recovery).toMatchObject({ record, how: "partial_line" });
      expect(readFileSync(file, "utf8").startsWith(before)).toBe(true);
      expect(notesOf(fx.journal, ownRecordOf(fx.journal)).filter((note) => note["type"] === "recovered_truncation")).toMatchObject([{ record, how: "partial_line", exhausted_grants: recovery?.exhausted_grants }]);
      expect(notesOf(fx.journal, record).some((note) => note["type"] === "recovered_truncation")).toBe(true);
      expect(checkAnchors(record, verifyTrajectory(fx.journal, record), await sink.list(taskDigest(record)), journalKey.publicKey)).toMatchObject({ ok: true, unanchored: 0 });
      if (entry.id === "hook.serve+gateway") {
        // The gateway's session was open and holds grant `g`: it is exhausted, here and after another restart.
        expect(recovery?.open_sessions).toEqual(["gateway-probe"]);
        expect(recovery?.exhausted_grants).toEqual(["g"]);
        expect(run.said).toMatch(/left incomplete[^]*exhausted and needs a new, newly signed grant: g/);
        const again = await SessionLayer.open({ service: "hook", journal: fx.journal, workspaces: [fx.work], state: pinState(), anchor: fx.anchor }, { host: ordinaryHost(), anchoring: testAnchoring({ sink, journalKey }) });
        expect(again.recovery).toBeNull();
        const store = grantsOf(gatewayGrant());
        again.requireGrants(store);
        expect(store.coverage({ principal: PRINCIPAL, grants: ["g"] }, "mcp.message.send", new Date()).refused).toEqual([{ grant: "g", reason: "exhausted" }]);
      }
    }, 30_000);

    // proves D-206 item 2: the positive control for the three tests below. With the real git and the pin, the service
    // starts a second time on its own journal, clone and settings
    it(`${entry.id}: starts again through the pinned repository when nothing was replaced`, async () => {
      await pinnedRepository();
      await realFirstRun(entry);
      const run = await probe.run(entry.implementation, ordinaryHost(), { real: true });
      expect(run, run.said).toMatchObject({ code: 0 });
    }, 60_000);

    // proves D-206 item 2 (evidence items 22 and 24, closed): whoever has the runner's account replaces the journal,
    // the journal key and the clone together, keeping the service's paths. The pinned repository still holds the
    // anchors of the journal that was there, so the service does not start as new
    it(`${entry.id}: does not start as new when the journal, the journal key and the clone are replaced together`, async () => {
      await pinnedRepository();
      await realFirstRun(entry);
      rmSync(fx.journal, { recursive: true });
      rmSync(fx.keys, { recursive: true });
      rmSync(fx.clone, { recursive: true, force: true });
      // In the clone's place: a clone of a repository of the attacker's own.
      const theirs = join(fx.dir, "theirs.git");
      await pinnedRepository(theirs);
      await realGit(["clone", "--quiet", theirs, fx.clone]);
      expectRefused(entry, await probe.run(entry.implementation, ordinaryHost(), { real: true }), /disagrees with its anchors/);
      // The anchors kept on this machine decide it, with the clone replaced or simply deleted (P3A-R7). With those
      // deleted too, the public repository's first answer does: enforcement's round7.test.ts.
      events.length = 0;
      rmSync(fx.clone, { recursive: true, force: true });
      rmSync(fx.journal, { recursive: true, force: true });
      expectRefused(entry, await probe.run(entry.implementation, ordinaryHost(), { real: true }), /disagrees with its anchors/);
      expect(existsSync(join(fx.journal, "tasks", taskDigest(RECORD_OF[entry.id] ?? "")))).toBe(false);
    }, 60_000);

    // proves D-206 item 2: the service's settings are replaced too: a new journal folder, a new journal key folder and
    // a new clone, so that nothing on the host says a journal ever existed. The pin does not name the new journal
    // folder, and only root can add one
    it(`${entry.id}: does not start as new when its settings name a new journal, key and clone`, async () => {
      await pinnedRepository();
      await realFirstRun(entry);
      const replaced = { journal: join(fx.dir, "journal-new"), keys: join(fx.dir, "journal-key-new"), clone: join(fx.dir, "juno-anchors-new"), real: true };
      expectRefused(entry, await probe.run(entry.implementation, ordinaryHost(), replaced), /journal-new is not a journal folder the anchor pin .* names; only the operator, as root, adds one there/);
      expect(existsSync(replaced.journal)).toBe(false);
      expect(existsSync(replaced.keys)).toBe(false);
      expect(existsSync(replaced.clone)).toBe(false);
    }, 60_000);

    // proves D-206 item 2: and the pin setting itself is replaced: a pin of the runner's own making, naming the new
    // journal and a repository of the attacker's. A pin that is not root's is refused
    it(`${entry.id}: does not start as new when its settings name a pin of the runner's own`, async () => {
      await pinnedRepository();
      await realFirstRun(entry);
      const theirs = join(fx.dir, "theirs.git");
      await pinnedRepository(theirs);
      const replaced = { journal: join(fx.dir, "journal-new"), keys: join(fx.dir, "journal-key-new"), clone: join(fx.dir, "juno-anchors-new"), pin: join(fx.dir, "runner-owned", "anchors.json"), real: true };
      writePin([{ path: replaced.journal, recovery_epoch: FIRST_EPOCH }], { path: replaced.pin, url: theirs });
      expectRefused(entry, await probe.run(entry.implementation, ordinaryHost(), replaced), /the anchor pin .* is owned by uid [0-9]+, not root/);
      expect(existsSync(replaced.journal)).toBe(false);
    }, 60_000);

    // proves D-206 item 1 (manual recovery): a journal that no longer verifies refuses the start. The operator, as root,
    // adds a new journal folder to the pin with the time of the recovery. The service starts on it, and the new
    // journal's first entry records that recovery epoch
    it(`${entry.id}: after a manual recovery the new journal records the recovery epoch`, async () => {
      await pinnedRepository();
      const record = await realFirstRun(entry);
      const file = entriesFile(fx.journal as never, record);
      writeFileSync(file, readFileSync(file, "utf8").replace(/"actor":"[^"]+"/, '"actor":"someone-else"'));
      expectRefused(entry, await probe.run(entry.implementation, ordinaryHost(), { real: true }), /does not verify/);
      events.length = 0;
      // The operator's manual recovery. The epoch is in the past of every grant these probes sign, so the probe's own
      // grants stay usable here; the next test is about grants issued before it.
      const journal2 = join(fx.dir, "journal-2");
      const recovered = recoveredPaths(journal2);
      const epoch = "2026-01-01T00:00:00Z";
      writePin([{ path: fx.journal, recovery_epoch: FIRST_EPOCH }, { path: journal2, recovery_epoch: epoch }]);
      if (entry.id === "runner.process") await realFirstRun(entry, recovered, RECOVERED_RECORD[entry.id]);
      const run = await probe.run(entry.implementation, ordinaryHost(), recovered);
      expect(run, run.said).toMatchObject({ code: 0 });
      expect(listRecords(journal2).map((item) => item.taskId)).toContain(RECOVERED_RECORD[entry.id]);
      expect(notesOf(journal2, ownRecordOf(journal2))[0]).toEqual({ type: "recovery_epoch", epoch });
      // The epoch a journal records cannot be moved afterwards: a pin that says otherwise is a setting that disagrees.
      writePin([{ path: fx.journal, recovery_epoch: FIRST_EPOCH }, { path: journal2, recovery_epoch: "2025-01-01T00:00:00Z" }]);
      events.length = 0;
      expectRefused(entry, await probe.run(entry.implementation, ordinaryHost(), recovered), /journal records the recovery epoch .* but the anchor pin says/);
    }, 90_000);
  }

  // proves D-206 item 1 (manual recovery) for every mode's grant store: on a journal with a recovery epoch, a grant
  // the operator signed before it is refused wherever a grant is looked up, and one signed after it is honoured
  for (const service of SERVICES) {
    it(`${service}: a grant issued before the recovery epoch is refused, and one issued after it is honoured`, async () => {
      const epoch = new Date(Date.now() - 30_000).toISOString();
      writePin([{ path: fx.journal, recovery_epoch: epoch }]);
      const layer = await SessionLayer.open({ service, journal: fx.journal, workspaces: [fx.work], state: pinState(), anchor: fx.anchor }, { host: ordinaryHost(), anchoring: testAnchoring({ sink, journalKey }) });
      expect(layer.recoveryEpoch).toBe(Date.parse(epoch));
      const old = gatewayGrant();
      const fresh = signed({ ...old, signature: undefined, id: "g-after", issued_at: new Date(Date.now() - 5_000).toISOString() });
      const store = grantsOf(old, fresh);
      layer.requireGrants(store);
      expect(store.signed("g")).toBeUndefined();
      expect(store.signed("g-after")?.id).toBe("g-after");
      const coverage = store.coverage({ principal: PRINCIPAL, grants: ["g", "g-after"] }, "mcp.message.send", new Date());
      expect(coverage.refused).toEqual([{ grant: "g", reason: "issued_before_recovery" }]);
      expect(coverage.covering.map((grant) => grant.id)).toEqual(["g-after"]);
      // A restart reads the same epoch back from the journal.
      expect(await layer.close()).toEqual([]);
      const again = await SessionLayer.open({ service, journal: fx.journal, workspaces: [fx.work], state: pinState(), anchor: fx.anchor }, { host: ordinaryHost(), anchoring: testAnchoring({ sink, journalKey }) });
      expect(again.recoveryEpoch).toBe(Date.parse(epoch));
    });
  }

  // proves D-206 item 1 (manual recovery), through the real commands: on the recovered journal the gateway refuses to
  // admit its session under the grant signed before the recovery, and admits it under a newly signed one
  it("hook.serve+gateway: an old grant is refused after a manual recovery, and a newly signed one is accepted", async () => {
    const entry = probedStarts(starting).find((candidate) => candidate.id === "hook.serve+gateway");
    const probe = COMMAND_PROBES["hook.serve+gateway"];
    if (entry === undefined || probe === undefined) throw new Error("no gateway probe");
    await pinnedRepository();
    await realFirstRun(entry);
    const journal2 = join(fx.dir, "journal-2");
    const recovered = recoveredPaths(journal2);
    // The operator recovers now; the grant in the runner's folder was signed a minute ago.
    writePin([{ path: fx.journal, recovery_epoch: FIRST_EPOCH }, { path: journal2, recovery_epoch: new Date(Date.now() - 30_000).toISOString() }]);
    const refused = await probe.run(entry.implementation, ordinaryHost(), recovered);
    expect(refused.code, refused.said).toBe(1);
    expect(refused.said).toMatch(/grant g was issued before this journal's recovery epoch, so it is refused; sign a new grant \(D-206\)/);
    // The refused admission is in the new journal, and no session runs.
    expect(listRecords(journal2).map((item) => item.taskId)).toContain("gateway-probe-r");
    expect(notesOf(journal2, "gateway-probe-r").filter((note) => note["type"] === "admission").map((note) => note["outcome"])).toEqual(["rejected"]);
    // The operator signs a new grant; a new session id is admitted under it.
    writeFileSync(fx.grant, JSON.stringify(signed({ ...gatewayGrant(), signature: undefined, id: "g2", issued_at: new Date(Date.now() - 5_000).toISOString() })), { mode: 0o644 });
    writeFileSync(fx.session, JSON.stringify({ ...(JSON.parse(readFileSync(fx.session, "utf8")) as Record<string, unknown>), session: gatewaySession({ session_id: "probe-2", grants: ["g2"] }) }), { mode: 0o644 });
    const admitted = await probe.run(entry.implementation, ordinaryHost(), recovered);
    expect(admitted, admitted.said).toMatchObject({ code: 0 });
    expect(notesOf(journal2, "gateway-probe-2").filter((note) => note["type"] === "admission").map((note) => note["outcome"])).toEqual(["admitted"]);
  }, 90_000);

  // proves D-206 item 1 (manual recovery), through the real commands: the hook service on the recovered journal refuses
  // to admit a session under a grant file signed before the recovery, and admits one under a newly signed grant
  it("hook.serve: an old grant is refused after a manual recovery, and a newly signed one is accepted", async () => {
    const entry = starting.find((candidate) => candidate.id === "hook.serve");
    const probe = COMMAND_PROBES["hook.serve"];
    if (entry === undefined || probe === undefined) throw new Error("no hook probe");
    await pinnedRepository();
    await realFirstRun(entry);
    const journal2 = join(fx.dir, "journal-2");
    const recovered = { journal: journal2, real: true };
    writePin([{ path: fx.journal, recovery_epoch: FIRST_EPOCH }, { path: journal2, recovery_epoch: new Date(Date.now() - 30_000).toISOString() }]);
    const hookGrant = (id: string, issuedAgoMs: number): Record<string, unknown> => signed({ ...gatewayGrant(), signature: undefined, id, capability_selector: { capabilities: ["fs.read"] }, issued_at: new Date(Date.now() - issuedAgoMs).toISOString() });
    const oldFile = join(fx.dir, "hook-grant-old.json");
    const newFile = join(fx.dir, "hook-grant-new.json");
    writeFileSync(oldFile, JSON.stringify(hookGrant("g-old", 60_000)), { mode: 0o644 });
    writeFileSync(newFile, JSON.stringify(hookGrant("g-new", 5_000)), { mode: 0o644 });
    const refused = await probe.run(entry.implementation, ordinaryHost(), { ...recovered, hookSession: { session: hookRequest("after-recovery", { grants: ["g-old"] }), grants: [oldFile] } });
    expect(refused.said).toMatch(/grant g-old was issued before this journal's recovery epoch, so it is refused; sign a new grant \(D-206\)/);
    expect(refused.said).not.toMatch(/admitted session-after-recovery/);
    const admitted = await probe.run(entry.implementation, ordinaryHost(), { ...recovered, hookSession: { session: hookRequest("after-recovery-2", { grants: ["g-new"] }), grants: [newFile] } });
    expect(admitted.said, admitted.said).toMatch(/admitted session-after-recovery-2/);
  }, 90_000);
});

