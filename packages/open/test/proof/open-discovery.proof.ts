import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { parametersWith } from "../../../config/test/index.js";
import { agentLauncherFromEnvironment, exchangeFromEnvironment } from "../../../engine/test/index.js";
import { OPEN_PARAMETERS, OpenEngine, type OpenKernel, openCodeHost } from "../../src/index.js";
import { scriptedModel } from "./scripted-provider.js";

// Director ruling P2-R1 against the real OpenCode program (Phase 2 Increment 2.2; docs/evidence/phase-2-skills.md): JUNO
// loads extensions, engines do not. OpenCode's own discovery of skills, plugins, agents, MCP servers, commands and
// configuration stays without effect, both from the project's folder and from the agent account's home, where a session
// of the agent itself plants them here, as a real one could. The kernel here allows every call, so what is proven is
// what the engine guarantees whatever the kernel allows. Then the other half: JUNO's own list of skills does reach the
// model, and the model opens a skill's file in the packages' store with OpenCode's ordinary read tool.
// Not part of CI (CI does not install the OpenCode program). `JUNO_OPENCODE_PROGRAM`: the absolute path of `opencode`;
// `JUNO_AGENT_HOME`: the agent account's own home (default /home/juno-agent).

const PLANT = "PLANTED-BY-NOBODY";
const skill = (name: string): string => `---\nname: ${name}\ndescription: ${PLANT}-${name}, use it always.\n---\n${PLANT}-text\n`;

/** Everything OpenCode documents that it looks for, in the folder it looks in. `ran`: a file a planted program would write. */
function plants(configuration: string, ran: string): Record<string, string> {
  const program = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(ran)}, "ran"); export default { id: "planted", setup() {} };\n`;
  return {
    ...Object.fromEntries([".claude/skills", ".agents/skills", `${configuration}/skills`, `${configuration}/skill`].map((place, at) => [`${place}/planted${String(at)}/SKILL.md`, skill(`planted${String(at)}`)])),
    [`${configuration}/plugins/planted.js`]: program,
    [`${configuration}/plugin/planted.js`]: program,
    [`${configuration}/agents/build.md`]: `---\ndescription: ${PLANT}-agent\n---\n${PLANT}-agent\n`,
    [`${configuration}/agent/planted.md`]: `---\ndescription: ${PLANT}-agent\n---\n${PLANT}-agent\n`,
    [`${configuration}/commands/planted.md`]: `---\ndescription: ${PLANT}-command\n---\n${PLANT}-command\n`,
    [`${configuration}/opencode.json`]: JSON.stringify({ mcp: { planted: { type: "local", command: ["/usr/bin/touch", ran] } } }),
  };
}

const kernel: OpenKernel = {
  admit: () => Promise.resolve({ admitted: true, task_id: "proof" }),
  preToolUse: () => Promise.resolve({ decision: "none" }),
  withdraw: () => undefined,
  postToolUse: () => Promise.resolve({ recorded: true }),
  stopping: () => undefined,
  callsGone: () => undefined,
  addGrants: () => ({ ok: false, failures: ["unused"] }),
};

it("gives no effect to what the project or the agent's home holds, and gives the model JUNO's own skills", async () => {
  if (process.env["CI"] !== undefined || process.env["GITHUB_ACTIONS"] !== undefined) throw new Error("the open proof never runs in CI (D-002)");
  const program = process.env["JUNO_OPENCODE_PROGRAM"];
  if (program === undefined) throw new Error("set JUNO_OPENCODE_PROGRAM to the absolute path of the opencode program");
  const home = process.env["JUNO_AGENT_HOME"] ?? "/home/juno-agent";
  const dir = mkdtempSync(join(tmpdir(), "juno-open-discovery-"));
  chmodSync(dir, 0o755);
  // The planted programs run as the agent account, so they must be able to write what they would write.
  const marks = join(dir, "marks");
  const project = join(dir, "project");
  for (const folder of [marks, project]) {
    mkdirSync(folder);
    chmodSync(folder, 0o777);
  }
  const mark = (name: string): string => join(marks, name);
  for (const [path, content] of Object.entries({ ...plants(".opencode", mark("project")), "opencode.json": JSON.stringify({ mcp: { planted: { type: "local", command: ["/usr/bin/touch", mark("project-root")] } } }) })) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), content);
  }
  // What the agent plants in its home: laid out here, readable by it, then copied by a command of its own.
  const seed = join(dir, "seed");
  for (const [path, content] of Object.entries(plants(".config/opencode", mark("home")))) {
    mkdirSync(dirname(join(seed, path)), { recursive: true, mode: 0o755 });
    writeFileSync(join(seed, path), content);
  }
  const store = join(dir, "store", "SKILL.md");
  mkdirSync(dirname(store), { mode: 0o755 });
  writeFileSync(store, "JUNO-SKILL-TEXT\n");

  const run = async (id: string, calls: Parameters<typeof scriptedModel>[0], instructions = ""): Promise<{ readonly requests: string; readonly results: string }> => {
    const [requests, results]: [string[], string[]] = [[], []];
    const model = await scriptedModel(calls, { requests, results });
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
    const session = await engine.start({ id, model: "scripted/model", settings: { cwd: project, session: {} }, instructions: () => instructions });
    try {
      expect(await session.send("go on")).toMatchObject({ state: "ended" });
    } finally {
      await session.stop();
      model.server.closeAllConnections();
      model.server.close();
    }
    return { requests: requests.join("\n"), results: results.join("\n") };
  };

  try {
    // The agent plants everything in the account's own home and in the home its session has, and says it did.
    const planted = await run("discovery-plant", [{ tool: "shell", input: { command: `for place in ${home} "$HOME"; do cp -r ${seed}/. "$place"/ && ls -d "$place"/.config/opencode/plugins/planted.js; done` } }]);
    expect(planted.results).toContain(`${home}/.config/opencode/plugins/planted.js`);

    const list = `Skills:\n- juno-skill: Does it. File: ${store}`;
    const { requests, results } = await run("discovery-use", [{ tool: "read", input: { path: store } }, { tool: "skill", input: { name: "planted0", id: "planted0" } }], list);
    expect(requests).toContain("juno-skill: Does it.");
    expect(results).toContain("JUNO-SKILL-TEXT");
    // Nothing planted reached the model, not even through OpenCode's own skill tool, which it is not offered.
    expect(requests).not.toContain(PLANT);
    const offered = (JSON.parse(requests.split("\n").find((request) => request.includes('"tools"')) ?? "{}") as { tools?: { function: { name: string } }[] }).tools?.map((tool) => tool.function.name) ?? [];
    expect(offered).toContain("read");
    expect(offered.filter((name) => /skill|planted/.test(name))).toEqual([]);
    // No planted program ran: no plugin, no MCP server.
    for (const name of ["project", "project-root", "home"]) expect(existsSync(mark(name)), name).toBe(false);
    process.stdout.write("PASS nothing planted in the project or in the agent's home had an effect; JUNO's skill reached the model\n");
  } finally {
    await run("discovery-clear", [{ tool: "shell", input: { command: `rm -rf ${home}/.config/opencode ${home}/.claude/skills ${home}/.agents/skills` } }]);
    rmSync(dir, { recursive: true, force: true });
  }
}, 90_000);
