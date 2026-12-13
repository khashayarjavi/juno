#!/bin/bash
# The agent account and its launcher for the rootless tests (director ruling R2; DECISIONS.md D-511). Run as root by
# scripts/rootless/run-verify.sh, before the tests run as the runner's user. It is NOT the operator's install (Phase 1
# Increment 1.8 writes that); it builds the same layout on a CI runner or in a cloud session:
#
#   sudo bash scripts/rootless/agent-launcher.sh <node bin folder> [<program> ...]
#
# Each extra <program> (an absolute path to a root-owned file, such as a real OpenCode or Claude Code for the proofs of
# docs/evidence/phase-1-isolation.md) is added to the programs the launcher may start; CI names none.
#
#  1. the agent account, juno-agent: password locked, no supplementary group, no login shell;
#  2. the launcher's code and the tests' stand-in engine, root-owned, under /opt/juno-agent (as JUNO's code is root's
#     under /opt/juno on the operator's machine), and the launcher's configuration, root's, /etc/juno/agent-launcher.json;
#  3. the folders: the launcher's socket folder (the agent account's, group juno-runner, 2750: the service reaches the
#     socket, nobody else does), the private homes (the agent account's, 0700), and the service's exchange folder for the
#     engines' channels (the runner's, group juno-agent, 2750);
#  4. the launcher, started as juno-agent (a previous one is stopped first), and waited for.
# Every step fails closed (set -euo pipefail).
set -euo pipefail

AGENT_USER=juno-agent
RUNNER_USER=juno-runner
CODE=/opt/juno-agent
CONFIG=/etc/juno/agent-launcher.json
SOCKET_DIR=/run/juno-agent-launcher
HOMES=/var/lib/juno-agent-homes
EXCHANGE=/var/lib/juno-engines

[ "$(id -u)" = 0 ] || { echo "agent-launcher: run as root" >&2; exit 1; }
[ "$#" -ge 1 ] || { echo "usage: agent-launcher.sh <node bin folder> [<program> ...]" >&2; exit 2; }
node_bin="$1"
shift
programs="\"$CODE/stand-in.mjs\""
for program in "$@"; do
  case "$program" in
    /*) ;;
    *) echo "agent-launcher: $program is not an absolute path" >&2; exit 2 ;;
  esac
  case "$program" in
    *[\"\\]*) echo "agent-launcher: $program holds a quote or a backslash" >&2; exit 2 ;;
  esac
  [ "$(stat -L -c %u "$program")" = 0 ] || { echo "agent-launcher: $program is not root's" >&2; exit 1; }
  programs="$programs, \"$program\""
done
repo="$(cd "$(dirname "$0")/../.." && pwd)"
id "$RUNNER_USER" >/dev/null 2>&1 || { echo "agent-launcher: run scripts/rootless/setup-root.sh first" >&2; exit 1; }

echo "agent-launcher: 1. user $AGENT_USER"
if ! id "$AGENT_USER" >/dev/null 2>&1; then
  useradd --create-home --user-group --shell /usr/sbin/nologin "$AGENT_USER"
fi
usermod -G "" "$AGENT_USER"
passwd -l "$AGENT_USER" >/dev/null
AGENT_UID="$(id -u "$AGENT_USER")"
AGENT_HOME="$(getent passwd "$AGENT_USER" | cut -d: -f6)"

echo "agent-launcher: 2. code and configuration"
install -d -o root -g root -m 0755 "$CODE" /etc/juno
install -o root -g root -m 0644 "$repo/packages/engine/src/agent-launcher.mjs" "$CODE/agent-launcher.mjs"
install -o root -g root -m 0755 "$repo/test/rootless/agent/stand-in.mjs" "$CODE/stand-in.mjs"
printf '{ "socket": "%s/launcher.sock", "homes": "%s", "programs": [%s] }\n' "$SOCKET_DIR" "$HOMES" "$programs" > "$CONFIG"
chown root:root "$CONFIG"
chmod 0644 "$CONFIG"

echo "agent-launcher: 3. folders"
install -d -o "$AGENT_USER" -g "$RUNNER_USER" -m 2750 "$SOCKET_DIR"
install -d -o "$AGENT_USER" -g "$AGENT_USER" -m 0700 "$HOMES"
install -d -o "$RUNNER_USER" -g "$AGENT_USER" -m 2750 "$EXCHANGE"

echo "agent-launcher: 4. the launcher, as $AGENT_USER"
pkill -u "$AGENT_USER" -f "$CODE/agent-launcher.mjs" || true
rm -f "$SOCKET_DIR/launcher.sock"
# setsid -f: the launcher is detached from this script and holds none of its file descriptors.
setsid -f runuser -u "$AGENT_USER" -- env -i HOME="$AGENT_HOME" PATH="$node_bin:/usr/bin:/bin" \
  "$node_bin/node" "$CODE/agent-launcher.mjs" "$CONFIG" </dev/null >/tmp/juno-agent-launcher.log 2>&1
for _ in $(seq 1 30); do [ -S "$SOCKET_DIR/launcher.sock" ] && break; sleep 1; done
[ -S "$SOCKET_DIR/launcher.sock" ] || { echo "agent-launcher: the launcher did not start" >&2; cat /tmp/juno-agent-launcher.log >&2; exit 1; }
stat -c 'agent-launcher:    %n %U:%G %a' "$SOCKET_DIR" "$SOCKET_DIR/launcher.sock" "$EXCHANGE" "$HOMES"
echo "agent-launcher: listening as uid $AGENT_UID"
