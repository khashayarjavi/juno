/**
 * The Parameter Registry's structural rules (Phase 0 Increment 0.2 item 6; spec/architecture.md §5.2; D-487), as pure
 * functions over source texts, so each is run on the real tree (no findings) and on planted sources (a finding each):
 *
 * - R1, one definition per parameter: every `defineParameter` call is `const <HANDLE> = defineParameter({ id: "<id>"`,
 *   and no id or handle is declared twice.
 * - R2, read only through the registry: product code touches a handle only as `.read(<HANDLE>)`, `.origin(<HANDLE>)`,
 *   `<HANDLE>.id`, in an import or export list, or in its package's `*_PARAMETERS` list; and no product code but the
 *   declaration names a parameter's id as a string (which would read it some other way).
 * - R3, no unread parameter: every handle is read (`.read(<HANDLE>)`) somewhere in product code.
 *
 * Product code is `packages/<package>/src/**`, except the config package's own source, which defines the registry.
 */

export type Sources = readonly (readonly [path: string, text: string])[];
export type Definition = { readonly id: string; readonly handle: string; readonly path: string };

const PRODUCT = /^packages\/(?!config\/)[^/]+\/src\//;

/** The text with its comments blanked, so a name in a comment is never read as a use. */
export function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (match, before: string) => before + " ".repeat(match.length - before.length));
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** R1: the definitions in `sources`, and every finding against one definition per parameter. */
export function definitions(sources: Sources): { readonly found: readonly Definition[]; readonly findings: readonly string[] } {
  const found: Definition[] = [];
  const findings: string[] = [];
  for (const [path, raw] of sources) {
    if (!PRODUCT.test(path)) continue;
    const text = withoutComments(raw);
    const calls = [...text.matchAll(/\bdefineParameter\s*\(/g)].length;
    const declared = [...text.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*defineParameter\s*\(\s*\{\s*id:\s*"([^"]+)"/g)];
    if (declared.length !== calls) findings.push(`${path}: a defineParameter call is not written \`const <HANDLE> = defineParameter({ id: "<id>", ...\`, so its id cannot be read`);
    for (const match of declared) found.push({ handle: match[1] ?? "", id: match[2] ?? "", path });
  }
  for (const definition of found) {
    const sameId = found.filter((other) => other.id === definition.id);
    if (sameId.length > 1 && sameId[0] === definition) findings.push(`the parameter ${definition.id} is defined ${String(sameId.length)} times: ${sameId.map((other) => `${other.path} (${other.handle})`).join(", ")}`);
    const sameHandle = found.filter((other) => other.handle === definition.handle);
    if (sameHandle.length > 1 && sameHandle[0] === definition) findings.push(`the handle ${definition.handle} names ${String(sameHandle.length)} definitions: ${sameHandle.map((other) => other.path).join(", ")}`);
  }
  return { found, findings };
}

/** The spans of `text` where a handle may stand without being a use: import and export lists, `*_PARAMETERS` lists. */
function allowedSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  for (const match of text.matchAll(/\b(?:import|export)\s+(?:type\s+)?\{[^}]*\}\s*from\s*"[^"]*"/g)) spans.push([match.index, match.index + match[0].length]);
  for (const match of text.matchAll(/\bexport\s+const\s+[A-Z][A-Z0-9_]*_PARAMETERS\s*=\s*Object\.freeze\(\s*\[[^\]]*\]\s*\)/g)) spans.push([match.index, match.index + match[0].length]);
  return spans;
}

/** R2: every use of a parameter other than through the registry. */
export function readsOutsideRegistry(sources: Sources, found: readonly Definition[]): string[] {
  const findings: string[] = [];
  for (const [path, raw] of sources) {
    if (!PRODUCT.test(path)) continue;
    const text = withoutComments(raw);
    const spans = allowedSpans(text);
    for (const definition of found) {
      const name = escape(definition.handle);
      for (const match of text.matchAll(new RegExp(`\\b${name}\\b`, "g"))) {
        const at = match.index;
        if (spans.some(([start, end]) => at >= start && at < end)) continue;
        const before = text.slice(Math.max(0, at - 40), at);
        const after = text.slice(at + definition.handle.length, at + definition.handle.length + 40);
        if (/\bconst\s+$/.test(before) && /^\s*=\s*defineParameter\s*\(/.test(after) && path === definition.path) continue;
        if (/\.(?:read|origin)\(\s*$/.test(before) && /^\s*\)/.test(after)) continue;
        if (/^\.id\b/.test(after)) continue;
        const line = text.slice(0, at).split("\n").length;
        findings.push(`${path}:${String(line)}: ${definition.handle} (${definition.id}) is used other than through the registry's read (D-487)`);
      }
      if (path !== definition.path && text.includes(`"${definition.id}"`)) findings.push(`${path}: names the parameter id "${definition.id}" as a string; read it through its handle (D-487)`);
    }
  }
  return findings;
}

/** R3: every parameter no product code reads. */
export function unreadParameters(sources: Sources, found: readonly Definition[]): string[] {
  const product = sources.filter(([path]) => PRODUCT.test(path)).map(([, raw]) => withoutComments(raw));
  return found.filter((definition) => !product.some((text) => new RegExp(`\\.read\\(\\s*${escape(definition.handle)}\\s*\\)`).test(text))).map((definition) => `the parameter ${definition.id} (${definition.handle}, ${definition.path}) is registered but never read (D-487)`);
}
