// Types for agent-launcher.mjs, the agent account's launcher (DECISIONS.md D-511). The program itself is plain
// JavaScript so that its text runs unchanged from a root-owned copy as the agent account.
import type { Server } from "node:net";

export const FRAME: Readonly<{ launch: "L"; input: "I"; close: "C"; kill: "K"; started: "S"; output: "O"; exit: "X"; refused: "R"; gone: "G" }>;
export const MAX_FRAME: number;
export const SIGNALS: readonly string[];
export const RESERVED_VARIABLES: readonly string[];
export const LAUNCH_MARK: string;

export type LauncherConfig = { readonly socket: string; readonly homes: string; readonly programs: readonly string[]; readonly account_home?: string };
export type CheckedLaunch = { readonly program: string; readonly args: string[]; readonly cwd: string; readonly env: Record<string, string>; readonly remove: string[]; readonly home: "account" | "private" };

export function frame(type: string, payload?: Buffer | string): Buffer;
export class FrameReader {
  push(chunk: Buffer): { readonly type: string; readonly payload: Buffer }[];
}
export function parseConfig(value: unknown): LauncherConfig;
export function accountHome(config: LauncherConfig, account?: () => string): string;
export function checkLaunch(config: LauncherConfig, request: unknown): { readonly ok: true; readonly launch: CheckedLaunch } | { readonly ok: false; readonly reason: string };
export function childEnvironment(own: Readonly<Record<string, string | undefined>>, launch: CheckedLaunch, home: { readonly path: string; readonly private: boolean }, mark: string): Record<string, string>;
export function markedProcesses(mark: string, proc?: string): number[];
export function startOf(pid: number, proc?: string): number;
export function mayBeAlive(mark: string, since: number, others: ReadonlySet<string>, account?: number, proc?: string, list?: () => string[], started?: () => number | null): number[] | null;
export function serve(config: LauncherConfig, log?: (record: Record<string, unknown>) => void): Promise<Server>;
export function readConfigFile(path: string): LauncherConfig;
export function main(argv: readonly string[]): Promise<void>;
