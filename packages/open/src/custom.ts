import { addressRefusal, isOwn } from "./address.js";
import { formNamed, keyHeaders } from "./forms/forms.js";
import { listed } from "./listing.js";
import type { ReachFetch } from "./reach.js";

/**
 * A provider he adds himself (D-777, D-778): his address as he types it, the forms JUNO tries there, and where each one
 * lists its models. The key goes to that address alone: every address tried here has its origin, and no redirect is followed.
 */

/** The forms in the order they are tried: the one most speak first. */
export const TRIED_FORMS: readonly string[] = Object.freeze(["openai", "anthropic", "gemini"]);

/** The address he typed as one to ask below, or why it cannot be one. A pasted request's path is taken off. */
export function typedAddress(typed: string): { readonly address: string } | { readonly refused: string } {
  const text = typed.trim();
  const whole = text.includes("://") ? text : `${/^(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(text) ? "http" : "https"}://${text}`;
  const url = URL.parse(whole);
  if (url === null || text === "") return { refused: "that is not an address" };
  const wrong = addressRefusal(url);
  if (wrong !== null) return { refused: wrong };
  return { address: url.href.replace(/\/+$/, "").replace(/\/(chat\/completions|completions|messages|models)$/, "") };
}

/** Where a form may stand below an address: there, or below its version's folder where he left that out. */
export function basesFor(form: string, address: string): readonly string[] {
  return /\/v\d[a-z0-9]*(\/openai)?$/.test(address) ? [address] : [address, `${address}${form === "gemini" ? "/v1beta" : "/v1"}`];
}

/** Where a form lists its models. */
export const listUrl = (form: string, base: string): string => `${base}/models${form === "anthropic" ? "?limit=1000" : form === "gemini" ? "?pageSize=1000" : ""}`;

export type Found = { readonly form: string; readonly base: string; readonly models: readonly { readonly id: string; readonly context: number | null; readonly sees: boolean | null }[] };
/** What looking came to: a list; or why there is none, where the key or the line is the reason. */
export type Looked = { readonly found: Found | null; readonly refused: string | null; readonly unreached: string | null };

/** Looks for a model list at the address, in each of `forms`. */
export async function look(address: string, forms: readonly string[], key: string, call: ReachFetch, why: (error: unknown) => string): Promise<Looked> {
  let refused: string | null = null;
  let unreached: string | null = null;
  let answered = false;
  for (const form of forms) {
    const asked = formNamed(form);
    if (asked === null) continue;
    for (const base of basesFor(form, address)) {
      try {
        const answer = await call(listUrl(form, base), { ...keyHeaders(asked, key), accept: "application/json" });
        answered = true;
        // What the form most speak says of the key is what counts: the others refuse its way of sending it.
        if ([401, 403].includes(answer.status) && form === forms[0]) refused = `it refused your key (HTTP ${String(answer.status)})`;
        const models = answer.status >= 200 && answer.status < 300 ? listed(answer.body) : null;
        if (models !== null && models.length > 0) {
          const strip = form === "gemini" ? /^models\// : null;
          return { found: { form, base, models: models.filter((model) => !model.unfit).map(({ id, context, sees }) => ({ id: strip === null ? id : id.replace(strip, ""), context, sees })) }, refused: null, unreached: null };
        }
      } catch (error: unknown) {
        unreached = why(error);
      }
    }
    // Nothing answers there at all: the other forms stand at the same place.
    if (!answered) break;
  }
  return { found: null, refused, unreached: answered ? null : unreached };
}

/** The id of a provider of his, from the name he gives: not one that is taken. */
export function providerId(title: string, taken: (id: string) => boolean): string {
  const plain = title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "");
  const stem = /^[a-z]/.test(plain) ? plain : `custom${plain === "" ? "" : `-${plain}`}`;
  for (let at = 1; ; at += 1) {
    const id = at === 1 ? stem : `${stem}-${String(at)}`;
    if (!taken(id)) return id;
  }
}

/** What using a provider of his costs, as far as JUNO knows: nothing is known but that a server of this computer's is his own. */
export const costOfAddress = (address: string): "own" | "unknown" => {
  const url = URL.parse(address);
  return url !== null && isOwn(url) ? "own" : "unknown";
};
