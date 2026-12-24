import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sshPublicKeyBlob, sshsigSign } from "../../enforcement/src/index.js";
import { type PlatformPlaces, platform } from "../../platform/src/index.js";

/**
 * The approval key JUNO keeps itself (D-732), where the system gives no key that only the person's own confirmation
 * releases: in JUNO's settings folder, which no sandbox of an AI's program opens and the kernel protects. It signs only
 * after the person's yes in JUNO's own window (own-desk.ts).
 */
export const keptKeyPath = (at: PlatformPlaces): string => join(at.etc, "approval-key.pem");

/** The trust anchor's line of the kept key, which is made the first time and never replaced. */
export function keptKeyLine(at: PlatformPlaces): string {
  const path = keptKeyPath(at);
  if (!existsSync(path)) platform().secrets.keep(path, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  const name = platform().approval.ways.find(({ id }) => id === "kept")?.key ?? "";
  return `ssh-ed25519 ${sshPublicKeyBlob(createPrivateKey(readFileSync(path))).toString("base64")} ${name}`;
}

export const signKept = (at: PlatformPlaces, message: Uint8Array): string => sshsigSign(message, createPrivateKey(readFileSync(keptKeyPath(at))));
