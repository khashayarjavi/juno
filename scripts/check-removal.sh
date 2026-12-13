#!/usr/bin/env bash
# The removal check (spec/architecture.md §5.3; North Star §4 rule 4; director ruling R1, D-506; D-509).
#
#   bash scripts/check-removal.sh <package> [<package> ...]
#
# Proves that JUNO's core builds and passes its tests with the named optional packages removed. In a scratch copy of
# the working tree (the dependencies are the checkout's own, linked, never installed again), it:
#   1. deletes each named package's folder, packages/<package>, and nothing else;
#   2. removes the package's configuration: the published configuration schema is generated again from the parameters
#      of the packages left (D-483), which drops the removed package's parameters and nothing else;
#   3. runs the typecheck (which fails on any import of a removed package), the build (`make build`) and the unit suite (`make test`) in that copy.
# Any failure fails the check. The checkout itself is never changed. CI runs it for every optional engine package
# (the `verify-removal` job in .github/workflows/verify.yml).
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "check-removal: name at least one package under packages/" >&2
  exit 2
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
for package in "$@"; do
  case "$package" in
    "" | *[!a-z0-9-]*)
      echo "check-removal: '$package' is not a package name" >&2
      exit 2
      ;;
  esac
  if [ ! -d "$root/packages/$package" ]; then
    echo "check-removal: packages/$package does not exist" >&2
    exit 2
  fi
done

scratch="$(mktemp -d "${TMPDIR:-/tmp}/juno-removal.XXXXXX")"
trap 'rm -rf "$scratch"' EXIT

# The working tree, without what is built or installed.
tar -C "$root" --exclude=./node_modules --exclude=./dist --exclude=./build --exclude=./coverage -cf - . | tar -C "$scratch" -xf -
ln -s "$root/node_modules" "$scratch/node_modules"
cd "$scratch"
# .gitignore's `node_modules/` names a folder, not this link: keep the link out of the copy's file listings too.
echo "/node_modules" >> .git/info/exclude

for package in "$@"; do
  # From the copy's index too, so a test that lists the repository's tracked files (`git ls-files`) no longer lists it.
  git rm -r -q "packages/$package"
  echo "check-removal: removed packages/$package"
done

JUNO_WRITE_CONFIG_SCHEMA=1 npx vitest run test/evidence/parameter-registry.test.ts -t "publishes the schema the registry generates" > /dev/null
echo "check-removal: configuration schema generated again without the removed packages"

npx tsc -p tsconfig.json --noEmit
echo "check-removal: typecheck GREEN"
make build
echo "check-removal: build GREEN"
make test
echo "check-removal: GREEN without $*"
