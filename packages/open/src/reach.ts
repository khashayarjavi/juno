import { addressRefusal, isOwn } from "./address.js";
import { listUrl } from "./custom.js";
import { formNamed, keyHeaders } from "./forms/forms.js";
import { providerKeys, readOpenProviders } from "./providers-file.js";
import { type ProviderPreset, accountIn, presetFor, readPresets } from "./store.js";

/**
 * Each configured provider key's reachability, for `juno doctor` (Phase 1 Increment 1.10 item 2; D-564): the provider's
 * model list (`GET <baseURL>/models`) is asked with the key, which costs no tokens. What is reported is
 * the provider's name and whether its address answered the key: never the key, and never what the provider sent back.
 * A key is only ever sent to an https address.
 *
 * `/keys` in JUNO checks a key the same way (D-594): THE check is `checkKey`, on the provider's preset.
 */

export type ProviderReach = { readonly name: string; readonly ok: boolean; readonly detail: string };
/** The one call each check makes: an HTTPS GET with headers, answering the status and body (node's `fetch` on the machine). */
export type ReachFetch = (url: string, headers: Readonly<Record<string, string>>) => Promise<{ readonly status: number; readonly body: string }>;

const KEY_REFERENCE = /^\{env:([A-Z][A-Z0-9_]{0,63})\}$/;

/** Why a call did not reach its address, in plain words: the system's error code when there is one, never a header. */
export function unreached(error: unknown): string {
  const cause = (error as { cause?: { code?: unknown } }).cause;
  if ((error as { name?: unknown }).name === "TimeoutError") return "it did not answer in time (the parameter engine.open.provider_check_seconds)";
  const code = typeof cause?.code === "string" ? cause.code : null;
  return `its address could not be reached${code === null ? "" : ` (${code})`}`;
}

/** What a provider made of a key: accepted, with its live model list as it sent it, or why not, in plain words. */
export type KeyCheck = { readonly ok: true; readonly detail: string; readonly models: string } | { readonly ok: false; readonly detail: string };

/**
 * THE check of a key with its provider (D-413, D-564, D-594): the address that answers only a good key, then the model
 * list. The answer never holds the key, nor what the provider said about it.
 */
export async function checkKey(preset: Pick<ProviderPreset, "form" | "listed_as" | "check" | "refused" | "list">, key: string, call: ReachFetch): Promise<KeyCheck> {
  const form = formNamed(preset.listed_as ?? preset.form);
  const headers = { ...(form === null ? {} : keyHeaders(form, key)), accept: "application/json" };
  try {
    const answered = await call(preset.check, headers);
    if (preset.refused.includes(answered.status)) return { ok: false, detail: `it refused your key (HTTP ${String(answered.status)})` };
    if (answered.status < 200 || answered.status >= 300) return { ok: false, detail: `its address answered HTTP ${String(answered.status)}` };
    const listed = preset.list.url === preset.check ? answered : await call(preset.list.url, headers);
    if (listed.status < 200 || listed.status >= 300) return { ok: false, detail: `its model list answered HTTP ${String(listed.status)}` };
    return { ok: true, detail: "its address answered your key", models: listed.body };
  } catch (error: unknown) {
    return { ok: false, detail: unreached(error) };
  }
}

export async function providerReach(providersPath: string, call: ReachFetch): Promise<readonly ProviderReach[]> {
  const file = readOpenProviders(providersPath);
  const keys = providerKeys(file);
  const presets = readPresets();
  const reached: ProviderReach[] = [];
  for (const [name, provider] of Object.entries(file.providers).sort(([a], [b]) => a.localeCompare(b))) {
    const baseURL = provider.settings?.["baseURL"];
    const reference = provider.settings?.["apiKey"];
    const keyName = typeof reference === "string" ? KEY_REFERENCE.exec(reference)?.[1] : undefined;
    const url = typeof baseURL === "string" ? URL.parse(baseURL) : null;
    if (typeof baseURL !== "string" || url === null || addressRefusal(url) !== null) {
      reached.push({ name, ok: false, detail: "its address is not an https address, so JUNO sends it no key" });
      continue;
    }
    // A server of this computer's, or one he added without a key, is asked without one.
    const key = reference === undefined && (isOwn(url) || provider.custom === true) ? "" : keyName === undefined ? undefined : keys[keyName];
    if (key === undefined) {
      reached.push({ name, ok: false, detail: "it names no key JUNO keeps" });
      continue;
    }
    // The preset's own check when it is that provider at that address; else (the operator's own entry) its model list.
    const address = baseURL.replace(/\/+$/, "");
    const known = Object.hasOwn(presets, name) ? presets[name] : undefined;
    const filled = known === undefined ? undefined : presetFor(known, accountIn(known, address));
    const form = formNamed(provider.form)?.name ?? "openai";
    const models = listUrl(form, address);
    const { ok, detail } = await checkKey(filled?.baseURL === address ? filled : { form, check: models, refused: [401, 403], list: { url: models, strip: "", free_only: false, skip: [], paid: [] } }, key, call);
    reached.push({ name, ok, detail });
  }
  return reached;
}

/**
 * The machine's call: node's `fetch`, GET, following no redirect (a key never goes to an address it was not given for),
 * given up after `seconds` when set.
 */
export const reachWithin = (seconds: number | null): ReachFetch => async (url, headers) => {
  const answer = await fetch(url, { method: "GET", headers: { ...headers }, redirect: "manual", signal: seconds === null ? null : AbortSignal.timeout(seconds * 1000) });
  return { status: answer.status, body: await answer.text() };
};
export const machineReachFetch: ReachFetch = reachWithin(null);
