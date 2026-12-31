/**
 * JUNO's page reader (layer L5; D-798): an optional module behind the engine package's `PageReader` contract. The
 * package's public entry point (D-481). Removed, today's web reading goes on.
 */
import type { PageReader } from "../../engine/src/index.js";
import { type BloodOptions, bloodDriver, bloodMissing } from "./blood.js";
import { READER_ON } from "./parameters.js";
import { READER_PROMPTS, pageReader } from "./reader.js";

export { BLOOD_PINNED, type BloodOptions, bloodDriver, bloodGot, bloodMissing, bloodProgram, bloodWords } from "./blood.js";
export { type Asked, DriverFailed, type Format, type Got, type PageDriver } from "./driver.js";
export { READER_PARAMETERS } from "./parameters.js";
export { READER_PROMPTS, type ReaderOptions, notHere, pageReader } from "./reader.js";
export { robotsAllow } from "./robots.js";

const said = (key: string, values: Readonly<Record<string, string | number>> = {}): string => (READER_PROMPTS.words[key] ?? key).replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));

/** The reader as this computer can run it, or null where he turned it off. What cannot run says why (`unavailable`). */
export function hostReader(options: BloodOptions): PageReader | null {
  if (!options.parameters.read(READER_ON)) return null;
  const missing = bloodMissing(options);
  return pageReader({ driver: bloodDriver(options, missing === null ? null : said(missing), said), parameters: options.parameters });
}
