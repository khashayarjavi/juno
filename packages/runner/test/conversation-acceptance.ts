import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { Engine, EngineSessionSpec } from "../../engine/src/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import type { SessionView } from "../../service/src/index.js";
import { type AcceptanceStep, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";
import type { ToolEngine } from "./tool-acceptance.js";

/** What stands only in the words JUNO gives a model of a conversation whose own record is gone. */
const HANDED = "earlier in this conversation ---";

/** The engine, whose own record of every conversation is gone once `lost()` says so. */
function losing(engine: Engine, lost: () => boolean): Engine {
  const start = (spec: EngineSessionSpec): ReturnType<Engine["start"]> =>
    engine.start(lost() ? { ...spec, conversation: `gone-${String(spec.conversation)}`, ...(spec.kept === undefined ? {} : { kept: randomUUID() }) } : spec);
  return new Proxy(engine, { get: (held, name) => {
    const value: unknown = name === "start" ? start : Reflect.get(held, name, held);
    return typeof value === "function" && name !== "start" ? (value as (...args: unknown[]) => unknown).bind(held) : value;
  } });
}

/**
 * The second fault of the operator's first use (D-766): after a stop the AI had forgotten the conversation. A client speaks
 * only the Service API. His first words are what the model must have heard again with a later input:
 *   1. after a stop, from the engine's own record, and not by JUNO's words of it;
 *   2. after a held call, and after a restart of the service (so also after an update) with that call still held;
 *   3. with the engine's own record gone, from JUNO's record; and he is told.
 */
export async function runConversationAcceptance(engine: ToolEngine): Promise<void> {
  const world = new HostingWorld();
  let gone = false;
  const FIRST = "My favourite colour is teal-4711.";
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "notes.txt"), "the light is red\n");
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));
    // The real Claude Code asks its model again while it is being stopped, so there are more answers than are needed.
    const steps: AcceptanceStep[] = [{ kind: "answer", text: "Noted." }, { kind: "answer", text: "It is teal." }, { kind: "command", command: "node --version" }, ...Array.from({ length: 12 }, (): AcceptanceStep => ({ kind: "answer", text: "It is still teal." }))];
    const made = engine.module(steps, () => undefined);
    const module: EngineHostModule = { ...made, hostEngine: async (context) => {
      const hosted = await made.hostEngine(context);
      return { ...hosted, engine: losing(hosted.engine, () => gone) };
    } };
    const modules = (name: string): Promise<EngineHostModule | null> => Promise.resolve(name === engine.name ? module : null);
    const file = world.enginesFile({ [engine.name]: engine.settings });
    const times = (text: string): number => engine.given().split(text).length - 1;
    /** One input that ends as `state`; whether the model heard his first words with it, and by whose record. */
    const heardWith = async (client: Parameters<typeof ok>[0], session: string, text: string, state: string): Promise<{ readonly first: boolean; readonly handed: boolean }> => {
      const [before, handed] = [times("teal-4711"), times(HANDED)];
      expect(await ok<SessionView>(client, "sessions.send", { session, text }), world.said.join("")).toMatchObject({ state });
      return { first: times("teal-4711") > before, handed: times(HANDED) > handed };
    };
    const again = async (client: Parameters<typeof ok>[0], session: string): Promise<void> => void (expect(await ok<SessionView>(client, "sessions.resume", { session })).toMatchObject({ state: "ready" }));
    const notices = async (client: Parameters<typeof ok>[0], session: string): Promise<string[]> =>
      (await ok<{ entries: { note: { type: string; event?: { type: string; text?: string } } }[] }>(client, "sessions.history", { session })).entries.flatMap(({ note }) => (note.event?.type === "notice" ? [note.event.text ?? ""] : []));

    let session = "";
    expect(await world.serving(file, async (client) => {
      await signProject(client, { name: "app", path: project, trust: "edit" });
      session = (await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model })).id;
      await heardWith(client, session, FIRST, "ended");

      // Step 1.
      await ok(client, "sessions.stop", { session });
      await again(client, session);
      expect(await heardWith(client, session, "What is my favourite colour?", "ended")).toEqual({ first: true, handed: false });

      // Step 2: held, and still held when the service ends.
      expect(await heardWith(client, session, "Which Node.js is here?", "parked")).toEqual({ first: true, handed: false });
    }, modules, ["--models", models]), world.said.join("")).toBe(0);
    expect(await world.serving(file, async (client) => {
      await again(client, session);
      expect(await heardWith(client, session, "Leave that. My colour?", "ended")).toEqual({ first: true, handed: false });
      expect(await notices(client, session)).toEqual([]);

      // Step 3.
      gone = true;
      await ok(client, "sessions.stop", { session });
      await again(client, session);
      expect(await heardWith(client, session, "And now?", "ended")).toEqual({ first: true, handed: true });
      expect(await notices(client, session)).toEqual([expect.stringContaining("record of this conversation is gone")]);
      expect(engine.given()).toContain("tool: Bash node --version");
      // Once is enough: from here on the engine's own new record holds it.
      expect((await heardWith(client, session, "Thanks.", "ended")).first).toBe(true);
      expect(await notices(client, session)).toHaveLength(1);
    }, modules, ["--models", models]), world.said.join("")).toBe(0);
  } finally {
    await world.close();
  }
}

/**
 * What a conversation has read stays counted when it goes on (D-766; spec §3.1, §5.4: the kernel judges a call from the
 * class of what the model holds). The project's files are confidential and a command takes nothing above internal: after
 * the notes are read the command is held by that ceiling, and it still is after a stop and after a restart, though the
 * kernel's own session is a new one each time.
 */
export async function runHeardAcceptance(engine: ToolEngine): Promise<void> {
  const world = new HostingWorld();
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const notes = join(project, "notes.txt");
    writeFileSync(notes, "the light is red\n");
    const [levels, models] = [join(world.dir, "etc", "trust-levels.jsonc"), join(world.dir, "etc", "models.jsonc")];
    writeFileSync(levels, JSON.stringify({ schema: 1, levels: { private: { extends: "build", says: "Its files are confidential.", data: { max_sensitivity: "confidential", min_integrity: "untrusted" } } } }));
    writeFileSync(models, JSON.stringify({ schema: 1, models: { [`${engine.name}/${engine.model}`]: { says: "The session's model.", ceiling: "confidential" } } }));
    const test: AcceptanceStep = { kind: "command", command: "npm test" };
    const module = engine.module([{ kind: "read", path: notes }, test, test, test], () => undefined);
    const modules = (name: string): Promise<EngineHostModule | null> => Promise.resolve(name === engine.name ? module : null);
    const file = world.enginesFile({ [engine.name]: engine.settings });
    const extra = ["--trust-levels", levels, "--models", models];
    const held = async (client: Parameters<typeof ok>[0], session: string): Promise<void> => void expect(await ok<SessionView>(client, "sessions.send", { session, text: "Go on." }), world.said.join("")).toMatchObject({ state: "parked", reason: "sensitivity_ceiling" });
    let session = "";
    expect(await world.serving(file, async (client) => {
      await signProject(client, { name: "app", path: project, trust: "private" });
      session = (await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model })).id;
      await held(client, session);
      await ok(client, "sessions.stop", { session });
      await ok(client, "sessions.resume", { session });
      await held(client, session);
    }, modules, extra), world.said.join("")).toBe(0);
    expect(await world.serving(file, async (client) => {
      await ok(client, "sessions.resume", { session });
      await held(client, session);
      await ok(client, "sessions.stop", { session });
      // He approves the project for less, and the model may receive no more than that from now on.
      await signProject(client, { project: "app", trust: "edit" });
    }, modules, extra), world.said.join("")).toBe(0);
    writeFileSync(models, JSON.stringify({ schema: 1, models: { [`${engine.name}/${engine.model}`]: { says: "The session's model.", ceiling: "internal" } } }));
    expect(await world.serving(file, async (client) => {
      expect(await ok<SessionView>(client, "sessions.resume", { session })).toMatchObject({ state: "failed", reason: expect.stringContaining("the router refuses") as unknown });
      const fresh = (await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model })).id;
      expect((await ok<SessionView>(client, "sessions.send", { session: fresh, text: "A new one." })).reason ?? "").not.toContain("the router refuses");
    }, modules, extra), world.said.join("")).toBe(0);
  } finally {
    await world.close();
  }
}
