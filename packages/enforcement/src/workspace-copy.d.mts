// Types for workspace-copy.mjs, the sealed workspace copy (DECISIONS.md D-228). The program itself is plain JavaScript
// so that its text runs unchanged in the sealed context (`node --input-type=module -e`).

export type SealedEntry = { readonly path: string; readonly type: "directory"; readonly mode: number } | { readonly path: string; readonly type: "file"; readonly mode: number; readonly sha256: string };
type Opened = { readonly ok: true; readonly fd: number } | { readonly ok: false; readonly reason: string };
type Judge = { readonly mayChange?: (folder: string) => boolean; readonly uid?: number };

export const FILE_MODE: number;
export const DIR_MODE: number;
/** The checkpoint's bounds this run judges by (D-559): from the request's `limits`, or set by a test. */
export function setLimits(value: { readonly entries: number; readonly bytes: number }): void;
export type GlobToken = { readonly kind: "char"; readonly char: string } | { readonly kind: "one" | "name" | "all" | "dirs" } | { readonly kind: "class"; readonly negate: boolean; readonly ranges: readonly (readonly [number, number])[] };
export type IgnoreRule = { readonly negate: boolean; readonly dirOnly: boolean; readonly tokens: readonly GlobToken[] };
export function globMatch(tokens: readonly GlobToken[], text: string): boolean;
export function ignoreRules(patterns: readonly string[]): IgnoreRule[];
export function isIgnored(rules: readonly IgnoreRule[], rel: string, folder: boolean): boolean;
export type ScannedFile = { readonly path: string; readonly fp: string; readonly sha256?: string };
export type Uncaptured = { readonly path: string; readonly why: string };
export function scanTree(rootFd: number, request: { readonly ignore: readonly string[]; readonly gitignore: boolean; readonly known: Readonly<Record<string, string>>; readonly content: boolean }): { readonly rules: string[]; readonly files: ScannedFile[]; readonly uncaptured: Uncaptured[]; readonly contents: Map<string, Buffer> };
export function kernelMayChange(folder: string): boolean;
export function openRootAt(baseFd: number, root: string): Opened;
export function openRoot(base: string, root: string): Opened;
export function listTree(rootFd: number, options?: Judge & { readonly content?: boolean; readonly strict?: boolean }): { readonly ok: true; readonly manifest: SealedEntry[]; readonly contents: Map<string, Buffer> } | { readonly ok: false; readonly reason: string };
export function wanted(manifest: unknown): Map<string, SealedEntry> | string;
export type UndoAnswer = { readonly refused: string[] } | { readonly failed: string; readonly kept: string | null } | { readonly restored: SealedEntry[]; readonly kept: string | null };
export function undoRefusals(baseFd: number, root: string, options?: Judge): string[];
export function undoTo(baseFd: number, root: string, manifest: unknown, content: (hash: string) => Buffer, options?: Judge): UndoAnswer;
export function asideName(name: string, now?: Date): string;
export function remove(dirFd: number, name: string): void;
export function putFiles(rootFd: number, items: readonly { readonly path: string; readonly sha256: string | null; readonly now?: string | null }[], content: (hash: string) => Buffer, options?: Judge): { readonly change: () => { readonly put: readonly { readonly path: string; readonly replaced: string | null }[]; readonly contents: Map<string, Buffer> } };
export function restoreTree(rootFd: number, manifest: unknown, content: (hash: string) => Buffer, options?: Judge): void;
export function main(argv: readonly string[], input: () => Promise<string>): Promise<unknown>;
export function readStdin(): Promise<string>;
/** How the program reaches folders and files, when it is not inside the sealed container (D-684). */
export type CopySystem = {
  readonly folds: boolean;
  readonly at: (folder: number, name: string | Buffer) => string | Buffer;
  readonly self: (folder: number) => string;
  readonly root: (path: string) => number;
  readonly enter: (folder: number, name: string) => number;
  readonly read: (folder: number, name: string) => number;
  readonly make: (folder: number, name: string, mode?: number) => number;
  readonly close: (fd: number) => void;
  readonly holdBy: (folder: number, name: string) => void;
  readonly patiently: <T>(step: () => T) => T;
  readonly rename: (from: string | Buffer, to: string | Buffer) => void;
  readonly unlink: (path: string | Buffer) => void;
  readonly fixed: boolean;
};
export function useSystem(own: CopySystem): void;
