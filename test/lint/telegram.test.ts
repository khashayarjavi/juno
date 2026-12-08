import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { executeOutbound } from "../../packages/registry/src/index.js";

/**
 * Slice 2 Increment 5 (plan §2, D-073's network guard extended, D-286): only the Telegram relay's file may name the Bot
 * API's host, so no other code can reach Telegram; and no tracked file holds a Telegram bot token. Every file git tracks
 * is scanned: code by the host check (prose such as DECISIONS.md and the plans may name it), every file by the token
 * check. A self-test first proves each check finds what it looks for, so neither can pass by finding nothing. The
 * samples are built at run time, so this file holds neither the host nor a token.
 */

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
/** The one file that may name the Bot API's host. */
export const RELAY_FILE = "packages/mediated/src/telegram-relay.ts";
const HOST = new RegExp(["telegram", "org"].join("\\.") + "|t\\.me/", "i");
const CODE = /\.(?:[cm]?[jt]sx?|json|sh|ya?ml|mjs|cjs)$|(?:^|\/)(?:Dockerfile[^/]*|Makefile)$/;
/** A bot token's shape: a numeric bot id, a colon, and 35 characters of base64url. */
const TOKEN = /\b\d{6,12}:[A-Za-z0-9_-]{35}\b/;

/** Why `text` (the content of `name`) breaks the guard, or null. */
function telegramFinding(name: string, text: string): string | null {
  if (name !== RELAY_FILE && CODE.test(name) && HOST.test(text)) return "names the Bot API's host outside the relay's file";
  if (TOKEN.test(text)) return "holds a Telegram bot token's shape";
  return null;
}

describe("D-073, D-286: only the relay names Telegram's host, and no token is committed", () => {
  // proves the guard works: a second code file naming the host is found, in either spelling, and so is a token's shape;
  // the relay's own file and prose are not flagged for the host
  it("finds a second file naming the host, and a token", () => {
    const host = ["api", "telegram", "org"].join(".");
    expect(telegramFinding("packages/runner/src/other.ts", `fetch("https://${host}/bot")`)).not.toBeNull();
    expect(telegramFinding("scripts/x.sh", `curl https://${host.toUpperCase()}`)).not.toBeNull();
    expect(telegramFinding("packages/x/src/y.ts", `"https://${["t", "me"].join(".")}/juno_bot"`)).not.toBeNull();
    expect(telegramFinding(RELAY_FILE, `https://${host}`)).toBeNull();
    expect(telegramFinding("DECISIONS.md", `https://${host}`)).toBeNull();
    const token = `${String(123456789)}:${randomBytes(27).toString("base64url").slice(0, 35)}`;
    expect(telegramFinding("notes.txt", `TOKEN=${token}`)).not.toBeNull();
    expect(telegramFinding(RELAY_FILE, token)).not.toBeNull();
  });

  // proves plan §2 and D-286: in every file git tracks, only the relay's file names the host, and no file holds a token
  it("finds no second file naming the host, and no token, in any tracked file", async () => {
    const listed = await executeOutbound({ file: "git", args: ["-C", repoRoot, "ls-files", "-z"] });
    expect(listed.exitCode).toBe(0);
    const files = listed.stdout.toString("utf8").split("\0").filter((name) => name !== "");
    expect(files).toContain(RELAY_FILE);
    const findings = files.flatMap((name) => {
      let text: string;
      try {
        text = readFileSync(join(repoRoot, name), "latin1");
      } catch {
        return [];
      }
      const finding = telegramFinding(name, text);
      return finding === null ? [] : [`${name}: ${finding}`];
    });
    expect(findings).toEqual([]);
  });
});
