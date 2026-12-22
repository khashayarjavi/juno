import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { providerReach } from "../src/reach.js";

// Phase 1 Increment 1.10 item 2 (D-564): `juno doctor`'s provider check. Each configured key is tried against its
// provider's model list; only the provider's name and whether the key was answered are reported, never the key.

const KEY = "a-stand-in-key-never-shown";
let dir = "";

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function providers(entries: Record<string, { baseURL: string; key: string | null }>): string {
  dir = mkdtempSync(join(tmpdir(), "juno-reach-"));
  mkdirSync(join(dir, "keys"));
  const keys: Record<string, string> = {};
  const listed: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(entries)) {
    const keyName = `JUNO_PROVIDER_${name.toUpperCase()}_KEY`;
    if (entry.key !== null) {
      writeFileSync(join(dir, "keys", `${name}.key`), `${entry.key}\n`);
      keys[keyName] = join(dir, "keys", `${name}.key`);
    }
    listed[name] = { name, package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: entry.baseURL, apiKey: `{env:${keyName}}` }, models: { m: { name: "m" } } };
  }
  const path = join(dir, "providers.jsonc");
  writeFileSync(path, JSON.stringify({ schema: 1, providers: listed, keys }));
  return path;
}

describe("Increment 1.10 item 2: each provider key's reachability (D-564)", () => {
  // proves item 2: each configured key is asked of its provider, and judged by the answer's status alone; OpenRouter is
  // asked at its key's own address, since its model list answers anyone, a wrong key included (D-594, seen 2026-12-22)
  it("asks each provider's model list with its key, and reports only whether it was answered", async () => {
    const path = providers({ groq: { baseURL: "https://api.groq.com/openai/v1", key: KEY }, openrouter: { baseURL: "https://openrouter.ai/api/v1/", key: KEY }, gemini: { baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", key: KEY }, down: { baseURL: "https://down.example", key: KEY } });
    const asked: { url: string; headers: Readonly<Record<string, string>> }[] = [];
    const reached = await providerReach(path, (url, headers) => {
      asked.push({ url, headers });
      if (url.startsWith("https://down.example")) return Promise.reject(Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } }));
      return Promise.resolve({ status: url.includes("groq") ? 200 : url.includes("openrouter") ? 401 : 503, body: "" });
    });
    expect(asked.map((call) => call.url)).toEqual(["https://down.example/models", "https://generativelanguage.googleapis.com/v1beta/openai/models", "https://api.groq.com/openai/v1/models", "https://openrouter.ai/api/v1/key"]);
    expect(asked.every((call) => call.headers["authorization"] === `Bearer ${KEY}`)).toBe(true);
    expect(reached).toEqual([
      { name: "down", ok: false, detail: "its address could not be reached (ENOTFOUND)" },
      { name: "gemini", ok: false, detail: "its address answered HTTP 503" },
      { name: "groq", ok: true, detail: "its address answered your key" },
      { name: "openrouter", ok: false, detail: "it refused your key (HTTP 401)" },
    ]);
    expect(JSON.stringify(reached)).not.toContain(KEY);
  });

  // proves item 2 (a key goes only where it belongs): an address that is not https gets no key, and a provider whose
  // key JUNO does not keep is reported, without any call
  it("sends no key to an address that is not https, and names a missing key", async () => {
    const path = providers({ plain: { baseURL: "http://plain.example/v1", key: KEY }, keyless: { baseURL: "https://keyless.example/v1", key: null } });
    let calls = 0;
    const reached = await providerReach(path, () => {
      calls += 1;
      return Promise.resolve({ status: 200, body: "" });
    });
    expect(calls).toBe(0);
    expect(reached).toEqual([
      { name: "keyless", ok: false, detail: "it names no key JUNO keeps" },
      { name: "plain", ok: false, detail: "its address is not an https address, so JUNO sends it no key" },
    ]);
  });

  // proves D-564's network rule (packages/runner/test/groq.test.ts lists this file): its one network call is a GET to the
  // address it is given, following no redirect; it opens no socket of its own
  it("makes one kind of call: a GET that follows no redirect", () => {
    const source = readFileSync(new URL("../src/reach.ts", import.meta.url), "utf8");
    expect(source.match(/\bfetch\(/g)).toHaveLength(1);
    expect(source).toContain('fetch(url, { method: "GET", headers: { ...headers }, redirect: "manual", signal: ');
    expect(source).not.toMatch(/node:(?:net|tls|https?|dgram)\b|undici|WebSocket/);
  });
});
