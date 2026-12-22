/**
 * The inputs a remote server wants repeated in a header (`x-mcp-header`, MCP 2026-07-28, Streamable HTTP): the reading
 * of a tool's schema for them, and the writing of a value into a header.
 */

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/;
const SCALARS: ReadonlySet<unknown> = new Set(["string", "integer", "boolean"]);

type Schema = Readonly<Record<string, unknown>>;
type Mirrored = { readonly ok: true; readonly headers: (args: Readonly<Record<string, unknown>>) => Record<string, string> } | { readonly ok: false; readonly reason: string };

const isSchema = (value: unknown): value is Schema => typeof value === "object" && value !== null && !Array.isArray(value);

/** A header's value: plain ASCII as it is, anything else in the protocol's base64 form. */
export function headerValue(value: string): string {
  const plain = /^[\x20-\x7e]*$/.test(value) && value === value.trim() && !(value.startsWith("=?base64?") && value.endsWith("?="));
  return plain ? value : `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

export function headerParams(schema: Schema): Mirrored {
  const found: { readonly name: string; readonly path: readonly string[] }[] = [];
  let reason: string | null = null;
  const walk = (value: unknown, path: readonly string[] | null): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item, null);
      return;
    }
    if (!isSchema(value)) return;
    const header = value["x-mcp-header"];
    // A property may itself be called x-mcp-header; its value is then a schema, never a header's name.
    if (header !== undefined && !(isSchema(header) && path === null)) {
      if (path === null || path.length === 0) reason ??= "it wants an input in a header that JUNO cannot find in a call";
      else if (typeof header !== "string" || !TOKEN.test(header)) reason ??= "it wants an input in a header with a name that is not one";
      else if (!SCALARS.has(value["type"])) reason ??= "it wants an input in a header that is not one plain value";
      else if (found.some(({ name }) => name.toLowerCase() === header.toLowerCase())) reason ??= "it wants two inputs in one header";
      else found.push({ name: header, path });
    }
    for (const [key, member] of Object.entries(value)) {
      if (key === "properties" && isSchema(member)) for (const [name, property] of Object.entries(member)) walk(property, path === null ? null : [...path, name]);
      else if (key !== "x-mcp-header" && key !== "default" && key !== "const" && key !== "enum" && key !== "examples") walk(member, null);
    }
  };
  walk(schema, []);
  if (reason !== null) return { ok: false, reason };
  return {
    ok: true,
    headers: (args) =>
      Object.fromEntries(
        found.flatMap(({ name, path }) => {
          const value = path.reduce<unknown>((at, key) => (isSchema(at) && Object.hasOwn(at, key) ? at[key] : undefined), args);
          return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? [[`Mcp-Param-${name}`, headerValue(String(value))]] : [];
        }),
      ),
  };
}
