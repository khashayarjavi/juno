import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

/** The operator's providers file with one scripted provider, `scripted`, its models `model` and `other`, and its key (D-002); gone after the test file. */
export function scriptedProviders(baseURL = "https://scripted.invalid/v1"): string {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-providers-")));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, "scripted.key"), "scripted-stand-in\n", { mode: 0o600 });
  const path = join(folder, "providers.jsonc");
  writeFileSync(path, JSON.stringify({ schema: 1, providers: { scripted: { name: "Scripted", form: "openai", settings: { baseURL, apiKey: "{env:SCRIPTED_KEY}" }, models: { model: { name: "Scripted model" }, other: { name: "Another scripted model" } } } }, keys: { SCRIPTED_KEY: join(folder, "scripted.key") } }), { mode: 0o600 });
  return path;
}
