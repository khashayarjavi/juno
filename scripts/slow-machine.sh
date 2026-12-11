#!/bin/bash
# Director ruling D-465 item 4: hold the machine to one CPU, and each slice that runs tests to half of it, so CI runs the
# suites as a slow machine does.
# Run as root after scripts/rootless/setup-root.sh (so the runner's user manager, its rootless daemon and every
# container it starts are already under user.slice). Every process that runs a test lives under system.slice (the
# Actions runner, its steps, the root Docker daemon and its containers) or user.slice (the runner's user, its rootless
# daemon and containers); each is pinned to CPU 0 and given 50% of it. The limit is runtime-only: it ends with the
# machine.
#
#   sudo bash scripts/slow-machine.sh          set the limit, then check it
#   bash scripts/slow-machine.sh --check       fail unless the limit is still in place
set -euo pipefail

units=(system.slice user.slice)

check() {
  for unit in "${units[@]}"; do
    dir="/sys/fs/cgroup/$unit"
    max="$(cat "$dir/cpu.max")"
    cpus="$(cat "$dir/cpuset.cpus")"
    echo "slow-machine: $unit cpu.max=$max cpuset.cpus=$cpus"
    [ "$max" = "50000 100000" ] || { echo "slow-machine: $unit is not held to half a CPU" >&2; exit 1; }
    [ "$cpus" = 0 ] || { echo "slow-machine: $unit is not pinned to CPU 0" >&2; exit 1; }
  done
  echo "slow-machine: this shell sees $(nproc) CPU(s)"
  [ "$(nproc)" = 1 ] || { echo "slow-machine: this shell still sees more than one CPU" >&2; exit 1; }
}

case "${1:-}" in
  --check) check; exit 0 ;;
  "") ;;
  *) echo "slow-machine: unknown argument $1" >&2; exit 2 ;;
esac

[ "$(id -u)" = 0 ] || { echo "slow-machine: run as root" >&2; exit 1; }
[ "$(cat /proc/1/comm)" = systemd ] || { echo "slow-machine: needs systemd to hold the machine" >&2; exit 1; }
for unit in "${units[@]}"; do
  systemctl set-property --runtime "$unit" AllowedCPUs=0 CPUQuota=50%
done
check
