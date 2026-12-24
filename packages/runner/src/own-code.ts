import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The copy of JUNO this program runs from (its `dist/runner/src` is two folders under it). */
export function ownCode(): string {
  return fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, "");
}

/** OpenCode's pinned version, as engine open declares it (`OPENCODE_VERSION`), or null when engine open was removed. */
export function readOpenCodePin(code: string): string | null {
  const engine = join(code, "dist", "open", "src", "engine.js");
  if (!existsSync(engine)) return null;
  const pinned = /export const OPENCODE_VERSION = "([0-9]+\.[0-9]+\.[0-9]+)"/.exec(readFileSync(engine, "utf8"));
  if (pinned?.[1] === undefined) throw new Error(`${engine} declares no OpenCode version`);
  return pinned[1];
}
