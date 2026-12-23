import { readFileSync } from "node:fs";
import process from "node:process";
import type { PlatformAccounts } from "../contract.js";

const read = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};
const rows = (text: string | null): string[][] => (text ?? "").split("\n").map((line) => line.split(":"));

/** The name of the user `uid`, from the system's list; `the user with uid <n>` when it has none. */
function nameOf(uid: number): string {
  const row = rows(read("/etc/passwd")).find(([name, , id]) => name !== undefined && name !== "" && id !== undefined && /^\d+$/.test(id) && Number(id) === uid);
  return row?.[0] ?? `the user with uid ${String(uid)}`;
}

/** D-437: whether `name` is in group `gid`, as a member (the group list) or by its primary group (the account list). */
export function accountInGroup(name: string, gid: number, groups: string, accounts: string): boolean {
  const members = rows(groups).find((fields) => Number(fields[2]) === gid)?.[3]?.split(",").map((each) => each.trim()) ?? [];
  return members.includes(name) || rows(accounts).some((fields) => fields[0] === name && Number(fields[3]) === gid);
}

export const accounts: PlatformAccounts = {
  separate: true,
  self: {
    get started() { return process.getuid?.() ?? -1; },
    get acting() { return process.geteuid?.() ?? -1; },
    get group() { return process.getgid?.() ?? -1; },
    get actingGroup() { return process.getegid?.() ?? -1; },
  },
  nameOf,
  // Both lists must be there to be judged: read as they are, so a missing one is an error and never "no".
  inGroup: (name, group) => accountInGroup(name, group, readFileSync("/etc/group", "utf8"), readFileSync("/etc/passwd", "utf8")),
  lists: () => ({ accounts: read("/etc/passwd"), groups: read("/etc/group") }),
};
