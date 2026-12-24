#!/bin/bash
# JUNO Setup upgrades an install at 779df61, the version on the operator's PC, to this one (the director's ruling on
# Phase 2's report, item 4; DECISIONS.md D-655). Run as root on a CI runner with systemd, after
# scripts/rootless/setup-root.sh --docker-from-apt:
#
#   sudo env JUNO_NODE_BIN="$(dirname "$(command -v node)")" bash scripts/rootless/upgrade-check.sh
#
#  1. the machine as his was before: no juno-extension account, no launchers of the tests, node 22 in /opt/node22;
#  2. the stand-ins: his Windows (scripts/rootless/upgrade/wsl.sh, PowerShell 7, scripted answers), his key, GitHub (two
#     local repositories), the AI provider (a local https server), the Claude Agent SDK and Claude Code (two small files);
#  3. JUNO Setup of 779df61 installs 779df61. A project is added and approved, a provider's key is added; `juno doctor` is
#     clean; what must be kept is written down (upgrade/kept.mjs);
#  4. main moves to this commit on the "GitHub" there; the same JUNO Setup, started again, updates its folder and upgrades;
#  5. the account juno-extension and its launcher are there, everything written down is the same, `juno doctor` is clean
#     with all its checks, and the approval key still approves (the project's grant is renewed with it).
#  6. it is read whole for the JUNO on Windows that takes its place, and taken away: nothing of it is left, and what is not
#     JUNO's stays (scripts/windows/earlier, juno-move.ps1; Phase 3A Increment 3A.7 item 5, D-736).
#
# Real: JUNO's Setup scripts and installer of both versions, the accounts, systemd and its units, both launchers, OpenCode
# from npm, rootless Docker and the sealed container, the smoke check, the journal and its anchors, `juno doctor`.
# It makes and removes accounts, so it refuses a machine with a JUNO of its own. Every step fails closed.
set -euo pipefail

FROM=779df61
SETUP_SDK=/opt/claude-agent-sdk/lib/node_modules/@anthropic-ai/claude-agent-sdk
[ "$(id -u)" = 0 ] || { echo "upgrade-check: run as root" >&2; exit 1; }
[ "$(cat /proc/1/comm)" = systemd ] || { echo "upgrade-check: this machine does not run systemd" >&2; exit 1; }
if grep -qi microsoft /proc/version; then echo "upgrade-check: this is WSL; it runs on a CI runner only" >&2; exit 1; fi
[ ! -e /opt/juno ] && [ ! -e /var/lib/juno-runner ] || { echo "upgrade-check: this machine has a JUNO already" >&2; exit 1; }
id juno-runner >/dev/null
repo="$(cd "$(dirname "$0")/../.." && pwd)"
here="$repo/scripts/rootless/upgrade"
node_bin="${JUNO_NODE_BIN:-$(dirname "$(command -v node)")}"
to="$(git -c safe.directory="$repo" -C "$repo" rev-parse HEAD)"
say() { echo "upgrade-check: [$SECONDS s] $*"; }
fail() { echo "upgrade-check: FAILED: $*" >&2; exit 1; }

say "1. the machine as it was before 2.4"
# GitHub's runner image gives these folders to everyone, and new files in them an access list; and it points every
# account's programs at its own user's folders (XDG_*). A plain Ubuntu does neither.
umask 022
sed -i '/^XDG_/d' /etc/environment
setfacl -b -k /opt /srv /home
chmod 0755 /opt /srv /home
for user in juno-extension juno-agent; do
  if id "$user" >/dev/null 2>&1; then
    pkill -KILL -u "$user" || true
    userdel --remove "$user" 2>/dev/null || true
  fi
  if id "$user" >/dev/null 2>&1; then fail "$user is still there"; fi
done
rm -rf /opt/juno-agent /etc/juno /run/juno-agent-launcher /run/juno-extension-launcher /var/lib/juno-agent-homes /var/lib/juno-extension-homes /var/lib/juno-engines
if [ ! -e /opt/node22 ]; then cp -a "$(dirname "$node_bin")" /opt/node22; chown -hR root:root /opt/node22; chmod -R go-w /opt/node22; fi
node=/opt/node22/bin/node

say "2. the stand-ins"
windows="$(mktemp -d)"
chmod 0711 "$windows"
provider=
finish() {
  local status=$?
  if [ -n "$provider" ]; then kill "$provider" 2>/dev/null || true; fi
  if [ -n "${SSH_AGENT_PID:-}" ]; then kill "$SSH_AGENT_PID" 2>/dev/null || true; fi
  sed -i '/ # upgrade-check$/d' /etc/hosts
  if [ "$status" != 0 ]; then
    echo "upgrade-check: what JUNO Setup's windows said:"
    cat "$windows/ui.log" 2>/dev/null || true
    echo "upgrade-check: what JUNO's launchers and its service said last:"
    journalctl --no-pager -n 40 -u juno-agent-launcher.service -u juno-extension-launcher.service || true
    journalctl --no-pager -n 40 "_UID=$(id -u juno-runner)" _SYSTEMD_USER_UNIT=juno-hook.service || true
  fi
}
trap finish EXIT

# GitHub: JUNO's repository, with main at 779df61, and juno-anchors with its pin. A local pin names no SSH key.
git -c safe.directory="$repo" clone --quiet --bare "$repo" "$windows/github.git"
old="$(git -C "$windows/github.git" rev-parse --verify "$FROM^{commit}")"
git -C "$windows/github.git" update-ref refs/heads/main "$old"
git clone --quiet --no-checkout "$windows/github.git" "$windows/juno"
git -C "$windows/juno" checkout --quiet --detach "$old"
install -d -m 0755 /etc/juno /srv/juno-anchors
git init --quiet --bare --initial-branch=main /srv/juno-anchors/anchors.git
first="$(git -C /srv/juno-anchors/anchors.git -c user.name=stand-in -c user.email=stand-in@localhost commit-tree -m first "$(git -C /srv/juno-anchors/anchors.git mktree </dev/null)")"
git -C /srv/juno-anchors/anchors.git update-ref refs/heads/main "$first"
chown -R juno-runner:juno-runner /srv/juno-anchors/anchors.git
cat > /etc/juno/anchors.json <<'PIN'
{ "url": "/srv/juno-anchors/anchors.git", "branch": "main", "host_key_fingerprint": null, "known_hosts": null, "push_key": null,
  "git": "/usr/bin/git", "journals": [{ "path": "/var/lib/juno-runner/journal", "recovery_epoch": "2020-01-01T00:00:00Z" }] }
PIN

# The AI provider: api.groq.com is this machine, with a certificate of this run's and a key of this run's.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=api.groq.com -addext subjectAltName=DNS:api.groq.com -keyout "$windows/tls.key" -out "$windows/ca.crt" 2>/dev/null
chmod 0644 "$windows/ca.crt"
(umask 077; echo "stand-in-$(openssl rand -hex 24)" > "$windows/provider.key")
echo "127.0.0.1 api.groq.com # upgrade-check" >> /etc/hosts
"$node" "$here/stand-ins.mjs" provider "$windows/ca.crt" "$windows/tls.key" "$windows/provider.key" &
provider=$!

# Claude: the files the engine and `juno doctor` need to find, root's; `auth status` answers "signed in". It waits for its
# input to close, which JUNO does once it has seen whose process it is: one that ended at once could not be checked.
install -d -m 0755 "$SETUP_SDK" /opt/claude-code/bin
echo 'export function query() { throw new Error("a stand-in: no Claude here"); }' > "$SETUP_SDK/sdk.mjs"
printf '#!/bin/sh\ncat >/dev/null\n[ "$1 $2" = "auth status" ]\n' > /opt/claude-code/bin/claude
chmod 0755 /opt/claude-code/bin/claude
chmod -R go-w /opt/claude-agent-sdk /opt/claude-code

# Windows: its key, the operator's answers, and where each thing it would keep goes.
"$node" "$here/stand-ins.mjs" key "$windows"
echo '{ "setup": true }' > "$windows/answers.json"
eval "$(ssh-agent -s)" >/dev/null
ssh-add -q "$windows/device.pem"
export HOME="$windows/home" JUNO_UPGRADE_CA="$windows/ca.crt" JUNO_WSL="$here/wsl.sh" JUNO_REPO="$windows/juno" JUNO_UPDATE_REPO="$windows/github.git"
export JUNO_UI_SCRIPT="$windows/answers.json" JUNO_UI_LOG="$windows/ui.log" JUNO_STATE_DIR="$windows/state" JUNO_SHORTCUT_DIR="$windows/shortcuts"
export JUNO_TASK_FILE="$windows/task.txt" JUNO_WSLCONFIG="$windows/.wslconfig" JUNO_ANSWER=y
export JUNO_DEVICE_FAKE="$windows/device.xml" JUNO_DEVICE_FAKE_LOG="$windows/device.log" JUNO_HELLO_FAKE="$windows/device.xml" JUNO_HELLO_FAKE_ANSWER=missing
mkdir -p "$HOME"
chmod 0755 "$here/wsl.sh"
setup() { pwsh -NoProfile -NonInteractive -File "$windows/juno/scripts/windows/juno-setup.ps1"; }
juno() { "$here/wsl.sh" -d Ubuntu-24.04 -u juno-runner --cd /srv/juno-work --exec /usr/local/bin/juno "$@"; }
# In words, for the log, and by its exit code: 0 only when every check is OK.
doctor() { juno doctor | tee "$windows/doctor.txt" || fail "juno doctor is not clean"; [ "$(grep -c ': OK\. ' "$windows/doctor.txt")" = "$1" ] || fail "juno doctor did not say OK to its $1 checks"; }
kept() { PROJECTS="$(juno project list --json)" APPROVAL="$(juno approval --json)" "$node" "$here/kept.mjs" "$1" "$windows/kept.json"; }

say "3. JUNO Setup of $FROM installs $FROM"
setup || fail "JUNO Setup of $FROM did not install it"
[ "$(git -C /opt/juno rev-parse HEAD)" = "$old" ] || fail "/opt/juno is not $FROM"
if id juno-extension >/dev/null 2>&1; then fail "$FROM made juno-extension, so there is nothing to prove"; fi
# A sign-in's place, a project, its approval with his key, and a provider's key.
runuser -u juno-agent -- mkdir -p /home/juno-agent/.claude /srv/juno-work/diary
echo 'a planted word, no sign-in' | runuser -u juno-agent -- tee /home/juno-agent/.claude/planted >/dev/null
echo 'my diary' | runuser -u juno-agent -- tee /srv/juno-work/diary/day-1.md >/dev/null
tail -n 1 /etc/juno/operator.pub > "$windows/approval.pub"
pwsh -NoProfile -NonInteractive -File "$windows/juno/scripts/windows/juno-project.ps1" add diary --trust build --ssh-key "$windows/approval.pub" || fail "the project was not added"
juno provider add groq --model stand-in-model --ceiling internal < "$windows/provider.key" || fail "the provider's key was not added"
"$JUNO_WSL" --shutdown
juno up
doctor 10
kept take

say "4. main is now this commit ($to); the same JUNO Setup, started again"
git -C "$windows/github.git" update-ref refs/heads/main "$to"
: > "$JUNO_UI_LOG"
setup || fail "JUNO Setup did not upgrade JUNO"
[ "$(git -C "$windows/juno" rev-parse HEAD)" = "$to" ] || fail "JUNO Setup did not update its folder"
[ "$(git -C /opt/juno rev-parse HEAD)" = "$to" ] || fail "/opt/juno is not this commit"
[ "$(git -C /opt/juno.previous rev-parse HEAD)" = "$old" ] || fail "/opt/juno.previous is not $FROM"
# Its end tries one real task on each engine (D-667). There is no AI here, so each says so, and nothing else is wrong.
[ "$(grep -c '^problem:' "$JUNO_UI_LOG")" = "$(grep -c '^problem: JUNO Setup | JUNO is installed, but one of your AIs did not do a real task yet' "$JUNO_UI_LOG")" ] || fail "JUNO Setup showed another problem"
grep -q "a stand-in: no Claude here" "$JUNO_UI_LOG" || fail "JUNO Setup did not say why Claude did no real task"

say "5. what is there now"
getent passwd juno-extension
[ "$(id -nG juno-extension)" = juno-extension ] || fail "juno-extension is in another group: $(id -nG juno-extension)"
[ "$(getent passwd juno-extension | cut -d: -f7)" = /usr/sbin/nologin ] || fail "juno-extension can sign in"
systemctl is-enabled juno-extension-launcher.service
systemctl is-active juno-extension-launcher.service
launcher="$(systemctl show --property MainPID --value juno-extension-launcher.service)"
[ "$(stat -c %U "/proc/$launcher")" = juno-extension ] || fail "its launcher does not run as juno-extension"
kept compare
# Every check is OK but for the real tasks, which need an AI (packages/*/test/real does them on the real programs).
[ "$(juno doctor --problems)" = "[]" ] || fail "juno doctor is not clean"
pwsh -NoProfile -NonInteractive -File "$windows/juno/scripts/windows/juno-project.ps1" renew diary --ssh-key "$windows/approval.pub" || fail "the approval key no longer approves"

say "6. juno move: it is read, and taken away"
inside() { "$JUNO_WSL" -d Ubuntu-24.04 -u "$1" --exec /opt/node22/bin/node --input-type=module - < "$repo/scripts/windows/earlier/$2"; }
(umask 077; inside juno-runner read.mjs > "$windows/held.json") || fail "the installed JUNO could not be read"
"$node" "$here/kept.mjs" held "$windows/held.json" "$windows/provider.key"
pwsh -NoProfile -NonInteractive -File "$repo/scripts/windows/juno-move.ps1" journal "$windows/journal.tar.gz" || fail "its journal could not be read"
tar -tzf "$windows/journal.tar.gz" > "$windows/journal.txt"
for part in journal/ juno-anchors/; do grep -q "^$part." "$windows/journal.txt" || fail "$part is not in the archive of its journal"; done
[ "$(inside root remove.mjs)" = '{"left":[]}' ] || fail "something of the installed JUNO is left"
for gone in juno-runner juno-agent juno-extension; do if id "$gone" 2>/dev/null; then fail "the account $gone is left"; fi; done
for gone in /home/juno-runner /home/juno-agent /etc/claude-code/managed-settings.json; do [ ! -e "$gone" ] || fail "$gone is left"; done
"$node" --version >/dev/null && docker --version || fail "what is not JUNO's was taken away"
say "done: JUNO Setup upgraded $FROM to $to, and juno move took it away"
