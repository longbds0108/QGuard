#!/usr/bin/env bash
# Runs the security scanners and writes what they said to one file.
#
#   scripts/security-scan.sh <output file>
#
# Needs slither, semgrep, gitleaks, osv-scanner and echidna on the PATH, plus
# Foundry and Node. Semgrep and OSV-Scanner download rules and advisories. No
# source code is uploaded. Exit codes are recorded, findings need a person.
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

# Slither and Echidna build the contracts, each in its own copy.
for copy in slither echidna; do
  mkdir "$parts/$copy" && cp -R contracts deployments "$parts/$copy/"
done
run 10 . "gitleaks git . --no-banner --redact --log-level warn && echo 'No leaks in the whole history.'" &
run 20 . "npm audit" &
run 21 . "osv-scanner scan source --lockfile package-lock.json" &
run 30 . "semgrep scan --quiet --metrics=off --disable-version-check -j 1 --config p/typescript --config p/react --config p/nextjs --config p/nodejs --config p/security-audit --config p/secrets --config p/smart-contracts --config p/github-actions --exclude contracts/lib --exclude evidence --exclude-rule 'solidity.performance.*' ." &
run 40 "$parts/slither/contracts" "slither . --foundry-out-directory out --filter-paths 'lib/|test/|script/|prototypes/'" &
wait
run 50 "$parts/echidna/contracts" "forge build --build-info > /dev/null && echidna . --contract AccountInvariantTest --config echidna.yaml"

{ echo "# Commit $commit, started $started, finished $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "# $(uname -sm). slither $(slither --version), semgrep $(semgrep --version), gitleaks $(gitleaks version), $(osv-scanner --version | head -1), $(echidna --version)"
  echo "# Exit codes other than 0 mean findings, or for Echidna a broken rule."
  echo "#"
  echo "# exit  command"
  cat "$parts"/*.code | sed 's/^/# /'
  cat "$parts"/*.out; } | sed "s#$parts#<copy>#g" > "$out"
cat "$parts"/*.code
