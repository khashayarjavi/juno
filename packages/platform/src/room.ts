import { existsSync, statSync, statfsSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Free space on a drive (DECISIONS.md D-750): THE way JUNO asks for it (D-413), on every system the same. What is free
 * is what this person may still write, so a limit on their account counts too.
 */

/** The folder at `path`, or the nearest one above it that is there: what will be made there comes on its drive. */
const nearest = (path: string): string => (existsSync(path) || dirname(path) === path ? path : nearest(dirname(path)));

/** How many bytes are free where `path` is or would be made. */
export function freeRoom(path: string): number {
  const { bavail, bsize } = statfsSync(nearest(path));
  return bavail * bsize;
}

/** `bytes` as a person reads them. */
export const roomText = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${String(Math.ceil(bytes / 1e6))} MB`);

/** What is going to be written: how much, and in which folder. */
export type RoomNeeded = { readonly path: string; readonly bytes: number };

/**
 * Why `needs` do not fit, in one sentence that says how much is needed and where; null when they do. What lies on one
 * drive is counted together.
 */
export function roomRefusal(needs: readonly RoomNeeded[], free: (path: string) => number = freeRoom): string | null {
  const drive = ({ path }: RoomNeeded): number => statSync(nearest(path)).dev;
  const short = [...new Set(needs.map(drive))].flatMap((one) => {
    const on = needs.filter((each) => drive(each) === one);
    const [bytes, left] = [on.reduce((sum, each) => sum + each.bytes, 0), free(on[0]?.path ?? "")];
    return left >= bytes ? [] : [`${roomText(bytes)} must be free on the drive that holds ${on.map(({ path }) => path).join(" and ")}, and ${roomText(left)} is`];
  });
  return short.length === 0 ? null : `There is not enough free space: ${short.join("; ")}`;
}
