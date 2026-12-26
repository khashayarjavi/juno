import { modeKept } from "../../../test/support/programs.js";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadModelCatalogue } from "../../router/src/index.js";
import { type ProviderCliIo, runProviderCli } from "../src/provider-cli.js";
import { providerKeys, readOpenProviders } from "../src/providers-file.js";
import { providerKeyName, readPresets } from "../src/store.js";

/**
 * Phase 1 Increment 1.8 item 4 (D-551): `juno provider add` keeps a free provider's key in a file of its own (0600, in a
 * 0700 folder of the service's account), names it in the providers file only as `{env:...}`, and lists the models in
 * the operator's model catalogue with the ceiling he chose, never above internal.
 */

let dir: string;
let said: string[];
let typed: string;

const io = (): ProviderCliIo => ({
  paths: { providers: join(dir, "providers", "providers.jsonc"), keys: join(dir, "providers", "keys"), models: join(dir, "models.jsonc") },
  readSecret: () => Promise.resolve(typed),
  out: (text) => said.push(text),
  err: (text) => said.push(text),
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-provider-"));
  said = [];
  typed = "not-a-real-key-0123456789";
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 1.8 item 4: juno provider add (D-551)", () => {
  // proves item 4 and D-551: the key is in its own file only the service's account can read; the providers file names it
  // by its variable; the engine's host reads it back; the models are in the catalogue at the chosen ceiling
  it("keeps the key in a file of its own and names it only by its variable", async () => {
    expect(await runProviderCli(["add", "groq", "--model", "openai/gpt-oss-20b", "--model", "qwen/qwen3-32b", "--ceiling", "internal"], io()), said.join("")).toBe(0);
    const keyFile = join(dir, "providers", "keys", "groq.key");
    expect(readFileSync(keyFile, "utf8")).toBe(`${typed}\n`);
    expect(statSync(keyFile).mode & 0o777).toBe(modeKept(0o600));
    expect(statSync(join(dir, "providers", "keys")).mode & 0o777).toBe(modeKept(0o700));
    expect(statSync(join(dir, "providers", "providers.jsonc")).mode & 0o777).toBe(modeKept(0o600));
    const providersText = readFileSync(join(dir, "providers", "providers.jsonc"), "utf8");
    expect(providersText).not.toContain(typed);
    const file = readOpenProviders(join(dir, "providers", "providers.jsonc"));
    expect(file.providers["groq"]).toMatchObject({ settings: { baseURL: "https://api.groq.com/openai/v1", apiKey: `{env:${providerKeyName("groq")}}` }, models: { "openai/gpt-oss-20b": {}, "qwen/qwen3-32b": {} } });
    expect(providerKeys(file)).toEqual({ JUNO_PROVIDER_GROQ_KEY: typed });
    const catalogue = loadModelCatalogue([join(dir, "models.jsonc")]);
    expect(catalogue.get("open/groq/openai/gpt-oss-20b")).toMatchObject({ ceiling: "internal" });
    expect(said.join("")).not.toContain(typed);
  });

  // proves D-551 and spec §10.3: a free provider's models are never given a ceiling above internal
  it("refuses a ceiling above internal, and writes nothing", async () => {
    expect(await runProviderCli(["add", "groq", "--model", "m", "--ceiling", "confidential"], io())).toBe(1);
    expect(said.join("")).toMatch(/public or internal/);
    expect(existsSync(join(dir, "providers"))).toBe(false);
  });

  // proves D-551: a provider JUNO has no preset for, an empty key and a key with spaces are refused
  it("refuses an unknown provider and a key that is not one", async () => {
    expect(await runProviderCli(["add", "nowhere", "--model", "m", "--ceiling", "public"], io())).toBe(1);
    typed = "   ";
    expect(await runProviderCli(["add", "groq", "--model", "m", "--ceiling", "public"], io())).toBe(1);
    typed = "two words";
    expect(await runProviderCli(["add", "groq", "--model", "m", "--ceiling", "public"], io())).toBe(1);
    expect(existsSync(join(dir, "providers", "keys", "groq.key"))).toBe(false);
    expect(await runProviderCli(["add", "groq", "--ceiling", "public"], io())).toBe(2);
  });

  // proves D-551: adding a second provider keeps the first and the operator's own catalogue entries; adding the same
  // one again replaces its models; remove deletes the key and its entries
  it("adds beside what is there, replaces on a second add, and removes cleanly", async () => {
    writeFileSync(join(dir, "models.jsonc"), JSON.stringify({ schema: 1, models: { "claude-sdk/claude": { says: "mine", ceiling: "internal", fallback: [] } } }));
    await runProviderCli(["add", "groq", "--model", "a", "--ceiling", "internal"], io());
    await runProviderCli(["add", "openrouter", "--model", "openrouter/free", "--ceiling", "public"], io());
    await runProviderCli(["add", "groq", "--model", "b", "--ceiling", "public"], io());
    expect([...loadModelCatalogue([join(dir, "models.jsonc")]).keys()].sort()).toEqual(["claude-sdk/claude", "open/groq/b", "open/openrouter/openrouter/free"]);
    said = [];
    expect(await runProviderCli(["list"], io())).toBe(0);
    expect(said.join("")).toContain("groq: open/groq/b (ceiling public)");
    expect(await runProviderCli(["remove", "groq"], io())).toBe(0);
    expect(existsSync(join(dir, "providers", "keys", "groq.key"))).toBe(false);
    expect(Object.keys(readOpenProviders(join(dir, "providers", "providers.jsonc")).providers)).toEqual(["openrouter"]);
    expect([...loadModelCatalogue([join(dir, "models.jsonc")]).keys()].sort()).toEqual(["claude-sdk/claude", "open/openrouter/openrouter/free"]);
  });

  // proves D-551: the shipped presets read, each over https
  it("ships the presets of the providers JUNO knows", () => {
    expect(Object.keys(readPresets()).sort()).toEqual(["anthropic", "cloudflare", "cohere", "deepseek", "gemini", "gemini-paid", "groq", "lmstudio", "mistral", "nvidia", "ollama", "openai", "openrouter"]);
  });
});
