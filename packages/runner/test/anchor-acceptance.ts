import { execFile } from "node:child_process";
import { chmodSync, createReadStream, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect } from "vitest";
import { GitAnchorSink } from "../../journal/src/index.js";
import type { ServiceClient } from "../../service/src/index.js";
import { type AcceptanceEngine, type AcceptanceStep, decisions, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";

export async function reproduce(engine: AcceptanceEngine): Promise<void> {
  const world = new HostingWorld();
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const notes = join(project, "notes.txt");
    writeFileSync(notes, "zero\n");
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));
    const run = promisify(execFile);
    const remote = join(world.dir, "remote.git");
    await run("/usr/bin/git", ["init", "--bare", "--quiet", "-b", "main", remote]);
    const git = join(world.dir, "etc", "git");
    const held = join(world.dir, "held");
    writeFileSync(git, `#!/bin/bash\nwhile [ -p ${held} ]; do sleep 0.3; done\nexec /usr/bin/git "$@"\n`);
    chmodSync(git, 0o755);
    world.anchoring = { sink: new GitAnchorSink({ clone: join(world.dir, "state", "juno-anchors"), pin: { url: remote, branch: "main", transport: "local", knownHosts: null, pushKey: null, git } }), journalKey: world.journalKey, intervalMs: 1, every: () => () => undefined };
    const read: AcceptanceStep = { kind: "read", path: notes };
    const done: AcceptanceStep = { kind: "answer", text: "Done." };
    const module = engine.module([read, done, read, done, read, done, read, done], () => undefined);
    expect(await world.serving(world.enginesFile({ [engine.name]: engine.settings }), async (client: ServiceClient) => {
      await signProject(client, { name: "app", path: project, trust: "build" });
      const { id } = await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      const send = (): Promise<unknown> => ok(client, "sessions.send", { session: id, text: "Go on." });
      console.log(await send(), await decisions(client, id));
      await run("/usr/bin/mkfifo", [held]);
      const sent = send();
      setTimeout(() => { rmSync(held); }, 27_000);
      console.log(await sent, await decisions(client, id));
      console.log(await send(), await decisions(client, id));
      console.log(await send(), await decisions(client, id));
    }, (name) => Promise.resolve(name === engine.name ? module : null), ["--models", models]), world.said.join("")).toBe(0);
  } finally {
    world.close();
  }
}
void createReadStream;
