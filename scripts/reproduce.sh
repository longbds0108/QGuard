#!/usr/bin/env bash
# Runs every local check from a clean clone. Needs Foundry and Node 24, no keys.
#
#   scripts/reproduce.sh          contracts, web checks, local demo, testnet evidence
#   scripts/reproduce.sh --e2e    also the browser tests (downloads three browsers)
set -euo pipefail
cd "$(dirname "$0")/.."

git submodule update --init --recursive
[ -d node_modules ] || npm ci

(cd contracts && forge fmt --check && forge build && forge test && FORGE_SNAPSHOT_CHECK=true forge test --match-test test_gas)
npm run lint
npm run typecheck
npm test
npm run build
npx tsx scripts/demo.mts local

if [ "${1:-}" = --e2e ]; then
  (cd apps/web && npx playwright install chromium firefox webkit && npx playwright test)
fi

if [ -f evidence/migration-case-01.json ]; then
  echo "Checking the testnet migration again, read-only:"
  # 1 is a real mismatch. 2 means the network could not answer, or was restarted.
  npx tsx scripts/verify-migration.mts evidence/migration-case-01.json || [ $? = 2 ]
fi
echo "Done."
