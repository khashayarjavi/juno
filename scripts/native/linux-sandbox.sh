#!/bin/bash
# What JUNO Setup puts on a Linux computer for the sandbox (DECISIONS.md D-730, D-733), on a CI machine: bubblewrap, and
# where the system asks for one, its AppArmor profile. Run as root from the repo's root.
set -euo pipefail
apt-get install --yes --no-install-recommends bubblewrap
if [ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then
  install -m 0644 packages/platform/src/linux/bwrap.apparmor /etc/apparmor.d/juno-bwrap
  apparmor_parser -r /etc/apparmor.d/juno-bwrap
fi
