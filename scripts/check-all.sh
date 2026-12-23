#!/usr/bin/env bash
# Runs every check and writes the real output, exit codes and environment to one file.
#
#   scripts/check-all.sh <output file> [--quick]     --quick leaves out browser and mutation tests
#
# Parts that share nothing run at the same time. Parts that compile contracts or
# need a quiet machine run one after another.
set -uo pipefail
cd "$(dirname "$0")/.."
root=$PWD
out=${1:?output file}
export NO_COLOR=1 FORCE_COLOR=0
export PATH="$HOME/.foundry/bin:$PATH"
parts=$(mktemp -d)
trap 'rm -rf "$parts"' EXIT
commit=$(git describe --always --dirty --abbrev=40) # now: the demo rewrites evidence/local
started=$(date -u +%Y-%m-%dT%H:%M:%SZ)

run() { # order, folder, command
  { printf '\n$ (%s) %s\n\n' "$2" "$3"
    (cd "$2" && bash -c "$3") 2>&1 | sed -e $'s/\x1b\\[[0-9;?]*[a-zA-Z]//g' -e "s#$root#<repo>#g"
    local code=${PIPESTATUS[0]}
    echo "[exit $code]"
    echo "$code  $3" > "$parts/$1.code"; } > "$parts/$1.out"
}

(run 10 contracts "forge fmt --check"
 run 11 contracts "FOUNDRY_PROFILE=ci forge test"
 run 12 contracts "FORGE_SNAPSHOT_CHECK=true forge test --match-test test_gas") &
(run 20 . "npm run lint"
 run 21 . "npm run typecheck"
 run 22 . "npm audit --audit-level=high") &
wait
run 30 . "npm test"
run 40 . "npm run build"
run 41 . "npx tsx scripts/demo.mts local"
if [ "${2:-}" != --quick ]; then
  run 50 apps/web "npx playwright test --reporter=list"
  run 60 . "python3 scripts/mutation-check.py"
fi

{ echo "# Commit $commit, started $started, finished $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "# $(uname -sm), node $(node -v), $(forge --version | head -1)"
  echo "# Contracts, unit and browser tests run on a local chain, not on QMS Testnet."
  echo "#"
  echo "# exit  command"
  cat "$parts"/*.code | sed 's/^/# /'
  cat "$parts"/*.out; } > "$out"
cat "$parts"/*.code
! grep -qv '^0 ' <(cat "$parts"/*.code)
