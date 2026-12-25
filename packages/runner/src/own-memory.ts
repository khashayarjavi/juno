import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { PlatformPlaces } from "../../platform/src/index.js";

/** What JUNO's setup and update remember between two runs. Lost or spoiled, it is as if nothing was ever done. */
const Remembered = z.object({
  /** When JUNO last looked for a newer one, and the one it put in place last. */
  checked: z.iso.datetime().optional(),
  tried: z.string().optional(),
  /** Whether the person wants Claude's programs. */
  claude: z.boolean().optional(),
});
type Remembered = z.output<typeof Remembered>;
const memory = (at: PlatformPlaces): string => join(at.state, "update.json");

export function remembered(at: PlatformPlaces): Remembered {
  try {
    return Remembered.parse(JSON.parse(readFileSync(memory(at), "utf8")));
  } catch {
    return {};
  }
}

export function remember(at: PlatformPlaces, more: Remembered): void {
  mkdirSync(dirname(memory(at)), { recursive: true, mode: 0o700 });
  writeFileSync(memory(at), `${JSON.stringify({ ...remembered(at), ...more })}\n`, { mode: 0o600 });
}
