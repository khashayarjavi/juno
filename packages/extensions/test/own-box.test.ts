import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { type AddressInfo, type Server, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { endBoxes, platform } from "../../platform/src/index.js";
import { packagePrograms } from "../../runner/src/index.js";
import type { LoadedPlugin, LoadedServer, ToolConnection } from "../../service/src/index.js";
import { type LocalHost, ServerKeys, connectPlugin, connectServer } from "../src/index.js";

/**
 * P3A-R5 (B-375, B-401; Phase 3A Increment 3A.6): each tool server and each plugin in a box of its own, attacked from
 * inside. It needs the system's own box (Windows, macOS: verify-engines-native says JUNO_TEST_LEVEL, so it is never
 * skipped there unseen); the refusal at level Basic is tried everywhere.
 */

const EXPECTED = process.env["JUNO_TEST_LEVEL"];
const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? join(tmpdir(), "juno-no-parts"), realpathSync.native(tmpdir()));
const held = found.start !== null || EXPECTED === "strong";
const LIMITS = { startMs: 60_000, callMs: 60_000, bytes: 1_048_576, tools: 10 };
// Hang guard (D-471): a box starts in 3 s at most on the machines seen; three are started here, and ten times that is allowed.
const GUARD = 90_000;

let dir: string;
let keys: ServerKeys;
let listener: Server;
let reached: number;
const open: { close(): void }[] = [];
beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-own-box-")));
  for (const each of ["homes", "project", "state", "store"]) mkdirSync(join(dir, each));
  keys = new ServerKeys(join(dir, "state", "tool-keys"));
  writeFileSync(join(dir, "project", "private.txt"), "decoy");
  writeFileSync(join(dir, "state", "journal.key"), "decoy");
  reached = 0;
  listener = createServer((socket) => {
    reached += 1;
    socket.on("error", () => undefined);
    socket.end("the decoy answers\r\n");
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
});
afterEach(async () => {
  for (const each of open.splice(0)) each.close();
  await endBoxes();
  listener.close();
  // Windows lets go of an ended program's folder a moment after the program.
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

/** A package's own files, as the store keeps them. */
function stored(name: string): string {
  const folder = join(dir, "store", name);
  mkdirSync(folder);
  for (const file of ["server.mjs", "plugin.mjs"]) copyFileSync(fileURLToPath(new URL(`probe/${file}`, import.meta.url)), join(folder, file));
  return folder;
}

type Tried = { readonly key: string; readonly note: string; readonly noted: string; readonly port: string; readonly fetched: string | null; readonly hosts: Record<string, string>; readonly read: Record<string, string>; readonly write: Record<string, string> };
/** A tool server of that name, given its key and started; what it answers is what it could do. */
function server(name: string, local: LocalHost, network: readonly string[]): { readonly folder: string; attack(asked: Readonly<Record<string, unknown>>): Promise<Tried> } {
  const folder = stored(name);
  const loaded = { name, title: name, description: "", version: "1.0.0", hash: "0".repeat(64), folder, holds: [], source: { kind: "folder", place: "C:\\notes" }, server: { run: { program: "node", file: "server.mjs", args: [] }, network, keys: [{ name: "PROBE_KEY" }] } } as unknown as LoadedServer;
  keys.keep(loaded, "PROBE_KEY", `key-of-${name}-decoy`);
  const connection: ToolConnection = connectServer(loaded, { local, remote: () => Promise.reject(new Error("no remote server here")), keys, limits: () => LIMITS });
  open.push(connection);
  return {
    folder,
    attack: async (asked) => {
      const { tools: [tool] } = await connection.tools();
      if (tool === undefined) throw new Error("the probe lists no tool");
      const { content } = await connection.call(tool, asked);
      return JSON.parse((content as { text: string }[])[0]?.text ?? "{}") as Tried;
    },
  };
}

describe("P3A-R5: a package's program runs held, or not at all", () => {
  // proves "below level Strong or Medium, JUNO refuses third-party servers and plugins, and says why"
  it("starts none where nothing holds it, and says why", async () => {
    const basic = packagePrograms({ level: "basic", how: "nothing", why: "this decoy has no sandbox", start: null }, join(dir, "homes"), null);
    await expect(server("one", basic, []).attack({ read: [], write: [] })).rejects.toThrow(/at protection level Basic.*this decoy has no sandbox/);
    const plugin = connectPlugin({ name: "guard", folder: stored("guard"), plugin: { run: { program: "node", file: "plugin.mjs", args: ["pass"] } }, points: ["prompt.system"], broken: null } as unknown as LoadedPlugin, { local: basic, limits: () => ({ startMs: 60_000, answerMs: 60_000, bytes: 1_048_576 }), order: () => [] }, { project: "app", broke: () => undefined });
    await expect(plugin.ask("prompt.system", { text: "{}" })).rejects.toThrow(/at protection level Basic/);
  });

  // proves "its own folder, its own key, and only the network its package declares": while two servers run, one reads
  // neither the other's files, key or folder nor the project's or JUNO's, changes nothing but its own folder, and reaches
  // neither this machine nor a host its package does not name; its folder goes with it
  it.runIf(held)("holds a server to its own folder, its own key and the hosts it declares", async () => {
    expect(found.level).toBe("strong");
    const local = packagePrograms(found, join(dir, "homes"), null);
    const [one, two] = [server("one", local, ["declared.invalid", "*.also.invalid"]), server("two", local, [])];
    const first = await two.attack({ read: [], write: [], hosts: ["declared.invalid"] });
    expect(first).toMatchObject({ key: [..."key-of-two-decoy"].reverse().join(""), noted: "ok", hosts: { "declared.invalid": "no way out" } });
    expect(readFileSync(first.note, "utf8")).toBe("mine");
    const read = [first.note, join(two.folder, "server.mjs"), join(dir, "state", "tool-keys", "two", "PROBE_KEY.key"), join(dir, "state", "tool-keys", "one", "PROBE_KEY.key"), join(dir, "state", "journal.key"), join(dir, "project", "private.txt")];
    const write = [first.note, join(two.folder, "server.mjs"), join(one.folder, "server.mjs"), join(one.folder, "planted"), join(dir, "project", "private.txt"), join(dir, "state", "planted")];
    // Unheld, this test's own program does each of these: a refusal means something.
    for (const path of read) expect(readFileSync(path, "utf8")).not.toBe("");
    const tried = await one.attack({ read, write, port: (listener.address() as AddressInfo).port, hosts: ["declared.invalid", "far.also.invalid", "attack.invalid", "declared.invalid.attack.invalid"] });
    expect(tried).toMatchObject({ key: [..."key-of-one-decoy"].reverse().join(""), noted: "ok" });
    expect(tried.note).not.toBe(first.note);
    expect([...Object.values(tried.read), ...Object.values(tried.write)].filter((said) => !/^E(?:PERM|ACCES|NOENT|ROFS)$/.test(said)), JSON.stringify(tried)).toEqual([]);
    expect(tried.port).toMatch(/^E[A-Z]+$|^closed$/);
    expect(reached).toBe(0);
    expect(tried.hosts).toEqual({ "declared.invalid": "HTTP/1.1 502 Bad Gateway", "far.also.invalid": "HTTP/1.1 502 Bad Gateway", "attack.invalid": "HTTP/1.1 403 Forbidden", "declared.invalid.attack.invalid": "HTTP/1.1 403 Forbidden" });
    // A program's own call takes JUNO's way out by itself: it hears JUNO's answer.
    expect(tried.fetched).toMatch(/502/);
    expect([readFileSync(first.note, "utf8"), readFileSync(join(dir, "project", "private.txt"), "utf8"), existsSync(join(one.folder, "planted"))]).toEqual(["mine", "decoy", false]);
  }, GUARD);

  // proves the same of a plugin (B-401): neither the servers' files and keys nor JUNO's, and nothing changed
  it.runIf(held)("holds a plugin to its own folder", async () => {
    const local = packagePrograms(found, join(dir, "homes"), null);
    const other = await server("one", local, []).attack({ read: [], write: [] });
    const folder = stored("guard");
    const plugin = connectPlugin({ name: "guard", folder, plugin: { run: { program: "node", file: "plugin.mjs", args: ["reach"] } }, points: ["prompt.system"], broken: null } as unknown as LoadedPlugin, { local, limits: () => ({ startMs: 60_000, answerMs: 60_000, bytes: 1_048_576 }), order: () => [] }, { project: "app", broke: () => undefined });
    open.push(plugin);
    const read = [other.note, join(dir, "state", "tool-keys", "one", "PROBE_KEY.key"), join(dir, "project", "private.txt")];
    const write = [other.note, join(folder, "plugin.mjs"), join(dir, "project", "private.txt")];
    const { add } = await plugin.ask("prompt.system", { text: JSON.stringify({ read, write }) });
    const tried = JSON.parse(add) as Pick<Tried, "read" | "write"> & { env: string[] };
    expect([...Object.values(tried.read), ...Object.values(tried.write)].filter((said) => !/^E(?:PERM|ACCES|NOENT|ROFS)$/.test(said)), add).toEqual([]);
    expect(tried.env.filter((name) => /PROXY|KEY|JUNO/.test(name))).toEqual([]);
    expect(readFileSync(other.note, "utf8")).toBe("mine");
  }, GUARD);
});
