# The Windows side: every branch a test could answer, and what now proves its real side

The director's ruling of 2026-12-22, item 4 (D-590, D-598). Below is every place in `scripts/windows` that behaves
differently under `JUNO_UI_SCRIPT` or a fake, with what runs its real side.

- **Whole path**: `packages/open/test/windows-real/run.ps1`, CI job `verify-windows-app`. Real Windows (Server 2025),
  Windows PowerShell 5.1, real Windows Terminal, real windows typed into from the keyboard, real `wsl.exe`, a real Ubuntu
  24.04. No `JUNO_UI_SCRIPT` and no fake.
- **Native**: `packages/runner/test/windows-native/run.ps1`, CI job `verify-windows`.

## Windows JUNO shows (`JUNO_UI_SCRIPT`)

| Branch | Where | Its real side is proven by |
|---|---|---|
| `Show-Info` | juno-lib.ps1 | Whole path: Setup's "To make the key" and "JUNO is set up" |
| `Show-Problem` | juno-lib.ps1 | Whole path, section 6: "JUNO did not start", in front, naming the log |
| `Confirm-Step` | juno-lib.ps1 | Whole path: Setup's "Start?" (Yes) and "Use Claude?" (No); the offer to bring in the current files |
| `Select-Folder` | juno-lib.ps1 | Whole path: the real folder picker, cancelled and then used, for /add and for /install |
| `Select-ZipFile` (Phase 2 Increment 2.1) | juno-lib.ps1 | Whole path, /install zip: the real file picker, a path typed into it |
| `Select-Trust` | juno-lib.ps1 | Whole path: the level `edit`, chosen with an arrow key |
| `Show-Approval` | juno-lib.ps1 | Whole path: Approve for /add and /trust, Enter (which cancels) for /renew. Native, section 6: Cancel, and Enter on Approve |
| `Invoke-WithProgress` | juno-lib.ps1 | Whole path: every progress window runs; Setup, the start, the checks and the copy depend on its result |
| `Show-DeviceOwner` | juno-lib.ps1 | Whole path: Windows' key window opens in front of it, twice for use and once for making |
| Loading Windows Forms | juno-lib.ps1 | Whole path; native, section 5 |
| A test answer read from the file (`Get-Answer`) | juno-lib.ps1 | Not used without `JUNO_UI_SCRIPT` |

## Setup's own branches (`JUNO_UI_SCRIPT`)

| Branch | Its real side is proven by |
|---|---|
| The shortcut's program (`powershell.exe` of Windows) | Whole path: JUNO is opened from both shortcuts |
| Opening JUNO at the end | Whole path: Setup opens JUNO |
| Asking for an administrator's permission when the logon task is refused | **NOT PROVEN**: the runner's account is an administrator, so the task is never refused |
| Claude's sign-in window | **NOT PROVEN**: it needs a Claude account and a browser |

## The approval keys (`JUNO_HELLO_FAKE`, `JUNO_DEVICE_FAKE`)

| Branch | Its real side is proven by |
|---|---|
| `Test-HelloReady`, on a PC without Windows Hello | Whole path and native, section 6 |
| `Get-HelloPublicBcrypt`, `Invoke-HelloSign` (the key and the gesture) | **NOT PROVEN**: no runner has Windows Hello. The operator's PC does not use it |
| `Test-DeviceKeyMade`, `Get-DevicePublicBcrypt`, `Invoke-DeviceSign` | Whole path: JUNO's service accepts the real key's signatures. Native, section 6: `ssh-keygen -Y verify` accepts them |

## Stand-ins named by a setting

| Setting | Real side |
|---|---|
| `JUNO_WSL`, `JUNO_DISTRO`, `JUNO_GIT`, `JUNO_POWERSHELL`, `JUNO_REPO`, `JUNO_STATE_DIR`, `JUNO_WSLCONFIG`, `JUNO_SHORTCUT_DIR`, `JUNO_TASK_FILE`, `JUNO_TODAY` | Whole path sets none of them |
| `JUNO_UPDATE_REPO` (GitHub) | **NOT PROVEN** against GitHub itself: the runner uses a local repository. Setup's update did work with GitHub on the operator's PC, which reached ad2a68d by it |
| `JUNO_SSH_ADD`, `JUNO_SSH_KEYGEN`, `JUNO_ANSWER` (juno-project.ps1, juno-keepup.ps1: the support commands) | Native, section 3 runs the real ssh programs. The typed yes/no is answered by `JUNO_ANSWER` in every test |

`Open-App` (Windows Terminal, or a plain console without it) no longer has a test branch: the whole path runs the first,
native section 2 the second.

## What is stood in for behind the real wsl.exe

`far-install.sh` and `far-juno.ts`: systemd (the service is started by the test's `juno up`), `juno doctor` (it answers
that there is no problem), rootless Docker, the anchors on GitHub, OpenCode, and the AI provider (a scripted one at Groq's
address, one good key). JUNO's service, journal, Service API, terminal app, `juno app` and `juno project` are the product's.

## What it found on its first runs

1. Windows' own key window did not get the front: JUNO's small window kept it, at ad2a68d too. During this work that window
   was also made "always on top", which covered part of the question. Now it is at the top of the screen, and hands the
   front over. (D-585 had recorded that the question opens in front "with and without" JUNO's window; that was wrong.)
2. The trust window opened with nothing chosen and the keyboard on Next: Enter left with no level. Now the level that
   allows least is chosen as it opens.
3. The trust window cut off each level's words at its right edge. Now all of them show.

## It fails on ad2a68d

The scripts and packages of ad2a68d, with only this check laid over them:
- run 50946230974, unchanged, stops at finding 1; with that and the new Setup in place (run 50946740040), it stops when
  JUNO's window does not come to the front.
- The /add fault itself, on ad2a68d's unchanged `juno-app.ps1` with real Windows Terminal: run 50932595977. The helper
  asked for a request 0.9 s after opening the window, read `{}`, and had ended 2.8 s after its start; /add was typed 12 s
  after the start, to nobody.
