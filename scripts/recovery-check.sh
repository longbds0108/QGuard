#!/usr/bin/env bash
# Long checks of the Recovery V2 prototype, with the real output in one file.
#
#   scripts/recovery-check.sh <output file>
#
# Needs Foundry. Runs Slither too if it is on the PATH. Local EVM only: nothing
# is deployed and no network is used. Takes a few minutes.
set -uo pipefail
cd "$(dirname "$0")/.."
root=$PWD
out=${1:?output file}
export NO_COLOR=1 PATH="$HOME/.foundry/bin:$PATH"
commit=$(git describe --always --dirty --abbrev=40)
started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
parts=$(mktemp -d)
trap 'rm -rf "$parts"' EXIT

run() { # order, folder, command
  { printf '\n$ %s\n\n' "$3"
    (cd "$2" && bash -c "$3") 2>&1 | sed -e $'s/\x1b\\[[0-9;?]*[a-zA-Z]//g' -e "s#$root#<repo>#g" -e "s#$parts#<copy>#g" -e "s#$HOME#~#g"
    local code=${PIPESTATUS[0]}
    echo "[exit $code]"
    echo "$code  $3" > "$parts/$1.code"; } > "$parts/$1.out"
}

run 10 contracts "forge test --match-path 'test/prototype/*'"
run 11 contracts "FORGE_SNAPSHOT_CHECK=true forge test --match-path test/prototype/GasV2.t.sol"
# Built already, so these only run.
run 20 contracts "FOUNDRY_FUZZ_RUNS=20000 forge test --match-path 'test/prototype/*' --match-test testFuzz_" &
run 21 contracts "FOUNDRY_INVARIANT_RUNS=500 FOUNDRY_INVARIANT_DEPTH=200 forge test --match-path test/prototype/StateMachineV2.t.sol -vv" &
run 22 contracts "DEPTH=5 forge test --match-path test/prototype/SingleCompromiseV2.t.sol -vv" &
wait
if command -v slither > /dev/null; then
  # Slither skips everything outside src, so the prototype goes there in a copy.
  cp -R contracts "$parts/copy" && rm -rf "$parts/copy/out" "$parts/copy/cache" "$parts/copy/test" "$parts/copy/script"
  mv "$parts/copy/prototypes/recovery-v2" "$parts/copy/src/recovery-v2" && rm -rf "$parts/copy/prototypes"
  run 30 "$parts/copy" "slither . --foundry-out-directory out --filter-paths 'lib/|src/modules/|src/QGuard|src/validators/|src/interfaces/|src/demo/'"
fi
run 40 . "python3 scripts/mutation-check.py v2:"

{ echo "# Commit $commit, started $started, finished $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "# $(uname -sm), $(forge --version | head -1). Local EVM, not QMS Testnet. Written by the same author as the code."
  echo "# Slither ends with a code other than 0 when it has findings. They need a person."
  echo "#"
  echo "# exit  command"
  cat "$parts"/*.code | sed 's/^/# /'
  cat "$parts"/*.out; } > "$out"
cat "$parts"/*.code
! grep -v ' slither ' <(cat "$parts"/*.code) | grep -qv '^0 '
