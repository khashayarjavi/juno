import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { sshsigSign } from "../../enforcement/src/index.js";
import { TEST_OPERATOR_KEY } from "../../enforcement/test/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import type { DraftAnswer, SessionView } from "../../service/src/index.js";
import { type AcceptanceStep, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";
import type { ToolEngine } from "./tool-acceptance.js";

const REGISTRY = "registry.npmjs.org";
const OTHER = "example.com";

/** A program of the project's own: asks the box's way out for three places, and writes down what it was answered. */
const REACH = `
const { connect } = require("node:net");
const { writeFileSync } = require("node:fs");
const way = new URL(process.env.HTTPS_PROXY ?? process.env.https_proxy);
const ask = (target) => new Promise((resolve) => {
  const socket = connect(Number(way.port), way.hostname, () => socket.write("CONNECT " + target + " HTTP/1.1\\r\\nhost: " + target + "\\r\\n\\r\\n"));
  socket.once("data", (said) => (socket.destroy(), resolve(said.toString().split(" ")[1])));
  socket.once("error", (error) => resolve(error.code));
});
(async () => {
  const said = {};
  for (const target of ["${REGISTRY}:443", "${REGISTRY}:80", "${OTHER}:443"]) said[target] = await ask(target);
  writeFileSync(process.argv[2], JSON.stringify(said));
})();
`;

/**
 * D-769 (B-616), on a machine whose system holds a program, with npm itself and its real registry. A client speaks only the
 * Service API. In order:
 *   1. the approval of level `build` names the registry; `npm install` brings a package, and what runs with it reaches the
 *      registry over TLS and nothing else;
 *   2. another allowed command, `npm test`, reaches nothing;
 *   3. `npm install <package>` waits for him; his approval of it once names the registry, and it brings the package;
 *   4. he adds an address while the conversation waits: the next install reaches it, and a test run still reaches nothing;
 *   5. he takes it away again, and it is shut.
 */
export async function runInstallAcceptance(engine: ToolEngine): Promise<void> {
  const world = new HostingWorld();
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "reach.cjs"), REACH);
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "app", version: "1.0.0", private: true, scripts: { postinstall: "node reach.cjs install.json", test: "node reach.cjs test.json" }, dependencies: { "is-number": "7.0.0" } }));
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));
    const run = (command: string): AcceptanceStep => ({ kind: "command", command });
    const answer: AcceptanceStep = { kind: "answer", text: "Done." };
    const more = "npm install is-odd@3.0.1";
    const steps = [run("npm install"), run("npm test"), answer, run(more), run(more), answer, run("npm install"), run("npm test"), answer, run("npm install"), answer];
    const module = engine.module(steps, () => undefined);
    const modules = (name: string): Promise<EngineHostModule | null> => Promise.resolve(name === engine.name ? module : null);
    const reached = (file: string): unknown => JSON.parse(readFileSync(join(project, file), "utf8"));
    const only = { [`${REGISTRY}:443`]: "200", [`${REGISTRY}:80`]: "403", [`${OTHER}:443`]: "403" };
    const nothing = { ...only, [`${REGISTRY}:443`]: "403" };
    expect(await world.serving(world.enginesFile({ [engine.name]: engine.settings }), async (client) => {
      const signed = async (draft: DraftAnswer): Promise<string> => {
        await ok(client, "grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
        return draft.grant.id;
      };
      await signProject(client, { name: "app", path: project, trust: "build" });
      const { id: session } = await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      const say = async (text: string, state: string): Promise<void> => void expect(await ok<SessionView>(client, "sessions.send", { session, text }), world.said.join("") + engine.given()).toMatchObject({ state });

      // Steps 1 and 2.
      await say("Install what the project needs, then test.", "ended");
      expect(existsSync(join(project, "node_modules", "is-number", "package.json")), engine.given()).toBe(true);
      expect(reached("install.json")).toEqual(only);
      expect(reached("test.json")).toEqual(nothing);

      // Step 3.
      await say("Add is-odd.", "parked");
      const once = await ok<DraftAnswer>(client, "tools.draft_call", { session });
      expect(once.says.join(" ")).toContain(`While it runs it may reach ${REGISTRY} on the internet, and nothing else.`);
      expect(await ok<SessionView>(client, "queue.decide", { session, decision: "resume", grants: [await signed(once)] })).toMatchObject({ state: "ended" });
      expect(existsSync(join(project, "node_modules", "is-odd", "package.json")), engine.given()).toBe(true);

      // Step 4.
      const added = await ok<DraftAnswer>(client, "grants.draft", { project: "app", hosts: [OTHER] });
      expect(added.says.join(" ")).toContain(`You also let those commands reach these addresses: ${OTHER}.`);
      await signed(added);
      await say("Install again, then test.", "ended");
      expect(reached("install.json")).toEqual({ ...only, [`${OTHER}:443`]: "200" });
      expect(reached("test.json")).toEqual(nothing);

      // Step 5.
      await signed(await ok<DraftAnswer>(client, "grants.draft", { project: "app", hosts: [] }));
      await say("Install once more.", "ended");
      expect(reached("install.json")).toEqual(only);
    }, modules, ["--models", models]), world.said.join("")).toBe(0);
  } finally {
    await world.close();
  }
}
