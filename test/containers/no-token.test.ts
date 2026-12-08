import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { TOKEN_SHAPE } from "../telegram-token.js";

// Slice 2 Increment 5 (plan's "No token" test; D-286): no image JUNO builds holds a Telegram bot token's shape. Runs after
// `make containers` has built the images; every Docker call goes through execFile with an argv array (§2.4).

const run = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
/** Every image `containers/docker-compose.yml` builds. */
const IMAGES = ["juno-runner:local", "juno-workload:local", "juno-anchors:local"];
/** A bot token's shape: the one both scans use (D-438). */
const TOKEN = TOKEN_SHAPE;

async function exported(image: string): Promise<Buffer> {
  const { stdout: created } = await run("docker", ["create", image], { cwd: repoRoot });
  const id = created.trim();
  try {
    const { stdout } = await run("docker", ["export", id], { cwd: repoRoot, encoding: "buffer", maxBuffer: 2 * 1024 * 1024 * 1024 });
    return stdout;
  } finally {
    await run("docker", ["rm", id], { cwd: repoRoot });
  }
}

/**
 * Whether a filesystem archive holds a token's shape. It is read in windows that overlap by 256 bytes on each side, so no
 * token is split unseen; a match at a window's very start (whose byte before is not in the window) counts only at the
 * archive's start, since the window before holds that place whole.
 */
function holdsToken(archive: Buffer): boolean {
  const window = 1024 * 1024;
  const overlap = 256;
  const every = new RegExp(TOKEN.source, "g");
  for (let start = 0; start < archive.length; start += window) {
    const from = Math.max(0, start - overlap);
    const text = archive.subarray(from, Math.min(archive.length, start + window + overlap)).toString("latin1");
    for (const match of text.matchAll(every)) if (match.index > 0 || from === 0) return true;
  }
  return false;
}

describe("no image holds a Telegram bot token (plan Increment 5, D-286)", () => {
  // proves the scan works: a token's shape planted in an archive is found, also across a window's edge
  it("finds a token's shape in an archive", () => {
    // Deterministic (D-438): a token ending in "-", which a word boundary would miss.
    const token = `${String(123456789)}:${randomBytes(27).toString("base64url").slice(0, 34)}-`;
    const padding = Buffer.alloc(1024 * 1024 - 5, 0x20);
    expect(holdsToken(Buffer.concat([padding, Buffer.from(token, "latin1"), padding]))).toBe(true);
    expect(holdsToken(Buffer.concat([padding, padding]))).toBe(false);
  });

  // proves the plan's "No token" test for the built images: none holds a token's shape anywhere in its filesystem
  it.each(IMAGES)("finds no token's shape in %s", async (image) => {
    const archive = await exported(image);
    expect(archive.length).toBeGreaterThan(1024 * 1024);
    expect(holdsToken(archive)).toBe(false);
  }, 300_000);
});
