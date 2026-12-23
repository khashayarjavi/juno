import type { Buffer } from "node:buffer";
import type { ChildProcess } from "node:child_process";
import type { Duplex, PassThrough, Readable, Writable } from "node:stream";

export const KIND: Readonly<Record<"open" | "data" | "end" | "output" | "input" | "inputEnd" | "exit" | "started" | "swept", number>>;
export function frames(stream: Readable, take: (kind: number, connection: number, bytes: Buffer) => void): void;
export function sender(stream: Writable): (kind: number, connection?: number, bytes?: Buffer) => void;
export function outside(child: ChildProcess, open: () => Duplex): { readonly stdin: PassThrough; readonly stdout: PassThrough; readonly started: Promise<void>; code(): number | null; swept(): boolean };
/** Whether this program is held apart from `parent`, a living program of the same person that is not confined. */
export function heldFrom(parent: number): boolean;
