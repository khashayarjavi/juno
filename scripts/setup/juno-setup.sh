#!/bin/sh
# JUNO Setup for macOS and Linux (docs/using-juno.md). It fetches JUNO for this computer, checks that what came is exactly
# what was published, and has JUNO set itself up in your own account. `make pack` fills in the @...@.
set -eu

stop() {
  echo "$1" >&2
  exit 1
}

size() {
  if [ -f "$1" ]; then wc -c <"$1" | tr -d ' '; else echo 0; fi
}

# The proxy this system is set to, where nothing else names one (the same words as JUNO's own, DECISIONS.md D-755).
proxy() {
  [ -z "${https_proxy:-}${HTTPS_PROXY:-}${ALL_PROXY:-}${all_proxy:-}" ] || return 0
  case "$system" in
    macos) /usr/sbin/scutil --proxy | awk '$1 == "HTTPSEnable" { on = $3 } $1 == "HTTPSProxy" { host = $3 } $1 == "HTTPSPort" { port = $3 } END { if (on == 1 && host != "") print "http://" host ":" (port == "" ? 443 : port) }' ;;
    *) [ ! -x /usr/bin/gsettings ] || /usr/bin/gsettings list-recursively org.gnome.system.proxy 2>/dev/null | tr -d "'" | awk '$1 == "org.gnome.system.proxy" && $2 == "mode" { mode = $3 } $1 == "org.gnome.system.proxy.https" && $2 == "host" { host = $3 } $1 == "org.gnome.system.proxy.https" && $2 == "port" { port = $3 } END { if (mode == "manual" && host != "" && port != 0) print "http://" host ":" port }' ;;
  esac
}

# Fetches $1 into $2, going on from what has come. Says the server's answer where it knows it. A connection that brings
# nothing for @STALL@ s is dead.
get() {
  if command -v curl >/dev/null 2>&1; then curl -fL --progress-bar -C - --connect-timeout @STALL@ --speed-limit 1 --speed-time @STALL@ -w '%{http_code}' -o "$2" "$1"
  else wget -c -T @STALL@ -O "$2" "$1"
  fi
}

# Brings $1 to $2 over a bad network: what has come stays, and a try that brings nothing makes the next pause longer.
fetch() {
  command -v curl >/dev/null 2>&1 || command -v wget >/dev/null 2>&1 || stop "JUNO Setup needs curl or wget to fetch JUNO, and this computer has neither. The whole JUNO in one file needs neither (https://github.com/khashayarjavi/juno). Nothing was changed."
  part="$2.part" failed=0 pause=2 spoiled= most=$(size "$2.part")
  while :; do
    ended=0
    answer=$(get "$1" "$part") || ended=$?
    has=$(size "$part")
    if [ "$has" -gt 0 ] && [ "$(sum "$part")" = "$expected" ]; then
      mv "$part" "$2"
      return 0
    fi
    case "$ended-$answer" in
      # The way there knows no going on from the middle: it begins anew.
      33-*) rm -f "$part"; has=0 ;;
      0-* | *-416)
        rm -f "$part"
        [ -z "$spoiled" ] || stop "What was fetched is not the JUNO this Setup was made for. Fetch JUNO Setup again. Nothing was changed."
        spoiled=yes has=0 ;;
      *-408 | *-429) ;;
      *-4??) stop "JUNO could not be fetched: the server answered $answer. Fetch JUNO Setup again. Nothing was changed." ;;
    esac
    if [ "$has" -gt "$most" ]; then failed=1 pause=2 most=$has; else failed=$((failed + 1)); fi
    [ "$failed" -lt @TRIES@ ] || stop "JUNO could not be fetched now. $((has / 1000000)) MB of @SIZE@ MB has come and is kept: check the internet connection and open JUNO Setup again, and it goes on from there. Nothing else was changed."
    echo "The connection broke with $((has / 1000000)) MB of @SIZE@ MB here. JUNO Setup goes on from there in $pause s." >&2
    sleep "$pause"
    pause=$((pause * 2))
    [ "$pause" -le @PAUSE@ ] || pause=@PAUSE@
  done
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
  [ "$file" != none ] || stop "This JUNO Setup is not the one for this computer ($system-$machine). Nothing was changed."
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
  # What JUNO keeps for you stays, and so does what has come of a download; an empty folder goes.
  trap 'rm -rf "$juno/next"; rmdir "$juno/next.fetching" "$juno" 2>/dev/null || true' EXIT
  fetching="$juno/next.fetching"
  mkdir -p "$fetching"
  for other in "$fetching"/*; do
    case "$other" in "$fetching/$file" | "$fetching/$file.part") ;; *) rm -rf "$other" ;; esac
  done
  # A Setup that has the whole JUNO in it asks no network.
  if [ @WHOLE@ -gt 0 ]; then
    tail -c +@WHOLE@ "$0" >"$fetching/$file"
    [ "$(sum "$fetching/$file")" = "$expected" ] || { rm -f "$fetching/$file"; stop "This file did not come whole. Fetch it again. Nothing was changed."; }
  elif [ ! -f "$fetching/$file" ] || [ "$(sum "$fetching/$file")" != "$expected" ]; then
    by=$(proxy)
    [ -z "$by" ] || export https_proxy="$by" http_proxy="$by"
    echo "Fetching JUNO, about @SIZE@ MB..."
    fetch "$from/$file" "$fetching/$file"
  fi
  tar -xzf "$fetching/$file" -C "$next"
  # Until JUNO is set up, what was fetched stays: nobody fetches it twice.
  "$next/node/node" "$next/app/dist/runner/src/juno.js" setup
  rm -rf "$juno/next" "$juno/next.fetching"
  trap - EXIT
  [ -z "${JUNO_SETUP_ONLY:-}" ] || return 0
  # JUNO opens in its window where this system can show it, and else here: for one who is not at this computer too.
  for window in "$juno/app/dist/app/window/juno-window" "$juno/app/dist/app/window/JUNO.app/Contents/MacOS/juno-window"; do
    if [ -z "${SSH_CONNECTION:-}" ] && [ -x "$window" ] && "$window" --check 2>/dev/null && "$window" 2>/dev/null; then return 0; fi
  done
  exec "$juno/bin/juno"
}

setup
exit 0
