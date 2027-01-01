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
  /** What its use costs: "free" only where its own terms say so; "own": it runs on this computer (D-780). */
  readonly cost: "free" | "paid" | "own" | "unknown";
  /** What he is told beside it; "" for nothing. */
  readonly note: string;
  /** What he must give to add it: a key, and for some an account ID. */
  readonly needs: readonly ("key" | "account")[];
  /** His keys of it (D-799). `end`: a key's last four characters, "" for one too short to show any of. `limit`: when it last reached its provider's limit, null if it has not since it last answered. */
  readonly keys: readonly { readonly id: number; readonly name: string; readonly end: string; readonly using: boolean; readonly limit: string | null }[];
  /** One he added himself (D-777): where it is, how it is asked, and whether a key goes with it; null for one JUNO knows. */
  readonly own: { readonly address: string; readonly form: string; readonly keyed: boolean } | null;
};

/** A provider he describes himself (D-777). `provider`: the one of his it changes. `model`: a name he types, where it lists none. */
export type CustomProvider = { readonly provider?: string; readonly title: string; readonly address: string; readonly key?: string; readonly form?: string; readonly model?: string };

/** A key the provider accepted, held until the operator has picked from the provider's live models. */
export type ProviderOffer = { readonly offer: string; readonly provider: string; /** Its name, as JUNO keeps it. */ readonly title?: string; /** It lists no models: he types their names. */ readonly typed?: boolean; readonly models: readonly { readonly model: string; readonly chosen: boolean; readonly paid: boolean }[] };

export interface ProviderControl {
  list(): readonly ProviderView[];
  /** Checks a key with its provider (the kept one when `key` is null) and reads its live models; saves nothing. Throws, in plain words, when the check fails. */
  offer(provider: string, key: string | null, account?: string | null): Promise<ProviderOffer>;
  /** The same for a provider he describes: JUNO tries the forms there and reads its models. Saves nothing. */
  custom(input: CustomProvider): Promise<ProviderOffer>;
  /** Saves the offered key and these models of the offer; they are usable from now on. */
  add(offer: string, models: readonly string[]): ProviderView;
  /** One small real question with a tool call, to a model of it (the first, unless named): does it work, and if not, why. */
  test(provider: string, model?: string | null): Promise<{ readonly ok: boolean; readonly detail: string }>;
  /** Checks one more key of a provider he has and keeps it under his name for it; the key in use stays in use (D-799). */
  addKey(provider: string, name: string, key: string): Promise<ProviderView>;
  /** From now on the provider is asked with this key: at his word alone. */
  useKey(provider: string, key: number): ProviderView;
  renameKey(provider: string, key: number, name: string): ProviderView;
  /** Never the one in use. */
  removeKey(provider: string, key: number): ProviderView;
  /** Deletes the key and its models; running sessions are refused by the provider's gateway from now on. */
  remove(provider: string): void;
}
