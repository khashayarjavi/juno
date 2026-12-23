import { readFileSync, readlinkSync } from "node:fs";
import { hostname } from "node:os";
import process from "node:process";
import type { PlatformProcesses } from "../contract.js";
import { processUids } from "./agent-account.js";

/** Field 22 of a `/proc/<pid>/stat` line, read after the last `)` so a command name holding spaces or `)` is skipped. */
export function startTimeOfStat(line: string): { readonly pid: number; readonly start: number } | null {
  const open = line.indexOf(" (");
  const close = line.lastIndexOf(")");
  if (open <= 0 || close < open) return null;
  const pid = Number(line.slice(0, open));
  // After ")": state is field 3, so starttime (field 22) is the 20th word.
  const words = line.slice(close + 1).trim().split(/\s+/);
  const start = Number(words[19]);
  if (!Number.isSafeInteger(pid) || pid < 1 || words.length < 20 || !/^\d+$/.test(words[19] ?? "") || !Number.isSafeInteger(start)) return null;
  return { pid, start };
}

const readStat = (pid: number | "self"): { readonly pid: number; readonly start: number } | null => {
  try {
    return startTimeOfStat(readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
  } catch {
    return null;
  }
};

const readTrimmed = (path: string, pattern: RegExp): string | null => {
  try {
    const value = readFileSync(path, "utf8").trim();
    return pattern.test(value) ? value : null;
  } catch {
    return null;
  }
};

export const processes: PlatformProcesses = {
  pid: process.pid,
  bareEnvironment: () => ({}),
  hostId(): string | null {
    const machine = readTrimmed("/etc/machine-id", /^[0-9a-f]{32}$/);
    const name = hostname();
    return machine === null || name === "" ? null : `${machine}/${name}`;
  },
  bootId(): string | null {
    return readTrimmed("/proc/sys/kernel/random/boot_id", /^[0-9a-f-]{36}$/);
  },
  pidNamespace(): string | null {
    try {
      return readlinkSync("/proc/self/ns/pid");
    } catch {
      return null;
    }
  },
  // Containers and WSL's instances each number their own (D-270).
  oneNumbering: false,
  isRunning(pid: number): boolean | null {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error: unknown) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ESRCH") return false;
      // EPERM: the process exists but belongs to someone else.
      if (code === "EPERM") return true;
      return null;
    }
  },
  startTime(pid: number): number | null {
    // `/proc` must be this PID namespace's: its view of this process must carry this process's own PID.
    const self = readStat("self");
    if (self?.pid !== process.pid) return null;
    const other = readStat(pid);
    return other?.pid === pid ? other.start : null;
  },
  accountsOf: (pid) => processUids(pid),
};
