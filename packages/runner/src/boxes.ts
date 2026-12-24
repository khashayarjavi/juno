import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { EffectiveParameters } from "../../config/src/index.js";
import { ContentScanner, keptIn, loadSecretPatterns, lookedThrough } from "../../enforcement/src/index.js";
import type { EngineBox, EngineBoxes } from "../../mediated/src/index.js";

/**
 * The box of an engine's program at work in a project (level Strong; spec/architecture.md §5.6; Phase 3A Increment 3A.5):
 * the project's folder and one of its own, less the project's secret files (P3A-R3) and with what the operator's own
 * programs run kept as it is (B-557). Read anew for every program that is started, as the project is then.
 * `readable`: what else a box at work in a project may read, the packages on there and no others (B-426).
 */
export function engineBoxes(exchange: string, parameters: EffectiveParameters, readable: (cwd: string) => readonly string[] = () => []): EngineBoxes {
  const scanner = new ContentScanner(loadSecretPatterns(), { parameters });
  const box = async (cwd: string, home: string, remove: () => void): Promise<EngineBox> => {
    const { secrets, repositories } = await lookedThrough(cwd, scanner, parameters);
    const also = readable(cwd);
    return {
      home,
      confines: ({ read, keep, address }) => ({ home, write: [cwd], read: [...also, ...read], refuse: secrets.map((path) => join(cwd, path)), keep: [...keptIn(cwd, repositories, parameters), ...keep], address }),
      renewed: () => (isDeepStrictEqual(readable(cwd), also) ? Promise.resolve(null) : box(cwd, home, remove)),
      remove,
    };
  };
  return (cwd, kept) => {
    if (kept !== undefined) mkdirSync(kept, { recursive: true, mode: 0o700 });
    const home = realpathSync.native(kept ?? mkdtempSync(join(exchange, "box-")));
    return box(cwd, home, () => {
      if (kept !== undefined) return;
      try {
        // Windows lets go of an ended program's own files a moment after it.
        rmSync(home, { recursive: true, force: true, maxRetries: 10 });
      } catch {
        // What stays is an ended box's own folder, which no other program is given: no reason to stop the service.
      }
    });
  };
}
