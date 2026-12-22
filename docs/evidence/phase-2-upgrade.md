# Upgrading 779df61 to this version (Phase 2 Increment 2.8 item 4, D-655)

The operator's PC has JUNO at 779df61, from before packages, tool servers and plugins. `scripts/rootless/upgrade-check.sh` installs that version with its own JUNO Setup, uses it, and then runs JUNO Setup again, which upgrades it to the commit under test. It runs in `verify-rootless-operator`, after the rootless tests, on a real Ubuntu 24.04 with systemd and Docker set up as the guide says.

## What it proves

| The ruling | What the check requires |
|---|---|
| Creates the account | `juno-extension` is not there after 779df61. After the upgrade it is, in no group but its own, with no login |
| And its launcher | `juno-extension-launcher.service` is enabled and active and runs as `juno-extension`; `juno doctor` starts a program through it |
| Keeps projects | The project and its files are the same. JUNO lists it at the same trust level, valid until the same date |
| Keeps keys | The provider's key, the provider list, the model list and the journal's key are the same to the byte, with the same owner and mode |
| Keeps approvals | The trust anchor and the way he approves are the same, and the same approval key renews the project's grant on the new version |
| Keeps engines | `open` and `claude-sdk` are set up with the same programs, and both are registered |
| `juno doctor` is clean | All 10 checks are OK on 779df61, and all 11 after the upgrade |
| Also | Every journal entry from before is still there and verifies against its anchors; `/opt/juno.previous` is 779df61; Setup showed no problem |

## What was real

JUNO Setup and the installer of both versions, unchanged; the update of Setup's own folder; the three accounts; systemd and its services; both launchers; OpenCode 2.5.1 from npm; rootless Docker and the sealed container; the smoke check; the journal and its anchoring; `juno doctor`.

## NOT PROVEN: what ran only against a stand-in

| Stood in for | By |
|---|---|
| The operator's PC, Windows and Windows PowerShell 5.1 | PowerShell 7 on Linux, with scripted answers instead of windows |
| WSL | The Linux machine itself: `scripts/rootless/upgrade/wsl.sh` runs each command as the account it names. "Restarting WSL" stops and starts JUNO's services and the service account's systemd |
| The approval key and Windows' question about it | An RSA key made for the run. Windows Hello counts as missing, so its way was not run |
| `/add` from JUNO's window | `juno-project.cmd`'s script, which signs the same kind of draft through an SSH agent |
| The logon task and the shortcut | Files that say what would be made |
| GitHub, for JUNO and for `juno-anchors` | Two local repositories; the anchors do not go over SSH |
| The AI provider | A local https server that accepts one made-up key |
| The Claude Agent SDK and Claude Code, and the sign-in | Two small files; "signed in" is the stand-in's answer |

`verify-windows` and `verify-windows-app` run the Windows side on a real Windows, and the second with a real WSL, but not this upgrade.
