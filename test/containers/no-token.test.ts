import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

// Slice 2 Increment 5 (plan's "No token" test; D-286): no image JUNO builds holds a Telegram bot token's shape. Runs after
// `make containers` has built the images; every Docker call goes through execFile with an argv array (§2.4).

const run = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
/** Every image `containers/docker-compose.yml` builds. */
const IMAGES = ["juno-runner:local", "juno-workload:local", "juno-anchors:local"];
/** A bot token's shape: a numeric bot id, a colon, and 35 characters of base64url (as test/lint/telegram.test.ts). */
const TOKEN = /\b\d{6,12}:[A-Za-z0-9_-]{35}\b/;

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

/** Whether a filesystem archive holds a token's shape, read in overlapping windows so none is split unseen. */
function holdsToken(archive: Buffer): boolean {
  const window = 1024 * 1024;
  for (let start = 0; start < archive.length; start += window) {
    if (TOKEN.test(archive.subarray(start, Math.min(archive.length, start + window + 64)).toString("latin1"))) return true;
  }
  return false;
}

describe("no image holds a Telegram bot token (plan Increment 5, D-286)", () => {
  // proves the scan works: a token's shape planted in an archive is found, also across a window's edge
  it("finds a token's shape in an archive", () => {
    const token = `${String(123456789)}:${randomBytes(27).toString("base64url").slice(0, 35)}`;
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
