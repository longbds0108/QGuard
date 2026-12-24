#!/usr/bin/env bash
# Deploys the Recovery V2 prototype next to version 1 and writes its own manifest.
#
#   scripts/deploy-v2.sh local                       a local chain that has version 1 already
#   scripts/deploy-v2.sh testnet <keystore>          dry run against QMS Testnet, sends nothing
#   scripts/deploy-v2.sh testnet <keystore> --broadcast
#
# Broadcasting needs the project owner's approval of one exact commit:
#
#   QGUARD_V2_APPROVED_COMMIT=<full commit hash> scripts/deploy-v2.sh testnet <keystore> --broadcast
#
# It is refused if the tree has changes or another commit is checked out. Without a
# keystore, `testnet` simulates from an address that holds nothing.
set -euo pipefail
cd "$(dirname "$0")/../contracts"
target="${1:?local or testnet}"

if [ "$target" = local ]; then
  rpc="${QGUARD_LOCAL_RPC:-http://127.0.0.1:8545}"
  # Published anvil test key. Worthless anywhere else.
  signer=(--private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 --broadcast)
  FOUNDRY_BROADCAST=$(mktemp -d)
  trap 'rm -rf "$FOUNDRY_BROADCAST"' EXIT
  v1="${QGUARD_LOCAL_MANIFEST:-../deployments/local.json}"
  manifest="${QGUARD_LOCAL_MANIFEST_V2:-../deployments/local-v2.json}"
elif [ "$target" = testnet ]; then
  rpc="${QMS_RPC_URL:-https://rpc.testnet.qms.finance}"
  v1=../deployments/19480.json
  manifest=../deployments/19480-v2.json
  if [ -n "${2:-}" ]; then
    signer=(--account "$2")
    [ -n "${QGUARD_PASSWORD_FILE:-}" ] && signer+=(--password-file "$QGUARD_PASSWORD_FILE")
    signer+=(--sender "$(cast wallet address "${signer[@]}")")
  else
    signer=(--sender 0x000000000000000000000000000000000000dEaD)
  fi
  if [ "${3:-}" = --broadcast ]; then
    head=$(git rev-parse HEAD)
    [ "${QGUARD_V2_APPROVED_COMMIT:-}" = "$head" ] || { echo "Not approved: QGUARD_V2_APPROVED_COMMIT has to name $head" >&2; exit 1; }
    [ -z "$(git status --porcelain)" ] || { echo "The tree has changes, so this is not the approved commit." >&2; exit 1; }
    [ ! -e "$manifest" ] || { echo "$manifest exists already. Version 2 was deployed before." >&2; exit 1; }
    signer+=(--broadcast)
  fi
else
  echo "local or testnet" >&2; exit 1
fi

field() { python3 -c "import json,sys; d=json.load(open(sys.argv[1])); print(eval('d'+sys.argv[2]))" "$v1" "$1"; }
[ "$(cast chain-id --rpc-url "$rpc")" = 19480 ] || { echo "Wrong chain" >&2; exit 1; }
genesis=$(cast block 0 --field hash --rpc-url "$rpc")
[ "$genesis" = "$(field '["genesisHash"]')" ] || { echo "This is not the network of $v1" >&2; exit 1; }
VALIDATOR=$(field '["contracts"]["ecdsaValidator"]["address"]')
VALIDATOR_CODE_HASH=$(field '["contracts"]["ecdsaValidator"]["codeHash"]')
# Tied to this genesis and different from version 1. It does not need to be secret.
INSTANCE_ID=$(cast keccak "$(cast abi-encode 'f(string,bytes32,uint256)' qguard-v2 "$genesis" "$(date +%s)")")
export VALIDATOR VALIDATOR_CODE_HASH INSTANCE_ID FOUNDRY_BROADCAST="${FOUNDRY_BROADCAST:-broadcast}"
echo "genesis $genesis"; echo "validator $VALIDATOR"; echo "instance $INSTANCE_ID"

forge script script/DeployV2.s.sol --rpc-url "$rpc" --slow "${signer[@]}"
case " ${signer[*]} " in
  *" --broadcast "*) python3 ../scripts/write-manifest.py "$rpc" "$genesis" "$INSTANCE_ID" "$manifest" "$v1" ;;
  *) echo "Dry run only. Nothing was deployed." ;;
esac
