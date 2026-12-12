#!/bin/bash
# TEMPORARY (D-468 follow-up item 4), removed before the PR: round 5 on this runner, three times with main's racer,
# then three times with this branch's, under the job's slow shape.
set -euo pipefail
RUNNER_USER=juno-runner
RUNNER_UID="$(id -u "$RUNNER_USER")"
RUNNER_HOME="$(getent passwd "$RUNNER_USER" | cut -d: -f6)"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
node_bin="${JUNO_NODE_BIN:-$(dirname "$(command -v node)")}"
rm -rf "$RUNNER_HOME/juno"; cp -a "$repo" "$RUNNER_HOME/juno"; chown -R "$RUNNER_USER:$RUNNER_USER" "$RUNNER_HOME/juno"
cd "$RUNNER_HOME/juno"
as() { runuser -u "$RUNNER_USER" -- env -i HOME="$RUNNER_HOME" PATH="$node_bin:/usr/sbin:/usr/bin:/sbin:/bin:/opt/juno-rootless/bin" \
  XDG_RUNTIME_DIR="/run/user/$RUNNER_UID" DOCKER_HOST="unix:///run/user/$RUNNER_UID/docker.sock" "$@"; }
as make build stage
as docker compose -f containers/docker-compose.yml --profile anchors build
cp test/support/racer.ts /tmp/racer-branch.ts
for racer in main branch; do
  if [ "$racer" = main ]; then cp scripts/tmp/racer-main.ts test/support/racer.ts; else cp /tmp/racer-branch.ts test/support/racer.ts; fi
  chown "$RUNNER_USER:$RUNNER_USER" test/support/racer.ts
  for n in 1 2 3; do
    echo "=== round 5 with $racer's racer, run $n"
    as npx vitest run --config vitest.containers.config.ts test/containers/sealed-copy.test.ts -t "round 5" --reporter=verbose || true
  done
done
