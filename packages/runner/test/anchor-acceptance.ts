import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect } from "vitest";
import { type VerifiedPin, anchoringOf } from "../../enforcement/src/index.js";
import type { ServiceClient } from "../../service/src/index.js";
import { type AcceptanceStep, decisions, ok, signProject } from "./acceptance.js";
import type { ToolEngine } from "./tool-acceptance.js";
import { HostingWorld } from "./engine-hosting.js";

/** How the operator's public anchor repository behaves: it takes the question and never answers, or it cannot be reached. */
export type Repository = "never answers" | "unreachable";

/**
 * P3A-R7 (D-699) and D-700, the director's Phase 2 field finding, on a real program: a session whose every call waits for
 * a new anchor, with a public repository that is slow or out of reach the whole time. No call is blocked, none is shown
 * as something it was not, the next input's first call is not refused, and a read outside the project parks, which the
 * model is told in the park's own words. `told`: what the program told the model of each call, in order.
 */
export async function runAnchorAcceptance(engine: ToolEngine, repository: Repository, told: () => readonly string[]): Promise<void> {
  const world = new HostingWorld();
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const [notes, outside] = [join(project, "notes.txt"), join(world.dir, "work", "outside.txt")];
    writeFileSync(notes, "the notes\n");
    writeFileSync(outside, "not of this project\n");
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));
    const [git, held, reached] = ["git", "held", "reached"].map((name) => join(world.dir, "etc", name)) as [string, string, string];
    await promisify(execFile)("/usr/bin/mkfifo", [held]);
    // Every git command that goes to the repository: it reads a pipe nobody writes to, or fails as ssh does offline.
    const answer = repository === "unreachable" ? "echo 'ssh: Could not resolve hostname github.com' >&2; exit 128" : `exec /bin/cat '${held}'`;
    writeFileSync(git, `#!/bin/sh\ncase " $* " in *" ls-remote "*|*" fetch "*|*" pull "*|*" push "*) echo asked >> '${reached}'; ${answer};; esac\nexec /usr/bin/git "$@"\n`);
    chmodSync(git, 0o755);
    const config = { journalKeyDir: join(world.dir, "state", "journal-key"), anchorClone: join(world.dir, "state", "juno-anchors"), intervalMs: 1, pin: "" };
    const pinned = { repository: { url: join(world.dir, "public.git"), branch: "main", transport: "local", knownHosts: null, pushKey: null, git } } as VerifiedPin;
    // Each call waits for an anchor of what came before it, as the first call of an input did on the operator's PC.
    world.anchoring = (root) => ({ ...anchoringOf(config, root, pinned), every: () => () => undefined });

    const read = (path: string): AcceptanceStep => ({ kind: "read", path });
    const say = (text: string): AcceptanceStep => ({ kind: "answer", text });
    const module = engine.module([read(notes), say("Read."), read(notes), read(notes), say("Read twice."), read(outside), say("I may not."), read(notes), say("Read again.")], () => undefined);
    expect(await world.serving(world.enginesFile({ [engine.name]: engine.settings }), async (client: ServiceClient) => {
      await signProject(client, { name: "app", path: project, trust: "build" });
      const { id: session } = await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      const send = (): Promise<{ state: string }> => ok(client, "sessions.send", { session, text: "Go on." });
      expect(await send()).toMatchObject({ state: "ended" });
      expect(await send()).toMatchObject({ state: "ended" });
      expect(await send()).toMatchObject({ state: "parked" });
      expect(await ok(client, "queue.decide", { session, decision: "resume", grants: [] })).toMatchObject({ state: "ended" });
      expect(await send()).toMatchObject({ state: "ended" });
      expect(await decisions(client, session)).toEqual([...Array<string>(3).fill("cc.read:allow"), "cc.read:park", "cc.read:allow"]);
    }, (name) => Promise.resolve(name === engine.name ? module : null), ["--models", models]), world.said.join("")).toBe(0);

    const results = told();
    expect(results, JSON.stringify(results)).toHaveLength(5);
    for (const at of [0, 1, 2, 4]) expect(results[at]).toContain("the notes");
    // A park interrupts the program, which may not have told the model why; the resume does, whichever program it is.
    expect(results[3]).not.toContain("not of this project");
    expect(engine.given()).toMatch(/JUNO parked your last call \([a-z_]+\): it did not run/);
    expect(results.join("\n")).not.toMatch(/did not answer|did not receive the result/);
    // The repository was asked, and said to be out of reach when it was; a slow one had said nothing yet.
    expect(world.said.some((line) => line.includes("the anchors could not be copied to your public repository"))).toBe(repository === "unreachable");
  } finally {
    world.close();
  }
}
