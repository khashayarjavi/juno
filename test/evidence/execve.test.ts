import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inFolder, sourcesWhere } from "../support/shared-sources.js";
import { ROOT } from "../support/source-tree.js";

/**
 * CLAUDE.md §2 rule 8 as amended (D-565, the director's ratification of D-563): no shell, ever; a program runs as
 * `execFile(program, argv[])`, and the one other form is `process.execve(program, argv[], env)`, allowed only where a
 * command must hand the operator's terminal to another program. This test makes the exception structural: it holds in
 * one place, `juno claude-login`, with a fixed absolute program and an argument array, and the command's entry runs it
 * on the install's own paths (review round 3 of PR #118, note 3), so the launcher configuration's root-owner check
 * (`readLauncherConfig`) cannot be bypassed by the entry.
 */

/** Every non-test source of the product: the packages' (from the run's one read, D-468 item 5) and `scripts/`, `tools/`. */
function productSources(): [string, string][] {
  const packages = sourcesWhere((path) => path.startsWith("packages/") && !inFolder(path, ["node_modules", "dist", "test"]));
  const more: [string, string][] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path);
      } else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(entry.name)) more.push([path, readFileSync(join(ROOT, path), "utf8")]);
    }
  };
  walk("scripts");
  walk("tools");
  return [...packages, ...more];
}

describe("CLAUDE.md rule 8 (D-565): process.execve only where a command hands over the terminal", () => {
  // proves D-565: `execve` (as a call, a property read or a destructured name) appears in the product's code in one file
  // only, claude-login.ts, and there exactly once, as `process.execve(program, [...argv], {})`: the program and argument
  // list the plan made, an empty environment added to nothing.
  it("appears in one file, once, with a program and an argument array", () => {
    const found: Record<string, number> = {};
    for (const [path, text] of productSources()) {
      const code = text
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line))
        .join("\n");
      const count = code.match(/\bexecve\b(?!\s*===\s*undefined)/g)?.length ?? 0;
      if (count > 0) found[path] = count;
    }
    expect(found).toEqual({ "packages/runner/src/claude-login.ts": 1 });
    const login = readFileSync(join(ROOT, "packages/runner/src/claude-login.ts"), "utf8");
    expect(login).toContain("return process.execve(program, [...argv], {});");
  });

  // proves D-565: the program handed the terminal is a fixed absolute path (runuser), every argument is a separate array
  // element, and the agent's environment is built from fixed names, never a command string.
  it("runs a fixed absolute program with separate arguments, never a command string", () => {
    const login = readFileSync(join(ROOT, "packages/runner/src/claude-login.ts"), "utf8");
    expect(login).toContain('const RUNUSER = "/usr/sbin/runuser";');
    expect(login).toContain("return { ok: true, program: RUNUSER, home, argv: [");
    expect(login).toContain("return io.replace(plan.program, [plan.program, ...plan.argv]);");
    expect(login).not.toMatch(/["'`]\s*-c\s*["'`]/);
  });

  // proves review round 3 of PR #118 (note 3): the command's entry calls `runClaudeLoginCli(args)` with nothing else, so
  // (where JUNO has an account of its own; elsewhere the sign-in is held, D-712) it runs on the system's io and the install's own paths, whose launcher configuration is read with the root-owner check
  it("is entered with the install's own paths and the launcher's root-owner check", () => {
    const entries = readFileSync(join(ROOT, "packages/runner/src/entry-points.ts"), "utf8");
    expect(entries).toContain("run: (args) => (platform().accounts.separate ? Promise.resolve(runClaudeLoginCli(args)) : runHeldClaudeLoginCli(args)) }");
    expect(entries.match(/\brunClaudeLoginCli\(/g)?.length).toBe(1);
    const login = readFileSync(join(ROOT, "packages/runner/src/claude-login.ts"), "utf8");
    expect(login).toContain("io: ClaudeLoginIo = systemIo(), paths: ClaudeLoginPaths = { launcherConfig: L.launcherConfig, engines: L.engines }");
    expect(login).toContain("const config = (paths.readLauncher ?? readLauncherConfig)(paths.launcherConfig);");
  });
});
