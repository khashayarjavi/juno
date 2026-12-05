import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dockerSealedLauncher } from "../src/index.js";

/**
 * Operator ruling D-383 (from D-381): JUNO reports a sealed container killed only once the container runtime confirms
 * it no longer exists, within a bounded wait; if it cannot confirm, it reports the kill as unconfirmed and refuses to go
 * on as if the container were gone. Proven here against a stand-in runtime whose answers the test controls; the real
 * runtime is proven by `test/containers/sealed-copy.test.ts`.
 */

let dir: string;
let docker: string;

/** A stand-in for the container runtime: `run` lasts until `kill`; `ps` lists the container until the test says it is gone. */
const STAND_IN = `#!${process.execPath}
const fs = require("node:fs"); const path = require("node:path");
const dir = path.dirname(process.argv[1]);
const [command] = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls"), process.argv.slice(2).join(" ") + "\\n");
if (command === "run") {
  const started = Date.now();
  const wait = () => { if (fs.existsSync(path.join(dir, "killed")) || Date.now() - started > 10000) process.exit(137); setTimeout(wait, 20); };
  wait();
} else if (command === "kill") {
  fs.writeFileSync(path.join(dir, "killed"), "");
} else if (command === "ps") {
  process.stdout.write(fs.existsSync(path.join(dir, "gone")) ? "" : "0123456789ab\\n");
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

describe("D-383: a sealed container is reported killed only when the runtime confirms it is gone", () => {
  // proves D-231, D-383: a container killed past its limit is reported killed once the runtime lists it no more
  it("reports the kill once the runtime confirms the container no longer exists", async () => {
    writeFileSync(join(dir, "gone"), "");
    const launch = dockerSealedLauncher({ rootless: false, docker, timeoutMs: 100, confirmMs: 2_000, program: "0" });
    const result = await launch(request);
    expect(result).toMatchObject({ exitCode: null, stdout: "" });
    expect(result.stderr).toContain("was killed; the container runtime confirmed it no longer exists");
  });

  // proves D-383: when the runtime does not confirm within the bounded wait, the kill is reported unconfirmed (never
  // "killed"), and the launcher refuses every later run until the runtime confirms the container gone; then it runs
  it("reports an unconfirmed kill as such, and refuses to go on until the runtime confirms it", async () => {
    const launch = dockerSealedLauncher({ rootless: false, docker, timeoutMs: 100, confirmMs: 600, program: "0" });
    const started = Date.now();
    const result = await launch(request);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result).toMatchObject({ exitCode: null, stdout: "" });
    expect(result.stderr).toContain("the kill is unconfirmed");
    expect(result.stderr).not.toContain("was killed");
    // Not gone: nothing else runs.
    rmSync(join(dir, "killed"));
    await expect(launch(request)).rejects.toThrow(/not confirmed gone by the container runtime, so no other sealed run starts/);
    expect(existsSync(join(dir, "killed"))).toBe(false);
    // Confirmed gone: the next run goes ahead (and, past its limit, is killed and confirmed).
    writeFileSync(join(dir, "gone"), "");
    expect((await launch(request)).stderr).toContain("was killed; the container runtime confirmed it no longer exists");
  });
});
