import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEEPS_MODES } from "../../../test/support/programs.js";
import { MemoryAnchorSink, ordinaryHost, testAnchoring, unsealedLauncher } from "../../enforcement/test/index.js";
import { type HookServeIo, runHookServeCli, systemFilesystemIo } from "../../mediated/src/index.js";
import { platform } from "../../platform/src/index.js";
import type { PlatformPlaces } from "../../platform/src/index.js";
import { connectService } from "../../service/src/index.js";
import { engineHosting } from "../src/engines.js";
import { type OwnServiceIo, makeOwnFolders, ownServiceLog, runOwnService } from "../src/own-service.js";
import { runUp } from "../src/up.js";

// Phase 3A Increment 3A.7 (D-731): JUNO's service where JUNO is installed for one person: `juno service`, run on the real
// service, its real start-up check and its real channels; the process it would run in is this one.

let dir: string;
let places: PlatformPlaces;
let said: string[];
/** The service that runs now, in place of a process of its own; it ends with its exit code. */
let running: Promise<number> | null;
let ended: boolean;

/** The driver's places, moved under `dir`. */
function placesIn(base: string): PlatformPlaces {
  const real = platform().places;
  const moved = Object.fromEntries(Object.entries(real).map(([name, path]) => [name, path.includes("/") || path.includes("\\") ? join(base, name) : path])) as unknown as PlatformPlaces;
  const etc = join(base, "settings");
  const state = join(base, "state");
  return {
    ...moved, etc, state, operatorKey: join(etc, "operator.pub"), anchorPin: join(etc, "anchors.json"), engines: join(etc, "engines.jsonc"), operatorConfig: join(etc, "operator.jsonc"),
    journal: join(state, "journal"), journalKey: join(state, "journal-key"), checkpoints: join(state, "checkpoints"), anchors: join(state, "anchors"), admitSocket: join(state, "admit.sock"), apiSocket: join(state, "api.sock"), models: join(state, "models.jsonc"),
    hookFolder: join(base, "hook"), hookSocket: join(base, "hook", "hook.sock"), exchange: join(base, "engines", "exchange"), agentHomes: join(base, "engines", "homes"), agentHome: join(base, "engines", "home"), node: join(base, "node", basename(real.node)), terminalSettings: join(base, "terminal", "tui.jsonc"),
  };
}

const KEY = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });

function settle(): void {
  makeOwnFolders(places);
  writeFileSync(places.operatorKey, KEY, { mode: 0o600 });
  writeFileSync(places.anchorPin, JSON.stringify({ url: null, journals: [{ path: places.journal, recovery_epoch: "2026-12-24T00:00:00.000Z" }] }), { mode: 0o600 });
  writeFileSync(places.engines, JSON.stringify({ schema: 1, exchange: places.exchange, engines: {} }), { mode: 0o600 });
  writeFileSync(places.operatorConfig, '{ "schema": 1, "parameters": {} }', { mode: 0o600 });
  writeFileSync(places.models, '{ "schema": 1, "models": {} }', { mode: 0o600 });
}

const serveIo = async (): Promise<HookServeIo> => ({
  // The person's own files, as the real process sees them where JUNO has no account of its own.
  host: { ...ordinaryHost(), own: true },
  filesystem: systemFilesystemIo(),
  runtime: () => Promise.resolve({ cgroupDriver: "systemd", cgroupVersion: "2", rootless: true }),
  sealed: unsealedLauncher,
  anchoring: testAnchoring({ sink: new MemoryAnchorSink() }),
  engines: (await engineHosting(places.engines)).engines,
  extensions: () => Promise.resolve(null),
  stopped: () => new Promise(() => undefined),
  out: (text) => said.push(text),
  err: (text) => said.push(text),
});

const ask = async (op: string): Promise<Record<string, unknown> | null> => {
  const client = await connectService(places.apiSocket).catch(() => null);
  const answer = client === null ? null : await client.request(op);
  client?.close();
  return answer;
};

const io = (overrides: Partial<OwnServiceIo> = {}): OwnServiceIo => {
  const itself: OwnServiceIo = {
    own: true,
    places,
    answers: async () => (await ask("projects.list"))?.["ok"] === true,
    askToStop: async () => ((await ask("service.stop"))?.["result"] as { pid?: number } | undefined)?.pid ?? null,
    isRunning: () => !ended,
    launch: () => {
      ended = false;
      running = runOwnService(["run", "--background"], itself).finally(() => (ended = true));
      return Promise.resolve({ pid: process.pid });
    },
    serve: async (args) => runHookServeCli(args, await serveIo()),
    sayTo: (file) => writeFileSync(file, "the service's own words\n", { mode: 0o600 }),
    // One turn of the service's own work: it ends by itself, never by a clock.
    tick: async () => {
      await running;
    },
    stopSeconds: 5,
    logLines: 2,
    out: (text) => said.push(text),
    err: (text) => said.push(text),
    ...overrides,
  };
  return itself;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-own-"));
  places = placesIn(join(dir, "juno"));
  said = [];
  running = null;
  ended = true;
});
afterEach(async () => {
  if (!ended) await ask("service.stop");
  await running;
  rmSync(dir, { recursive: true, force: true });
});

/** `juno up`, whose every second is one more look at a service that is on its way in this same process. */
const up = (own: OwnServiceIo, words = (): string | null => (ended ? "it ended" : null)): Promise<number> =>
  runUp([], { answers: () => own.answers(), start: async () => ("pid" in (await own.launch()) ? 0 : 1), gaveUp: words, tick: () => new Promise((resolve) => void setImmediate(resolve)), record: () => undefined, now: () => new Date(), seconds: 100_000, out: () => undefined, err: (text) => said.push(text) });

describe("D-731: JUNO's service on an installation for one person", () => {
  // proves 3A.7 item 1: the service starts on the person's own trust anchor and pin, answers, stops when it is asked to
  // through its Service API, and starts again on the same journal
  it("starts, answers, stops when asked, and starts again", async () => {
    settle();
    const own = io();
    expect(await up(own), said.join("")).toBe(0);
    expect(await runOwnService(["status"], own)).toBe(0);
    expect(await runOwnService(["start"], own)).toBe(0);
    expect(await runOwnService(["stop"], own), said.join("")).toBe(0);
    expect(await running, said.join("")).toBe(0);
    expect(await runOwnService(["status"], own)).toBe(1);
    // Nothing to stop is no failure.
    expect(await runOwnService(["stop"], own)).toBe(0);
    expect(await up(own), said.join("")).toBe(0);
    expect(existsSync(`${ownServiceLog(places)}.before`)).toBe(true);
  });

  // proves D-731: a service that refuses to start is not waited for: its own words are shown
  it("says at once why a service that ended did not start", async () => {
    settle();
    rmSync(places.operatorKey);
    expect(await up(io(), () => (ended ? said.join("") : null))).toBe(1);
    expect(said.join("")).toMatch(/JUNO's service did not start[\s\S]*the trust anchor .* does not exist/);
  });

  // proves D-731, D-194: the person's own files serve as anchor and pin only while nobody else could change or replace them
  it("refuses an anchor or a pin that is a link or that others could change", async () => {
    settle();
    const own = io();
    const refused = async (): Promise<string> => {
      said.length = 0;
      expect(await runOwnService(["run"], own)).toBe(1);
      return said.join("");
    };
    if (KEEPS_MODES) {
      chmodSync(places.anchorPin, 0o666);
      expect(await refused()).toMatch(/the anchor pin .* is writable by group or others/);
      chmodSync(places.anchorPin, 0o600);
      chmodSync(places.etc, 0o777);
      expect(await refused()).toMatch(/holding the trust anchor .* is writable by group or others/);
      chmodSync(places.etc, 0o700);
      const elsewhere = join(dir, "elsewhere.pub");
      writeFileSync(elsewhere, KEY);
      rmSync(places.operatorKey);
      symlinkSync(elsewhere, places.operatorKey);
      expect(await refused()).toMatch(/the trust anchor .* is a symbolic link/);
    } else {
      rmSync(places.anchorPin);
      expect(await refused()).toMatch(/the anchor pin .* does not exist/);
    }
  });

  it("prints the last lines of what the service said", async () => {
    mkdirSync(dirname(ownServiceLog(places)), { recursive: true });
    writeFileSync(ownServiceLog(places), "one\ntwo\nthree\n");
    expect(await runOwnService(["log"], io())).toBe(0);
    expect(said.join("")).toBe("two\nthree\n");
    expect(readFileSync(ownServiceLog(places), "utf8")).toBe("one\ntwo\nthree\n");
  });

  // proves P3A-R8: where the system's own service manager keeps the service, this command starts and stops nothing
  it("does nothing on an installation with accounts of its own", async () => {
    expect(await runOwnService(["start"], io({ own: false, launch: () => Promise.reject(new Error("started")) }))).toBe(2);
    expect(said.join("")).toContain("is kept by the system");
  });
});
