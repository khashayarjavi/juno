import { execFile } from "node:child_process";
import { chmodSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { parametersWith } from "../../../config/test/index.js";
import { agentLauncherFromEnvironment, exchangeFromEnvironment } from "../../../engine/test/index.js";
import { scriptedModel } from "./scripted-provider.js";
import { OPEN_HIDDEN_VARIABLES, OPEN_PARAMETERS, OpenEngine, type OpenKernel, openCodeHost } from "../../src/index.js";

// Engine `open`'s own guards against the real OpenCode program (Phase 0 Increment 0.5, review round 1; D-504, D-505;
// docs/evidence/phase-0-open.md). The kernel here allows every call, so what is proven is what the engine and its
// governor plugin guarantee whatever the kernel allows:
//   - D-504: a command OpenCode moves to the background (here, at a 200 ms timeout the model names) is stopped: it
//     waits on a named pipe and would write a file once a line arrives; after the session's input has ended, nothing
//     reads the pipe any more (opening it to write fails with ENXIO), so the file can never be written. No clock wait
//     (D-465): the proof asks the system whether the command still runs;
//   - D-505: a command's environment holds neither OpenCode's server password, nor its configuration (which holds the
//     channel's token), nor the provider's key.
// A scripted model on the loopback address plays the calls; no provider, no key, no network beyond this machine. Not
// part of CI (CI does not install the OpenCode program). `JUNO_OPENCODE_PROGRAM`: the absolute path of `opencode`.

const PROVIDER_KEY = "proof-provider-key-value";

it("stops a command moved to the background, and hides the secrets from every command", async () => {
  if (process.env["CI"] !== undefined || process.env["GITHUB_ACTIONS"] !== undefined) throw new Error("the open proof never runs in CI (D-002)");
  const program = process.env["JUNO_OPENCODE_PROGRAM"];
  if (program === undefined) throw new Error("set JUNO_OPENCODE_PROGRAM to the absolute path of the opencode program");
  const dir = mkdtempSync(join(tmpdir(), "juno-open-safety-"));
  const project = join(dir, "project");
  // OpenCode runs as the agent account (D-511): the project is one that account may work in.
  chmodSync(dir, 0o755);
  mkdirSync(project, { mode: 0o777 });
  chmodSync(project, 0o777);
  const late = join(project, "late.txt");
  const pipe = join(project, "gate.fifo");
  await promisify(execFile)("mkfifo", [pipe]);
  const results: string[] = [];
  const model = await scriptedModel([
    { tool: "shell", input: { command: `read line < ${pipe}; echo late > ${late}`, timeout: 200 } },
    { tool: "shell", input: { command: "env" } },
  ], { results });
  const recorded: unknown[] = [];
  // A kernel that allows every call: the guards proven here are the engine's own.
  const kernel: OpenKernel = {
    admit: () => Promise.resolve({ admitted: true, task_id: "proof" }),
    preToolUse: () => Promise.resolve({ decision: "none" }),
    stopping: () => undefined,
    callsGone: () => undefined,
    withdraw: () => undefined,
    postToolUse: (input) => {
      recorded.push(input);
      return Promise.resolve({ recorded: true });
    },
    addGrants: () => ({ ok: false, failures: ["unused"] }),
  };
  const engine = new OpenEngine({
    host: openCodeHost(agentLauncherFromEnvironment()),
    program,
    kernel,
    journal: { observeEntries: () => () => undefined },
    parameters: parametersWith(OPEN_PARAMETERS),
    providers: { scripted: { name: "Scripted", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: model.url, apiKey: "{env:PROOF_KEY}" }, models: { model: { name: "Scripted model" } } } },
    exchangeFolder: exchangeFromEnvironment(),
    environment: { PROOF_KEY: PROVIDER_KEY },
  });
  const session = await engine.start({ id: "safety-proof", model: "scripted/model", settings: { cwd: project, session: {} } });
  try {
    expect(await session.send("prove the guards")).toMatchObject({ state: "ended" });
    // The first command's result came while it still ran (OpenCode moved it to the background), and it was stopped:
    // nothing reads its pipe any more, so its file can never be written.
    expect(JSON.stringify(recorded[0])).toMatch(/moved to the background/);
    let opened: number | null = null;
    try {
      opened = openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK);
    } catch (error: unknown) {
      expect((error as NodeJS.ErrnoException).code).toBe("ENXIO");
    } finally {
      if (opened !== null) closeSync(opened);
    }
    expect(opened).toBeNull();
    expect(existsSync(late)).toBe(false);
    // The second command printed its environment back to the model: no secret of OpenCode's, JUNO's or the provider's.
    const printed = results.find((result) => result.includes("PATH="));
    expect(printed).toBeDefined();
    for (const name of OPEN_HIDDEN_VARIABLES) expect(printed).not.toContain(`${name}=`);
    expect(printed).not.toContain("PROOF_KEY=");
    expect(printed).not.toContain(PROVIDER_KEY);
    process.stdout.write(`PASS the background command was stopped; the environment shown to the model holds no secret\n`);
  } finally {
    await session.stop();
    model.server.closeAllConnections();
    model.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
