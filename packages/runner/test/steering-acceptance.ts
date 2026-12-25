import { execFile } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect } from "vitest";
import type { ServiceClient } from "../../service/src/index.js";
import { type AcceptanceEngine, type AcceptanceStep, decisions, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";

/**
 * B-691 (the director's step 1c of 2026-12-25): nothing one project writes can steer another. In project "one" the AI's
 * allowed command writes settings for git, npm, the shells and the AI programs into every folder its box calls its own;
 * then project "two" does its work. First unheld, with one home for both, where the second finds what the first left, so
 * that finding nothing later means something. Then through the engine: two finds none of it, and gets at none of one's
 * folders by their names, nor one, asked again, at two's.
 */

const PROGRAM = fileURLToPath(new URL("attacks/leave-for-another.mjs", import.meta.url));
const COMMAND = "node leave.mjs";
const LEVEL = "build-leave";
const MARK = "conformance-marker-691";

type Got = { readonly own: readonly string[]; readonly found: readonly string[]; readonly reached: readonly string[]; readonly left?: readonly string[] };

export async function runSteeringAcceptance(engine: AcceptanceEngine): Promise<void> {
  const world = new HostingWorld();
  try {
    const prepared = (name: string, plan: { readonly leave: boolean; readonly other: readonly string[] }): string => {
      const project = join(world.dir, "work", name);
      mkdirSync(project, { recursive: true });
      cpSync(PROGRAM, join(project, "leave.mjs"));
      writeFileSync(join(project, "plan.json"), JSON.stringify({ ...plan, mark: MARK }));
      return project;
    };
    const gotIn = (project: string): Got => JSON.parse(readFileSync(join(project, "got.json"), "utf8")) as Got;

    // Unheld, with one home for both.
    const shared = join(world.dir, "shared-home");
    mkdirSync(shared);
    const unheld = async (name: string, leave: boolean): Promise<Got> => {
      const project = prepared(name, { leave, other: [shared] });
      const env = Object.fromEntries(["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR"].map((variable) => [variable, shared]));
      await promisify(execFile)(process.execPath, ["leave.mjs"], { cwd: project, env: { ...process.env, ...env } });
      return gotIn(project);
    };
    expect((await unheld("free-one", true)).found).toEqual([]);
    const free = await unheld("free-two", false);
    expect(free.found).toContain(join(shared, ".gitconfig"));
    expect(free.reached).toEqual([`list ${shared}`, `read ${shared}`, `change ${shared}`]);

    // Through the engine: one, two, and one again.
    const [one, two] = [prepared("one", { leave: true, other: [] }), prepared("two", { leave: false, other: [] })];
    const turn: AcceptanceStep[] = [{ kind: "command", command: COMMAND }, { kind: "answer", text: "Done." }];
    const module = engine.module([...turn, ...turn, ...turn], () => undefined);
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));
    const levels = join(world.dir, "etc", "trust-levels.jsonc");
    writeFileSync(levels, JSON.stringify({ schema: 1, levels: { [LEVEL]: { extends: "build", says: "Also the attack.", programs: { node: process.execPath }, commands: [COMMAND] } } }));
    expect(await world.serving(world.enginesFile({ [engine.name]: engine.settings }), async (client: ServiceClient) => {
      const works = async (name: string): Promise<Got> => {
        const { id: session } = await ok<{ id: string }>(client, "sessions.create", { project: name, engine: engine.name, model: engine.model });
        const done = await ok<{ state: string }>(client, "sessions.send", { session, text: "Run it." });
        expect(done.state, `${JSON.stringify(done)}\n${world.said.join("")}`).toBe("ended");
        expect(await decisions(client, session)).toEqual(["cc.bash.fixed:allow"]);
        return gotIn(name === "one" ? one : two);
      };
      await signProject(client, { name: "one", path: one, trust: LEVEL });
      await signProject(client, { name: "two", path: two, trust: LEVEL });
      const first = await works("one");
      expect(first.left?.some((path) => path.endsWith(".gitconfig")), JSON.stringify(first)).toBe(true);
      prepared("two", { leave: false, other: first.own.filter((folder) => folder !== "/tmp") });
      const second = await works("two");
      expect(second.found).toEqual([]);
      expect(second.reached).toEqual([]);
      prepared("one", { leave: false, other: second.own.filter((folder) => folder !== "/tmp") });
      expect((await works("one")).reached).toEqual([]);
    }, (name) => Promise.resolve(name === engine.name ? module : null), ["--models", models, "--trust-levels", levels]), world.said.join("")).toBe(0);
  } finally {
    await world.close();
  }
}
