#!/usr/bin/env bash
# Deploys QGuard and writes the manifest the web app reads.
#
#   scripts/deploy.sh local                       anvil on 127.0.0.1:8545, test key
#   scripts/deploy.sh testnet <keystore>          dry run against QMS Testnet
#   scripts/deploy.sh testnet <keystore> --broadcast
#
# <keystore> is a Foundry keystore name (cast wallet import/new). The key is never
# read from the environment or written to disk by this script.
set -euo pipefail
cd "$(dirname "$0")/../contracts"
target="${1:?local or testnet}"

if [ "$target" = local ]; then
  rpc="${QGUARD_LOCAL_RPC:-http://127.0.0.1:8545}"
  # Published anvil test key. Worthless anywhere else.
  signer=(--private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 --broadcast)
  # Local runs share chain ID 19480, so keep them away from the testnet record.
  FOUNDRY_BROADCAST=$(mktemp -d)
  trap 'rm -rf "$FOUNDRY_BROADCAST"' EXIT
  manifest="${QGUARD_LOCAL_MANIFEST:-../deployments/local.json}"
else
  rpc="${QMS_RPC_URL:-https://rpc.testnet.qms.finance}"
  signer=(--account "${2:?keystore name}")
  [ -n "${QGUARD_PASSWORD_FILE:-}" ] && signer+=(--password-file "$QGUARD_PASSWORD_FILE")
  signer+=(--sender "$(cast wallet address "${signer[@]}")")
  [ "${3:-}" = --broadcast ] && signer+=(--broadcast)
  manifest=../deployments/19480.json
fi

[ "$(cast chain-id --rpc-url "$rpc")" = 19480 ] || { echo "Wrong chain" >&2; exit 1; }
genesis=$(cast block 0 --field hash --rpc-url "$rpc")
# Unique per deployment and tied to this genesis. It does not need to be secret.
INSTANCE_ID=$(cast keccak "$(cast abi-encode 'f(string,bytes32,uint256)' qguard "$genesis" "$(date +%s)")")
export INSTANCE_ID FOUNDRY_BROADCAST="${FOUNDRY_BROADCAST:-broadcast}"
echo "genesis $genesis"; echo "instance $INSTANCE_ID"

forge script script/Deploy.s.sol --rpc-url "$rpc" --slow "${signer[@]}"
case " ${signer[*]} " in
  *" --broadcast "*) python3 ../scripts/write-manifest.py "$rpc" "$genesis" "$INSTANCE_ID" "$manifest" ;;
  *) echo "Dry run only. Nothing was deployed." ;;
esac
