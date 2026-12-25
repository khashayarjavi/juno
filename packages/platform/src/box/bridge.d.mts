import type { Buffer } from "node:buffer";
import type { ChildProcess } from "node:child_process";
import type { Duplex, PassThrough, Readable, Writable } from "node:stream";

export const KIND: Readonly<Record<"open" | "data" | "end" | "output" | "input" | "inputEnd" | "exit" | "started" | "swept" | "reach", number>>;
export function frames(stream: Readable, take: (kind: number, connection: number, bytes: Buffer) => void, most?: number, refuse?: () => void): void;
export function sender(stream: Writable): (kind: number, connection?: number, bytes?: Buffer) => void;
export function outside(child: ChildProcess, open: () => Duplex | null): { readonly stdin: PassThrough; readonly stdout: PassThrough; readonly started: Promise<void>; reach(port: number): Duplex; code(): number | null; swept(): boolean };
export function loopback(port: number): Duplex;
