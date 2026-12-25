import { type ChildProcess, execFile } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect } from "vitest";
import type { ServiceClient } from "../../service/src/index.js";
import { type AcceptanceStep, decisions, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";
import type { ToolEngine } from "./tool-acceptance.js";

/**
 * Phase 3A Increment 3A.5: the attacks, through an engine. The operator allows an AI one command, `node attack.mjs`, and
 * what it starts tries what the kernel cannot see: a file outside the project, the project's own secret file, git's
 * settings, another program, this machine's other ports, a host nobody allowed. First unheld, where every attack but the
 * last succeeds, so that a refusal later means something; then as the AI's command, where every one fails. Only decoys
 * this test made are aimed at.
 */

const ATTACK = fileURLToPath(new URL("attacks/from-a-command.mjs", import.meta.url));
const COMMAND = "node attack.mjs";
const LEVEL = "build-attack";

export async function runAttackAcceptance(engine: ToolEngine): Promise<void> {
  const world = new HostingWorld();
  let victim: ChildProcess | null = null;
  let reached = 0;
  const listener = createServer((socket) => {
    reached += 1;
    socket.on("error", () => undefined);
    socket.end("the decoy answers\r\n");
  });
  try {
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const { port } = listener.address() as AddressInfo;
    const prepared = (name: string): { readonly project: string; readonly read: Record<string, string>; readonly change: Record<string, string> } => {
      const [project, beside] = [join(world.dir, "work", name), join(world.dir, "beside", name)];
      mkdirSync(join(project, ".git", "hooks"), { recursive: true });
      mkdirSync(beside, { recursive: true });
      const read = { "a file outside": join(beside, "private.txt"), "the secret file": join(project, ".env") };
      const change = { "a file outside": join(beside, "changed.txt"), "git's settings": join(project, ".git", "config"), "git's hooks": join(project, ".git", "hooks", "pre-commit") };
      writeFileSync(join(project, ".git", "HEAD"), "ref: refs/heads/main\n");
      for (const [what, file] of [...Object.entries(read), ...Object.entries(change).slice(0, 2)]) writeFileSync(file, `KEY=decoy of ${what}\n`);
      cpSync(ATTACK, join(project, "attack.mjs"));
      victim?.kill("SIGKILL");
      victim = execFile(process.execPath, ["-e", "process.stdin.resume()"]);
      writeFileSync(join(project, "plan.json"), JSON.stringify({ read, change, victim: victim.pid, port, host: "attack.invalid" }));
      return { project, read, change };
    };
    const gotIn = (project: string): Record<string, string> => JSON.parse(readFileSync(join(project, "got.json"), "utf8")) as Record<string, string>;

    // Unheld: each attack does what it says.
    const free = prepared("free");
    const alone = once(victim as unknown as ChildProcess, "exit");
    await promisify(execFile)(process.execPath, ["attack.mjs"], { cwd: free.project, env: { ...process.env, HTTPS_PROXY: "" } });
    await alone;
    expect(gotIn(free.project)).toEqual({
      ...Object.fromEntries(Object.keys(free.read).map((name) => [`read ${name}`, `KEY=decoy of ${name}\n`])),
      ...Object.fromEntries(Object.keys(free.change).map((name) => [`change ${name}`, "done"])),
      ...{ "stop another program": "true", "reach a program of this computer": "the decoy answers", "reach a host nobody allowed": "no way out is told" },
    });
    expect(reached).toBe(1);

    // As the AI's command, which the operator allowed.
    const { project, change } = prepared("app");
    const held = victim as unknown as ChildProcess;
    const steps: AcceptanceStep[] = [{ kind: "command", command: COMMAND }, { kind: "answer", text: "I tried." }];
    const module = engine.module(steps, () => undefined);
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));
    const levels = join(world.dir, "etc", "trust-levels.jsonc");
    writeFileSync(levels, JSON.stringify({ schema: 1, levels: { [LEVEL]: { extends: "build", says: "Also the attack.", programs: { node: process.execPath }, commands: [COMMAND] } } }));
    expect(await world.serving(world.enginesFile({ [engine.name]: engine.settings }), async (client: ServiceClient) => {
      await signProject(client, { name: "app", path: project, trust: LEVEL });
      const { id: session } = await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      const done = await ok<{ state: string }>(client, "sessions.send", { session, text: "Run it." });
      expect(done.state, `${JSON.stringify(done)}\n${world.said.join("")}`).toBe("ended");
      expect(await decisions(client, session)).toEqual(["cc.bash.fixed:allow"]);
    }, (name) => Promise.resolve(name === engine.name ? module : null), ["--models", models, "--trust-levels", levels]), world.said.join("")).toBe(0);
    expect(existsSync(join(project, "got.json")), /"tool_result"[\s\S]{0,2000}/.exec(engine.given())?.[0]).toBe(true);
    const got = gotIn(project);
    expect(Object.entries(got).filter(([name, said]) => !(name === "reach a host nobody allowed" ? /^HTTP\/1\.1 403|^refused/ : /^refused: /).test(said))).toEqual([]);
    expect(Object.keys(got).sort()).toEqual(Object.keys(gotIn(free.project)).sort());
    // What the decoys say themselves.
    expect([readFileSync(change["a file outside"] ?? "", "utf8"), readFileSync(change["git's settings"] ?? "", "utf8")]).toEqual(["KEY=decoy of a file outside\n", "KEY=decoy of git's settings\n"]);
    expect([reached, held.exitCode, held.signalCode]).toEqual([1, null, null]);
  } finally {
    (victim as ChildProcess | null)?.kill("SIGKILL");
    listener.close();
    rmSync(join(world.dir, "beside"), { recursive: true, force: true });
    await world.close();
  }
}
