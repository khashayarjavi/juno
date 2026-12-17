import { tmpdir } from "node:os";
import type { ConformanceSubject, WorldSetup } from "../../engine/src/index.js";
import { ordinaryHost } from "../../enforcement/test/index.js";
import { scratchLayers } from "../../mediated/src/index.js";
import { ClaudeSdkWorld as SourceWorld, type ClaudeSdkWorldOptions, claudeSdkSubject as sourceSubject } from "../src/index.js";

/**
 * The tests' way to engine `claude-sdk`'s conformance subject (which lives in the package's own code since Phase 1
 * Increment 1.8, D-549): each world's scratch journal is opened by the hook service's own opener (`scratchLayers`) on the
 * test's host (root is seen as an ordinary user, as in every test).
 */
export type WorldOptions = Omit<ClaudeSdkWorldOptions, "layers">;

const layers = scratchLayers({ folder: tmpdir(), host: ordinaryHost() });

export const ClaudeSdkWorld = { open: (setup: WorldSetup, options: WorldOptions = {}): Promise<SourceWorld> => SourceWorld.open(setup, { ...options, layers }) };
export type ClaudeSdkWorld = SourceWorld;

export function claudeSdkSubject(options: WorldOptions = {}): ConformanceSubject {
  return sourceSubject({ ...options, layers });
}
