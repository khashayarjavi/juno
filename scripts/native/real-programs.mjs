// The tests on the real Claude Code and on the commands of JUNO's own engine, held by the system's own sandbox (Phase 3A Increment 3A.5):
// Windows and macOS, by an ordinary user. Only the model is scripted (D-002). From the repo's root, once
// packages/claude-sdk/program/package.json is installed in <programs> and, on Windows, packages/platform/parts in <parts>:
//
//   node scripts/native/real-programs.mjs <programs> <parts> [vitest's words...]
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

const [programs = "", parts = "", ...words] = process.argv.slice(2);
const [system, ending] = process.platform === "win32" ? [["win32", "windows"], ".exe"] : [[process.platform], ""];
/** The program itself, never the small one npm puts before it: a box starts what it was told it may read. */
const native = (...places) => {
  const found = places.map((place) => resolve(programs, "node_modules", place)).find((place) => existsSync(place));
  if (found === undefined) throw new Error(`none of these is there: ${places.join(", ")}`);
  return realpathSync.native(found);
};

// The sign-in Claude Code keeps, with scripted words: no login.
const home = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-claude-home-")));
mkdirSync(join(home, "sign-in"));
writeFileSync(join(home, "sign-in", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "scripted-no-login", refreshToken: "scripted-no-login", expiresAt: 4102444800000, scopes: ["user:inference", "user:profile"], subscriptionType: "pro" } }), { mode: 0o600 });

const env = {
  ...process.env,
  // What the machine must give: its sandbox, or, where it has none, level Basic.
  JUNO_TEST_LEVEL: process.env.JUNO_TEST_LEVEL ?? "strong",
  JUNO_TEST_PARTS: parts,
  JUNO_REAL_MODEL_PORT: "4899",
  JUNO_REAL_CLAUDE_HOME: home,
  JUNO_REAL_CLAUDE_SDK: native("@anthropic-ai/claude-agent-sdk/sdk.mjs"),
  JUNO_REAL_CLAUDE: native(...system.map((name) => `@anthropic-ai/claude-code-${name}-${process.arch}/claude${ending}`)),
};
const running = execFile(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "-c", "vitest.real.config.ts", ...words], { env, maxBuffer: Infinity }, (error) => (process.exitCode = error === null ? 0 : 1));
running.stdout.pipe(process.stdout);
running.stderr.pipe(process.stderr);
