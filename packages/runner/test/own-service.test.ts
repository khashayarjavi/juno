import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
import { keptKeyLine, signKept } from "../src/kept-key.js";
import { type DeskIo, type Talk, ownDesk, projectNameOf, typedPath } from "../src/own-desk.js";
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
  runUp([], { answers: () => own.answers(), start: async () => ("pid" in (await own.launch()) ? 0 : 1), gaveUp: words, tick: () => new Promise((resolve) => void setImmediate(resolve)), seconds: 100_000, out: () => undefined, err: (text) => said.push(text) });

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

describe("D-732: the person adds and approves in JUNO's own window", () => {
  const words: string[] = [];
  /** Where projects may lie: anywhere, but in the one workspace where JUNO has accounts of its own (P3A-R8). */
  const lies = (): string => (platform().accounts.separate ? places.workspace : dir);
  /** JUNO's window, with the person's lines. */
  const window = (...lines: string[]): Talk => ({ say: (line) => words.push(line), answer: () => Promise.resolve(lines.shift() ?? null) });
  const desk = (overrides: Partial<DeskIo> = {}) => ownDesk({ connect: () => connectService(places.apiSocket), sign: (method, bytes) => (expect(method).toBe("kept"), Promise.resolve({ signature: signKept(places, bytes) })), take: (kind, place) => Promise.resolve(`u-${kind}-${basename(place)}`), backslashParts: platform().system === "Windows", home: dir, cwd: lies(), ...overrides });
  const going = new AbortController().signal;
  const projects = async (): Promise<{ id: string; path: string; trust: string }[]> => (await ask("projects.list"))?.["result"] as never;
  beforeEach(async () => {
    words.length = 0;
    settle();
    writeFileSync(places.operatorKey, `${keptKeyLine(places)}\n`, { mode: 0o600 });
    // Set up again, the key stays the one that is there.
    expect(readFileSync(places.operatorKey, "utf8")).toBe(`${keptKeyLine(places)}\n`);
    for (const folder of ["My shop", "elsewhere/my-shop"]) mkdirSync(join(lies(), folder), { recursive: true });
    expect(await up(io()), said.join("")).toBe(0);
  });

  // proves 3A.7 (P3A-R3) and D-732: a project is added where it lies, from a dragged path with a space in it, and only
  // after his yes to the grant's own words; the service verified the signature
  it("adds a project where it lies, after his yes", async () => {
    const real = realpathSync.native(join(lies(), "My shop"));
    expect(await desk()({ action: "add" }, going, window(join(dir, "nowhere"), `'${join(lies(), "My shop")}'`, "9", "2", "yes"))).toEqual({ status: "done", text: expect.stringContaining("Project my-shop is in JUNO") as unknown, project: "my-shop", upload: null });
    expect(words.join("\n")).toContain("There is no folder at");
    expect(words.join("\n")).toContain("What you approve:");
    expect(words.join("\n")).toContain("your yes in JUNO's own window");
    const [added] = await projects();
    expect(added).toMatchObject({ id: "my-shop", path: real });
    // The same folder again is the same project; another folder of that name gets a name of its own.
    expect((await desk()({ action: "add" }, going, window(real))).project).toBe("my-shop");
    expect((await desk()({ action: "add" }, going, window(join(lies(), "elsewhere", "my-shop"), "1", "yes"))).project).toBe("my-shop-2");
    expect((await desk()({ action: "trust", project: "my-shop", level: "read" }, going, window("yes"))).status).toBe("done");
    expect((await projects()).find(({ id }) => id === "my-shop")?.trust).toBe("read");
  });

  // proves D-732: anything but his yes signs and changes nothing, and so does a key that did not sign for him
  it("changes nothing without his yes", async () => {
    const shop = join(lies(), "My shop");
    const never = { sign: () => Promise.reject(new Error("signed")) };
    for (const lines of [[], [""], [shop, ""], [shop, "1", ""], [shop, "1", "y"], [shop, "1", "no"]]) expect(await desk(never)({ action: "add" }, going, window(...lines))).toMatchObject({ status: "cancelled", project: null });
    expect(await desk({ sign: () => Promise.resolve({ declined: true }) })({ action: "add" }, going, window(shop, "1", "yes"))).toMatchObject({ status: "cancelled" });
    expect(await desk({ sign: () => Promise.resolve({ signature: "AAAA" }) })({ action: "add" }, going, window(shop, "1", "yes"))).toMatchObject({ status: "problem" });
    expect(await projects()).toEqual([]);
  });

  it("takes a picked folder or zip file, and says there is nothing to send back", async () => {
    writeFileSync(join(dir, "skill.zip"), "zip");
    expect(await desk()({ action: "install", kind: "folder" }, going, window(join(dir, "skill.zip"), "My shop"))).toMatchObject({ status: "done", upload: "u-folder-My shop" });
    expect(await desk()({ action: "install", kind: "zip" }, going, window(join(dir, "skill.zip")))).toMatchObject({ status: "done", upload: "u-zip-skill.zip" });
    expect(await desk()({ action: "sendback", project: "shop" }, going, window())).toMatchObject({ status: "done", project: null });
  });

  // proves D-413: a project's name comes from its folder's name, whatever that is, on either system
  it.each([["/x/My App", "my-app"], ["C:\\x\\My App\\", "my-app"], ["/x/9 Lives", "p-9-lives"], ["/x/\u0641\u0631\u0648\u0634\u06af\u0627\u0647", "p-project"]])("names the project in %s", (folder, name) => {
    expect(projectNameOf(folder)).toBe(name);
  });

  // proves D-732: a path as each system's window writes a dragged one
  it("reads a dragged path", () => {
    const unix = { backslashParts: false, home: "/home/me", cwd: "/here" };
    if (platform().system !== "Windows") {
      expect(typedPath("/a/My\\ shop\\ \\(1\\) ", unix)).toBe("/a/My shop (1)");
      expect(typedPath("'/a/it'\\''s'", unix)).toBe("/a/it's");
      expect(typedPath("~/shop", unix)).toBe("/home/me/shop");
      expect(typedPath("shop", unix)).toBe("/here/shop");
    } else {
      const windows = { backslashParts: true, home: "C:\\Users\\me", cwd: "C:\\here" };
      expect(typedPath('"C:\\a\\My shop"', windows)).toBe("C:\\a\\My shop");
      expect(typedPath("& 'C:\\a\\My shop'", windows)).toBe("C:\\a\\My shop");
      expect(typedPath("~\\shop", windows)).toBe("C:\\Users\\me\\shop");
    }
  });
});
