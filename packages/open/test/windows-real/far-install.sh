#!/usr/bin/env bash
# The far side of wsl.exe for the Windows end-to-end check (run.ps1 here; the director's ruling of 2026-12-22, item 4;
# D-598). run.ps1 puts it in the place of scripts/install/juno-install.sh in the JUNO the runner's real JUNO Setup
# installs, so JUNO Setup runs it exactly as it runs the installer: as root, in the runner's real WSL, from the bundle
# it sent. It builds that JUNO and sets up what `juno install` sets up that this check needs, at the same places
# (packages/runner/src/layout.ts). What it leaves out, because the runner's Ubuntu has none of it: systemd, rootless
# Docker, the anchors repository on GitHub, OpenCode and Claude Code. far-juno.ts says what stands in for them.
set -euo pipefail
umask 022

[ "$#" = 2 ] && [ "$1" = --add-anchor ] || { echo "far-install: JUNO Setup gave $*, not --add-anchor <file>" >&2; exit 2; }
anchor="$2"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export PATH=/opt/node22/bin:/usr/sbin:/usr/bin:/sbin:/bin

rm -rf /opt/juno
mv "$repo" /opt/juno
cd /opt/juno
npm ci --ignore-scripts --no-audit --no-fund >/dev/null
npx tsc -p packages/open/test/windows-real/tsconfig.json
chmod -R go-w /opt/juno

for account in juno-runner juno-agent; do id "$account" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$account"; done
install -d -m 0755 /etc/juno /srv
install -m 0444 "$anchor" /etc/juno/operator.pub
printf '{ "schema": 1, "parameters": {} }\n' > /etc/juno/operator.jsonc
cat > /etc/juno/anchors.json <<'PIN'
{ "url": "/var/lib/juno-runner/no-anchors.git", "branch": "main", "host_key_fingerprint": null, "known_hosts": null, "push_key": null, "git": "/usr/bin/git", "journals": [{ "path": "/var/lib/juno-runner/journal", "recovery_epoch": "2020-01-01T00:00:00Z" }] }
PIN
cat > /etc/juno/engines.jsonc <<ENGINES
{ "schema": 1, "launcher": { "socket": "/run/juno-agent-launcher/launcher.sock", "account": $(id -u juno-agent) }, "exchange": "/var/lib/juno-engines", "scratch": "/var/lib/juno-runner/scratch", "engines": { "open": { "program": "/opt/opencode/bin/opencode", "providers": "/var/lib/juno-runner/providers/providers.jsonc" } } }
ENGINES
runner() { install -o juno-runner -g juno-runner "$@"; }
runner -d -m 0750 /srv/juno-work /var/lib/juno-hook /var/lib/juno-engines
runner -d -m 0755 /var/lib/juno-extensions
runner -d -m 0700 /var/lib/juno-runner /var/lib/juno-runner/scratch /var/lib/juno-runner/providers /var/lib/juno-runner/providers/keys /home/juno-runner/.config /home/juno-runner/.config/juno
scratch="$(mktemp -d)"
printf '{ "schema": 1, "providers": {}, "keys": {} }\n' > "$scratch/providers"
printf '{ "schema": 1, "models": {} }\n' > "$scratch/models"
printf '{ "schema": 1, "socket": "/var/lib/juno-runner/api.sock" }\n' > "$scratch/tui"
runner -m 0600 "$scratch/providers" /var/lib/juno-runner/providers/providers.jsonc
runner -m 0600 "$scratch/models" /var/lib/juno-runner/models.jsonc
runner -m 0600 "$scratch/tui" /home/juno-runner/.config/juno/tui.jsonc
rm -rf "$scratch"
cat > /usr/local/bin/juno <<'COMMAND'
#!/bin/sh
exec /opt/node22/bin/node /opt/juno/packages/open/test/windows-real/far-juno.js "$@"
COMMAND
chmod 0755 /usr/local/bin/juno
echo "far-install: JUNO is in /opt/juno"
