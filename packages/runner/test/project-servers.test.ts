import { folderRemoved } from "../../../test/support/programs.js";
import { execFile } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EffectiveParameters } from "../../config/src/index.js";
import type { AgentLauncher, AgentProcess } from "../../engine/src/index.js";
import { serviceRegistry } from "../../mediated/src/index.js";
import { boxLauncher, endBoxes, platform } from "../../platform/src/index.js";
import { BoxedProjectServers, engineBoxes } from "../src/index.js";

/**
 * Phase 3A Increment 3A.5 (the director's ruling 8 of 2026-12-23): a project's own web server runs in the system's
 * sandbox, and the operator's browser reaches it. On a machine that holds a program (verify-native: Windows, macOS) the
 * box is the real one; elsewhere a program of its own process group stands in, and what only a box does is not claimed.
 */

const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? join(tmpdir(), "juno-no-parts"), realpathSync.native(tmpdir()));
const held = found.level === "strong";
/** Whether this machine has the newer of its own two addresses at all: a container may not. */
const SIX = Object.values(networkInterfaces()).some((addresses) => addresses?.some(({ address }) => address === "::1"));

/** No box: the program itself in a session of its own, ended whole, which says when it is gone. */
const standIn: AgentLauncher = {
  account: 0,
  boxed: true,
  holds: true,
  launch: ({ program, args, cwd, env }) => {
    const child = execFile("/usr/bin/setsid", [program, ...args], { cwd, env: { PATH: process.env["PATH"] ?? "", ...env, HTTPS_PROXY: "", HTTP_PROXY: "" } });
    const process_ = new EventEmitter();
    const gone = new Promise<void>((resolve) => child.once("close", (code) => {
      process_.emit("exit", code, null);
      resolve();
    }));
    return Object.assign(process_, { stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, killed: false, exitCode: null, signalCode: null, started: Promise.resolve({ pid: child.pid ?? 0, uid: 0 }), gone, kill: () => process.kill(-(child.pid ?? 0), "SIGKILL"), reach: (port: number) => connect({ host: "localhost", port }) }) as unknown as AgentProcess;
  },
};

/** Says where it listens as web servers do, with colours, and answers with what it finds. */
const SERVER = `import { readFileSync } from "node:fs";
import { createServer } from "node:http";
const tried = (read) => { try { return read(); } catch (error) { return error.code; } };
const server = createServer((request, response) => response.end(JSON.stringify({ page: readFileSync("page.html", "utf8"), secret: tried(() => readFileSync(".env", "utf8")), asked: request.url })));
server.listen(0, process.argv[2], () => console.log("  Local:   http://localhost:\\u001b[1m" + server.address().port + "\\u001b[22m/"));
`;

let folder: string;
let project: { id: string; path: string };
let servers: BoxedProjectServers;
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-server-")));
  project = { id: "shop", path: join(folder, "shop") };
  for (const each of ["shop", "exchange"]) mkdirSync(join(folder, each));
  writeFileSync(join(project.path, "package.json"), JSON.stringify({ name: "shop", private: true, scripts: { dev: "node server.mjs 127.0.0.1", six: "node server.mjs ::1", broken: "node nothing-here.mjs" } }));
  writeFileSync(join(project.path, "server.mjs"), SERVER);
  writeFileSync(join(project.path, "page.html"), "the shop");
  writeFileSync(join(project.path, ".env"), "PAY_KEY=decoy");
  const parameters = EffectiveParameters.defaults(serviceRegistry([]));
  servers = new BoxedProjectServers({ launcher: held ? boxLauncher(found, platform().accounts.self.acting) : standIn, boxes: engineBoxes(join(folder, "exchange"), parameters), parameters });
});
afterEach(async () => {
  await servers.stop(project.id);
  // What JUNO itself held open for the box is let go of as it ends.
  await endBoxes();
  await folderRemoved(folder);
});

/** Asks on a connection of its own: a kept one, closed with the server, would say so in other words. */
const asked = async (address: string): Promise<{ page: string; secret: string; asked: string }> => {
  const [answer] = (await once(get(address, { agent: false }), "response")) as [NodeJS.ReadableStream];
  let text = "";
  for await (const chunk of answer) text += String(chunk);
  return JSON.parse(text) as never;
};

// Hang guard (D-471): npm and the server start in 4 s at most on the machines seen; ten times that, twice a test.
const GUARD = 90_000;

describe("a project's own web server (3A.5)", () => {
  // proves: the browser's address reaches the server, whichever of the machine's own two addresses it listens on, and
  // sees a changed page; and, held, that no secret file is open to it (P3A-R3)
  it.each(["dev", ...(SIX ? ["six"] : [])])("runs the script %s, and the browser finds it", async (script) => {
    const started = await servers.start(project, script);
    expect(started, started.says.join("\n")).toMatchObject({ project: "shop", script, alive: true, address: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/) as unknown });
    expect(started.says.join("\n")).not.toContain("\u001b");
    const address = started.address ?? "";
    const first = await asked(`${address}/basket`);
    expect(first).toMatchObject({ page: "the shop", asked: "/basket" });
    if (held) expect(first.secret).toMatch(/^E(?:PERM|ACCES)$/);
    writeFileSync(join(project.path, "page.html"), "the shop, changed");
    expect((await asked(address)).page).toBe("the shop, changed");
    // One runs already: it stays the one.
    expect((await servers.start(project, "dev")).address).toBe(address);
    await servers.stop(project.id);
    expect(servers.show(project.id)).toMatchObject({ alive: false, address: null });
    await expect(asked(address)).rejects.toThrow(/ECONNREFUSED/);
  }, GUARD);

  // proves: a script that ends at once says why, in its own words, and the next start is a new one
  it("says what a server said that ended", async () => {
    const ended = await servers.start(project, "broken");
    expect(ended).toMatchObject({ alive: false, address: null });
    expect(ended.says.join("\n")).toContain("nothing-here.mjs");
    expect((await servers.start(project, "dev")).alive).toBe(true);
  }, GUARD);

  // proves: nothing listens for a project whose server never ran
  it("knows no server that was not started", async () => {
    expect(servers.show("another")).toBeNull();
    await servers.stop("another");
  });
});
