#!/usr/bin/env python3
"""Turns the last Deploy broadcast into a manifest, checking each contract on chain.

With the manifest of version 1 as a fifth argument, it writes one for version 2,
which shares the validator of version 1.
"""
import json, os, pathlib, subprocess, sys
from datetime import datetime, timezone

rpc, genesis, instance, target, *v1 = sys.argv[1:]
version, script, source = ("2", "DeployV2", "contracts/prototypes/recovery-v2") if v1 else ("1", "Deploy", "contracts/src")
root = pathlib.Path(__file__).resolve().parent.parent
run = json.loads((root / "contracts" / os.environ.get("FOUNDRY_BROADCAST", "broadcast") / f"{script}.s.sol/19480/run-latest.json").read_text())


def local(*args):
    return subprocess.run(["cast", *args], capture_output=True, text=True, check=True).stdout.strip()


def cast(*args):
    return local(*args, "--rpc-url", rpc)


receipts = {r["transactionHash"]: r for r in run["receipts"]}
found = {}
for tx in run["transactions"]:
    if tx["transactionType"] != "CREATE":
        continue
    receipt = receipts[tx["hash"]]
    if int(receipt["status"], 16) != 1:
        sys.exit(f"{tx['contractName']} deployment reverted: {tx['hash']}")
    address = local("to-check-sum-address", tx["contractAddress"])
    code = cast("code", address)
    if code == "0x":
        sys.exit(f"no code at {address}")
    entry = {
        "address": address,
        "codeHash": local("keccak", code),
        "txHash": tx["hash"],
        "block": int(receipt["blockNumber"], 16),
        "gasUsed": int(receipt["gasUsed"], 16),
    }
    if tx["contractName"] == "TestToken":
        name, symbol, decimals = tx["arguments"]
        found.setdefault("testTokens", []).append({**entry, "name": name.strip('"'), "symbol": symbol.strip('"'), "decimals": int(decimals)})
    else:
        found[{"ECDSAValidator": "ecdsaValidator", "AccountFactory": "factory", "AccountFactoryV2": "factory"}[tx["contractName"]]] = entry

if v1:
    found["ecdsaValidator"] = json.loads((root / "contracts" / v1[0]).resolve().read_text())["contracts"]["ecdsaValidator"]
implementation = cast("call", found["factory"]["address"], "implementation()(address)")
code = cast("code", implementation)
found["implementation"] = {
    "address": implementation,
    "codeHash": local("keccak", code),
    "txHash": found["factory"]["txHash"], "block": found["factory"]["block"],
}
if cast("call", found["factory"]["address"], "instanceId()(bytes32)") != instance:
    sys.exit("factory reports a different instanceId")

commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=root, capture_output=True, text=True).stdout.strip()
dirty = subprocess.run(["git", "status", "--porcelain", "contracts/src", source], cwd=root, capture_output=True, text=True).stdout.strip()
manifest = {
    "schemaVersion": "1", "status": "deployed", "chainId": 19480, "genesisHash": genesis, "instanceId": instance,
    "accountVersion": version, "commit": commit + ("-dirty" if dirty else ""),
    "deployer": run["transactions"][0]["transaction"]["from"],
    "deployedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    "compiler": {"solc": "0.8.30", "evmVersion": "prague", "optimizerRuns": 10000},
    "contracts": {k: found[k] for k in ("factory", "implementation", "ecdsaValidator")},
    "testTokens": found.get("testTokens", []),
}
(root / "contracts" / target).resolve().write_text(json.dumps(manifest, indent=2) + "\n")
print("wrote", target)
