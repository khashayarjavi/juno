import { type KeyObject, createHash, createPublicKey, sign, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeOutbound } from "../../registry/src/index.js";

/**
 * Grant signatures in OpenSSH's SSHSIG format (spec §3.2, v0.6 C1; DECISIONS.md D-124), so the operator signs with
 * `ssh-keygen -Y sign` and a key held only by the Windows OpenSSH agent (the OS keychain, D-093). Format, from
 * OpenSSH's PROTOCOL.sshsig (read 2026-11-04):
 *
 *   blob   = "SSHSIG" || uint32 1 || string(public key) || string(namespace) || string(reserved) || string(hash alg)
 *            || string(signature)
 *   signed = "SSHSIG" || string(namespace) || string(reserved) || string(hash alg) || string(H(message))
 *
 * JUNO accepts exactly one profile, and refuses everything else: an Ed25519 key, the namespace `juno-grant`, an empty
 * reserved field, SHA-512. The `signature` field of a grant is the blob in base64 (the armour's body, unwrapped).
 * Ed25519 is deterministic, so this module and `ssh-keygen` produce the same bytes for the same key and message
 * (proved in `packages/enforcement/test/sshsig.test.ts` against the real program).
 */

export const GRANT_NAMESPACE = "juno-grant";
const MAGIC = Buffer.from("SSHSIG", "ascii");
const HASH = "sha512";
const KEY_TYPE = "ssh-ed25519";

function sshString(data: Uint8Array | string): Buffer {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

/** Reads SSH wire strings in order; throws on anything short or left over. */
class Reader {
  #offset = 0;
  constructor(readonly bytes: Buffer) {}
  raw(length: number): Buffer {
    if (this.#offset + length > this.bytes.length) throw new Error("truncated");
    const out = this.bytes.subarray(this.#offset, this.#offset + length);
    this.#offset += length;
    return out;
  }
  uint32(): number {
    return this.raw(4).readUInt32BE(0);
  }
  string(): Buffer {
    return this.raw(this.uint32());
  }
  end(): void {
    if (this.#offset !== this.bytes.length) throw new Error("trailing bytes");
  }
}

/** The raw 32-byte Ed25519 public key of a KeyObject (public or private). */
function rawEd25519(key: KeyObject): Buffer {
  const publicKey = key.type === "private" ? createPublicKey(key) : key;
  if (publicKey.asymmetricKeyType !== "ed25519") throw new TypeError("an Ed25519 key is required");
  const jwk = publicKey.export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new TypeError("an Ed25519 key is required");
  return Buffer.from(jwk.x, "base64url");
}

/** The SSH wire encoding of an Ed25519 public key. */
export function sshPublicKeyBlob(key: KeyObject): Buffer {
  return Buffer.concat([sshString(KEY_TYPE), sshString(rawEd25519(key))]);
}

/** An Ed25519 public key from an OpenSSH public key line (`ssh-ed25519 AAAA... comment`). */
export function publicKeyFromOpenSsh(line: string): KeyObject {
  const [type, base64, ...rest] = line.trim().split(/\s+/);
  void rest;
  if (type !== KEY_TYPE || base64 === undefined) throw new TypeError("an OpenSSH ssh-ed25519 public key is required");
  const reader = new Reader(Buffer.from(base64, "base64"));
  if (reader.string().toString("utf8") !== KEY_TYPE) throw new TypeError("the key blob is not ssh-ed25519");
  const raw = reader.string();
  reader.end();
  if (raw.length !== 32) throw new TypeError("an Ed25519 public key is 32 bytes");
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") }, format: "jwk" });
}

function signedData(message: Uint8Array): Buffer {
  return Buffer.concat([MAGIC, sshString(GRANT_NAMESPACE), sshString(""), sshString(HASH), sshString(createHash(HASH).update(message).digest())]);
}

/** Signs `message` in JUNO's SSHSIG profile with an Ed25519 private key; returns the blob in base64. */
export function sshsigSign(message: Uint8Array, privateKey: KeyObject): string {
  if (privateKey.asymmetricKeyType !== "ed25519" || privateKey.type !== "private") throw new TypeError("a grant is signed with an Ed25519 private key");
  const signature = sign(null, signedData(message), privateKey);
  const version = Buffer.alloc(4);
  version.writeUInt32BE(1);
  return Buffer.concat([
    MAGIC,
    version,
    sshString(sshPublicKeyBlob(privateKey)),
    sshString(GRANT_NAMESPACE),
    sshString(""),
    sshString(HASH),
    sshString(Buffer.concat([sshString(KEY_TYPE), sshString(signature)])),
  ]).toString("base64");
}

/** The blob of an armoured SSH signature (`-----BEGIN SSH SIGNATURE-----` …), in base64. */
export function sshsigFromArmored(text: string): string {
  const match = /^-----BEGIN SSH SIGNATURE-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END SSH SIGNATURE-----\r?\n?$/.exec(text);
  if (match === null || match[1] === undefined) throw new TypeError("not an armoured SSH signature");
  return match[1].replace(/\s+/g, "");
}

/**
 * Whether `blob` (base64) is a valid signature of `message` by the anchor, in JUNO's profile only: the blob's key is
 * the anchor, the namespace `juno-grant`, nothing reserved, SHA-512, an Ed25519 signature that verifies.
 */
export function sshsigVerify(message: Uint8Array, blob: string, anchor: KeyObject): boolean {
  try {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(blob)) return false;
    const reader = new Reader(Buffer.from(blob, "base64"));
    if (!reader.raw(6).equals(MAGIC)) return false;
    if (reader.uint32() !== 1) return false;
    if (!reader.string().equals(sshPublicKeyBlob(anchor))) return false;
    if (reader.string().toString("utf8") !== GRANT_NAMESPACE) return false;
    if (reader.string().length !== 0) return false;
    if (reader.string().toString("utf8") !== HASH) return false;
    const inner = new Reader(reader.string());
    reader.end();
    if (inner.string().toString("utf8") !== KEY_TYPE) return false;
    const signature = inner.string();
    inner.end();
    if (signature.length !== 64) return false;
    return verify(null, signedData(message), anchor, signature);
  } catch {
    return false;
  }
}

/** `ssh-keygen` ran past the bound it was given and was stopped (D-271). */
class SshKeygenTimeout extends Error {}

/**
 * Signs `message` with `ssh-keygen -Y sign` (the operator's side only; D-124). `publicKeyFile` names the operator's
 * `.pub` file: its private half is held by the OpenSSH agent (on Windows, the agent service keeps it in the user's
 * security context), so no private key file need exist. The message goes through a file in a fresh temporary
 * directory, which is removed afterwards; nothing runs through a shell.
 */
export async function sshKeygenSign(message: Uint8Array, publicKeyFile: string, program = "ssh-keygen", timeoutMs?: number): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "juno-sign-"));
  try {
    const file = join(dir, "grant.bytes");
    writeFileSync(file, message, { mode: 0o600 });
    const result = await executeOutbound({ file: program, args: ["-Y", "sign", "-n", GRANT_NAMESPACE, "-O", `hashalg=${HASH}`, "-f", publicKeyFile, file] }, timeoutMs === undefined ? {} : { timeoutMs });
    if (result.exitCode === null && result.signal === "SIGKILL" && timeoutMs !== undefined) throw new SshKeygenTimeout();
    if (result.exitCode !== 0) throw new Error(`ssh-keygen -Y sign failed: ${result.stderr.toString("utf8").trim()}`);
    return sshsigFromArmored(readFileSync(`${file}.sig`, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `juno grant sign --ssh-key` refused before signing, in plain words for the operator (D-271). */
export class SshAgentRefusal extends Error {
  override readonly name = "SshAgentRefusal";
}

/** How long `ssh-add -L` may take to answer which keys the agent holds (D-271). */
export const AGENT_LIST_TIMEOUT_MS = 10_000;
/** How long `ssh-keygen -Y sign` may run once the agent holds the key: a backstop, never a wait for a passphrase (D-271). */
export const AGENT_SIGN_TIMEOUT_MS = 30_000;

const LOAD_IT = "Load the key from its backup with `ssh-add <backup path>` and type its passphrase there (docs/operator-setup.md, Part B step 6), then run this command again.";

/**
 * Whether the OpenSSH agent holds the private half of the Ed25519 key in `publicKeyFile` (D-271, finding 21 of the
 * field report): the agent's own list (`ssh-add -L`) holds a line with the very key. `false` when the agent answers
 * that it holds no such key; it throws `SshAgentRefusal` when the agent cannot be asked (not running, not reachable,
 * no answer in time), since then JUNO cannot know.
 */
export async function sshAgentHolds(publicKeyFile: string, program = "ssh-add", timeoutMs = AGENT_LIST_TIMEOUT_MS): Promise<boolean> {
  let wanted: Buffer;
  try {
    wanted = sshPublicKeyBlob(publicKeyFromOpenSsh(readFileSync(publicKeyFile, "utf8")));
  } catch (error: unknown) {
    throw new SshAgentRefusal(`${publicKeyFile} is not your signing key's public half (an OpenSSH ssh-ed25519 line, the file ending in .pub): ${error instanceof Error ? error.message : String(error)}; nothing was signed.`);
  }
  let result: Awaited<ReturnType<typeof executeOutbound>>;
  try {
    result = await executeOutbound({ file: program, args: ["-L"] }, { timeoutMs });
  } catch (error: unknown) {
    throw new SshAgentRefusal(`JUNO could not run ssh-add to ask the OpenSSH agent which keys it holds (${error instanceof Error ? error.message : String(error)}), so nothing was signed and ssh-keygen was not started. ${LOAD_IT}`);
  }
  const said = `${result.stdout.toString("utf8")}\n${result.stderr.toString("utf8")}`;
  if (result.exitCode === 0) {
    return result.stdout.toString("utf8").split(/\r?\n/).some((line) => {
      const [type, base64] = line.trim().split(/\s+/);
      return type === KEY_TYPE && base64 !== undefined && Buffer.from(base64, "base64").equals(wanted);
    });
  }
  // `ssh-add -L` ends with 1 and says so when the agent runs and holds no key at all.
  if (result.exitCode === 1 && /no identities/i.test(said)) return false;
  const why = result.exitCode === null ? `it did not answer within ${String(timeoutMs / 1000)} s` : said.trim().split(/\r?\n/)[0] ?? `exit code ${String(result.exitCode)}`;
  throw new SshAgentRefusal(`JUNO could not ask the OpenSSH agent which keys it holds (ssh-add -L: ${why}), so nothing was signed and ssh-keygen was not started. Check that the agent runs (\`ssh-add -l\` answers it), then: ${LOAD_IT}`);
}

/**
 * `juno grant sign --ssh-key` (D-271): first checks that the agent holds the key for `publicKeyFile`, and refuses at once,
 * in plain words, when it does not; only then signs with `ssh-keygen -Y sign`, which then signs through the agent and
 * asks for no passphrase. Without that check, `ssh-keygen` would look for the private key file and ask for its
 * passphrase on the console, waiting for ever when nobody is there to type it. The signing run is bounded too (a
 * backstop for a key removed from the agent in between): past the bound it is stopped and nothing is signed.
 */
export async function sshAgentSign(message: Uint8Array, publicKeyFile: string, programs: { readonly keygen?: string; readonly add?: string; readonly timeoutMs?: number } = {}): Promise<string> {
  if (!(await sshAgentHolds(publicKeyFile, programs.add ?? "ssh-add"))) {
    throw new SshAgentRefusal(`your signing key (the private half of ${publicKeyFile}) is not loaded in the OpenSSH agent, so nothing was signed and ssh-keygen was not started: without the key in the agent, ssh-keygen would ask for the key's passphrase and wait for it. ${LOAD_IT}`);
  }
  const timeoutMs = programs.timeoutMs ?? AGENT_SIGN_TIMEOUT_MS;
  try {
    return await sshKeygenSign(message, publicKeyFile, programs.keygen ?? "ssh-keygen", timeoutMs);
  } catch (error: unknown) {
    if (error instanceof SshKeygenTimeout) throw new SshAgentRefusal(`ssh-keygen did not finish signing within ${String(timeoutMs / 1000)} s, so JUNO stopped it and nothing was signed (the key may have left the agent in between, and ssh-keygen was then waiting for a passphrase). ${LOAD_IT}`);
    throw error;
  }
}
