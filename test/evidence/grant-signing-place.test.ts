import { describe, expect, it } from "vitest";
import { inFolder, sourcesWhere } from "../support/shared-sources.js";

/**
 * Phase 1 Increment 1.11 item 1 (D-568): a project's grant is signed on Windows, where the operator's key is loaded
 * (`scripts/windows/juno-project.ps1`), never in WSL. This structural test proves nothing on the WSL side asks an
 * OpenSSH agent to sign for a project grant any more: the agent's helpers (`sshAgentSign`, `sshAgentHolds`,
 * `sshKeygenSign`, which run ssh-add and ssh-keygen) are defined (and exported) in `enforcement/src/sshsig.ts` and used only by `juno
 * grant sign` (`runner/src/grant-cli.ts`), the hand-written grant's command the operator runs from his Windows copy of
 * JUNO (docs/operator-setup.md Part A step 5). No other package source names them, or ssh-add or ssh-keygen as a
 * program to run, and the project command and the service in particular never do.
 */

/** Each package source file's code (no `node_modules`, `dist` or `test` folder), without its comment lines. */
const code = new Map(
  sourcesWhere((path) => path.startsWith("packages/") && /\.(ts|mts|cts|js|mjs|cjs)$/.test(path) && !inFolder(path, ["node_modules", "dist", "test"])).map(([path, text]) => [
    path,
    text
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line))
      .join("\n"),
  ]),
);

function uses(pattern: RegExp): Record<string, number> {
  const found: Record<string, number> = {};
  for (const [file, text] of code) {
    const count = text.match(new RegExp(pattern.source, "g"))?.length ?? 0;
    if (count > 0) found[file] = count;
  }
  return found;
}

describe("Increment 1.11 item 1: no project grant is signed in WSL (D-568)", () => {
  // proves D-568: the agent's signing helpers are named only where they are defined and by `juno grant
  // sign`; the project command and the service never name them
  it("names the agent's signing helpers only in their own module and juno grant sign", () => {
    const helpers = uses(/\b(sshAgentSign|sshAgentHolds|sshKeygenSign)\b/);
    expect(Object.keys(helpers).sort()).toEqual(["packages/enforcement/src/sshsig.ts", "packages/runner/src/grant-cli.ts"]);
    expect(code.get("packages/runner/src/project-cli.ts")).toBeDefined();
    expect(code.get("packages/runner/src/project-cli.ts")).not.toMatch(/ssh-add|ssh-keygen|SSH_AUTH_SOCK|--ssh-key/);
  });

  // proves D-568: ssh-add and ssh-keygen are named as programs only by the helpers' module (as the programs they run) and
  // by the governed sessions' barred-program lists, which refuse them to every agent
  it("names ssh-add and ssh-keygen as programs only in the helpers and the barred lists", () => {
    expect(Object.keys(uses(/["'`]ssh-(add|keygen)["'`]/)).sort()).toEqual(["packages/enforcement/src/sshsig.ts", "packages/mediated/src/session.ts"]);
    const session = code.get("packages/mediated/src/session.ts") ?? "";
    expect(session).toMatch(/export const FIXED_BARRED_PROGRAMS: ReadonlySet<string> = new Set\(\["ssh-keygen", "ssh-add"/);
  });
});
