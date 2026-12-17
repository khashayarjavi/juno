/**
 * The file-oriented patch format (OpenCode 2.5.1's `patch` tool, the one engine `open` offers GPT-family models in place
 * of `edit` and `write`; Phase 1 Increment 1.4, D-527), read strictly, so that JUNO judges every file a patch touches
 * and what runs is exactly what was judged (D-152's rule, applied to a patch).
 *
 * The format, as OpenCode's tool describes it to the model:
 *
 *     *** Begin Patch
 *     *** Add File: <path>          every following line starts with `+` (the new file's lines)
 *     *** Delete File: <path>       nothing follows
 *     *** Update File: <path>       optionally `*** Move to: <path>`, then hunks: `@@ ...` lines and lines starting
 *                                   with ` `, `-` or `+`, and `*** End of File`
 *     *** End Patch
 *
 * The reading is stricter than OpenCode's own, so OpenCode can never find a file operation JUNO did not see:
 *   - every marker starts its line, written exactly as above; any other line whose trimmed text starts with `***` is
 *     refused (OpenCode trims a header line before matching it: an indented `*** Add File:` is a header to it);
 *   - a carriage return, a NUL, or any text before `*** Begin Patch` or after `*** End Patch` is refused;
 *   - a path is non-empty, has no leading or trailing white space and no control character;
 *   - a line inside a file section that is none of the forms above is refused.
 * The patch that runs is then written again from what was read, every path replaced by the absolute host path JUNO
 * judged (OpenCode 2.5.1 applies an absolute path as given; observed 2026-12-17, docs/evidence/phase-1-tools.md).
 */

/** One file operation of a patch. `lines` are the section's lines after its header (and `Move to`), as written. */
export type PatchOperation =
  | { readonly op: "add"; readonly path: string; readonly lines: readonly string[] }
  | { readonly op: "delete"; readonly path: string }
  | { readonly op: "update"; readonly path: string; readonly moveTo: string | null; readonly lines: readonly string[] };

export type PatchReading = { readonly ok: true; readonly operations: readonly PatchOperation[] } | { readonly ok: false; readonly reason: string };

const BEGIN = "*** Begin Patch";
const END = "*** End Patch";
const ADD = "*** Add File: ";
const DELETE = "*** Delete File: ";
const UPDATE = "*** Update File: ";
const MOVE = "*** Move to: ";
const END_OF_FILE = "*** End of File";

/** Whether a text holds a control character (C0, DEL, C1): never part of a path JUNO judges. */
function hasControl(text: string): boolean {
  return [...text].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });
}

function pathOf(line: string, marker: string): string | null {
  const path = line.slice(marker.length);
  if (path === "" || path !== path.trim() || hasControl(path)) return null;
  return path;
}

/** THE reading of a patch's text (D-413): its file operations, or why it is refused. */
export function readPatch(text: string): PatchReading {
  if (text.includes("\r") || text.includes("\0")) return { ok: false, reason: "a patch may not hold a carriage return or a NUL" };
  const lines = text.split("\n");
  // One final newline after the end marker is allowed; nothing else may follow it.
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (lines[0] !== BEGIN) return { ok: false, reason: `a patch must start with the line "${BEGIN}"` };
  if (lines.length < 2 || lines[lines.length - 1] !== END) return { ok: false, reason: `a patch must end with the line "${END}"` };
  const body = lines.slice(1, -1);
  const operations: PatchOperation[] = [];
  let index = 0;
  while (index < body.length) {
    const header = body[index] ?? "";
    index += 1;
    if (header.startsWith(ADD)) {
      const path = pathOf(header, ADD);
      if (path === null) return { ok: false, reason: `line ${String(index + 1)}: the file's path is empty, padded with white space, or holds a control character` };
      const added: string[] = [];
      while (index < body.length && !isMarker(body[index] ?? "")) {
        const line = body[index] ?? "";
        if (!line.startsWith("+")) return { ok: false, reason: `line ${String(index + 2)}: every line of an added file starts with +` };
        added.push(line);
        index += 1;
      }
      operations.push({ op: "add", path, lines: added });
    } else if (header.startsWith(DELETE)) {
      const path = pathOf(header, DELETE);
      if (path === null) return { ok: false, reason: `line ${String(index + 1)}: the file's path is empty, padded with white space, or holds a control character` };
      operations.push({ op: "delete", path });
    } else if (header.startsWith(UPDATE)) {
      const path = pathOf(header, UPDATE);
      if (path === null) return { ok: false, reason: `line ${String(index + 1)}: the file's path is empty, padded with white space, or holds a control character` };
      let moveTo: string | null = null;
      if ((body[index] ?? "").startsWith(MOVE)) {
        moveTo = pathOf(body[index] ?? "", MOVE);
        if (moveTo === null) return { ok: false, reason: `line ${String(index + 2)}: the new path is empty, padded with white space, or holds a control character` };
        index += 1;
      }
      const hunk: string[] = [];
      while (index < body.length && !isHeader(body[index] ?? "")) {
        const line = body[index] ?? "";
        if (!(line === END_OF_FILE || line.startsWith("@@") || line.startsWith(" ") || line.startsWith("+") || line.startsWith("-") || line === "")) {
          return { ok: false, reason: `line ${String(index + 2)}: a changed file's lines start with @@, a space, + or -` };
        }
        hunk.push(line);
        index += 1;
      }
      if (hunk.length === 0) return { ok: false, reason: `line ${String(index + 1)}: a changed file needs at least one hunk` };
      operations.push({ op: "update", path, moveTo, lines: hunk });
    } else {
      return { ok: false, reason: `line ${String(index + 1)}: expected "${ADD.trim()}", "${DELETE.trim()}" or "${UPDATE.trim()}"` };
    }
  }
  if (operations.length === 0) return { ok: false, reason: "a patch must change at least one file" };
  // OpenCode trims a header line before matching it, so an indented marker anywhere is refused: nothing it could take
  // for a file operation may hide inside a section JUNO read as content.
  for (const [at, line] of body.entries()) {
    if (line.trim().startsWith("***") && !isMarker(line)) return { ok: false, reason: `line ${String(at + 2)}: a line starting with *** must be one of the patch's own markers, written exactly` };
  }
  return { ok: true, operations };
}

function isHeader(line: string): boolean {
  return line.startsWith(ADD) || line.startsWith(DELETE) || line.startsWith(UPDATE);
}

function isMarker(line: string): boolean {
  return isHeader(line) || line.startsWith(MOVE) || line === END_OF_FILE;
}

/** Every path a patch names, in order: each file it adds, deletes or changes, and each new path of a move. */
export function patchPaths(operations: readonly PatchOperation[]): string[] {
  return operations.flatMap((operation) => (operation.op === "update" && operation.moveTo !== null ? [operation.path, operation.moveTo] : [operation.path]));
}

/**
 * The patch written again from its operations, each path replaced by `rename(path)`. Null when a renamed path could not
 * be read back as the same path, so the call is denied rather than run as something else.
 */
export function writePatch(operations: readonly PatchOperation[], rename: (path: string) => string): string | null {
  const out: string[] = [BEGIN];
  for (const operation of operations) {
    const path = rename(operation.path);
    if (operation.op === "add") out.push(ADD + path, ...operation.lines);
    else if (operation.op === "delete") out.push(DELETE + path);
    else out.push(UPDATE + path, ...(operation.moveTo === null ? [] : [MOVE + rename(operation.moveTo)]), ...operation.lines);
  }
  out.push(END);
  const text = out.join("\n");
  const back = readPatch(text);
  if (!back.ok) return null;
  const expected = operations.flatMap((operation) => (operation.op === "update" && operation.moveTo !== null ? [rename(operation.path), rename(operation.moveTo)] : [rename(operation.path)]));
  const got = patchPaths(back.operations);
  if (got.length !== expected.length || got.some((path, index) => path !== expected[index])) return null;
  return text;
}
