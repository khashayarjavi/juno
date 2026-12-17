import { tmpdir } from "node:os";
import type { ConformanceSubject, WorldSetup } from "../../engine/src/index.js";
import { ordinaryHost } from "../../enforcement/test/index.js";
import { agentLauncherFromEnvironment, exchangeFromEnvironment } from "../../engine/test/index.js";
import { scratchLayers } from "../../mediated/src/index.js";
import { OpenWorld as SourceWorld, type OpenWorldOptions, openSubject as sourceSubject } from "../src/index.js";

/**
 * The tests' way to engine `open`'s conformance subject (which lives in the package's own code since Phase 1 Increment
 * 1.8, D-549): each world's scratch journal is opened by the hook service's own opener (`scratchLayers`) on the test's
 * host (root is seen as an ordinary user, as in every test), and the real program, when a proof names it, is started
 * through the agent account's launcher the environment names (the rootless jobs, docs/evidence/phase-1-isolation.md).
 */
export type WorldOptions = Omit<OpenWorldOptions, "layers">;

export const testLayers = scratchLayers({ folder: tmpdir(), host: ordinaryHost() });

function filled(options: WorldOptions): OpenWorldOptions {
  const real = options.program !== undefined;
  return { ...options, layers: testLayers, ...(real && options.launcher === undefined ? { launcher: agentLauncherFromEnvironment() } : {}), ...(real && options.exchange === undefined ? { exchange: exchangeFromEnvironment() } : {}) };
}

export const OpenWorld = { open: (setup: WorldSetup, options: WorldOptions = {}): Promise<SourceWorld> => SourceWorld.open(setup, filled(options)) };
export type OpenWorld = SourceWorld;

export function openSubject(options: WorldOptions = {}): ConformanceSubject {
  return sourceSubject(filled(options));
}

export { SCRIPTED_MODEL, SCRIPTED_PROVIDERS } from "../src/index.js";
