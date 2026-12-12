#!/bin/bash
# Director ruling D-465 item 4: run the suites as a slow machine runs them. Every test process descends from the CI
# step that calls this script (the unit suite, and the rootless run's vitest, started by `runuser` from a step), so all
# of them live in that step's systemd unit (the Actions runner's service); this script pins that unit to CPU 0 and holds
# it to half of that CPU. The containers the rootless daemon starts run under the runner user's own manager
# (user.slice) and are left as they are: test/containers/limits.test.ts proves the workload's own CPU limit, which needs
# a host of two CPUs or more (D-025, D-039), so the containers' CPUs are that test's to hold, not this job's (D-466).
# The limit is runtime-only: it ends with the machine.
#
#   sudo bash scripts/slow-machine.sh          set the limit, then check it
#   sudo bash scripts/slow-machine.sh --check  fail unless the limit is still in place
set -euo pipefail

# The unit the calling step runs in: the last service or scope on its cgroup path (cgroup v2, `0::/…`).
path="$(awk -F: '$1 == "0" { print $3 }' "/proc/$PPID/cgroup")"
unit="$(printf '%s\n' "$path" | tr '/' '\n' | grep -E '\.(service|scope)$' | tail -n 1)"
[ -n "$unit" ] || { echo "slow-machine: the calling step is in no service or scope ($path)" >&2; exit 1; }
case "$path" in
  */user.slice/*) echo "slow-machine: the calling step is under user.slice ($path), where the containers run" >&2; exit 1 ;;
esac

check() {
  dir="/sys/fs/cgroup${path%%"/$unit"*}/$unit"
  max="$(cat "$dir/cpu.max")"
  cpus="$(cat "$dir/cpuset.cpus")"
  echo "slow-machine: $unit cpu.max=$max cpuset.cpus=$cpus"
  [ "$max" = "50000 100000" ] || { echo "slow-machine: $unit is not held to half a CPU" >&2; exit 1; }
  [ "$cpus" = 0 ] || { echo "slow-machine: $unit is not pinned to CPU 0" >&2; exit 1; }
  echo "slow-machine: this shell sees $(nproc) CPU(s)"
  [ "$(nproc)" = 1 ] || { echo "slow-machine: this shell still sees more than one CPU" >&2; exit 1; }
  # The shell running this check is itself under the unit it checks, and so is the runner's user as the rootless run
  # starts it (`runuser`, as scripts/rootless/run-verify.sh does), where that user exists.
  grep -q "/$unit" "/proc/$$/cgroup" || { echo "slow-machine: this shell is not under $unit" >&2; exit 1; }
  if [ "$(id -u)" = 0 ] && id juno-runner >/dev/null 2>&1; then
    runuser -u juno-runner -- cat /proc/self/cgroup | grep -q "/$unit" || { echo "slow-machine: runuser leaves $unit" >&2; exit 1; }
    echo "slow-machine: the runner's user, started by runuser, stays under $unit"
  fi
}

case "${1:-}" in
  --check) check; exit 0 ;;
  "") ;;
  *) echo "slow-machine: unknown argument $1" >&2; exit 2 ;;
esac

[ "$(id -u)" = 0 ] || { echo "slow-machine: run as root" >&2; exit 1; }
[ "$(cat /proc/1/comm)" = systemd ] || { echo "slow-machine: needs systemd to hold the machine" >&2; exit 1; }
systemctl set-property --runtime "$unit" AllowedCPUs=0 CPUQuota=50%
check
