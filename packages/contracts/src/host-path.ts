import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { AbsolutePath, WORK_NAMESPACE } from "./grant.js";
import { platform } from "../../platform/src/index.js";

/**
 * A path on this machine, in its system's own form (Phase 3A Increment 3A.2; D-682): `/home/me/project`, or
 * `C:\Users\me\project` on Windows. What is absolute, and what lies in what, is the platform contract's answer (D-413).
 * Never a path of the capability namespace (`AbsolutePath`, `WorkPath`), which is `/work/...` on every system.
 */

/** Whether `path` is an absolute path in the form this system takes. */
export const isHostPath = (path: string): boolean => path.length <= 4096 && !path.includes("\0") && platform().files.refusal(path) === null;

/** An absolute path of this machine. */
export const HostAddress = z.string().refine(isHostPath, "must be an absolute path");

/** The same, and normalised: no empty, `.` or `..` part, and no separator at its end except the top's own. */
export const HostPath = HostAddress.refine((path) => {
  const { names, within } = platform().files;
  const parts = names(path);
  return !parts.some((name) => name === "." || name === "..") && (parts.length === 0 || !/[\\/]$/.test(path)) && !/[^\\/][\\/]{2}/.test(path) && within(path, path) === "";
}, "must be normalised (no empty, '.' or '..' segments, no trailing slash)");
export type HostPath = z.infer<typeof HostPath>;

/** How a capability or a grant names a program: by its whole address, as this system writes one, or as the sealed container's Linux does. */
export const ProgramPath = AbsolutePath.or(HostPath);

/** Whether `path` is `folder` or in it. A path of another form is in nothing. */
export const hostPathWithin = (path: string, folder: string): boolean => isHostPath(path) && isHostPath(folder) && platform().files.within(path, folder) !== null;

/** Whether one of two paths contains the other. A path of another form (a resolved one may be) cannot be told apart from any: yes. */
export const hostPathsOverlap = (a: string, b: string): boolean => !isHostPath(a) || !isHostPath(b) || hostPathWithin(a, b) || hostPathWithin(b, a);

/** Whether `path` overlaps the capability namespace (`/work`), where a path of this system can be written so at all. */
export const inWorkNamespace = (path: string): boolean => isHostPath(WORK_NAMESPACE) && hostPathsOverlap(path, WORK_NAMESPACE);

/** A path as the system resolves it; one that does not exist yet, at its nearest existing ancestor. */
export function hostPathResolved(path: string, realpath: (path: string) => string): string {
  let at = path;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpath(at), ...rest);
    } catch {
      const above = dirname(at);
      if (above === at) return path;
      rest.unshift(basename(at));
      at = above;
    }
  }
}
