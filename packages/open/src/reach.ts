import { providerKeys, readOpenProviders } from "./host.js";

/**
 * Each configured provider key's reachability, for `juno doctor` (Phase 1 Increment 1.10 item 2; D-564): the provider's
 * OpenAI-compatible model list (`GET <baseURL>/models`) is asked with the key, which costs no tokens. What is reported is
 * the provider's name and whether its address answered the key: never the key, and never what the provider sent back.
 * A key is only ever sent to an https address.
 */

export type ProviderReach = { readonly name: string; readonly ok: boolean; readonly detail: string };
/** The one call each check makes: an HTTPS GET with headers, answering the status (node's `fetch` on the machine). */
export type ReachFetch = (url: string, headers: Readonly<Record<string, string>>) => Promise<{ readonly status: number }>;

const KEY_REFERENCE = /^\{env:([A-Z][A-Z0-9_]{0,63})\}$/;

/** Why a call did not reach its address, in plain words: the system's error code when there is one, never a header. */
function unreached(error: unknown): string {
  const cause = (error as { cause?: { code?: unknown } }).cause;
  const code = typeof cause?.code === "string" ? cause.code : null;
  return `its address could not be reached${code === null ? "" : ` (${code})`}`;
}

export async function providerReach(providersPath: string, call: ReachFetch): Promise<readonly ProviderReach[]> {
  const file = readOpenProviders(providersPath);
  const keys = providerKeys(file);
  const reached: ProviderReach[] = [];
  for (const [name, provider] of Object.entries(file.providers).sort(([a], [b]) => a.localeCompare(b))) {
    const baseURL = provider.settings?.["baseURL"];
    const reference = provider.settings?.["apiKey"];
    const keyName = typeof reference === "string" ? KEY_REFERENCE.exec(reference)?.[1] : undefined;
    const key = keyName === undefined ? undefined : keys[keyName];
    if (typeof baseURL !== "string" || !baseURL.startsWith("https://")) {
      reached.push({ name, ok: false, detail: "its address is not an https address, so JUNO sends it no key" });
      continue;
    }
    if (key === undefined) {
      reached.push({ name, ok: false, detail: "it names no key JUNO keeps" });
      continue;
    }
    try {
      const { status } = await call(`${baseURL.replace(/\/+$/, "")}/models`, { authorization: `Bearer ${key}`, accept: "application/json" });
      if (status >= 200 && status < 300) reached.push({ name, ok: true, detail: "its address answered your key" });
      else if (status === 401 || status === 403) reached.push({ name, ok: false, detail: `it refused your key (HTTP ${String(status)})` });
      else reached.push({ name, ok: false, detail: `its address answered HTTP ${String(status)}` });
    } catch (error: unknown) {
      reached.push({ name, ok: false, detail: unreached(error) });
    }
  }
  return reached;
}

/** The machine's call: node's `fetch`, GET, following no redirect (a key never goes to an address it was not given for). */
export const machineReachFetch: ReachFetch = async (url, headers) => {
  const answer = await fetch(url, { method: "GET", headers: { ...headers }, redirect: "manual" });
  await answer.body?.cancel();
  return { status: answer.status };
};
