#!/bin/sh
# JUNO Setup for macOS and Linux (docs/using-juno.md). It fetches JUNO for this computer, checks that what came is exactly
# what was published, and has JUNO set itself up in your own account. `make pack` fills in the @...@.
set -eu

stop() {
  echo "$1" >&2
  exit 1
}

fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fL --retry 3 --progress-bar -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -O "$2" "$1"
  else stop "JUNO Setup needs curl or wget to fetch JUNO, and this computer has neither. Nothing was changed."
  fi
}

sum() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

setup() {
  from=${JUNO_SETUP_FROM:-@FROM@}
  case "$(uname -s)" in
    Linux) system=linux juno="${XDG_DATA_HOME:-$HOME/.local/share}/juno" ;;
    Darwin) system=macos juno="$HOME/Library/JUNO" ;;
    *) stop "JUNO runs on Windows, macOS and Linux, and this is $(uname -s). Nothing was changed." ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) machine=x64 ;;
    arm64 | aarch64) machine=arm64 ;;
    *) stop "JUNO runs on x64 and ARM64 processors, and this one is $(uname -m). Nothing was changed." ;;
  esac
  for musl in /lib/ld-musl-*; do
    [ ! -e "$musl" ] || stop "JUNO does not run on this kind of Linux yet (musl). Nothing was changed."
  done
  case "$system-$machine" in
    linux-x64) file=@FILE-linux-x64@ expected=@SUM-linux-x64@ ;;
    linux-arm64) file=@FILE-linux-arm64@ expected=@SUM-linux-arm64@ ;;
    macos-x64) file=@FILE-macos-x64@ expected=@SUM-macos-x64@ ;;
    macos-arm64) file=@FILE-macos-arm64@ expected=@SUM-macos-arm64@ ;;
  esac
  # Room first, before anything is changed.
  on=$juno
  while [ ! -d "$on" ]; do on=$(dirname "$on"); done
  free=$(df -Pk "$on" 2>/dev/null | awk 'END { for (i = 2; i <= NF; i++) if ($i ~ /%$/) { print int($(i - 1) * 1024 / 1000000); exit } }')
  case "$free" in
    "" | *[!0-9]*) ;;
    *) [ "$free" -ge @ROOM@ ] || stop "There is not enough free space: @ROOM@ MB must be free on the drive that holds $juno, and $free MB is. Nothing was changed. Make room there, then open JUNO Setup again." ;;
  esac
  next="$juno/next"
  mkdir -p "$juno"
  chmod 700 "$juno"
  rm -rf "$juno/next"
  mkdir "$next"
  # What JUNO keeps for you stays; an empty folder goes.
  trap 'rm -rf "$juno/next" "$juno/next.tar.gz"; rmdir "$juno" 2>/dev/null || true' EXIT
  echo "Fetching JUNO, about @SIZE@ MB..."
  fetch "$from/$file" "$juno/next.tar.gz" || stop "JUNO could not be fetched. Check the internet connection and try again. Nothing was changed."
  [ "$(sum "$juno/next.tar.gz")" = "$expected" ] || stop "What was fetched is not the JUNO this Setup was made for. Fetch JUNO Setup again. Nothing was changed."
  tar -xzf "$juno/next.tar.gz" -C "$next"
  rm -f "$juno/next.tar.gz"
  "$next/node/node" "$next/app/dist/runner/src/juno.js" setup
  rm -rf "$juno/next"
  trap - EXIT
  [ -z "${JUNO_SETUP_ONLY:-}" ] || return 0
  # JUNO opens in its window where this system can show it, and else here: for one who is not at this computer too.
  for window in "$juno/app/dist/app/window/juno-window" "$juno/app/dist/app/window/JUNO.app/Contents/MacOS/juno-window"; do
    if [ -z "${SSH_CONNECTION:-}" ] && [ -x "$window" ] && "$window" --check 2>/dev/null && "$window" 2>/dev/null; then return 0; fi
  done
  exec "$juno/bin/juno"
}

setup
