import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { sshsigSign } from "../../enforcement/src/index.js";
import { TEST_OPERATOR_KEY } from "../../enforcement/test/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import type { DraftAnswer, SessionView } from "../../service/src/index.js";
import { type AcceptanceRan, type AcceptanceStep, EXTRA_COMMAND, decisions, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";
import type { ToolEngine } from "./tool-acceptance.js";

/**
 * Phase 3A Increment 3A.12, item B4 of D-749: level Basic works (spec/architecture.md §5.6). The machine holds nothing, and a
 * client speaks only the Service API, as the app does. In order:
 *   1. a project is added, and the words he signs under say the level and what it means;
 *   2. the engine starts; the file it reads, and its edit, go by his grant; a secret file is refused, whether its name or
 *      its content makes it one, and a search of the project brings nothing of either;
 *   3. a command his grant names exactly runs; another waits; he allows that one, word for word, and it runs once: the
 *      same command again waits again;
 *   4. the edit is undone, and nothing is started unattended.
 */
export async function runBasicAcceptance(engine: ToolEngine): Promise<void> {
  // A machine that gives Basic itself (JUNO_TEST_LEVEL), else the word alone: the engine's scripted program needs no start.
  const machine = HostingWorld.box;
  HostingWorld.box ??= { level: "basic", how: "only JUNO's own judgement of every call holds an AI's program", why: "this test says so", start: () => { throw new Error("no program is started here"); } };
  const world = new HostingWorld();
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const [notes, secret, source] = [join(project, "notes.txt"), join(project, ".env"), join(project, "secrets.ts")];
    const key = "aB3dE6gH9j".repeat(4).slice(0, 36);
    // Made here, so that no file of the repository holds one: what a token of GitHub's looks like.
    writeFileSync(source, `export const TOKEN = "ghp_${key}";\n`);
    writeFileSync(notes, "the light is red\n");
    writeFileSync(secret, "TOKEN=for-nobody\n");
    // Each run leaves its own sign.
    writeFileSync(join(project, "sign.mjs"), 'import { appendFileSync } from "node:fs";\nappendFileSync("ran.txt", "ran\\n");\n');
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "app", private: true, scripts: { test: "node --version", e2e: "node sign.mjs" } }));
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));
    const steps: AcceptanceStep[] = [
      { kind: "read", path: notes },
      { kind: "edit", path: notes, from: "red", to: "green" },
      { kind: "read", path: secret },
      { kind: "search", pattern: "TOKEN", path: project },
      { kind: "read", path: source },
      { kind: "command", command: "npm test" },
      { kind: "command", command: EXTRA_COMMAND },
      // After he allowed that one command: the same, and the same once more. The real Claude Code asks its model again while
      // it is being stopped, and nothing of that runs; so there are more of them than are needed.
      ...Array.from({ length: 6 }, (): AcceptanceStep => ({ kind: "command", command: EXTRA_COMMAND })),
    ];
    const ran: AcceptanceRan[] = [];
    const module = engine.module(steps, (what) => ran.push(what));
    const modules = (name: string): Promise<EngineHostModule | null> => Promise.resolve(name === engine.name ? module : null);
    expect(await world.serving(world.enginesFile({ [engine.name]: engine.settings }), async (client) => {
      // Step 1.
      expect(await HostingWorld.registered(client), world.said.join("")).toEqual([engine.name]);
      const offered = await ok<DraftAnswer>(client, "grants.draft", { name: "app", path: project, trust: "build" });
      expect(offered.says.join(" ")).toMatch(/Protection: Basic\..*every command waits for your yes.*this computer does not hold a command you allow/);
      await signProject(client, { name: "app", path: project, trust: "build" });

      // Step 2.
      const { id: session } = await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      const parked = await ok<SessionView>(client, "sessions.send", { session, text: "Make the light green." });
      // A file is judged by its name and then by what it is, and the secret one is refused by the second.
      const first = await decisions(client, session);
      expect(first.map((line) => line.split(":").at(-1)), `${String(parked.reason)}\n${world.said.join("")}`).toEqual(["allow", "allow", "allow", "deny", "allow", "allow", "allow", "park"]);
      expect(readFileSync(notes, "utf8")).toBe("the light is green\n");
      for (const kept of ["for-nobody", key]) expect(engine.given().includes(kept), kept).toBe(false);

      // Step 3.
      expect(parked).toMatchObject({ state: "parked", park: { target: { field: "command", value: EXTRA_COMMAND } } });
      expect(existsSync(join(project, "ran.txt"))).toBe(false);
      const once = await ok<DraftAnswer>(client, "tools.draft_call", { session });
      expect(once.says.join(" ")).toMatch(/Exactly this one: .*npm run e2e.*this computer does not hold a command you allow/);
      await ok(client, "grants.sign", { draft: once.draft, signature: sshsigSign(new Uint8Array(Buffer.from(once.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
      const again = await ok<SessionView>(client, "queue.decide", { session, decision: "resume", grants: [once.grant.id] });
      expect(again.state, String(again.reason)).toBe("parked");
      expect((await decisions(client, session)).slice(first.length)).toEqual(["cc.bash.fixed:allow", "cc.bash.fixed:park"]);
      expect(ran.filter(({ kind }) => kind === "command")).toHaveLength(2);
      if (machine !== null) expect(readFileSync(join(project, "ran.txt"), "utf8")).toBe("ran\n");
      await ok(client, "queue.decide", { session, decision: "stop" });

      // Step 4. An undo takes back the last piece of work that changed something: what the command made, and then the edit.
      if (machine !== null) {
        expect(await ok(client, "sessions.undo", { session })).toMatchObject({ outcome: "undone" });
        expect(existsSync(join(project, "ran.txt"))).toBe(false);
        expect(readFileSync(notes, "utf8")).toBe("the light is green\n");
      }
      expect(await ok(client, "sessions.undo", { session })).toMatchObject({ outcome: "undone" });
      expect(readFileSync(notes, "utf8")).toBe("the light is red\n");
      expect(await client.request("sessions.create", { project: "app", engine: engine.name, model: engine.model, attended: false })).toMatchObject({ ok: false, error: { message: expect.stringContaining("nothing runs unattended at protection level Basic") as unknown } });
    }, modules, ["--models", models]), world.said.join("")).toBe(0);
  } finally {
    HostingWorld.box = machine;
    await world.close();
  }
}
