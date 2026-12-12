// Inside the e2e container (D-145): start the scripted server on loopback, then run the real Claude Code binary in -p
// mode against it, with a throwaway key and nonessential traffic off. execFile with an argv array; no shell.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, watch, writeFileSync } from "node:fs";
import process from "node:process";

// Any further arguments are passed to Claude Code as they are (the gateway test allows its MCP tool with them).
const [sessionId, prompt, ...extra] = process.argv.slice(2);
const port = "18765";
const server = execFile("/usr/local/bin/node", ["/e2e/messages-server.mjs", "/run-e2e/script.json", "/run-e2e/requests.log", port], () => {});
// D-465: the server's own "listening" line, read each time its log changes (told by the kernel), never a clock.
await new Promise((resolve) => {
  const listening = () => existsSync("/run-e2e/requests.log") && readFileSync("/run-e2e/requests.log", "utf8").includes("listening");
  const watcher = watch("/run-e2e", () => {
    if (!listening()) return;
    watcher.close();
    resolve(undefined);
  });
  if (listening()) {
    watcher.close();
    resolve(undefined);
  }
});
const child = execFile(
  "/opt/claude-code/bin/claude",
  // acceptEdits: Claude Code's own rules approve file edits, so JUNO's hook is the only thing that can stop one (D-145).
  ["-p", prompt, "--session-id", sessionId, "--output-format", "json", "--permission-mode", "acceptEdits", ...extra],
  {
    // The workspace's path inside the container: the gateway test mounts it at /workspace; the hook test at its host path,
    // as on the operator's machine, where Claude Code and `juno hook serve` see one path (D-198).
    cwd: `${process.env.JUNO_E2E_WORKSPACE ?? "/workspace"}/project`,
    timeout: 120_000,
    env: {
      HOME: "/home/claude",
      PATH: "/usr/local/bin:/usr/bin:/bin",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
      ANTHROPIC_API_KEY: `sk-e2e-not-a-key-${Math.random().toString(36).slice(2)}`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    },
  },
  (error, stdout, stderr) => {
    writeFileSync("/run-e2e/claude.out", stdout);
    writeFileSync("/run-e2e/claude.err", stderr);
    server.kill();
    process.exitCode = error === null ? 0 : 1;
  },
);
child.stdin?.end();
