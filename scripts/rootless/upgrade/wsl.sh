#!/bin/bash
# Stands in for wsl.exe in scripts/rootless/upgrade-check.sh, which runs on Linux: what the Windows scripts ask WSL to run
# really runs, on this machine, as the account they name. It takes only the two forms those scripts use:
#
#   wsl.sh -d <distribution> -u <user> [--cd <folder>] --exec <program> [<argument> ...]
#   wsl.sh --shutdown        stops and starts JUNO's launchers and the service account's own systemd, as WSL's restart does
#
# The program gets the variables WSL gives one started with --exec, and the certificate of the AI provider's stand-in.
set -euo pipefail

RUNNER_USER=juno-runner
if [ "$#" = 1 ] && [ "$1" = --shutdown ]; then
  uid="$(id -u "$RUNNER_USER")"
  launchers=()
  for unit in juno-agent-launcher.service juno-extension-launcher.service; do
    if systemctl is-enabled --quiet "$unit" 2>/dev/null; then launchers+=("$unit"); fi
  done
  systemctl stop "user@$uid.service" "${launchers[@]}"
  systemctl start "${launchers[@]}" "user@$uid.service"
  exit 0
fi

[ "$#" -ge 6 ] && [ "$1" = -d ] && [ "$3" = -u ] || { echo "wsl.sh: not a form JUNO uses: $*" >&2; exit 64; }
user="$4"
shift 4
folder=/
if [ "$1" = --cd ]; then folder="$2"; shift 2; fi
[ "$1" = --exec ] || { echo "wsl.sh: --exec is missing" >&2; exit 64; }
shift
uid="$(id -u "$user")"
home="$(getent passwd "$user" | cut -d: -f6)"
exec runuser -u "$user" -- env -i -C "$folder" HOME="$home" USER="$user" LOGNAME="$user" LANG=C.UTF-8 \
  PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" \
  NODE_EXTRA_CA_CERTS="$JUNO_UPGRADE_CA" "$@"
