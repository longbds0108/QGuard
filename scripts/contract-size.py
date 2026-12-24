#!/usr/bin/env python3
"""Measures the size of the account contracts: before and after, by function, by compiler setting.

Usage: python3 scripts/contract-size.py   (needs forge; no network, no secrets; writes evidence/security/contract-size.json)
Works on a scratch copy, so neither the build output nor the gas snapshots of the project change.
"""
import collections, json, os, pathlib, re, shutil, subprocess, tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
LIMIT, INIT_LIMIT = 24_576, 49_152
CONTRACTS = {
    "deployed (V1)": "QGuardAccount",
    "draft of V0.2": "QGuardAccountV2Draft",
    "Recovery V2": "QGuardAccountV2",
}


def forge(work, args, **env):
    result = subprocess.run(["forge", *args], cwd=work, capture_output=True, text=True, env={**os.environ, **env})
    if result.returncode:
        raise SystemExit(result.stdout[-3000:] + result.stderr[-3000:])


def artifact(work, name):
    return json.loads((work / "out" / f"{name}.sol" / f"{name}.json").read_text())


def size(code):
    return (len(code["object"]) - 2) // 2


def by_function(work, name):
    """Bytes of runtime code per Solidity function, read from the compiler's source map."""
    data = artifact(work, name)
    functions = collections.defaultdict(list)
    for path in (work / "out").glob("*/*.json"):
        ast = json.loads(path.read_text()).get("ast")
        if not ast:
            continue
        file_id = int(ast["src"].split(":")[2])
        if functions[file_id]:
            continue
        for contract in ast["nodes"]:
            for node in contract.get("nodes", []):
                start, length, _ = map(int, node["src"].split(":"))
                if node["nodeType"] in ("FunctionDefinition", "ModifierDefinition", "VariableDeclaration"):
                    label = node["name"] or node.get("kind", "?")
                    functions[file_id].append((start, start + length, f"{contract.get('name', '')}.{label}"))
    code = bytes.fromhex(data["deployedBytecode"]["object"][2:])
    metadata = int.from_bytes(code[-2:], "big") + 2
    totals = collections.Counter({"metadata": metadata})
    pc, entry = 0, ["0", "0", "-1", "", ""]
    for item in data["deployedBytecode"]["sourceMap"].split(";"):
        for i, value in enumerate(item.split(":")):
            if value:
                entry[i] = value
        if pc >= len(code) - metadata:
            break
        width = 1 + (code[pc] - 0x5F if 0x60 <= code[pc] <= 0x7F else 0)
        start, file_id = int(entry[0]), int(entry[2])
        owner = next((label for a, b, label in functions.get(file_id, []) if a <= start < b), None)
        totals[owner or "ABI coding, function table and compiler helpers"] += width
        pc += width
    # The byte that separates code and metadata has no entry in the map.
    totals["metadata"] += len(code) - sum(totals.values())
    assert totals["metadata"] - metadata in (0, 1)
    return dict(totals.most_common())


with tempfile.TemporaryDirectory() as folder:
    work = pathlib.Path(folder)
    for item in ("src", "test", "prototypes"):
        shutil.copytree(ROOT / "contracts" / item, work / item)
    shutil.copy(ROOT / "contracts/foundry.toml", work)
    os.symlink(ROOT / "contracts/lib", work / "lib")
    report = {"limit": LIMIT, "initcodeLimit": INIT_LIMIT, "sizes": {}, "settings": [], "whatEachStepSaves": {}}

    forge(work, ["build", "--ast"])
    for label, name in CONTRACTS.items():
        data = artifact(work, name)
        runtime = size(data["deployedBytecode"])
        report["sizes"][label] = {
            "runtime": runtime, "free": LIMIT - runtime, "freePercentOfLimit": round(100 * (LIMIT - runtime) / LIMIT, 1),
            "creation": size(data["bytecode"]), "factoryCreation": size(artifact(work, name.replace("QGuardAccount", "AccountFactory"))["bytecode"]),
        }
    report["byFunction"] = {label: by_function(work, name) for label, name in CONTRACTS.items() if label != "deployed (V1)"}

    for runs, ir in [(1, False), (200, False), (1000, False), (10_000, False), (1_000_000, False), (200, True), (10_000, True)]:
        env = {"FOUNDRY_OPTIMIZER_RUNS": str(runs), "FOUNDRY_VIA_IR": str(ir).lower()}
        shutil.rmtree(work / "snapshots", ignore_errors=True)
        forge(work, ["test", "--match-path", "test/prototype*/Gas*"], **env)
        gas = json.loads((work / "snapshots/RecoveryV2.json").read_text())
        report["settings"].append({
            "runs": runs, "viaIR": ir,
            "runtime": {label: size(artifact(work, name)["deployedBytecode"]) for label, name in CONTRACTS.items() if label != "deployed (V1)"},
            "gas": {k: int(v) for k, v in gas.items()},
        })

    # Undo one step at a time.
    folder_v2 = work / "prototypes/recovery-v2"
    original = {path: path.read_text() for path in folder_v2.glob("*.sol")}
    forge(work, ["build", "prototypes/recovery-v2"])
    base = size(artifact(work, "QGuardAccountV2")["deployedBytecode"])

    def undo(label, pattern, replacement):
        changed = 0
        for path, text in original.items():
            new, count = re.subn(pattern, replacement, text)
            changed += count
            path.write_text(new)
        assert changed, label
        forge(work, ["build", "prototypes/recovery-v2"])
        report["whatEachStepSaves"][label] = size(artifact(work, "QGuardAccountV2")["deployedBytecode"]) - base
        for path, text in original.items():
            path.write_text(text)

    undo("type hashes without a getter", r"bytes32 private constant (\w+_TYPEHASH)", r"bytes32 public constant \1")
    undo("limits and reason codes without a getter", r"(uint256|bytes32) internal constant", r"\1 public constant")

out = ROOT / "evidence/security/contract-size.json"
out.write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps({k: v for k, v in report.items() if k != "byFunction"}, indent=1))
for label, parts in report["byFunction"].items():
    print("\n" + label)
    for name, count in list(parts.items())[:28]:
        print(f"{count:7} {name}")
