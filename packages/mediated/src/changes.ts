import { z } from "zod";

/**
 * Phase 1 Increment 1.7 (layers L1, L8; D-546, D-547): the changes a mode C session's writes and edits made, each kept
 * before it ran, and the operator's undos of them. Every fact here is a replay of the session's journal notes, by the
 * one fold `foldChange` (D-413): a service that starts again reads them back exactly as they were.
 */

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const WorkFile = z.string().startsWith("/work/").max(4096);
/** A reversible root: /work itself, or a folder under it. */
const WorkRoot = z.union([z.literal("/work"), WorkFile]);

/** One file of a change: the reversible workspace it lies in, its path (under /work), and its content before (null: absent). */
export const ChangeFile = z.strictObject({ root: WorkRoot, path: WorkFile, before: Hash.nullable() });
export type ChangeFile = z.infer<typeof ChangeFile>;

/** The note journalled before a write or an edit is handed out: the files it may change, kept as they were (D-546). */
export const ChangeNote = z.strictObject({ type: z.literal("change"), call_seq: z.number().int(), tool_use_id: z.string().nullable(), tool: z.string(), files: z.array(ChangeFile).min(1) });

/**
 * The note journalled once a change's call has answered (D-685): what each of its files then held (null: absent), so an
 * undo can tell JUNO's own work from what somebody else did to the file since.
 */
export const ChangeAfterNote = z.strictObject({ type: z.literal("change_after"), call_seq: z.number().int(), files: z.array(z.strictObject({ path: WorkFile, after: Hash.nullable() })).min(1) });

/** One file of a change undone: the change (by its call) and the file. */
export const UndonePart = z.strictObject({ call_seq: z.number().int(), path: WorkFile });

/**
 * The note of an undo (D-547), whatever its outcome: who asked, what was asked, the outcome and its reason, the parts it
 * undid (empty unless something was put back), and each file put back: what it now holds (`to`, null: removed) and
 * what it held before the undo (`replaced`, kept in the checkpoint store, so an undo loses nothing).
 */
export const UndoNote = z.strictObject({
  type: z.literal("change_undo"),
  by: z.string().min(1),
  asked: z.strictObject({ count: z.number().int().min(1), file: WorkFile.nullable(), anyway: z.literal(true).optional() }),
  outcome: z.enum(["undone", "refused", "failed"]),
  reason: z.string().nullable(),
  parts: z.array(UndonePart),
  restored: z.array(z.strictObject({ path: WorkFile, to: Hash.nullable(), replaced: Hash.nullable() })),
  /** What each file an undo did not finish held before it, by its name in the store (D-767): the user is told only that JUNO keeps it. */
  kept: z.array(z.strictObject({ path: WorkFile, held: Hash })).optional(),
});
export type UndoNote = z.infer<typeof UndoNote>;

/** A file of a change as the fold keeps it: whether it has been undone, and what the change left in it (undefined: not known). */
type FoldedFile = ChangeFile & { undone: boolean; after?: string | null };
/** A change as the fold keeps it: its call, its tool, and its files. */
export type Change = { readonly call_seq: number; readonly tool: string; readonly files: FoldedFile[] };

/**
 * THE fold of a session's change notes (D-413): a `change` adds a change; a `change_after` says what it left; an undo
 * marks the parts it undid. Any other
 * payload leaves the log as it is. The same function replays the journal at a start and follows each note as it is
 * written.
 */
export function foldChange(log: Change[], payload: unknown): void {
  const change = ChangeNote.safeParse(payload);
  if (change.success) {
    log.push({ call_seq: change.data.call_seq, tool: change.data.tool, files: change.data.files.map((file) => ({ ...file, undone: false })) });
    return;
  }
  const left = ChangeAfterNote.safeParse(payload);
  if (left.success) {
    const files = log.find((candidate) => candidate.call_seq === left.data.call_seq)?.files ?? [];
    for (const { path, after } of left.data.files) for (const file of files) if (file.path === path) file.after = after;
    return;
  }
  const undo = UndoNote.safeParse(payload);
  if (!undo.success) return;
  for (const part of undo.data.parts) {
    const file = log.find((candidate) => candidate.call_seq === part.call_seq)?.files.find((candidate) => candidate.path === part.path);
    if (file !== undefined) file.undone = true;
  }
}

/**
 * What an undo asks: how many changes (default 1), and, when given, only the changes to this file (under /work).
 * `anyway`: the operator was shown what was changed by somebody else since, and wants the undo all the same (D-685).
 */
export type UndoAsk = { readonly count: number; readonly file: string | null; readonly anyway?: true };

/** One part an undo plans: the session (its run id), the change's call, the file and its workspace. */
export type PlannedPart = { readonly session: string; readonly call_seq: number; readonly root: string; readonly path: string };

/**
 * An undo's plan: the parts it undoes and, per file, the content it puts back (the oldest undone part's `before`), what
 * JUNO's newest change left in it (`now`; undefined: not known), and whether somebody else changed it between two of the
 * changes the undo takes back (`between`).
 */
export type PlannedFile = { readonly root: string; readonly path: string; readonly to: string | null; readonly now: string | null | undefined; readonly between: boolean };
export type UndoPlan = { readonly ok: true; readonly parts: readonly PlannedPart[]; readonly files: readonly PlannedFile[] } | { readonly ok: false; readonly reason: string };

/**
 * THE undo plan (D-413, D-547), over the logs of a service session's runs, oldest run first. Without a file: the last
 * `count` changes that still have a file not undone, newest first, each with all its files not yet undone. With a file:
 * the last `count` changes to that file not yet undone, that file only. Each file named goes back to what it held before
 * the oldest change of the plan that touched it.
 */
export function undoPlan(logs: readonly { readonly session: string; readonly changes: readonly Change[] }[], ask: UndoAsk): UndoPlan {
  const ordered = logs.flatMap(({ session, changes }) => changes.map((change) => ({ session, change })));
  const chosen: { session: string; change: Change; files: FoldedFile[] }[] = [];
  for (const { session, change } of ordered.toReversed()) {
    if (chosen.length >= ask.count) break;
    const files = change.files.filter((file) => !file.undone && (ask.file === null || file.path === ask.file));
    if (files.length > 0) chosen.push({ session, change, files });
  }
  if (chosen.length === 0) return { ok: false, reason: ask.file === null ? "there is no change left to undo in this session" : `there is no change to ${ask.file} left to undo in this session` };
  const parts = chosen.flatMap(({ session, change, files }) => files.map((file) => ({ session, call_seq: change.call_seq, root: file.root, path: file.path })));
  // Newest first, so the last value set for a file is the oldest chosen change's `before`.
  const back = new Map<string, PlannedFile>();
  for (const { files } of chosen) {
    for (const file of files) {
      const newer = back.get(file.path);
      back.set(file.path, { root: file.root, path: file.path, to: file.before, now: newer === undefined ? file.after : newer.now, between: newer !== undefined && (newer.between || file.after !== newer.to) });
    }
  }
  return { ok: true, parts, files: [...back.values()] };
}

/** What somebody changed in a file after JUNO's change of it: the lines that differ, from line `from`, as JUNO left them and as they are now. Null for a file that is no text. */
export type SinceView = { readonly path: string; readonly known: boolean; readonly removed: boolean; readonly lines: { readonly from: number; readonly left: readonly string[]; readonly now: readonly string[] } | null };

/** The lines in which two texts differ: all that lies between their common start and their common end. */
export function changedLines(left: Buffer, now: Buffer): SinceView["lines"] {
  if (left.includes(0) || now.includes(0)) return null;
  const [a, b] = [left, now].map((bytes) => bytes.toString("utf8").split(/\r?\n/)) as [string[], string[]];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  return { from: start + 1, left: a.slice(start, a.length - end), now: b.slice(start, b.length - end) };
}
