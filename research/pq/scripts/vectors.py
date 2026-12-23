"""Takes the pure external cases for two parameter sets from NIST's ACVP files.

    python3 scripts/vectors.py

Expects the two files below next to each other in the folder given as argument.
The commit is fixed, so the result does not change. Secret keys are left out.
"""
import json, pathlib, sys

COMMIT = "a7f283cdc87d2d6dd93c1bac59e5622c5f9f8324"
SETS = [("ML-DSA-sigVer-FIPS204", "ML-DSA-44", "acvp-ml-dsa-44.json"), ("SLH-DSA-sigVer-FIPS205", "SLH-DSA-SHA2-128s", "acvp-slh-dsa-sha2-128s.json")]
source = pathlib.Path(sys.argv[1])
target = pathlib.Path(__file__).parent.parent / "test" / "vectors"
target.mkdir(parents=True, exist_ok=True)
for folder, name, out in SETS:
    groups = json.loads((source / f"{folder}.json").read_text())["testGroups"]
    cases = [t for g in groups if g["parameterSet"] == name and g["signatureInterface"] == "external" and g["preHash"] == "pure" for t in g["tests"]]
    data = {"source": f"usnistgov/ACVP-Server@{COMMIT} gen-val/json-files/{folder}/internalProjection.json", "count": len(cases)}
    for field in ("tcId", "testPassed", "reason"):
        data[field] = [t[field] for t in cases]
    for field in ("pk", "message", "context", "signature"):
        data[field] = ["0x" + t[field] for t in cases]
    (target / out).write_text(json.dumps(data) + "\n")
    print(out, len(cases), "cases,", sum(t["testPassed"] for t in cases), "valid")
