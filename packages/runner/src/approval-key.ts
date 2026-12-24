import { trustAnchorFromPem } from "../../enforcement/src/index.js";

/**
 * THE trust anchor's text once the person approves with the key of `line` (D-573, D-586): it is the last key, the one he
 * approves with now; every key already there stays valid for the grants it signed. A line JUNO would not trust throws.
 */
export function withApprovalKey(existing: string, line: string): string {
  const added = line.trim();
  if (added.includes("\n") || !/^ssh-(rsa|ed25519) [A-Za-z0-9+/]+={0,2}( [^\n]*)?$/.test(added)) throw new Error("it is not one OpenSSH public key line");
  trustAnchorFromPem(added);
  const keyOf = (each: string): string => each.trim().split(/\s+/).slice(0, 2).join(" ");
  const lines = existing.split(/\r?\n/).filter((each) => each.trim() !== "" && keyOf(each) !== keyOf(added));
  return `${[...lines, added].join("\n")}\n`;
}
