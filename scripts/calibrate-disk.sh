#!/bin/bash
# TEMPORARY (D-468 calibration, removed before the PR): the sealed-copy container file alone, as the runner's user,
# under the slow job's limits.
set -euo pipefail
RUNNER_USER=juno-runner
RUNNER_UID="$(id -u "$RUNNER_USER")"
RUNNER_HOME="$(getent passwd "$RUNNER_USER" | cut -d: -f6)"
repo="$(cd "$(dirname "$0")/.." && pwd)"
node_bin="${JUNO_NODE_BIN:-$(dirname "$(command -v node)")}"
rm -rf "$RUNNER_HOME/juno"; cp -a "$repo" "$RUNNER_HOME/juno"; chown -R "$RUNNER_USER:$RUNNER_USER" "$RUNNER_HOME/juno"
cd "$RUNNER_HOME/juno"
as() { runuser -u "$RUNNER_USER" -- env -i JUNO_RACER_EMPTY="${JUNO_RACER_EMPTY:-}" HOME="$RUNNER_HOME" PATH="$node_bin:/usr/sbin:/usr/bin:/sbin:/bin:/opt/juno-rootless/bin" \
  XDG_RUNTIME_DIR="/run/user/$RUNNER_UID" DOCKER_HOST="unix:///run/user/$RUNNER_UID/docker.sock" "$@"; }
as make build stage
as docker compose -f containers/docker-compose.yml --profile anchors build
for round in 1 2 3; do
  as npx vitest run --config vitest.containers.config.ts test/containers/sealed-copy.test.ts -t "round 5" --reporter=verbose || true
done
