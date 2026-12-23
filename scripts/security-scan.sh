#!/usr/bin/env bash
# Runs the security scanners and writes what they said to one file.
#
#   scripts/security-scan.sh <output file>
#
# Needs slither, semgrep, gitleaks, osv-scanner and echidna on the PATH, plus
# Foundry and Node. Semgrep and OSV-Scanner download rules and advisories. No
# source code is uploaded. Findings need a person: this script fails only if a
# scanner could not run.
set -uo pipefail
cd "$(dirname "$0")/.."
root=$PWD
out=${1:?output file}
export NO_COLOR=1 PATH="$HOME/.foundry/bin:$PATH"
for tool in slither semgrep gitleaks osv-scanner echidna forge; do
  command -v "$tool" > /dev/null || { echo "$tool is not installed" >&2; exit 2; }
done
commit=$(git describe --always --dirty --abbrev=40)
started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
parts=$(mktemp -d)
trap 'rm -rf "$parts"' EXIT

run() { # order, folder, command
  { printf '\n$ (%s) %s\n\n' "$2" "$3"
    (cd "$2" && bash -c "$3") 2>&1 | sed -e $'s/\x1b\\[[0-9;?]*[a-zA-Z]//g' -e "s#$root#<repo>#g" -e "s#$HOME#~#g"
    local code=${PIPESTATUS[0]}
    echo "[exit $code]"
    echo "$code  $3" > "$parts/$1.code"; } > "$parts/$1.out"
}

# Slither and Echidna build the contracts from nothing, each in its own copy.
# With an older build in it, Echidna sees only what was compiled again.
for copy in slither echidna broken; do
  mkdir "$parts/$copy" && cp -R contracts deployments "$parts/$copy/"
  rm -rf "$parts/$copy/contracts/out" "$parts/$copy/contracts/cache"
done
# Hints about gas, not security. Semgrep takes full names only.
gas_hints=
for rule in unnecessary-checked-arithmetic-in-loop non-payable-constructor use-nested-if state-variable-read-in-a-loop array-length-outside-loop; do
  gas_hints+=" --exclude-rule solidity.performance.$rule.$rule"
done
run 10 . "gitleaks git . --no-banner --redact --log-level warn && echo 'No leaks in the whole history.'" &
run 20 . "npm audit" &
run 21 . "osv-scanner scan source --lockfile package-lock.json" &
run 30 . "semgrep scan --quiet --metrics=off --disable-version-check -j 1 --config p/typescript --config p/react --config p/nextjs --config p/nodejs --config p/security-audit --config p/secrets --config p/smart-contracts --config p/github-actions --exclude contracts/lib --exclude evidence $gas_hints ." &
run 40 "$parts/slither/contracts" "slither . --foundry-out-directory out --filter-paths 'lib/|test/|script/|prototypes/'" &
wait
# The third copy has no recovery delay. If Echidna does not notice, its passes mean nothing.
module="$parts/broken/contracts/src/modules/RecoveryModule.sol"
sed -i.bak '/revert DelayNotElapsed(proposal.executeAfter);/d' "$module"
cmp -s "$module" "$module.bak" && { echo "The broken copy is not broken." >&2; exit 2; }
rm "$module.bak"
fuzz="forge build --build-info > /dev/null 2>&1 && echidna . --contract AccountInvariantTest --config echidna.yaml"
run 50 "$parts/echidna/contracts" "$fuzz" &
run 51 "$parts/broken/contracts" "$fuzz" &
wait

{ echo "# Commit $commit, started $started, finished $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "# $(uname -sm). slither $(slither --version), semgrep $(semgrep --version), gitleaks $(gitleaks version), $(osv-scanner --version | head -1), $(echidna --version)"
  echo "# Exit codes other than 0 mean findings, or for Echidna a broken rule."
  echo "# The second Echidna run is on a copy without the recovery delay. It has to fail."
  echo "#"
  echo "# exit  command"
  cat "$parts"/*.code | sed 's/^/# /'
  cat "$parts"/*.out; } | sed "s#$parts#<copy>#g" > "$out"
cat "$parts"/*.code
# A scanner that could not run must not look like one that found nothing.
broken=0
grep -q '^0  semgrep' "$parts/30.code" || { echo "Semgrep did not run." >&2; broken=1; }
grep -q 'result(s) found' "$parts/40.out" || { echo "Slither did not run." >&2; broken=1; }
grep -qE ': (passing|failed)' "$parts/50.out" || { echo "Echidna did not run." >&2; broken=1; }
grep -q 'policyIsNeverViolated(): failed' "$parts/51.out" || { echo "Echidna did not find the planted bug." >&2; broken=1; }
exit $broken
