/**
 * The test files that do not run on Windows, and some not on macOS (Phase 3A Increment 3A.2; D-686), each with why. What they prove is
 * one driver's own means (a container, a Unix account, a program started by its first line), which Windows does not
 * have. Where the means is Linux's own (`linux`: the container's program names files through /proc; the launcher reads a
 * process's accounts there), macOS does not have it either. What JUNO does in its place has its own tests. On Linux
 * every one of them runs, as before.
 * `test/lint/unix-only.test.ts` holds the list to what is here.
 */
export const UNIX_ONLY: readonly { readonly file: string; readonly linux: boolean; readonly why: string }[] = [
  { file: "packages/enforcement/test/canonical.test.ts", linux: false, why: "the container's own paths (/work); the project's paths on this system are in packages/mediated/test/names.test.ts" },
  { file: "packages/enforcement/test/capture.test.ts", linux: true, why: "the undo's program as the container runs it" },
  { file: "packages/enforcement/test/host-restore.test.ts", linux: true, why: "the undo's program as the container runs it" },
  { file: "packages/enforcement/test/sealed-changes.test.ts", linux: true, why: "the undo's program as the container runs it" },
  { file: "packages/enforcement/test/sealed-kill.test.ts", linux: false, why: "ends a container, with a stand-in for docker started by its first line" },
  { file: "packages/registry/test/fs-write.test.ts", linux: true, why: "the writer that runs in the workload container" },
  { file: "packages/platform/test/agent-launcher.test.ts", linux: true, why: "the launcher of the separate Unix account" },
  { file: "packages/extensions/test/windows-install.test.ts", linux: false, why: "JUNO's window over WSL, with a stand-in for wsl.exe started by its first line" },
];

/** THE test files that `system` does not run (D-413, D-686). */
export function notRunOn(system: NodeJS.Platform): readonly string[] {
  return UNIX_ONLY.filter(({ linux }) => system === "win32" || (linux && system === "darwin")).map(({ file }) => file);
}
