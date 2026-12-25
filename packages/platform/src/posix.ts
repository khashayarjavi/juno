import { accessSync, chmodSync, chownSync, closeSync, constants, type Stats } from "node:fs";
import { type Server, connect } from "node:net";
import process from "node:process";
import type { PlatformChannels, PlatformFiles } from "./contract.js";

/** What Linux and macOS share (Phase 3A Increment 3A.2; D-682): paths that start at `/`, owners and modes, Unix sockets. */

const isCode = (error: unknown, code: string): boolean => error instanceof Error && "code" in error && error.code === code;

/**
 * Windows may rewrite such a name before it opens it (a trailing `.` or space dropped, case ignored, D-172), and a path
 * of its form means another file here, or none: JUNO judges a path only as this system reads it (D-173).
 */
export function posixFormRefusal(path: string): string | null {
  if (path.includes("\\")) return `${JSON.stringify(path)} holds a backslash`;
  if (/^[A-Za-z]:/.test(path)) return `${JSON.stringify(path)} starts with a drive letter`;
  if (path.startsWith("//")) return `${JSON.stringify(path)} starts with // (a UNC path)`;
  return null;
}
const refusal = (path: string): string | null => posixFormRefusal(path) ?? (path.startsWith("/") ? null : `${JSON.stringify(path)} does not start with /`);

export const POSIX_FORM_RULE = "it is a Windows-form path. JUNO governs Claude Code only inside WSL2 and accepts only Linux absolute paths (D-173)";

export const paths: Pick<PlatformFiles, "top" | "refusal" | "formRefusal" | "formRule" | "names" | "within" | "holder" | "writable" | "closeFolder"> = {
  top: () => "/",
  refusal,
  formRefusal: posixFormRefusal,
  formRule: POSIX_FORM_RULE,
  names: (path) => path.split("/").filter((name) => name !== ""),
  within: (path, folder) => {
    const top = folder.replace(/\/+$/, "");
    if (path !== top && !path.startsWith(`${top}/`)) return null;
    const rest = path.slice(top.length + 1);
    return rest === "/" ? "" : rest;
  },
  holder: (_path, { uid, mode }) => ({ uid, mode }),
  writable: (path) => {
    try {
      accessSync(path, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  },
  closeFolder: closeSync,
};

export const socketChannels = (longest: number): PlatformChannels => ({
  listen: (server: Server, path: string, mode: number, group?: number) =>
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        try {
          if (group !== undefined) chownSync(path, process.getuid?.() ?? -1, group);
          chmodSync(path, mode);
        } catch (error: unknown) {
          server.close();
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        resolve();
      });
    }),
  connect: (path) => connect(path),
  address: (path) => path,
  is: (facts: Stats) => facts.isSocket(),
  left: (error) => isCode(error, "ECONNREFUSED"),
  longest,
});
