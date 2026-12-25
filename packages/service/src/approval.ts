/**
 * How the operator approves (layers L1, L0; the director's ruling of 2026-12-22, D-584 to D-587): the methods, and the
 * one place that says which method a key, a signature or this install uses. A grant is always the operator's signature
 * by a key in the trust anchor; the method is only how Windows lets him use that key:
 *
 *   hello    Windows Hello (his PIN, fingerprint or face), D-573;
 *   device   a key Windows keeps for his account, used after JUNO's own approval window and Windows' own confirmation,
 *            D-585;
 *   kept     a key JUNO keeps in the person's own settings folder, used after his yes in JUNO's own window: macOS, Linux,
 *            and a Windows that gives neither of the two (D-732);
 *   other    a key set up by hand (docs/operator-setup.md), before JUNO Setup made one.
 *
 * JUNO Setup names each key it makes in the trust anchor's own line (root's file, one OpenSSH public key a line), so the
 * method of a signature is read from the key that verified it, never from what a caller says. The last key line is the
 * key JUNO Setup set up last: the current method.
 */

import { type ApprovalWay, platform } from "../../platform/src/index.js";

export const APPROVAL_METHODS = ["hello", "device", "kept", "other"] as const;
export type ApprovalMethod = (typeof APPROVAL_METHODS)[number];

/** THE way a method is (D-413), one for every method on every system. */
function wayOf(method: ApprovalMethod): ApprovalWay {
  const way = platform().approval.ways.find(({ id }) => id === method);
  if (way === undefined) throw new Error(`this system's driver names no way of approving called ${method}`);
  return way;
}

/** The name JUNO Setup writes after each key it makes, and the method it means. */
const KEY_NAMES: ReadonlyMap<string, ApprovalMethod> = new Map(APPROVAL_METHODS.flatMap((method) => {
  const { key } = wayOf(method);
  return key === null ? [] : [[key, method] as const];
}));

type AnchorKey = { readonly blob: string; readonly method: ApprovalMethod };

/** The anchor's OpenSSH key lines, in order, each with its method. An anchor in PEM form has none. */
function anchorKeyLines(anchorText: string): AnchorKey[] {
  return anchorText.split(/\r?\n/).flatMap((line) => {
    const read = /^ssh-(?:rsa|ed25519) ([A-Za-z0-9+/]+={0,2})(?: (.*))?$/.exec(line.trim());
    return read?.[1] === undefined ? [] : [{ blob: read[1], method: KEY_NAMES.get(read[2] ?? "") ?? "other" }];
  });
}

/** THE current approval method (D-413): the method of the anchor's last key; null when it names no key line. */
export function currentApproval(anchorText: string): ApprovalMethod | null {
  return anchorKeyLines(anchorText).at(-1)?.method ?? null;
}

/**
 * THE method that made a signature the trust anchor already verified (D-413): the method of the anchor key the SSHSIG
 * blob names ("SSHSIG", version, then the public key as an SSH string); `other` for a key with no line of its own.
 */
export function approvedWith(signature: string, anchorText: string): ApprovalMethod {
  const bytes = Buffer.from(signature, "base64");
  const start = "SSHSIG".length + 8;
  const key = bytes.length < start ? "" : bytes.subarray(start, start + bytes.readUInt32BE(start - 4)).toString("base64");
  return anchorKeyLines(anchorText).find((line) => line.blob === key)?.method ?? "other";
}

/** THE plain words for a method (D-413). */
export function approvalWords(method: ApprovalMethod): string {
  return wayOf(method).words;
}
