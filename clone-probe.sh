sw_vers
P="$HOME/cp"; mkdir -p "$P/a/b" "$P/plain/x"; echo decoy > "$P/a/b/.env"; echo fine > "$P/a/b/ok.txt"; echo fine > "$P/plain/x/f"
P=$(cd "$P" && pwd -P)
cat > /tmp/c.pl <<'X'
my ($from, $to) = @ARGV; print syscall(462, -2, $from, -2, $to, 0) == 0 ? "cloned\n" : "closed: $!\n";
X
base='(version 1)(allow default)(deny file-write* (subpath "/"))(allow file-write* (subpath "'$P'") (subpath "/dev"))(deny file-read* file-write* (subpath "'$P'/a/b/.env"))'
pin='(literal "'$P'/a/b") (literal "'$P'/a") (literal "'$P'")'
try() {
  echo "=== $1"
  n=$((n+1)); o="$P/out$n"; mkdir "$o"
  for what in a/b a a/b/.env a/b/ok.txt plain; do
    printf '%s: ' "$what"; sandbox-exec -p "$2" perl /tmp/c.pl "$P/$what" "$o/$(echo $what | tr / _)" 2>&1
  done
  find "$o" -name '*env' -exec sh -c 'printf "through %s: " "$1"; sandbox-exec -p "$2" cat "$1"' _ {} "$2" \;
  sandbox-exec -p "$2" cp -c "$P/a/b/ok.txt" "$o/cpc" ; echo "cp -c file: $?"
  sandbox-exec -p "$2" cp -c -R "$P/plain" "$o/cpr" ; echo "cp -cR plain: $?"
  sandbox-exec -p "$2" cp -c -R "$P/a" "$o/cpa" ; echo "cp -cR with secret: $?"
  find "$o" -name '*env'
}
try none "$base"
try "file-clone literal" "$base(deny file-clone $pin)"
try "file-clone all" "$base(deny file-clone)"
try "file-link literal" "$base(deny file-link $pin)"
try "read-data literal" "$base(deny file-read-data $pin)"
try "read-xattr literal" "$base(deny file-read-xattr $pin)"
try "write literal" "$base(deny file-write* $pin)"
try "write-create vnode dir" "$base(deny file-write-create (vnode-type DIRECTORY))"
strings -a /usr/lib/libsandbox.1.dylib | grep -i 'clone\|copy' | head
strings -a /usr/libexec/sandboxd 2>/dev/null | grep -i clone | head
grep -rhoE 'file-(clone|link|copy)[a-z-]*' /System/Library/Sandbox/Profiles /usr/share/sandbox 2>/dev/null | sort | uniq -c
exit 0
