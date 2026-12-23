import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parametersWith } from "../../../config/test/index.js";
import { agentLauncherFromEnvironment, exchangeFromEnvironment } from "../../../engine/test/index.js";
import { handbook } from "../../../runner/test/index.js";
import { OPEN_PARAMETERS, OpenEngine, type OpenKernel, openCodeHost } from "../../src/index.js";
import { scriptedModel } from "./scripted-provider.js";

// Phase 2 Increment 2.6 item 2 against the real OpenCode program (docs/evidence/phase-2-systems.md): a reference document
// of over 24,000 words that JUNO puts in the standing instructions during a session reaches the model whole, every
// word in its place, and stays there on the next turn. The engine's part only: JUNO's own part is proven by the acceptance.
// Not part of CI (CI does not install the OpenCode program). `JUNO_OPENCODE_PROGRAM`: the absolute path of `opencode`.

const kernel: OpenKernel = {
  admit: () => Promise.resolve({ admitted: true, task_id: "proof" }),
  preToolUse: () => Promise.resolve({ decision: "none" }),
  withdraw: () => undefined,
  postToolUse: () => Promise.resolve({ recorded: true }),
  stopping: () => undefined,
  callsGone: () => undefined,
  addGrants: () => ({ ok: false, failures: ["unused"] }),
};

it("gives the model a large document whole when the standing instructions get it in the middle of a session", async () => {
  if (process.env["CI"] !== undefined || process.env["GITHUB_ACTIONS"] !== undefined) throw new Error("the open proof never runs in CI (D-002)");
  const program = process.env["JUNO_OPENCODE_PROGRAM"];
  if (program === undefined) throw new Error("set JUNO_OPENCODE_PROGRAM to the absolute path of the opencode program");
  const project = mkdtempSync(join(tmpdir(), "juno-open-documents-"));
  chmodSync(project, 0o777);
  const requests: string[] = [];
  const model = await scriptedModel([], { requests });
  let instructions = "The handbook is there.";
  const engine = new OpenEngine({
    host: openCodeHost(agentLauncherFromEnvironment()),
    program,
    kernel,
    journal: { observeEntries: () => () => undefined },
    parameters: parametersWith(OPEN_PARAMETERS),
    providers: { scripted: { name: "Scripted", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: model.url, apiKey: "{env:PROOF_KEY}" }, models: { model: { name: "Scripted model" } } } },
    exchangeFolder: exchangeFromEnvironment(),
    environment: { PROOF_KEY: "not-a-real-key" },
  });
  const session = await engine.start({ id: "documents", model: "scripted/model", settings: { cwd: project, session: {} }, instructions: () => instructions });
  /** The words of every message the model is sent in the turn. */
  const turn = async (): Promise<string[]> => {
    const before = requests.length;
    expect(await session.send("go on")).toMatchObject({ state: "ended" });
    return requests.slice(before).map((request) => {
      const { messages = [] } = JSON.parse(request) as { messages?: { content: unknown }[] };
      return messages.map(({ content }) => (typeof content === "string" ? content : ((content ?? []) as { text?: string }[]).map(({ text }) => text ?? "").join("\n"))).join("\n");
    });
  };
  try {
    expect((await turn()).join("")).not.toContain("The last rule");
    const text = handbook("first edition");
    instructions = `The handbook is here:\n${text}\nThe end.`;
    // OpenCode 2.5.1 tells the model a change of the instructions in a message of its own, where it writes `&`, `<` and `>`
    // as `&amp;`, `&lt;` and `&gt;` (B-417). So the whole text is there, and those three signs are written its way.
    const written = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    for (const at of ["the turn it is given", "the turn after"]) expect((await turn()).some((words) => words.includes(written)), at).toBe(true);
    process.stdout.write(`PASS a document of ${String(text.length)} characters reached the model whole, twice\n`);
  } finally {
    await session.stop();
    model.server.closeAllConnections();
    model.server.close();
    rmSync(project, { recursive: true, force: true });
  }
}, 90_000);
