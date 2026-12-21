import { type KeyObject, createPublicKey } from "node:crypto";
import { canonicalJson } from "../../journal/src/index.js";
import { publicKeyFromOpenSsh, sshsigSign, sshsigVerify } from "./sshsig.js";

/**
 * Grant signatures (spec §3.2, v0.6 C1; DECISIONS.md D-115).
 *
 * A grant carries `signature`: an Ed25519 signature by the operator's key, in OpenSSH's SSHSIG format (namespace
 * `juno-grant`, SHA-512; the blob in base64, D-124), over the canonical JSON (the journal's own canonical form) of
 * every other field of the grant. The operator makes it with `ssh-keygen -Y sign` and a key held by the Windows
 * OpenSSH agent (D-093, D-124); tests make the identical bytes in memory. The operator's private key lives outside every
 * container and outside any state the runner can write; JUNO holds only the operator's public key, the trust anchor,
 * and only ever verifies. A grant whose signature is missing or does not verify against the trust anchor does not
 * exist: lookup refuses it (`signature_invalid`).
 *
 * Signing and verifying use Node's built-in `node:crypto` (no package).
 */

/**
 * The operator's public keys: what every grant's signature is checked against. One key, or several (Increment 1.12
 * item 2, D-573): the anchor file holds one OpenSSH public key per line, so the Windows Hello key joins the first key and
 * the first stays valid for the grants it signed.
 */
export type TrustAnchor = KeyObject | readonly KeyObject[];

/** Every key of a trust anchor. */
export function anchorKeys(anchor: TrustAnchor): readonly KeyObject[] {
  return Array.isArray(anchor) ? (anchor as readonly KeyObject[]) : [anchor as KeyObject];
}

/** Whether two trust anchors hold the same keys, in the same order. */
export function sameAnchor(a: TrustAnchor, b: TrustAnchor): boolean {
  const left = anchorKeys(a);
  const right = anchorKeys(b);
  return left.length === right.length && left.every((key, index) => right[index] !== undefined && key.equals(right[index]));
}

/** The bytes a grant's signature covers: the canonical JSON of every field but `signature`. */
export function grantSigningBytes(grant: Readonly<Record<string, unknown>>): Uint8Array {
  const { signature: _signature, ...fields } = grant;
  void _signature;
  return new TextEncoder().encode(canonicalJson(fields));
}

/** Signs a grant's fields with an Ed25519 private key; returns the grant with its `signature`. The operator's side only. */
export function signGrant<T extends Readonly<Record<string, unknown>>>(grant: T, privateKey: KeyObject): T & { readonly signature: string } {
  if (privateKey.asymmetricKeyType !== "ed25519" || privateKey.type !== "private") throw new TypeError("a grant is signed with an Ed25519 private key");
  return { ...grant, signature: sshsigSign(grantSigningBytes(grant), privateKey) };
}

/** Whether a grant's signature verifies against the trust anchor. A missing, malformed or wrong signature does not. */
export function grantSignatureValid(grant: Readonly<Record<string, unknown>>, anchor: TrustAnchor): boolean {
  const signature = grant["signature"];
  if (typeof signature !== "string" || signature === "") return false;
  return sshsigVerify(grantSigningBytes(grant), signature, anchor);
}

/**
 * Reads a trust anchor from a PEM public key (Ed25519), or from OpenSSH public key lines, one key per line (`ssh-ed25519
 * AAAA…`, the operator's `.pub` file, D-124; `ssh-rsa AAAA…` of at least 2,048 bits, his Windows Hello key, D-573).
 * Blank lines and lines starting with `#` are skipped. Refuses anything else, and a file with no key.
 */
export function trustAnchorFromPem(text: string): TrustAnchor {
  if (!text.trimStart().startsWith("ssh-") && !text.trimStart().startsWith("#")) {
    const key = createPublicKey(text);
    if (key.asymmetricKeyType !== "ed25519") throw new TypeError("the trust anchor must be an Ed25519 public key");
    return key;
  }
  const keys = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#")).map((line) => publicKeyFromOpenSsh(line));
  if (keys.length === 0) throw new TypeError("the trust anchor holds no public key");
  return keys.length === 1 ? (keys[0] as KeyObject) : Object.freeze(keys);
}
