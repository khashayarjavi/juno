/**
 * The operator's AI providers and their keys, as the Service API offers them (the director's ruling of 2026-12-22 item 2;
 * D-594; Service API 1.5). The service keeps no key and knows no provider: an engine package that has providers brings a
 * `ProviderControl` when the service hosts it (architecture §5.4), and the service passes each request to it. No answer
 * here ever holds a key.
 */

/** One provider JUNO knows: whether the operator's key is there, and the models he uses from it. */
export type ProviderView = {
  readonly name: string;
  readonly title: string;
  /** Where the operator makes a key. */
  readonly key_page: string;
  readonly added: boolean;
  readonly models: readonly { readonly engine: string; readonly model: string; readonly ceiling: string }[];
};

/** A key the provider accepted, held until the operator has picked from the provider's live models. */
export type ProviderOffer = { readonly offer: string; readonly provider: string; readonly models: readonly { readonly model: string; readonly chosen: boolean; readonly paid: boolean }[] };

export interface ProviderControl {
  list(): readonly ProviderView[];
  /** Checks a key with its provider (the kept one when `key` is null) and reads its live models; saves nothing. Throws, in plain words, when the check fails. */
  offer(provider: string, key: string | null): Promise<ProviderOffer>;
  /** Saves the offered key and these models of the offer; they are usable from now on. */
  add(offer: string, models: readonly string[]): ProviderView;
  test(provider: string): Promise<{ readonly ok: boolean; readonly detail: string }>;
  /** Deletes the key and its models; running sessions are refused by the provider's gateway from now on. */
  remove(provider: string): void;
}
