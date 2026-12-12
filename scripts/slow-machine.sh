#!/bin/bash
# Director ruling D-465 item 4: run the suites as a slow machine runs them. Every test process descends from the CI
# step that calls this script (the unit suite, and the rootless run's vitest, started by `runuser` from a step), so all
# of them live in that step's systemd unit (the Actions runner's service); this script pins that unit to CPU 0 and holds
# it to half of that CPU. The containers the rootless daemon starts run under the runner user's own manager
# (user.slice) and are left as they are: test/containers/limits.test.ts proves the workload's own CPU limit, which needs
# a host of two CPUs or more (D-025, D-039), so the containers' CPUs are that test's to hold, not this job's (D-466).
# The limit is runtime-only: it ends with the machine.
#
# Director rulings D-468 items 2 and 3: a second shape, the operator's PC: every CPU, and the disk held to that PC's
# speed (D-469 records the numbers and why). The limit (cgroup v2 io.max) is set on every block device that holds the test processes' files (/tmp, the
# checkout, the runner user's home, where the rootless run copies the repository) or Docker's storage (the rootless
# daemon's DockerRootDir), in two places: the calling step's unit (every test process, as above) and the runner user's
# slice (user-UID.slice: the rootless daemon, its containerd and every container it starts). Both are checked before
# and after the run, with a container started to prove it lands under the throttled slice.
#
# Each shape's check also fails if the other shape's limit is in place, so each job is the shape it names.
#
#   sudo bash scripts/slow-machine.sh cpu|disk          set that shape's limit, then check it
#   sudo bash scripts/slow-machine.sh cpu|disk --check  fail unless that shape's limit is still in place
set -euo pipefail

# D-468, D-469: the operator's PC on its 7200 rpm hard disk, read and write each: 150 MB/s, 300 operations a second
# (the operator's choice, calibrated in CI: the sealed-copy file takes about as long as on that PC).
IO_BPS=157286400
IO_IOPS=300
RUNNER_USER=juno-runner

# The unit the calling step runs in: the last service or scope on its cgroup path (cgroup v2, `0::/…`).
path="$(awk -F: '$1 == "0" { print $3 }' "/proc/$PPID/cgroup")"
unit="$(printf '%s\n' "$path" | tr '/' '\n' | grep -E '\.(service|scope)$' | tail -n 1)"
[ -n "$unit" ] || { echo "slow-machine: the calling step is in no service or scope ($path)" >&2; exit 1; }
case "$path" in
  */user.slice/*) echo "slow-machine: the calling step is under user.slice ($path), where the containers run" >&2; exit 1 ;;
esac

# The whole disks (MAJ:MIN) under the paths the tests and Docker write, each once.
disks() {
  local uid home root target majmin
  uid="$(id -u "$RUNNER_USER")"
  home="$(getent passwd "$RUNNER_USER" | cut -d: -f6)"
  root="$(runuser -u "$RUNNER_USER" -- env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin:/opt/juno-rootless/bin \
    XDG_RUNTIME_DIR="/run/user/$uid" DOCKER_HOST="unix:///run/user/$uid/docker.sock" docker info --format '{{.DockerRootDir}}')"
  [ -d "$root" ] || { echo "slow-machine: the rootless daemon's storage $root is not a folder" >&2; exit 1; }
  for target in /tmp "${GITHUB_WORKSPACE:-$PWD}" "$home" "$root"; do
    majmin="$(findmnt -n -o MAJ:MIN -T "$target" | tr -d ' ')"
    # A partition's throttle is its whole disk's: io.max takes whole disks only.
    if [ -e "/sys/dev/block/$majmin/partition" ]; then majmin="$(cat "$(readlink -f "/sys/dev/block/$majmin/..")/dev")"; fi
    [ -e "/sys/dev/block/$majmin" ] || { echo "slow-machine: $target is on $majmin, which is no block device" >&2; exit 1; }
    echo "$majmin"
  done | sort -u
}

unit_dir() { echo "/sys/fs/cgroup${path%%"/$unit"*}/$unit"; }

io_check() {
  local uid slice name dir majmin line pid
  uid="$(id -u "$RUNNER_USER")"
  slice="/sys/fs/cgroup/user.slice/user-$uid.slice"
  for dir in "/sys/fs/cgroup${path%%"/$unit"*}/$unit" "$slice"; do
    for majmin in $(disks); do
      line="$(grep "^$majmin " "$dir/io.max" || true)"
      echo "slow-machine: ${dir#/sys/fs/cgroup} io.max: ${line:-none for $majmin}"
      [ "$line" = "$majmin rbps=$IO_BPS wbps=$IO_BPS riops=$IO_IOPS wiops=$IO_IOPS" ] || { echo "slow-machine: ${dir#/sys/fs/cgroup} is not held to the disk limit on $majmin" >&2; exit 1; }
    done
  done
  # The rootless daemon and its containerd run under the runner's throttled slice, and so does a container it starts
  # (checked once its image exists: after the run, which builds it).
  for name in dockerd containerd; do
    pid="$(pgrep -u "$RUNNER_USER" -x "$name" | head -n 1)"
    [ -n "$pid" ] || { echo "slow-machine: the runner's $name is not running" >&2; exit 1; }
    under_slice "$name" "$pid" "$uid"
  done
  if as_runner_docker image inspect juno-workload:local >/dev/null 2>&1; then
    name="slow-machine-probe-$$"
    as_runner_docker run -d --rm --name "$name" --pull never --network none --entrypoint /nodejs/bin/node juno-workload:local \
      -e 'setTimeout(() => undefined, 60000)' >/dev/null
    pid="$(as_runner_docker inspect --format '{{.State.Pid}}' "$name")"
    under_slice "a rootless container" "$pid" "$uid"
    as_runner_docker kill "$name" >/dev/null
  fi
}

under_slice() {
  local at
  at="$(awk -F: '$1 == "0" { print $3 }' "/proc/$2/cgroup")"
  echo "slow-machine: $1 runs in $at"
  case "$at" in
    "/user.slice/user-$3.slice/"*) ;;
    *) echo "slow-machine: $1 runs outside the throttled user-$3.slice" >&2; exit 1 ;;
  esac
}

as_runner_docker() {
  local uid
  uid="$(id -u "$RUNNER_USER")"
  runuser -u "$RUNNER_USER" -- env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin:/opt/juno-rootless/bin \
    XDG_RUNTIME_DIR="/run/user/$uid" DOCKER_HOST="unix:///run/user/$uid/docker.sock" docker "$@"
}


# The shell running a check is itself under the unit it checks, and so is the runner's user as the rootless run starts
# it (`runuser`, as scripts/rootless/run-verify.sh does).
same_unit() {
  grep -q "/$unit" "/proc/$$/cgroup" || { echo "slow-machine: this shell is not under $unit" >&2; exit 1; }
  if [ "$(id -u)" = 0 ] && id "$RUNNER_USER" >/dev/null 2>&1; then
    runuser -u "$RUNNER_USER" -- cat /proc/self/cgroup | grep -q "/$unit" || { echo "slow-machine: runuser leaves $unit" >&2; exit 1; }
    echo "slow-machine: the runner's user, started by runuser, stays under $unit"
  fi
}

cpu_check() {
  local dir max cpus
  dir="$(unit_dir)"
  max="$(cat "$dir/cpu.max")"
  cpus="$(cat "$dir/cpuset.cpus")"
  echo "slow-machine: $unit cpu.max=$max cpuset.cpus=$cpus"
  [ "$max" = "50000 100000" ] || { echo "slow-machine: $unit is not held to half a CPU" >&2; exit 1; }
  [ "$cpus" = 0 ] || { echo "slow-machine: $unit is not pinned to CPU 0" >&2; exit 1; }
  echo "slow-machine: this shell sees $(nproc) CPU(s)"
  [ "$(nproc)" = 1 ] || { echo "slow-machine: this shell still sees more than one CPU" >&2; exit 1; }
  [ ! -s "$dir/io.max" ] || { echo "slow-machine: $unit has a disk limit; the half-CPU shape runs on the fast disk" >&2; exit 1; }
}

full_cpu_check() {
  local max
  max="$(cat "$(unit_dir)/cpu.max")"
  echo "slow-machine: $unit cpu.max=$max; this shell sees $(nproc) CPU(s)"
  [ "$max" = "max 100000" ] || { echo "slow-machine: $unit has a CPU limit; the disk shape runs on every CPU" >&2; exit 1; }
  [ "$(nproc)" -gt 1 ] || { echo "slow-machine: this shell sees one CPU; the disk shape runs on every CPU" >&2; exit 1; }
}

shape="${1:-}"
case "$shape" in
  cpu|disk) ;;
  *) echo "slow-machine: name the shape, cpu or disk (got '$shape')" >&2; exit 2 ;;
esac
check() {
  if [ "$shape" = cpu ]; then cpu_check; else full_cpu_check; io_check; fi
  same_unit
}
case "${2:-}" in
  --check) check; exit 0 ;;
  "") ;;
  *) echo "slow-machine: unknown argument $2" >&2; exit 2 ;;
esac

[ "$(id -u)" = 0 ] || { echo "slow-machine: run as root" >&2; exit 1; }
[ "$(cat /proc/1/comm)" = systemd ] || { echo "slow-machine: needs systemd to hold the machine" >&2; exit 1; }
if [ "$shape" = cpu ]; then
  systemctl set-property --runtime "$unit" AllowedCPUs=0 CPUQuota=50%
else
  # D-475: write back, at the machine's own speed, everything earlier steps left unwritten (npm ci, the rootless
  # runtime's packages and images) before the limit applies. Written back under the limit, that backlog stalled every
  # test process for minutes (run 48998938385); on the operator's PC those writes were made at its disk's speed when
  # they happened. The figures are printed for the record.
  dirty() { awk '/^(Dirty|Writeback):/ { printf "%s %s kB ", $1, $2 }' /proc/meminfo; }
  echo "slow-machine: unwritten before the limit: $(dirty)"
  sync
  echo "slow-machine: unwritten after sync: $(dirty)"
  io=()
  for majmin in $(disks); do
    device="/dev/block/$majmin"
    io+=("IOReadBandwidthMax=$device $IO_BPS" "IOWriteBandwidthMax=$device $IO_BPS" "IOReadIOPSMax=$device $IO_IOPS" "IOWriteIOPSMax=$device $IO_IOPS")
  done
  systemctl set-property --runtime "$unit" "${io[@]}"
  systemctl set-property --runtime "user-$(id -u "$RUNNER_USER").slice" "${io[@]}"
fi
check
