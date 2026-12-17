#!/usr/bin/env bash
# JUNO's installer, first half (Phase 1 Increment 1.8, D-552): run as root, from the copy of JUNO it is in (root's own
# clone of the bundle, /opt/juno.next; docs/operator-install.md). It builds that copy, then hands over to
# `juno install`, which sets up or upgrades everything else and runs the smoke check. It deletes nothing of yours.
set -euo pipefail

NODE_BIN=/opt/node22/bin
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

[ "$(id -u)" = 0 ] || { echo "juno-install: run it with sudo, from your admin account" >&2; exit 1; }
[ -x "$NODE_BIN/node" ] || { echo "juno-install: first install node 22 in /opt/node22 (docs/operator-setup.md, Part E step 7)" >&2; exit 1; }
[ "$(stat -c %u "$repo")" = 0 ] || { echo "juno-install: $repo must be root's own copy (sudo git clone ..., docs/operator-install.md)" >&2; exit 1; }

echo "juno-install: building JUNO in $repo (a few minutes on a hard disk)"
cd "$repo"
env PATH="$NODE_BIN:$PATH" npm ci --ignore-scripts --no-audit --no-fund >/dev/null
env PATH="$NODE_BIN:$PATH" make build >/dev/null
chmod -R go-w "$repo"
exec "$NODE_BIN/node" "$repo/dist/runner/src/juno.js" install --from "$repo" "$@"
