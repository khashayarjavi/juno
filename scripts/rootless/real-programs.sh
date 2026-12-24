#!/bin/bash
# The operator's PC, as far as his AI programs go, and the tests that run on it (Phase 2 Increment 2.9 item 2; D-658):
# the real Claude Agent SDK, the real Claude Code and the real OpenCode, each started by the real launcher as the agent
# account, with the guest hook in Claude Code's managed settings, put there by `juno hook install` as on his PC. The
# models are scripted, on the loopback address (D-002): no key, no sign-in and no paid use. Run as root:
#
#   sudo bash scripts/rootless/real-programs.sh <node bin folder> <programs folder> [<vitest argument> ...]
#
# <programs folder> holds what scripts/rootless/real-programs-install.sh put there. JUNO must be built (`make build`).
#
# Claude Code reads its managed settings from /etc/claude-code alone. So that this machine's own Claude Code, if it has
# one, never sees them, everything here runs in a mount namespace of its own, on a copy of /etc.
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "real-programs: run as root" >&2; exit 1; }
[ "$#" -ge 2 ] || { echo "usage: real-programs.sh <node bin folder> <programs folder> [<vitest argument> ...]" >&2; exit 2; }
repo="$(cd "$(dirname "$0")/../.." && pwd)"
node_bin="$1"
programs="$2"
shift 2
RUNNER_USER=juno-runner
AGENT_USER=juno-agent
HOOK_GROUP=juno-hook
HOOK_FOLDER=/var/lib/juno-hook
CHECKOUT=/srv/juno-real
MODEL_PORT="${JUNO_REAL_MODEL_PORT:-4899}"
CLAUDE="$programs/claude-code/bin/claude"

if [ "${JUNO_REAL_NAMESPACE:-}" != yes ]; then
  # The accounts, before the copy of /etc is made, so their ids are the same at every run.
  getent group "$HOOK_GROUP" >/dev/null || groupadd "$HOOK_GROUP"
  id "$RUNNER_USER" >/dev/null 2>&1 || useradd --create-home --user-group --shell /bin/bash "$RUNNER_USER"
  for account in "$AGENT_USER" juno-extension; do
    id "$account" >/dev/null 2>&1 || useradd --create-home --user-group --shell /usr/sbin/nologin "$account"
  done
  rm -rf /var/tmp/juno-real-etc
  mkdir -m 0755 /var/tmp/juno-real-etc
  cp -a /etc/. /var/tmp/juno-real-etc/
  exec env JUNO_REAL_NAMESPACE=yes unshare --mount --propagation private bash "$repo/scripts/rootless/real-programs.sh" "$node_bin" "$programs" "$@"
fi

mount --bind /var/tmp/juno-real-etc /etc
# The operator's fixed commands name /usr/bin/npm (Ubuntu's place for it); a machine without it gets this Node's.
[ -e /usr/bin/npm ] || ln -s "$node_bin/npm" /usr/bin/npm

echo "real-programs: 1. the launchers"
JUNO_AGENT_GROUP="$HOOK_GROUP" JUNO_AGENT_ENV="ANTHROPIC_BASE_URL=http://127.0.0.1:$MODEL_PORT CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1" \
  bash "$repo/scripts/rootless/agent-launcher.sh" "$node_bin" "$CLAUDE" "$programs/opencode/bin/opencode"
trap 'pkill -u "$AGENT_USER" -f /opt/juno-agent/agent-launcher.mjs || true; pkill -u juno-extension -f /opt/juno-agent/agent-launcher.mjs || true' EXIT

echo "real-programs: 2. this copy of JUNO, where the agent account can read it"
rm -rf /srv/juno-real
mkdir -p "$CHECKOUT"
tar -C "$repo" --exclude=./.git --exclude=./build -cf - . | tar -C "$CHECKOUT" -xf -
chown -R "$RUNNER_USER:$RUNNER_USER" "$CHECKOUT"
chmod -R u+w,go+rX,go-w "$CHECKOUT"

echo "real-programs: 3. the guest hook, as operator-setup.md Part E step 15 installs it"
install -d -o "$RUNNER_USER" -g "$HOOK_GROUP" -m 2750 "$HOOK_FOLDER"
# The one installation with accounts of its own is this one: the hook lies in the computer's own managed settings (D-729).
JUNO_TEST_ACCOUNTS=1 "$node_bin/node" "$CHECKOUT/dist/runner/src/juno.js" hook install --socket "$HOOK_FOLDER/hook.sock" --client "$CHECKOUT/dist/mediated/src/juno-hook.js" --node "$node_bin/node" --claude "$CLAUDE" > /tmp/juno-real-hook-install.log
head -n 1 /tmp/juno-real-hook-install.log
ls -l /etc/claude-code/managed-settings.json

echo "real-programs: 4. a sign-in for the scripted model (scripted words, no login)"
runuser -u "$AGENT_USER" -- install -d -m 0700 /home/juno-agent/.claude
printf '{"claudeAiOauth":{"accessToken":"scripted-no-login","refreshToken":"scripted-no-login","expiresAt":4102444800000,"scopes":["user:inference","user:profile"],"subscriptionType":"pro"}}\n' | runuser -u "$AGENT_USER" -- tee /home/juno-agent/.claude/.credentials.json >/dev/null
runuser -u "$AGENT_USER" -- chmod 0600 /home/juno-agent/.claude/.credentials.json

# The tests plant a memory of Claude Code's own in this scripted account, to prove JUNO's sessions never read one (D-661).
runuser -u "$AGENT_USER" -- install -d -m 0700 /home/juno-agent/.claude/projects
setfacl -m "u:$RUNNER_USER:x" /home/juno-agent /home/juno-agent/.claude
setfacl -m "u:$RUNNER_USER:rwx" -m "d:u:$RUNNER_USER:rwx" -m "d:u:$AGENT_USER:rwx" /home/juno-agent/.claude/projects

echo "real-programs: 5. the tests, as $RUNNER_USER"
cd "$CHECKOUT"
status=0
runuser -u "$RUNNER_USER" -- env -i HOME=/home/juno-runner PATH="$node_bin:/usr/bin:/bin" JUNO_TEST_ACCOUNTS=1 \
  JUNO_AGENT_LAUNCHER_SOCKET=/run/juno-agent-launcher/launcher.sock JUNO_AGENT_UID="$(id -u "$AGENT_USER")" JUNO_ENGINE_EXCHANGE=/var/lib/juno-engines \
  JUNO_REAL_HOOK_SOCKET="$HOOK_FOLDER/hook.sock" JUNO_REAL_SHIM="$CHECKOUT/dist/mediated/src/juno-mcp.js" JUNO_REAL_MODEL_PORT="$MODEL_PORT" \
  JUNO_REAL_CLAUDE_SDK="$programs/claude-agent-sdk/lib/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs" JUNO_REAL_CLAUDE="$CLAUDE" \
  JUNO_REAL_OPENCODE="$programs/opencode/bin/opencode" \
  "$node_bin/node" node_modules/vitest/vitest.mjs run -c vitest.real.config.ts "$@" || status=$?
[ "$status" = 0 ] || { echo "real-programs: the launcher's log"; tail -n 60 /tmp/juno-agent-launcher.log; }
exit "$status"
