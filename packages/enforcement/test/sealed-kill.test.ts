import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SEALED_KILLED_PREFIX, dockerSealedLauncher } from "../src/index.js";

/**
 * Operator ruling D-383 (from D-381), D-386 (round 6 of PR #80): JUNO reports a sealed container killed only once the
 * container runtime confirms it no longer exists, within a bounded wait; if it cannot confirm, it reports the kill as
 * unconfirmed and refuses to go on as if the container were gone, in every process, since the runtime itself holds the
 * record (the container is renamed `juno-sealed-killed-…` before it is killed). Proven here against a stand-in runtime
 * whose answers the test controls; the real runtime is proven by `test/containers/sealed-copy.test.ts`.
 */

let dir: string;
let docker: string;

/**
 * A stand-in for the container runtime. It keeps its containers by name in a file: `run` adds one and lasts until it is
 * killed; `rename` renames one; `kill` ends it and removes it, unless the test made the runtime keep it (`sticky`); `ps
 * -a --filter name=X --format …` lists the names that contain X.
 */
const STAND_IN = `#!${process.execPath}
const fs = require("node:fs"); const path = require("node:path");
const dir = path.dirname(process.argv[1]);
const file = path.join(dir, "containers.json");
const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : []);
const save = (names) => fs.writeFileSync(file, JSON.stringify(names));
const args = process.argv.slice(2);
const [command] = args;
if (command === "run") {
  const name = args[args.indexOf("--name") + 1];
  save([...load(), name]);
  const parent = process.ppid;
  const wait = () => { if (fs.existsSync(path.join(dir, "killed")) || process.ppid !== parent) process.exit(137); setTimeout(wait, 20); };
  wait();
} else if (command === "rename") {
  if (fs.existsSync(path.join(dir, "norename"))) process.exit(1);
  save(load().map((name) => (name === args[1] ? args[2] : name)));
} else if (command === "kill") {
  if (fs.existsSync(path.join(dir, "killrefused"))) process.exit(1);
  fs.writeFileSync(path.join(dir, "killed"), "");
  if (!fs.existsSync(path.join(dir, "sticky"))) save(load().filter((name) => name !== args[1]));
} else if (command === "ps") {
  const filter = args[args.indexOf("--filter") + 1].replace(/^name=/, "");
  process.stdout.write(load().filter((name) => name.includes(filter)).map((name) => name + "\\n").join(""));
}
`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-sealed-kill-"));
  docker = join(dir, "docker");
  writeFileSync(docker, STAND_IN);
  chmodSync(docker, 0o755);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const request = { op: "restore" as const, workspace: "/work", root: "/work/project", dev: "1", ino: "1", input: "{}" };
const containers = (): string[] => JSON.parse(readFileSync(join(dir, "containers.json"), "utf8")) as string[];
/** A launcher as a new process would make it: nothing remembered. */
const launcher = (confirmMs = 2_000): ReturnType<typeof dockerSealedLauncher> => dockerSealedLauncher({ rootless: false, docker, timeoutMs: 100, confirmMs, program: "0" });

describe("D-383, D-386: a sealed container is reported killed only when the runtime confirms it is gone", () => {
  // proves D-231, D-383: a container killed past its limit is renamed, killed, and reported killed once the runtime lists
  // it no more
  it("reports the kill once the runtime confirms the container no longer exists", async () => {
    const result = await launcher()(request);
    expect(result).toMatchObject({ exitCode: null, stdout: "" });
    expect(result.stderr).toContain("was killed; the container runtime confirmed it no longer exists");
    expect(containers()).toEqual([]);
  });

  // proves D-383, D-386: when the runtime does not confirm within the bounded wait, the kill is reported unconfirmed
  // (never "killed"), the container is left under the killed prefix, and every launcher, a new process's included,
  // refuses to run until the runtime confirms it gone; then it runs again
  it("reports an unconfirmed kill as such, and refuses to go on, in any process, until the runtime confirms it", async () => {
    writeFileSync(join(dir, "sticky"), "");
    // The runtime never confirms (the container stays listed for good): an answer at all is the bounded wait ending, on
    // any machine (D-465), and the container is still listed when it comes.
    const result = await launcher(600)(request);
    expect(result).toMatchObject({ exitCode: null, stdout: "" });
    expect(result.stderr).toContain("the kill is unconfirmed");
    expect(result.stderr).not.toContain("was killed");
    expect(containers()).toEqual([expect.stringMatching(new RegExp(`^${SEALED_KILLED_PREFIX}[0-9a-f]{16}$`))]);
    // A new process (a new launcher, nothing remembered) refuses: the runtime holds the record.
    rmSync(join(dir, "killed"));
    await expect(launcher()(request)).rejects.toThrow(/not confirmed gone by the container runtime \(juno-sealed-killed-[0-9a-f]{16}\), so no sealed run starts/);
    expect(containers()).toHaveLength(1);
    // Confirmed gone: the next run goes ahead (and, past its limit, is killed and confirmed).
    rmSync(join(dir, "sticky"));
    writeFileSync(join(dir, "containers.json"), "[]");
    expect((await launcher()(request)).stderr).toContain("was killed; the container runtime confirmed it no longer exists");
  });

  // proves D-383, D-387: when the runtime refuses the kill and the container goes on, JUNO waits a bounded time only (not
  // until the container ends by itself), reports the kill refused and unconfirmed (never "killed"), and runs nothing more
  it("waits a bounded time when the runtime refuses the kill, and never reports it killed", async () => {
    writeFileSync(join(dir, "killrefused"), "");
    // The container never ends by itself (the stand-in runs until killed, and the kill is refused): an answer at all is
    // the bounded wait ending, not the container's end, on any machine (D-465).
    const result = await launcher(600)(request);
    expect(containers()).toHaveLength(1);
    expect(result).toMatchObject({ exitCode: null, stdout: "" });
    expect(result.stderr).toContain("the container runtime refused the kill");
    expect(result.stderr).toContain("the kill is unconfirmed");
    expect(result.stderr).not.toContain("was killed");
    await expect(launcher()(request)).rejects.toThrow(/so no sealed run starts/);
  });

  // proves D-383, D-386: a container that could not be renamed and whose end the runtime does not confirm is remembered
  // by the launcher that gave up on it, which refuses to run until the runtime confirms it gone (the residual case D-386
  // records: a launcher in another process cannot see it)
  it("refuses, in the launcher that gave up on it, while a container it could not rename is not confirmed gone", async () => {
    writeFileSync(join(dir, "sticky"), "");
    writeFileSync(join(dir, "norename"), "");
    const launch = launcher(600);
    expect((await launch(request)).stderr).toContain("the kill is unconfirmed");
    rmSync(join(dir, "killed"));
    await expect(launch(request)).rejects.toThrow(/juno-sealed-[0-9a-f]{16}\), so no sealed run starts/);
    rmSync(join(dir, "sticky"));
    writeFileSync(join(dir, "containers.json"), "[]");
    expect((await launch(request)).stderr).toContain("was killed; the container runtime confirmed it no longer exists");
  });
});
