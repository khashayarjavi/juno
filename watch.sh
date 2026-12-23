#!/bin/bash
# watch.sh <seconds> <command...>: runs it, and when it is not done by then, says what is alive and what it waits for.
limit=$1; shift
"$@" & p=$!
for i in $(seq "$limit"); do kill -0 $p 2>/dev/null || { wait $p; echo "== done: $?"; exit 0; }; sleep 1; done
echo "== NOT DONE after $limit s"; ps -axo pid,ppid,stat,etime,%cpu,command | grep -v "/System\|/usr/libexec\|/usr/sbin\|sshd\|/Library" | cut -c1-220
for n in $(pgrep -f "vitest|bridge.mjs|warden.pl|raw.mjs" | head -8); do echo "== sample $n"; sample $n 1 2>/dev/null | sed -n '/Call graph/,/Total number/p' | head -40 | cut -c1-180; done
pkill -9 -f "vitest|bridge.mjs|warden.pl|raw.mjs"; exit 0
