#!/usr/bin/env bash
# Read-only checks of QMS Testnet. Prints what the network says; assumes nothing.
set -euo pipefail
RPC="${QMS_RPC_URL:-https://rpc.testnet.qms.finance}"
EXPLORER="${NEXT_PUBLIC_EXPLORER_URL:-https://testnet.qmsscan.io}"
fail=0

echo "# QGuard preflight, $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "rpc              $RPC"
echo "client           $(cast client --rpc-url "$RPC")"
chain=$(cast chain-id --rpc-url "$RPC")
echo "chain id         $chain"
[ "$chain" = 19480 ] || { echo "FAIL expected chain 19480"; fail=1; }

for tag in 0 latest safe finalized; do
  printf '%-16s number=%s hash=%s\n' "block $tag" \
    "$(cast block "$tag" --field number --rpc-url "$RPC")" "$(cast block "$tag" --field hash --rpc-url "$RPC")"
done
echo "base fee (wei)   $(cast block latest --field baseFeePerGas --rpc-url "$RPC")"
echo "prevrandao       $(cast block latest --field mixHash --rpc-url "$RPC")"

echo; echo "## Code at addresses named in the QMS docs"
while read -r name address; do
  code=$(cast code "$address" --rpc-url "$RPC")
  if [ "$code" = 0x ]; then echo "MISSING  $name $address"; fail=1
  else echo "present  $name $address bytes=$(( (${#code} - 2) / 2 )) codehash=$(cast keccak "$code")"; fi
done <<'LIST'
Multicall3 0xcA11bde05977b3631167028862bE2a173976CA11
Create2Deployer 0x4e59b44847b379578588920cA78FbF26c0B4956C
Permit2 0x000000000022D473030F116dDEE9F6B43aC78BA3
LIST

echo; echo "## Not in the QMS docs, observed only. QGuard does not use them."
for address in 0x0000000071727De22E5E9d8BAf0edAc6f37da032 0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789; do
  code=$(cast code "$address" --rpc-url "$RPC"); echo "EntryPoint? $address bytes=$(( (${#code} - 2) / 2 ))"
done

echo; echo "## Log range limit on the public RPC"
head=$(cast block-number --rpc-url "$RPC")
curl -s -m 20 "$RPC" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"eth_getLogs\",\"params\":[{\"fromBlock\":\"$(printf 0x%x $((head - 1000)))\",\"toBlock\":\"$(printf 0x%x "$head")\",\"address\":\"0x000000000022D473030F116dDEE9F6B43aC78BA3\"}]}" | cut -c1-200

echo; echo; echo "## Explorer API"
for path in /api/v2/stats "/api/v2/tokens?type=ERC-20"; do
  echo "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$EXPLORER$path") $path"
done
echo; [ "$fail" = 0 ] && echo "PREFLIGHT PASS" || echo "PREFLIGHT FAIL"
exit "$fail"
