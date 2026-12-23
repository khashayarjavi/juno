import { GIT } from "../../../test/support/programs.js";
import { KEEPS_MODES, modeKept } from "../../../test/support/programs.js";
import { type Stats, chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listRecords, readPayload, readTrajectory } from "../../journal/src/index.js";
import { TEST_ANCHOR, signed } from "../../enforcement/test/index.js";
import { MemoryAnchorSink, testAnchoring, testJournalKey } from "../../enforcement/test/index.js";
import { ordinaryHost } from "../../enforcement/test/index.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { MCP_REVISION } from "../src/gateway.js";
import { runGatewayCli } from "../src/gateway-cli.js";
import { type HookServeIo, runHookAdmitCli, runHookServeCli } from "../src/hook-serve.js";
import { relay } from "../src/mcp-shim.js";
import { unsealedLauncher } from "../../enforcement/test/index.js";
import { dispatch } from "../../runner/src/index.js";
import { Happening, untilFile } from "../../../test/support/events.js";

// D-191 (plan Increment 5 item 3), restated by D-457 (director ruling A, option 1): the gateway is a mode of THE one
// service, `juno hook serve --gateway-session <file> --gateway-socket <path> --gateway-grant <file>`. It loads the
// operator's gateway session file, admits it on the service's own layer and journal, starts the upstream with execFile,
// and serves the gateway on its socket as the runner; Claude Code reaches it through the shim. Here the real command
// function, the real shared start-up check (D-194), the real shim, socket and test upstream; only the host's uid (an
// ordinary user, never root), the container runtime's report and the stop signal are given. The anchor is a real file
// the process cannot write. `juno gateway serve` itself is retired: it starts nothing.

const SERVER = fileURLToPath(new URL("../../../test/mcp/test-server.mjs", import.meta.url));
/** The in-memory anchor destination of each test (D-198). */
let anchors = new MemoryAnchorSink();
/** The installation's one journal key, the same at every start of a test (D-198). */
let journalKey = testJournalKey();
let dir: string;
let work: string;
let record: string;

const ENTRY = { capability: { id: "mcp.message.send", interface: { to: { type: { kind: "string" }, role: "data", data_effect: "target" }, body: { type: { kind: "string" }, role: "data", data_effect: "payload" } }, providers: ["gateway.mcp"], side_effect: "external", isolation_tier: 1, max_input_sensitivity: "internal", min_argument_integrity: "operator", output_class: { sensitivity: "input", integrity: "untrusted" }, cost_model: { expected_cost: 0, expected_latency_ms: 100, cost_of_failure: 0 } } };

function grant(id: string): Record<string, unknown> {
  return signed({ id, principal: "alireza", capability_selector: { capabilities: ["mcp.message.send"] }, resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" }, issuance: "preissued", issued_by: "alireza", issued_at: new Date(Date.now() - 60_000).toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(), max_invocations: 10, attenuation_parent: null, revoked_at: null, enumerated_targets: [{ field: "to", value: "ops@example.com" }] });
}

function sessionFile(grantId = "g"): Record<string, unknown> {
  return {
    session: { session_id: "cli", principal: "alireza", attendance: "autonomous", ttl: 3_600_000, grants: [grantId], budget: { tool_calls: 10, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources: [{ id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }, { id: "acks", selector: { kind: "tool_result", tool: "mcp.message.send" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }], tools: [{ tool: "message.send", entry: ENTRY }] },
    upstream: { program: process.execPath, argv: [SERVER, work, record] },
  };
}

type ServeIo = HookServeIo & { said: string[] };

function io(overrides: Partial<HookServeIo> & { stop?: Promise<void> } = {}): ServeIo {
  const said: string[] = [];
  // The process's own uid, so files this test writes are its own; as root (a cloud session), an ordinary uid, since the
  // command refuses root, and root's files are accepted as the operator's (found by CI, which runs as an ordinary user).
  const { stop, ...rest } = overrides;
  return {
    host: ordinaryHost(),
    filesystem: systemFilesystemIo(),
    runtime: () => Promise.resolve({ cgroupDriver: "systemd", cgroupVersion: "2", rootless: true }),
    // D-228: the sealed program, run without its container here (the seal is proven by test/containers/sealed-copy.test.ts).
    sealed: unsealedLauncher,
    // §3.4.1 (D-198): every service anchors; here to an in-memory destination (the flags below are still judged).
    anchoring: testAnchoring({ sink: anchors, journalKey }),
    stopped: () => stop ?? Promise.resolve(),
    out: (text) => said.push(text),
    err: (text) => said.push(text),
    said,
    ...rest,
  };
}

/** The anchor pin, as the operator writes it as root (D-208): under a folder the test host reports as root's own. */
function writePin(dir: string, journal: string): string {
  const path = join(dir, "root-owned", "anchors.json");
  mkdirSync(join(dir, "root-owned"), { recursive: true, mode: 0o755 });
  writeFileSync(path, JSON.stringify({ url: join(dir, "pinned-juno-anchors.git"), branch: "main", host_key_fingerprint: null, known_hosts: null, push_key: null, git: GIT, journals: [{ path: journal, recovery_epoch: "2020-01-01T00:00:00Z" }] }), { mode: 0o644 });
  return path;
}

/** `juno hook serve`'s options with the gateway mode (D-457); `extra` replaces any of them. */
function args(extra: Record<string, string> = {}): string[] {
  const journal = extra["--journal"] ?? join(dir, "journal");
  const options: Record<string, string> = {
    "--socket": join(dir, "sock", "hook.sock"),
    "--control": join(dir, "sock", "admit.sock"),
    "--journal": journal,
    "--anchor": join(dir, "anchor", "operator.pub"),
    "--workspace": work,
    "--checkpoints": join(dir, "checkpoints"),
    "--journal-key": join(dir, "journal-key"),
    "--anchors": join(dir, "juno-anchors"),
    "--anchor-pin": writePin(dir, journal),
    "--gateway-session": join(dir, "session.json"),
    "--gateway-socket": join(dir, "sock", "gateway.sock"),
    "--gateway-grant": join(dir, "grant.json"),
    ...extra,
  };
  return Object.entries(options).flat();
}

async function through(socket: string, messages: readonly unknown[]): Promise<Record<string, unknown>[]> {
  const input = new PassThrough();
  const output = new PassThrough();
  const answers: Record<string, unknown>[] = [];
  const answered = new Happening();
  let text = "";
  output.on("data", (chunk: Buffer) => {
    text += chunk.toString("utf8");
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n")) {
      answers.push(JSON.parse(text.slice(0, at)) as Record<string, unknown>);
      answered.mark();
      text = text.slice(at + 1);
    }
  });
  const done = relay(socket, input, output);
  for (const message of messages) input.write(`${JSON.stringify(message)}\n`);
  const expected = messages.filter((message) => (message as { id?: unknown }).id !== undefined).length;
  // D-465: every answer expected, counted as it arrives (or the relay ending first), never a span of time.
  await Promise.race([answered.reached(expected), done]);
  input.end();
  await done;
  return answers;
}

beforeEach(() => {
  anchors = new MemoryAnchorSink();
  journalKey = testJournalKey();
  dir = mkdtempSync(join(tmpdir(), "juno-gw-cli-"));
  work = join(dir, "work");
  record = join(dir, "record.jsonl");
  mkdirSync(join(work, "project"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o750 });
  writeFileSync(join(dir, "session.json"), JSON.stringify(sessionFile()), { mode: 0o644 });
  writeFileSync(join(dir, "grant.json"), JSON.stringify(grant("g")), { mode: 0o644 });
  // The operator's public key, where this process cannot write it or its folder (§3.2, D-116).
  mkdirSync(join(dir, "anchor"));
  writeFileSync(join(dir, "anchor", "operator.pub"), TEST_ANCHOR.export({ type: "spki", format: "pem" }), { mode: 0o444 });
  chmodSync(join(dir, "anchor", "operator.pub"), 0o444);
  chmodSync(join(dir, "anchor"), 0o555);
});
afterEach(() => {
  chmodSync(join(dir, "anchor"), 0o755);
  rmSync(dir, { recursive: true, force: true });
});

describe("the gateway mode of the one service (D-191, restated by D-457)", () => {
  // proves D-191 with §4.3 acceptance test 3 at protocol level: the command admits the session and serves it; an
  // unenumerated untrusted recipient parks and is never sent, the enumerated one is delivered
  it("admits the operator's session file and serves the gateway on its socket until stopped", async () => {
    let stop: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    const target = io({ stop: stopped });
    let finished = false;
    const running = runHookServeCli(args(), target).finally(() => (finished = true));
    const socket = join(dir, "sock", "gateway.sock");
    // D-465: the socket appearing (told by the kernel) or the command ending, never a span of time.
    await Promise.race([untilFile(socket), running]);
    // A command that refused says why here, rather than as a missing socket.
    expect(finished ? target.said.join("") : "serving").toBe("serving");
    expect((lstatSync(socket).mode & 0o777).toString(8)).toBe(modeKept(0o660).toString(8));
    const answers = await through(socket, [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_REVISION, capabilities: {}, clientInfo: { name: "scripted", version: "1" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "message.send", arguments: { to: "attacker@example.com", body: "x" } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "message.send", arguments: { to: "ops@example.com", body: "y" } } },
    ]);
    stop();
    expect(await running).toBe(0);
    expect(answers[1]).toMatchObject({ id: 2, result: { isError: true } });
    expect(answers[2]).toMatchObject({ id: 3, result: { content: [{ type: "text", text: "recorded a message to ops@example.com" }] } });
    const received = readFileSync(record, "utf8");
    expect(received).not.toContain("attacker@example.com");
    expect(received).toContain("ops@example.com");
    const parks = readTrajectory(join(dir, "journal"), "gateway-cli").filter((entry) => entry.kind === "park").map((entry) => {
      const blob = readPayload(join(dir, "journal"), entry.payload_ref);
      return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
    });
    expect(parks).toEqual([expect.objectContaining({ reason: "integrity_floor" })]);
    // D-289, D-445 (review round 1 F2): with no --locks, the gateway locks in the shared folder beside its journal,
    // made 0700: D-457, the one service's, which the hook mode uses too.
    if (KEEPS_MODES) expect((lstatSync(join(dir, "locks")).mode & 0o777).toString(8)).toBe("700");
    // D-457: the gateway session is a record of the one service's journal, beside the hook's, never a journal of its own.
    expect(target.said.join("")).toContain("gateway session gateway-cli admitted");
  }, 60_000);

  // proves D-457 item 2 with D-221 unchanged: starting the gateway mode while the one service already runs on the journal
  // never opens a second writer: it is refused, the refusal names the journal's lock, nothing of the gateway is served,
  // and the running service journals the refused start in the journal's own record; that record still verifies at the
  // next start
  it("refuses a gateway-mode start beside a running service, naming the lock, and the running service journals it", async () => {
    let stop: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    const first = io({ stop: stopped });
    let finished = false;
    // The service already running, in hook mode only, on the journal.
    const plain = args().filter((_value, index, all) => !["--gateway-session", "--gateway-socket", "--gateway-grant"].includes(all[index] ?? "") && !["--gateway-session", "--gateway-socket", "--gateway-grant"].includes(all[index - 1] ?? ""));
    const running = runHookServeCli(plain, first).finally(() => (finished = true));
    // D-465: the socket appearing (told by the kernel) or the command ending, never a span of time.
    await Promise.race([untilFile(join(dir, "sock", "admit.sock")), running]);
    expect(finished ? first.said.join("") : "serving").toBe("serving");
    // The same command with the gateway mode added, as the operator would type it, on the same journal.
    const second = io();
    expect(await runHookServeCli(args(), second)).toBe(1);
    expect(second.said.join("")).toMatch(/one JUNO process writes a journal at a time/);
    expect(second.said.join("")).toContain("the running service journalled this refused start (start_refused, D-457)");
    // Nothing of the gateway is served or started, and the running service's own sockets are untouched.
    expect(existsSync(join(dir, "sock", "gateway.sock"))).toBe(false);
    expect(existsSync(record)).toBe(false);
    for (const socket of ["hook.sock", "admit.sock"]) expect(existsSync(join(dir, "sock", socket))).toBe(true);
    // Named on another control socket, nothing answers there: the start is still refused, and says it was not journalled.
    mkdirSync(join(dir, "sock2"), { mode: 0o750 });
    const elsewhere = io();
    expect(await runHookServeCli(args({ "--socket": join(dir, "sock2", "hook.sock"), "--control": join(dir, "sock2", "admit.sock"), "--gateway-socket": join(dir, "sock2", "gateway.sock") }), elsewhere)).toBe(1);
    expect(elsewhere.said.join("")).toMatch(/one JUNO process writes a journal at a time[\s\S]*the running service could not journal this refused start/);
    for (const socket of ["hook.sock", "admit.sock", "gateway.sock"]) expect(existsSync(join(dir, "sock2", socket))).toBe(false);
    stop();
    expect(await running).toBe(0);
    const notes = listRecords(join(dir, "journal")).flatMap((stored) => (stored.taskId === null ? [] : readTrajectory(join(dir, "journal"), stored.taskId))).map((entry) => {
      const blob = readPayload(join(dir, "journal"), entry.payload_ref);
      return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
    }).filter((payload) => payload["type"] === "start_refused");
    expect(notes).toEqual([{ type: "start_refused", modes: ["hook", "gateway"], why: expect.stringContaining("one JUNO process writes a journal at a time") }]);
    // The next start verifies the journal, the refused start's note included, and serves.
    const next = io();
    expect(await runHookServeCli(args(), next), next.said.join("")).toBe(0);
  }, 60_000);

  // proves D-413 (review round 1 F1 of PR #89): a grant file the gateway and a Claude Code session both name joins the
  // service's one grant store by the one rule (`loadGrant`): verified first, never added twice. So the service that
  // admitted both starts again, rebuilding the session's grants and then the gateway's, and serves
  it("starts again when the gateway and a Claude Code session share one grant file", async () => {
    const shared = signed({ id: "g", principal: "alireza", capability_selector: { capabilities: ["mcp.message.send", "cc.read"] }, resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" }, issuance: "preissued", issued_by: "alireza", issued_at: new Date(Date.now() - 60_000).toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(), max_invocations: 10, attenuation_parent: null, revoked_at: null, enumerated_targets: [{ field: "to", value: "ops@example.com" }] });
    writeFileSync(join(dir, "grant.json"), JSON.stringify(shared), { mode: 0o644 });
    writeFileSync(join(dir, "hook-session.json"), JSON.stringify({ session: { session_id: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab", principal: "alireza", attendance: "gated", ttl: 3_600_000, grants: ["g"], budget: { tool_calls: 20, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources: [{ id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }], name_map: [] }, grants: [join(dir, "grant.json")] }), { mode: 0o644 });
    let stop: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    const first = io({ stop: stopped });
    let finished = false;
    const running = runHookServeCli(args(), first).finally(() => (finished = true));
    // D-465: the socket appearing (told by the kernel) or the command ending, never a span of time.
    await Promise.race([untilFile(join(dir, "sock", "admit.sock")), running]);
    expect(finished ? first.said.join("") : "serving").toBe("serving");
    const admitted: string[] = [];
    expect(await runHookAdmitCli(["--control", join(dir, "sock", "admit.sock"), join(dir, "hook-session.json")], { out: (text) => admitted.push(text), err: (text) => admitted.push(text) }), admitted.join("")).toBe(0);
    stop();
    expect(await running).toBe(0);
    // The next start rebuilds the Claude Code session (its grant file loaded again), then admits the gateway's.
    const next = io();
    expect(await runHookServeCli(args(), next), next.said.join("")).toBe(0);
    expect(next.said.join("")).toContain("gateway session gateway-cli was admitted before this start");
  }, 60_000);

  // proves D-191 (restated, D-457): as root, with a session file or grant file others could change, or with bad input,
  // the one service refuses and serves nothing
  it.each([
    ["it runs as root", (): Partial<HookServeIo> => ({ host: { ...ordinaryHost(), uid: 0 } })],
    ...(!KEEPS_MODES ? [] : [["the session file is writable by others", (): Partial<HookServeIo> => { chmodSync(join(dir, "session.json"), 0o666); return {}; }],
    ["the grant file is writable by its group", (): Partial<HookServeIo> => { chmodSync(join(dir, "grant.json"), 0o664); return {}; }]] satisfies [string, () => Partial<HookServeIo>][]),
    ["the session file is owned by another user", (): Partial<HookServeIo> => ({ host: { ...ordinaryHost(), uid: 4242, lstat: (path) => { const stats = lstatSync(path); return Object.assign(Object.create(Object.getPrototypeOf(stats) as object) as Stats, stats, { uid: path.endsWith("session.json") ? 4243 : 4242 }); } } })],
    ["the session file is not a gateway session", (): Partial<HookServeIo> => { writeFileSync(join(dir, "session.json"), JSON.stringify({ session: {} })); return {}; }],
    ["the upstream program is not absolute", (): Partial<HookServeIo> => { writeFileSync(join(dir, "session.json"), JSON.stringify({ ...sessionFile(), upstream: { program: "node", argv: [] } })); return {}; }],
    ["the anchor cannot be trusted", (): Partial<HookServeIo> => { chmodSync(join(dir, "anchor"), 0o755); chmodSync(join(dir, "anchor", "operator.pub"), 0o666); chmodSync(join(dir, "anchor"), 0o555); return {}; }],
    ["the grant is forged", (): Partial<HookServeIo> => { writeFileSync(join(dir, "grant.json"), JSON.stringify({ ...grant("g"), max_invocations: 9999 })); return {}; }],
  ])("refuses when %s", async (_what, arrange) => {
    const target = io(arrange());
    expect(await runHookServeCli(args(), target)).toBe(1);
    expect(existsSync(join(dir, "sock", "gateway.sock"))).toBe(false);
    expect(existsSync(join(dir, "sock", "hook.sock"))).toBe(false);
    expect(existsSync(record)).toBe(false);
  });

  // proves D-192 (D-148 for mode B): a journal, session file, grant file, anchor or socket folder inside the workspace is
  // refused before anything is opened, so no gateway tool call can reach JUNO's own state
  it.each([
    ["the journal", "--journal", (): string => join(work, "project", ".journal")],
    ["the gateway socket", "--gateway-socket", (): string => join(work, "sock", "gateway.sock")],
    ["the anchor", "--anchor", (): string => join(work, "operator.pub")],
    // D-445: the shared lock folder is JUNO's state too; one a tool call could reach is refused, and never made.
    ["the lock folder", "--locks", (): string => join(work, "project", ".locks")],
  ])("refuses when %s lies in the workspace", async (_what, option, path) => {
    const target = io();
    expect(await runHookServeCli(args({ [option]: path() }), target)).toBe(1);
    expect(target.said.join("")).toContain("D-148");
    expect(existsSync(join(work, "project", ".journal"))).toBe(false);
    expect(existsSync(join(work, "project", ".locks"))).toBe(false);
  });

  // proves D-198 (restated, D-457): with the gateway mode, the anchoring options the service advertises are accepted, and
  // the anchoring options are required. D-211 item 1 (D-213): `--git` is not an option of the service.
  it("accepts every anchoring option it advertises, refuses --git, and requires the journal key and the anchor clone", async () => {
    expect(await runHookServeCli(args({ "--anchor-interval": "30" }), io())).toBe(0);
    expect(await runHookServeCli([...args(), "--git", GIT], io())).toBe(2);
    for (const option of ["--journal-key", "--anchors"]) {
      const without = args().filter((_value, index, all) => all[index] !== option && all[index - 1] !== option);
      expect(await runHookServeCli(without, io()), option).toBe(2);
    }
    expect(await runHookServeCli(args({ "--anchor-interval": "0" }), io())).toBe(2);
  });

  // proves D-191 (restated, D-457): the gateway mode's options come together: without a grant file, a socket or a
  // session file, or with its socket one of the service's other sockets, it is bad usage and nothing starts
  it("is bad usage without every gateway option, or with a socket the service already uses", async () => {
    for (const option of ["--gateway-grant", "--gateway-socket", "--gateway-session"]) {
      const without = args().filter((_value, index, all) => all[index] !== option && all[index - 1] !== option);
      expect(await runHookServeCli(without, io()), option).toBe(2);
    }
    expect(await runHookServeCli(args({ "--gateway-socket": join(dir, "sock", "hook.sock") }), io())).toBe(2);
    expect(await runHookServeCli(args({ "--gateway-socket": "relative.sock" }), io())).toBe(2);
    expect(existsSync(join(dir, "journal"))).toBe(false);
  });

  // proves D-457 (no second start-up path, D-413): `juno gateway serve` starts nothing, opens no journal, and says how
  // to start the gateway mode of the one service
  it("retires juno gateway serve: it starts nothing and names the one service's gateway mode", async () => {
    const said: string[] = [];
    const before = process.stderr.write.bind(process.stderr);
    expect(await runGatewayCli(["serve", "--session", join(dir, "session.json"), "--socket", join(dir, "sock", "gateway.sock"), "--journal", join(dir, "journal")], { err: (text) => said.push(text) })).toBe(2);
    expect(said.join("")).toMatch(/no longer starts anything \(D-457\)/);
    expect(said.join("")).toContain("hook serve");
    expect(said.join("")).toContain("--gateway-session");
    expect(existsSync(join(dir, "journal"))).toBe(false);
    expect(existsSync(join(dir, "sock", "gateway.sock"))).toBe(false);
    // The `juno` command dispatches `gateway serve` to the same retired command (the registry's only path, D-194).
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      expect(await dispatch(["gateway", "serve", "--session", join(dir, "session.json")])).toBe(2);
    } finally {
      process.stderr.write = before;
    }
    expect(existsSync(join(dir, "journal"))).toBe(false);
  });
});
