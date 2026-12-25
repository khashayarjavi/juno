#!/usr/bin/env bash
# JUNO Setup, and the installed JUNO in use, on a machine made clean (Phase 3A Increment 3A.8 item 1), on Linux and macOS.
# Only for a machine that is thrown away: it takes git, Docker and Node.js away and closes Anthropic's addresses.
#
#   bash scripts/clean-machine/run.sh <folder made by tools/pack.mjs, with the certificate> [basic]
#
# `basic`: a machine that holds nothing (Increment 3A.12): on Linux its person is no administrator and there is no bubblewrap;
# on macOS all of it runs in a sandbox that allows everything, in which macOS makes no other.
set -euo pipefail
pack=$1
level=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
# `JUNO_CLEAN_FROM`: the public address, for the test of what is published (D-761).
export JUNO_SETUP_ONLY=1 JUNO_SETUP_FROM="${JUNO_CLEAN_FROM:-file://$pack}"
# As a login shell of a person has it, without what the machine's own tools added.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

if [ "$(uname -s)" = Linux ]; then
  juno="$HOME/.local/share/juno"
  # Setup asks an administrator for it once (D-682), where the distribution has none.
  sudo apt-get remove --yes --quiet bubblewrap >/dev/null
  for program in git docker node; do
    if [ -e "/usr/bin/$program" ]; then sudo mv "/usr/bin/$program" "/usr/bin/$program.not-here"; fi
  done
else
  juno="$HOME/Library/JUNO"
fi
echo "127.0.0.1 api.anthropic.com console.anthropic.com platform.claude.com claude.ai" | sudo tee -a /etc/hosts >/dev/null
held=()
if [ "$level" = basic ]; then
  if [ "$(uname -s)" = Linux ]; then sudo mv /usr/bin/sudo /usr/bin/sudo.not-here; else held=(/usr/bin/sandbox-exec -p "(version 1)(allow default)"); fi
fi

# The person's part: an own sign-in to Claude and settings, with scripted words, by the Node.js of the download.
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) target=linux-x64 ;;
  Linux-*) target=linux-arm64 ;;
  *-x86_64) target=macos-x64 ;;
  *) target=macos-arm64 ;;
esac
scratch=$(mktemp -d)
tar -xzf "$pack"/juno-"$target"-*.tar.gz -C "$scratch" node/node
"$scratch/node/node" "$here/drive.mjs" before alone

# A drive without room: the same Setup, asking for more than any machine has, changes nothing and says how much is needed
# and where (D-750).
sed -E 's/-ge [0-9]+ \]/-ge 2000000000 ]/' "$pack/juno-setup.sh" >"$scratch/full.sh"
if echo yes | sh "$scratch/full.sh" >"$scratch/full.txt" 2>&1; then
  echo "Setup went on without room" >&2
  exit 1
fi
cat "$scratch/full.txt"
grep -q "There is not enough free space: .* on the drive that holds $juno, and [0-9][0-9]* MB is. Nothing was changed" "$scratch/full.txt"
if [ -e "$juno/app" ] || [ -e "$juno/next" ]; then
  echo "Setup without room put something in $juno" >&2
  exit 1
fi

gone() {
  for left in "$juno" "$HOME/.local/bin/juno" "$HOME/.local/share/applications/juno.desktop" "$HOME/Applications/JUNO.command" "$HOME/Applications/JUNO.app"; do
    if [ -e "$left" ]; then
      echo "the uninstall left $left:" >&2
      ls -la "$left" >&2
      exit 1
    fi
  done
  echo "JUNO is gone, and left nothing."
}

# First without any program of Claude's (NS-10): JUNO is whole with its own engine alone. It comes from the
# one file that holds the whole of it, with every address closed (D-755).
closed=http://127.0.0.1:9
echo no | JUNO_SETUP_FROM=$closed http_proxy=$closed https_proxy=$closed ${held[@]+"${held[@]}"} sh "$pack/juno-whole-$target.sh" 2>&1 | tee "$scratch/whole.txt"
if grep -q "Fetching" "$scratch/whole.txt"; then
  echo "the whole JUNO in one file fetched something" >&2
  exit 1
fi
${held[@]+"${held[@]}"} "$scratch/node/node" "$here/drive.mjs" after "$pack/certificate" $level alone
gone

"$scratch/node/node" "$here/drive.mjs" before
echo yes | ${held[@]+"${held[@]}"} sh "$pack/juno-setup.sh"

# JUNO opens in its own window by a click on it, and a second click opens no second one (Phase 3B, D-1021). A machine
# without a screen shows none, which is Linux here: the window's own tests are in verify-app.
if [ "$(uname -s)" = Darwin ] && [ "$level" != basic ]; then
  windows() { pgrep -f 'juno-window --page' || true; }
  open "$HOME/Applications/JUNO.app"
  for _ in $(seq 60); do
    if [ -n "$(windows)" ]; then break; fi
    sleep 1
  done
  one=$(windows)
  open "$HOME/Applications/JUNO.app"
  "$juno/bin/juno" app
  if [ -z "$one" ] || [ "$(windows)" != "$one" ]; then
    echo "JUNO's window: first \"$one\", and after a second start \"$(windows)\"" >&2
    exit 1
  fi
  echo "JUNO opened in its own window, once."
  kill "$one"
fi
${held[@]+"${held[@]}"} "$scratch/node/node" "$here/drive.mjs" after "$pack/certificate" $level
gone
