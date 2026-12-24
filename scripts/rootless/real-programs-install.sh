#!/bin/bash
# The operator's real AI programs, for the tests that run on them (Phase 2 Increment 2.9 item 2; D-658): the Claude Agent
# SDK and Claude Code at the versions JUNO Setup installs (scripts/windows/juno-setup.json), OpenCode at the version engine
# open is pinned to, and the Node they run beside. Root's, as on his PC. Run as root:
#
#   sudo bash scripts/rootless/real-programs-install.sh <node bin folder> <programs folder>
#
# Then: sudo bash scripts/rootless/real-programs.sh <programs folder>/node/bin <programs folder>
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "real-programs-install: run as root" >&2; exit 1; }
[ "$#" = 2 ] || { echo "usage: real-programs-install.sh <node bin folder> <programs folder>" >&2; exit 2; }
repo="$(cd "$(dirname "$0")/../.." && pwd)"
node_bin="$1"
programs="$2"
[ ! -e "$programs" ] || { echo "real-programs-install: $programs is there already" >&2; exit 1; }

# GitHub's runner image gives new files in /opt an access list and other accounts a hand in them; the launcher and the
# guest hook's install refuse a program that is not root's alone, as they do on his PC.
umask 022
mkdir "$programs"
setfacl -b -k "$programs"
chmod 0755 "$programs" "$(dirname "$programs")"
cp -a "$(dirname "$node_bin")" "$programs/node"
pinned() { "$node_bin/node" -p "process.argv[2] + '@' + JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8')).dependencies[process.argv[2]]" "$repo/packages/claude-sdk/program/package.json" "$1"; }
opencode="$(sed -n 's/^export const OPENCODE_VERSION = "\([0-9.]*\)".*/\1/p' "$repo/packages/open/src/engine.ts")"
[ -n "$opencode" ] || { echo "real-programs-install: engine open declares no OpenCode version" >&2; exit 1; }
cd "$programs"
install_one() { PATH="$programs/node/bin:/usr/bin:/bin" "$programs/node/bin/npm" install --global --no-audit --no-fund --prefix "$programs/$1" "$2"; }
install_one claude-agent-sdk "$(pinned @anthropic-ai/claude-agent-sdk)"
install_one claude-code "$(pinned @anthropic-ai/claude-code)"
install_one opencode "@opencode/cli@$opencode"
chown -hR root:root "$programs"
chmod -R go-w "$programs"
echo "real-programs-install: Claude Code $("$programs/claude-code/bin/claude" --version), OpenCode $("$programs/opencode/bin/opencode" --version)"
