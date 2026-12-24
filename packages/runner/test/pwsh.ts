import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { expect } from "vitest";

/**
 * PowerShell for the tests of JUNO's Windows scripts (D-579): the one JUNO_PWSH names, or the PATH's. CI provides it and
 * requires it (JUNO_PWSH_REQUIRED=1 in the verify job); a machine without it says so and leaves those tests to CI.
 */
function findPwsh(): string | null {
  const named = process.env["JUNO_PWSH"];
  if (named !== undefined && named !== "") return named;
  for (const folder of (process.env["PATH"] ?? "").split(delimiter)) {
    try {
      accessSync(join(folder, "pwsh"), constants.X_OK);
      return join(folder, "pwsh");
    } catch {
      // not in this folder
    }
  }
  return null;
}
const PWSH = findPwsh();

export function pwshHere(test: string): boolean {
  if (process.env["JUNO_PWSH_REQUIRED"] === "1") expect(PWSH, "JUNO_PWSH_REQUIRED=1 but no pwsh: set JUNO_PWSH or put pwsh on the PATH").not.toBeNull();
  if (PWSH === null) console.log(`${test}: no pwsh on this machine; CI runs these tests (JUNO_PWSH_REQUIRED=1)`);
  return PWSH !== null;
}

/** One run of a script (its path, then its arguments), with `env` and the PATH as its whole environment. */
export function runPwsh(script: readonly string[], env: Readonly<Record<string, string>>): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  return new Promise((resolve) => {
    execFile(PWSH ?? "pwsh", ["-NoProfile", "-NonInteractive", "-File", ...script], { env: { PATH: process.env["PATH"], DOTNET_CLI_TELEMETRY_OPTOUT: "1", POWERSHELL_TELEMETRY_OPTOUT: "1", ...env } }, (error, out, err) =>
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, out: String(out), err: String(err) }),
    );
  });
}
