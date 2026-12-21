import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ApprovalPaths, SETTINGS_REFUSED, approvalState, runApprovalCli } from "../src/approval-cli.js";

/** The director's ruling of 2026-12-22, item 1 (D-584): `juno approval`, what JUNO Setup reads the setting through. */

let dir: string;
let paths: ApprovalPaths;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-approval-cli-"));
  paths = { config: join(dir, "operator.jsonc"), engines: join(dir, "engines.jsonc"), anchor: join(dir, "operator.pub") };
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function approval(args: readonly string[] = ["--json"]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await runApprovalCli(args, { out: (text) => (out += text), err: (text) => (err += text), state: () => approvalState(paths) });
  return { code, out, err };
}

describe("juno approval (D-584, D-586)", () => {
  it("says auto and no method on a PC JUNO Setup has not set up", async () => {
    expect(await approval()).toEqual({ code: 0, out: '{"setting":"auto","now":null}\n', err: "" });
    expect((await approval([])).out).toContain("run JUNO Setup");
    expect((await approval(["set"])).code).toBe(2);
  });

  it("reads approval.method from the operator's settings, beside his other parameters, and the current method from the anchor", async () => {
    writeFileSync(paths.config, '{ "schema": 1, "parameters": { "approval.method": "device", "project.grant.days": 60 } }');
    writeFileSync(paths.anchor, "ssh-ed25519 AAAA operator\nssh-rsa BBBB JUNO Windows Hello\n");
    expect(JSON.parse((await approval()).out)).toEqual({ setting: "device", now: "hello" });
  });

  it("refuses settings the service would refuse, with an exit code of its own", async () => {
    writeFileSync(paths.config, '{ "schema": 1, "parameters": { "approval.method": "face" } }');
    const refused = await approval();
    expect(refused.code).toBe(SETTINGS_REFUSED);
    expect(refused.err).toContain("approval.method");
    expect(refused.out).toBe("");
  });
});
