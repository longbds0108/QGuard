#!/usr/bin/env bash
# Publishes contract source to QMSScan, then asks QMSScan whether it is verified.
set -euo pipefail
cd "$(dirname "$0")/../contracts"
manifest=../deployments/19480.json
api=https://testnet.qmsscan.io/api
get() { python3 -c "import json,sys; d=json.load(open('$manifest')); print(eval('d'+sys.argv[1]))" "$1"; }
[ "$(get '["status"]')" = deployed ] || { echo "Not deployed yet." >&2; exit 1; }

instance=$(get '["instanceId"]')
validator=$(get '["contracts"]["ecdsaValidator"]["address"]')
factory=$(get '["contracts"]["factory"]["address"]')
verify() { # address, contract, constructor arguments
  forge verify-contract --chain-id 19480 --verifier blockscout --verifier-url "$api" --watch \
    ${3:+--constructor-args "$3"} "$1" "$2" || true
}
verify "$validator" src/validators/ECDSAValidator.sol:ECDSAValidator
verify "$factory" src/AccountFactory.sol:AccountFactory "$(cast abi-encode 'f(bytes32,address)' "$instance" "$validator")"
verify "$(get '["contracts"]["implementation"]["address"]')" src/QGuardAccount.sol:QGuardAccount "$(cast abi-encode 'f(bytes32,address)' "$instance" "$validator")"
for i in 0 1; do
  verify "$(get "[\"testTokens\"][$i][\"address\"]")" src/testnet/TestToken.sol:TestToken \
    "$(cast abi-encode 'f(string,string,uint8)' "$(get "[\"testTokens\"][$i][\"name\"]")" "$(get "[\"testTokens\"][$i][\"symbol\"]")" "$(get "[\"testTokens\"][$i][\"decimals\"]")")"
done

echo; echo "What QMSScan says:"
for address in "$validator" "$factory" "$(get '["contracts"]["implementation"]["address"]')" "$(get '["testTokens"][0]["address"]')" "$(get '["testTokens"][1]["address"]')"; do
  curl -s -m 20 "https://testnet.qmsscan.io/api/v2/smart-contracts/$address" |
    python3 -c "import json,sys; d=json.load(sys.stdin); print('$address', d.get('name'), 'verified' if d.get('is_verified') else 'NOT VERIFIED')"
done
