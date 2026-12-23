/**
 * The test files that run on Linux and macOS only (Phase 3A Increment 3A.2; D-686), each with why. What they prove is
 * one driver's own means (a container, a Unix account, a program started by its first line), which Windows does not
 * have. What JUNO does on Windows in its place has its own tests. On Linux every one of them runs, as before.
 * `test/lint/unix-only.test.ts` holds the list to what is here.
 */
export const UNIX_ONLY: readonly { readonly file: string; readonly why: string }[] = [
  { file: "packages/enforcement/test/canonical.test.ts", why: "the container's own paths (/work); the project's paths on this system are in packages/mediated/test/names.test.ts" },
  { file: "packages/enforcement/test/capture.test.ts", why: "the undo's program as the container runs it" },
  { file: "packages/enforcement/test/host-restore.test.ts", why: "the undo's program as the container runs it" },
  { file: "packages/enforcement/test/sealed-changes.test.ts", why: "the undo's program as the container runs it" },
  { file: "packages/enforcement/test/sealed-kill.test.ts", why: "ends a container, with a stand-in for docker started by its first line" },
  { file: "packages/registry/test/fs-write.test.ts", why: "the writer that runs in the workload container" },
  { file: "packages/platform/test/agent-launcher.test.ts", why: "the launcher of the separate Unix account" },
  { file: "packages/extensions/test/windows-install.test.ts", why: "JUNO's window over WSL, with a stand-in for wsl.exe started by its first line" },
];
