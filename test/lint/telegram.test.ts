import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { throwawayToken } from "../../packages/mediated/test/fake-telegram.js";
import { executeOutbound } from "../../packages/registry/src/index.js";
import { TOKEN_SHAPE } from "../telegram-token.js";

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
/** The list of every outside thing JUNO uses names each address, and reaches none (D-759). */
const OUTSIDE = "docs/outside.json";
const HOST = new RegExp(["telegram", "org"].join("\\.") + "|t\\.me/", "i");
const CODE = /\.(?:[cm]?[jt]sx?|json|sh|ya?ml|mjs|cjs)$|(?:^|\/)(?:Dockerfile[^/]*|Makefile)$/;
/** A bot token's shape: the one both scans use (D-438). */
const TOKEN = TOKEN_SHAPE;

/** Why `text` (the content of `name`) breaks the guard, or null. */
function telegramFinding(name: string, text: string): string | null {
  if (name !== RELAY_FILE && name !== OUTSIDE && CODE.test(name) && HOST.test(text)) return "names the Bot API's host outside the relay's file";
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
    // D-438: deterministic: a token ending in "-", the reference's own example, one in a Bot API URL, and every token
    // shape the CI's fake server makes; none of them is written in this file.
    const tokens = [`${String(123456789)}:${"A".repeat(34)}-`, ["123456", "ABC-DEF1234ghIkl-zyx57W2v1u123ew11"].join(":"), `/bot${String(1234567)}:${"x_".repeat(15)}/getMe`, ...Array.from({ length: 200 }, () => throwawayToken())];
    for (const token of tokens) expect(telegramFinding("notes.txt", `TOKEN=${token}`), token).not.toBeNull();
    expect(telegramFinding(RELAY_FILE, tokens[0] ?? "")).not.toBeNull();
    // And what is not a token is not found: a hash after its algorithm's name, an OpenSSL name, a time.
    for (const text of [`sha256:${"a".repeat(64)}`, ["sha3-512", "id-rsassa-pkcs1-v1_5-with-sha3-512"].join(":"), "2026-12-08T09:00:00.000Z", String(randomBytes(4).readUInt32BE())]) expect(telegramFinding("notes.txt", text), text).toBeNull();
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
