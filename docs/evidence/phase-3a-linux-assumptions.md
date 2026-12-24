# What still assumes Linux, WSL, Docker or a separate account

Date: 2026-12-23, on `phase-3a` after 3A.3. For 3A.5 to 3A.7 (the overnight run's list, item 6; D-672). A name of a system in a source file is counted by `test/lint/platform-names.test.ts`; this list also holds the assumptions that name nothing.

## 3A.5, the engines

| Place | What it assumes | What replaces it |
|---|---|---|
| `packages/runner/src/engines.ts`, `packages/platform/src/linux/agent-account.ts` | An engine is started by a launcher of the account `juno-agent`, over its socket | `platform().confinement` starts it (3A.4); the launcher stays the Linux driver's way for level Medium |
| `packages/claude-sdk/src/engine.ts` | Claude Code runs as that account; its hook helper is reached by a path both accounts can enter | The sandbox, with JUNO's bridge over the program's own input and output (D-675) |
| `packages/open/src/engine.ts`, `opencode.ts`, `governor.ts` | OpenCode's server answers on 127.0.0.1, reachable from JUNO; its plugin finds a socket file | The bridge. In the Windows sandbox OpenCode leaves JUNO's plugin out (D-678): solve that first |
| The exchange folder (`exchange` in the engines file) | One folder two accounts share, by group and access list | A folder inside the sandbox's own home |
| `packages/runner/src/claude-login.ts` | Signs Claude Code in as `juno-agent`, in a terminal, and copies the sign-in there | The browser, with the sign-in kept where only Claude Code's sandbox may read it |
| `packages/mediated/src/preflight.ts`, `install.ts` (`juno hook check`) | Managed settings under `/etc/claude-code`, root's ownership, two accounts, a case-sensitive file system | The system's own managed-settings place, asked of the driver; ownership by `files.holder` |
| `packages/mediated/src/session.ts` (`FixedProgram`), `rebuild.ts` (`PROGRAM_PATH`), `boundary.ts` line 504, `runner/src/journal-report.ts` line 153 | A program's path starts with `/`, and a command is written for a POSIX shell | A program is a `HostPath`. On Windows Claude Code's own shell is Git Bash or PowerShell: the rebuilt command must be quoted for the one it uses, and PowerShell has no such rebuilding yet |
| `packages/mediated/src/paths.ts` | A path the AI writes becomes one under `/work` by its POSIX form | Done for full paths in 3A.2; `/c/Users/...`, Git Bash's own form, is refused today and must be read or stay refused in words |
| `packages/platform/src/linux/processes.ts` (`accountsOf`), `isolationRefusal` | An engine's isolation is read from its process's account | The driver's own proof that the sandbox holds (3A.4) |
| `packages/mediated/src/hook-serve.ts`, who asks over the socket (B-475) | Who asks is known by the socket's folder rights | The asking process, from the connection |

**After 3A.5.** On Windows and macOS the first six rows no longer hold: the system's own box starts each engine, reaches JUNO over its own input and output, and keeps Claude's sign-in in a folder of its own (D-706 to D-716, D-721); no managed settings are needed there, because JUNO starts Claude Code itself. A command is judged in the words of the shell that runs it, PowerShell included. `/c/Users/...` stays refused. Who asks is known by the box it comes from (D-714). Linux keeps the separate account, and there every row still holds.

## 3A.6, tool servers and plugins

| Place | What it assumes | What replaces it |
|---|---|---|
| `packages/extensions/src/store.ts` | The store belongs to the service's account, and others may only read it | A folder of the user's, which no sandbox may write; each package's folder is given read-only to its own sandbox |
| `packages/extensions/src/control.ts` and the extension launcher (`juno-extension`) | A server or plugin runs as a third account | Its own sandbox, folder, key and declared network (P3A-R5); refused below level Medium. **Done (D-717)** |
| `packages/service/src/tools.ts` | "What a tool server can reach", in the words of the third account | Words from the level in force. **Done (D-718)** |
| `packages/extensions/src/git.ts`, `zip.ts` | `git` is installed; a file's right to run is in its mode | JUNO's own fetch, or git brought by setup; `#!` or the manifest says what runs (`project.ts` already does) |
| `packages/extensions/src/host.ts` | A package is picked on Windows and carried into WSL | The picker hands the folder over directly |

## 3A.7, setup

| Place | What it assumes | What replaces it |
|---|---|---|
| `packages/runner/src/install.ts` | systemd units, `sudo`, `useradd`, `/opt`, `/etc`, rootless Docker, an image to build | One download per system; the drivers' `service` (Task Scheduler, launchd, systemd's own user units) |
| `packages/runner/src/doctor.ts`, `optional-commands.ts` | The same, checked and repaired | The driver's checks and words |
| `packages/enforcement/src/startup.ts`, `anchor-pin.ts` | The trust anchor and the pin are root's, so JUNO's account cannot change them | **For the director:** where JUNO runs as the user, only an administrator's one-time step can make such a file. Without it, the anchor is as safe as the user's own account; an AI still cannot reach it, because the sandbox and the kernel both refuse it |
| `packages/journal/src/anchor-*.ts` | A public git repository, `ssh`, a push key | Anchors kept on the machine (P3A-R7); the repository stays an option |
| `packages/enforcement/src/runtime.ts`, `up.ts`, `runner-main.ts`, `runner.ts`, `packages/registry/src/fs-write.ts`, `workload-adapter.ts` | Docker, for the strict engine `native` | Nothing: it keeps its container as an option (P3A-R4) and is not offered where there is none |
| `packages/runner/src/project-import.ts`, `windows-link.ts`, `scripts/windows/*` | A Windows folder is copied into WSL, and changes are sent back | Ends: a project is worked on where it is (P3A-R3). 3A.7 item 5 moves the old ones |
| `scripts/windows/juno-app.ps1`, `juno-approve.ps1` | The app is a Windows window around a terminal in WSL; the approval's signature crosses over | The same approval, asked for by a native JUNO; macOS and Linux need a way of their own (B-list of 3B for the screens) |
| `packages/service/src/parameters.ts` (`approval.method`) | Windows Hello or a Windows device key | The driver's `approval.ways` |
| `docs/using-juno.md`, `docs/operator-*.md` | WSL throughout | One page for three systems (3A.8) |

## Holds on every system, checked in 3A.2 and 3A.3

The journal and its lock, the settings, the stores, the lock table, the Service API's connection, the undo in the operator's own folder. What a test shows of each is in STATE.md.
