import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { sshsigSign } from "../../enforcement/src/index.js";
import { TEST_OPERATOR_KEY } from "../../enforcement/test/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import type { DraftAnswer, SessionView } from "../../service/src/index.js";
import { type AcceptanceRan, type AcceptanceStep, decisions, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";
import type { ToolEngine } from "./tool-acceptance.js";

/** A command no trust level lists: the operator's own first one (D-764). */
const COMMAND = "node --version";

/**
 * The first fault of the operator's first use (D-764): a command no trust level lists could only be stopped. A client speaks
 * only the Service API, as the app and the terminal do. In order:
 *   1. the command waits, and may be allowed once, allowed always, or declined;
 *   2. he allows it once: it runs, once; the same command again waits again;
 *   3. he declines it: it does not run, the model is told no, and the work goes on;
 *   4. he allows it always: from then on it runs, in this session and in a new one, and a renewal of the project keeps it.
 */
export async function runHeldAcceptance(engine: ToolEngine): Promise<void> {
  const world = new HostingWorld();
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "notes.txt"), "the light is red\n");
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));
    // The real Claude Code asks its model again while it is being stopped, and nothing of that runs: more than are needed.
    const steps: AcceptanceStep[] = [...Array.from({ length: 12 }, (): AcceptanceStep => ({ kind: "command", command: COMMAND })), { kind: "answer", text: "Done." }, { kind: "command", command: COMMAND }, { kind: "answer", text: "Done again." }];
    const ran: AcceptanceRan[] = [];
    const module = engine.module(steps, (what) => ran.push(what));
    const modules = (name: string): Promise<EngineHostModule | null> => Promise.resolve(name === engine.name ? module : null);
    expect(await world.serving(world.enginesFile({ [engine.name]: engine.settings }), async (client) => {
      expect(await HostingWorld.registered(client), world.said.join("")).toEqual([engine.name]);
      await signProject(client, { name: "app", path: project, trust: "edit" });
      const signed = async (draft: DraftAnswer): Promise<string> => {
        await ok(client, "grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
        return draft.grant.id;
      };
      const commands = (): number => ran.filter(({ kind }) => kind === "command").length;

      // Step 1.
      const { id: session } = await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      expect(await ok<SessionView>(client, "sessions.send", { session, text: "Which Node.js is here?" }), world.said.join("")).toMatchObject({ state: "parked" });
      expect(await ok(client, "sessions.show", { session })).toMatchObject({ fix: { what: "command", value: COMMAND, way: "approve_call", once: true, always: true }, offer: { decisions: ["resume", "decline", "stop"] } });
      expect(commands()).toBe(0);

      // Step 2.
      const once = await ok<DraftAnswer>(client, "tools.draft_call", { session });
      expect(once.grant).toMatchObject({ max_invocations: 1 });
      expect(once.says.join(" ")).toContain(`Exactly this one: ${COMMAND}`);
      expect(await ok<SessionView>(client, "queue.decide", { session, decision: "resume", grants: [await signed(once)] })).toMatchObject({ state: "parked" });
      expect((await decisions(client, session)).slice(-2)).toEqual(["cc.bash.fixed:allow", "Bash:park"]);
      expect(commands()).toBe(1);
      expect(engine.given()).toContain("now allows exactly this");

      // Step 3.
      expect(await ok<SessionView>(client, "queue.decide", { session, decision: "decline" })).toMatchObject({ state: "parked" });
      expect(commands()).toBe(1);
      expect(engine.given()).toContain("looked at it and said no");

      // Step 4.
      const always = await ok<DraftAnswer>(client, "tools.draft_call", { session, always: true });
      expect(always).toMatchObject({ trust: "edit", grant: { max_invocations: null } });
      expect(always.says.join(" ")).toContain(`You also always allow these commands here, exactly as written: ${COMMAND}.`);
      expect(await ok<SessionView>(client, "queue.decide", { session, decision: "resume", grants: [await signed(always)] })).toMatchObject({ state: "ended" });
      const so = commands();
      expect(so).toBeGreaterThan(1);
      await signed(await ok<DraftAnswer>(client, "grants.draft", { project: "app" }));
      const { id: next } = await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      expect(await ok<SessionView>(client, "sessions.send", { session: next, text: "And now?" })).toMatchObject({ state: "ended" });
      expect(commands()).toBe(so + 1);
    }, modules, ["--models", models]), world.said.join("")).toBe(0);
  } finally {
    await world.close();
  }
}
