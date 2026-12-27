/**
 * THE reading of a provider's model list (D-413; D-778), whichever of the forms it comes in: `data` (OpenAI's and
 * Anthropic's), `models` (Gemini's and Cohere's) or `result` (Cloudflare's).
 */

export type Listed = { readonly id: string; readonly context: number | null; /** It says that it takes no tools, or that it does not chat. */ readonly unfit: boolean; /** Its listed prices are all zero. */ readonly free: boolean; /** Whether it takes pictures, where the list says so (D-783). */ readonly sees: boolean | null };

const table = (value: unknown): Readonly<Record<string, unknown>> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** The models of a list's body, or null when it is no list. */
export function listed(body: string): readonly Listed[] | null {
  let read: unknown;
  try {
    read = JSON.parse(body);
  } catch {
    return null;
  }
  const { data, models, result } = table(read);
  const [entries, fields]: readonly [unknown, readonly string[]] = Array.isArray(data) ? [data, ["id"]] : Array.isArray(models) ? [models, ["id", "name"]] : Array.isArray(result) ? [result, ["name"]] : [Array.isArray(read) ? read : null, ["id"]];
  if (!Array.isArray(entries)) return null;
  const found = entries.map((entry): Listed | null => {
    const model = table(entry);
    const id = fields.map((field) => model[field]).find((value): value is string => typeof value === "string" && value !== "");
    if (id === undefined) return null;
    const context = [model["context_length"], model["context_window"], model["max_input_tokens"], model["inputTokenLimit"]].find((size): size is number => typeof size === "number" && Number.isInteger(size) && size > 0 && size <= 100_000_000);
    const tools = model["supported_parameters"];
    const methods = model["supportedGenerationMethods"];
    const pricing = table(model["pricing"]);
    const taken = table(model["architecture"])["input_modalities"];
    const vision = table(model["capabilities"])["vision"];
    return {
      id,
      context: context ?? null,
      sees: Array.isArray(taken) ? taken.includes("image") : typeof vision === "boolean" ? vision : null,
      unfit: model["supports_tools"] === false || (Array.isArray(tools) && !tools.includes("tools")) || (Array.isArray(methods) && !methods.includes("generateContent")),
      free: model["pricing"] !== undefined && ["prompt", "completion"].every((price) => Number(pricing[price] ?? Number.NaN) === 0),
    };
  });
  // A list with entries none of which names a model is not a list of models.
  const named = found.filter((model): model is Listed => model !== null);
  return entries.length > 0 && named.length === 0 ? null : named;
}
