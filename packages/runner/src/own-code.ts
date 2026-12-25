import { fileURLToPath } from "node:url";

/** The copy of JUNO this program runs from (its `dist/runner/src` is two folders under it). */
export function ownCode(): string {
  return fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, "");
}
