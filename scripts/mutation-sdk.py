#!/usr/bin/env python3
"""Breaks one safety rule of the SDK at a time in a scratch copy and expects a test to fail.

Usage: python3 scripts/mutation-sdk.py [name filter]
Needs npm ci, Foundry and a finished `forge build`. No network, no secrets. Takes about half an hour.
"""
import os, pathlib, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from queue import Queue

ROOT = pathlib.Path(__file__).resolve().parent.parent
R, D, T, M, O = "rpc", "deployment", "finality", "migration", "operations"
V, A = "versions", "account-move"
H, B, L, C, K = "recovery-history", "move-report", "recovery-operations", "recovery-client", "account"
MUTATIONS = [
    # Several endpoints
    ("conflicting endpoints reported as agreeing", R, 'return new Set(hashes).size === 1 ? "agree" : "conflict";', 'return "agree";'),
    ("backup used unchecked", R, 'if (endpoint.role === "backup") await this.#admit(endpoint);', ""),
    ("backup on another genesis accepted", R, "Number(chainId) !== this.#chainId || !this.#genesisHash || genesis?.hash !== this.#genesisHash", "Number(chainId) !== this.#chainId"),
    ("waiting transactions counted by a backup", R, 'if (tag === "pending") return [this.#endpoints[0]];', ""),
    ("read connection passes on a send", R, "if (SENDS.test(method)) {", "if (false) {"),
    ("finality goes back", R, 'return tag === "finalized" ? this.#finalizedBlock : answer;', "return answer;"),
    ("another final block accepted", R, "if (best && seen.number === best.number && seen.hash !== best.hash) {", "if (false) {"),
    ("endpoint far behind accepted", R, "if (behind > LAG_BLOCKS) {", "if (behind > 1_000_000n) {"),
    ("Retry-After ignored", R, "now + (retryAfter ?? endpoint.cooldown)", "now + endpoint.cooldown"),
    ("main endpoint never counts as down", R, "return this.#endpoints.length > 1 && this.#endpoints[0].retryAt !== null;", "return false;"),
    ("late answer brings an endpoint back", R, "if (endpoint.retryAt !== null && startedAt <= endpoint.restedAt) return;", ""),
    ("retries without a pause", R, "wait * (1 + Math.random() / 2)", "wait * 0"),
    # Is this the right network?
    ("another genesis accepted", D, "if (genesis.hash !== d.genesisHash) {\n      return", "if (false) {\n      return"),
    ("changed contract code accepted", D, "return code && keccak256(code) === codeHash ? null : name;", "return code || codeHash ? null : name;"),
    ("conflict does not stop sending", D, 'if ((await agreement) === "conflict") return { status: "rpc-conflict" };', "await agreement;"),
    ("sending allowed on a backup only", D, '!(purpose === "read" && canRead(status))', "!canRead(status)"),
    ("wallet on another genesis accepted", D, "if (genesis.hash !== d.genesisHash) {\n    throw", "if (false) {\n    throw"),
    # Finality
    ("latest block taken for final", T, 'reader.getBlock({ blockTag: "finalized" })', 'reader.getBlock({ blockTag: "latest" })'),
    ("replaced block not noticed", T, "if (canonical.hash !== receipt.blockHash) {", "if (canonical.hash === null) {"),
    ("reverted reported as success", T, 'state: receipt.status === "success" ? "FINALIZED_SUCCESS" : "FINALIZED_REVERTED",', 'state: "FINALIZED_SUCCESS",'),
    # Planning
    ("source and destination may be the same", M, 'if (isAddressEqual(source, destination)) throw new PlanError("Source and destination are the same account.");', ""),
    ("gas reserve not kept", M, 'if (send > free) throw new PlanError("The QMS amount leaves too little for gas. Lower it or choose the maximum.");', ""),
    ("token that takes a fee accepted", M, "if (arrived !== amount) {", "if (arrived > amount) {"),
    ("token that returns false accepted", M, 'if (transfer.data !== "0x" && BigInt(transfer.data) !== 1n) {', 'if (transfer.data === "0x00") {'),
    # Sending
    ("next step offered while one is open", M, "if (plan.steps.some(({ status }) => inFlight.includes(status))) return null;", ""),
    ("first attempt not looked for", M, 'if (step.status === "pending" && step.nonce !== undefined) {', 'if (step.status === "verified" && step.nonce !== undefined) {'),
    ("plan of an earlier deployment accepted", M, "if (plan.genesisHash !== d.genesisHash || plan.instanceId !== d.instanceId) {", "if (plan.chainId !== d.chainId) {"),
    ("expired plan accepted", M, 'if (now / 1000 > plan.expiresAt) return { ok: false, reason: "This plan expired. Create a new one." };', ""),
    ("destination not checked before sending", M, "if (!(await isQGuardAccount(reader, d, plan.destination))) {", "if (!plan.destination) {"),
    ("sending again offered at once", M, "{ resendable: !recent }", "{ resendable: true }"),
    ("waiting transaction ignored", M, "if (pending > mined) return say(", "if (pending < 0) return say("),
    ("replaced transfer not noticed", M, "if (step.nonceSeen && mined > step.nonce) {", "if (step.nonceSeen && mined < 0) {"),
    # Verifying
    ("other transaction accepted as the transfer", M, "tx.value !== wanted.value || tx.input !== wanted.data\n", "false\n"),
    ("Transfer event not compared", M, "if (moved.length !== 1 || moved[0].args.value !== amount) {", "if (moved.length > 1_000) {"),
    ("less arrived than planned accepted", M, "if (change === amount) return say(", "if (change <= amount) return say("),
    ("reverted transfer accepted", M, 'if (observation.state !== "FINALIZED_SUCCESS") {', 'if (observation.state === "AWAITING_FINALITY") {'),
    # Signing
    ("missing signature not noticed", O, "if (given.length !== signatures.length) {", "if (given.length > signatures.length) {"),
    ("signature of another key accepted", O, "if (!isAddressEqual(signer, by)) {", "if (!signer) {"),
    ("fee not covered by the balance", O, "if (balance < gas * fees.maxFeePerGas + request.value) {", "if (balance < request.value) {"),
    # Account versions
    ("version of the manifest not enforced", D, "if (versionOf(d) === version) return;", "return;"),
    ("account of an unknown version accepted", V, 'if (!deployment) return { status: "unknown-implementation", implementation };', 'if (!deployment) return { status: "recognized", version: "1", deployment: known[0] } as AccountIdentity;'),
    ("changed implementation code accepted", V, "if (!code || keccak256(code) !== deployment.contracts.implementation.codeHash) {", "if (!code) {"),
    ("version in the signing domain not compared", V, "if (domain[2] !== version)", "if (domain[2] === undefined)"),
    ("account of another deployment accepted", V, "if (instanceId !== deployment.instanceId)", "if (instanceId === undefined)"),
    ("account without a key accepted", V, "if (keyEpoch === 0n)", "if (keyEpoch < 0n)"),
    # From version 1 to version 2
    ("destination not compared with the owner's choice", A, "if (problems.length > 0) throw", "if (problems.length > 99) throw"),
    ("old owner key taken along", A, "check(![wanted.signer, wanted.vetoKey, ...wanted.guardians].some((who) => isAddressEqual(who, old)),", "check(true,"),
    ("batch signed for another nonce", A, "if (context.nonce !== BigInt(batch.nonce)) throw", "if (context.nonce < 0n) throw"),
    ("batch of another account signed", A, "if (!isAddressEqual(context.account, move.source) || context.instanceId !== move.sourceInstanceId) {", "if (context.instanceId !== move.sourceInstanceId) {"),
    ("used nonce taken for the batch", A, 'if (!same) return say("superseded"', 'if (logs.length > 99) return say("superseded"'),
    ("batch counted before it is final", A, 'if (seen.state !== "FINALIZED_SUCCESS") {', 'if (!seen.receipt) {'),
    ("wrong amounts accepted", A, "if (amounts.length !== 1 || amounts[0] !== BigInt(amount)) {", "if (amounts.length > 99) {"),
    ("next batch offered while the network is unknown", A, 'return open?.status === "pending" ? open : null;', "return open ?? null;"),
    ("frozen source accepted", A, 'if (old.freeze !== "none") throw', 'if (old.freeze === null) throw'),
    # Reports and what is final
    ("unfinished move reported as verified", B, 'isMoveVerified(move) ? "VERIFIED"', 'move.batches.some(({ status }) => status === "verified") ? "VERIFIED"'),
    ("missing assets left out of the report", B, 'filter(({ status }) => status !== "verified").flatMap', 'filter(({ status }) => status === "failed").flatMap'),
    ("balance that cannot be read shown as zero", B, "return result.ok ? String(result.value) : null;", 'return result.ok ? String(result.value) : "0";'),
    ("balances read before they are final", B, 'reader.getBlock({ blockTag: "finalized" })', 'reader.getBlock({ blockTag: "latest" })'),
    ("new state called final too early", K, 'reader.getBlock({ blockTag: "finalized" })', 'reader.getBlock({ blockTag: "latest" })'),
    ("freeze not compared for finality", K, "&& freeze !== null && freezeStates[freeze as number] === account.freeze", ""),
    # Recovery requests, as the chain has them
    ("recovery shown as ready without its time", H, 'if (executableAt !== never && timestamp >= executableAt) return "ready";', 'if (executableAt !== never) return "ready";'),
    ("replaced recovery shown as open", H, 'if (p.keyEpoch !== account.keyEpoch || p.guardianSetVersion !== account.guardianSetVersion) return "stale";', ""),
    ("expired recovery shown as open", H, 'if (timestamp > p.expiry) return "expired";', ""),
    ("refused recovery shown as open", H, 'if (p.closed) return "cancelled";', ""),
    ("missing veto key not said", H, 'return p.confirmedAt ? "waiting" : "needs-veto-key";', 'return "waiting";'),
    ("guardians alone not said", H, "byGuardiansAlone: executableAt !== never && !p.confirmedAt,", "byGuardiansAlone: false,"),
    ("votes to withdraw taken for approvals", H, "approvedBy: voted(0), withdrawnBy: voted(guardians.length)", "approvedBy: voted(guardians.length), withdrawnBy: voted(0)"),
    ("change shown without comparing its hash", H, "content.change, content.deadline) === hash;", "content.change, content.deadline) !== null;"),
    ("change sent through another contract trusted", H, "to && isAddressEqual(to, account.address) ? contentOf(input) : null;", "contentOf(input);"),
    ("expired change shown as open", H, 'timestamp > content.deadline ? "expired" : "collecting"', '"collecting"'),
    # What people are asked to sign
    ("new veto key without a proof", L, "if (!sameAddress(change.vetoKey, account.vetoKey)) {", "if (false) {"),
    ("bad policy offered for signing", L, 'if (problems.length > 0) throw new QGuardError("INVALID_INPUT", problems.join(" "));', ""),
    ("two quorums possible", L, "check(threshold * 2n > BigInt(count)", "check(threshold * 2n >= BigInt(count)"),
    ("veto key may be a guardian", L, "check(!guardians.some((who) => sameAddress(who, vetoKey)),", "check(true,"),
    ("owner key may be the veto key", L, "check(!sameAddress(signer, vetoKey),", "check(true,"),
    ("guardians alone on by default", L, "mainnetRecoveryDelay: 48n * 3_600n, lossRecoveryDelay: 0n,", "mainnetRecoveryDelay: 48n * 3_600n, lossRecoveryDelay: 90n * DAY,"),
    ("only the owner key proves itself", L, "[setup.signer, setup.vetoKey].map((by)", "[setup.signer].map((by)"),
    ("proposal ends before guardians alone may act", L, "now + lossRecoveryDelay + RECOVERY_LIMITS.proposalLifetime - DAY;", "now + RECOVERY_LIMITS.proposalLifetime - DAY + 0n * lossRecoveryDelay;"),
    ("guardian accepted as the new owner key", C, "if ([state.vetoKey, ...state.guardians].some((who) => isAddressEqual(who, key))) {", "if (false) {"),
    ("simulated without checking the signatures", C, "await Promise.all(operation.signatures.map((wanted, i) => operations.requireSigner(wanted, signatures[i])));", ""),
    ("recovery client on another network", C, "await requireNetwork(reader, deployment);\n        await Promise", "await Promise"),
]
WORKERS = 2
ports = Queue()
for n in range(WORKERS):
    ports.put(200 * (n + 1))


def copy(work):
    """Only what the tests need. Dependencies are linked, not copied."""
    skip = shutil.ignore_patterns("node_modules", ".next*", "dist", "test-results", ".e2e", "e2e", "public")
    for item in ("apps/web", "packages/sdk", "scripts", "deployments", "evidence", "docs"):
        shutil.copytree(ROOT / item, work / item, ignore=skip)
    shutil.copytree(ROOT / "contracts", work / "contracts", ignore=shutil.ignore_patterns("lib", "broadcast"))
    os.symlink(ROOT / "contracts/lib", work / "contracts/lib")
    # Real folder with links inside, so that qguard-sdk is the copy and not the original.
    (work / "node_modules").mkdir()
    for entry in (ROOT / "node_modules").iterdir():
        if entry.name != "qguard-sdk":
            os.symlink(entry, work / "node_modules" / entry.name)
    os.symlink(work / "packages/sdk", work / "node_modules/qguard-sdk")
    for item in ("apps/web", "packages/sdk"):
        if (ROOT / item / "node_modules").exists():
            os.symlink(ROOT / item / "node_modules", work / item / "node_modules")
    shutil.copy(ROOT / "package.json", work)
    # The deployment script compares an approval with the commit, so the copy needs one.
    git = ["git", "-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false"]
    subprocess.run(["git", "init", "-q"], cwd=work, check=True)
    subprocess.run([*git, "commit", "-q", "--allow-empty", "-m", "copy"], cwd=work, check=True)


def run(mutation):
    name, file, old, new = mutation
    offset = ports.get()
    try:
        with tempfile.TemporaryDirectory() as folder:
            work = pathlib.Path(folder).resolve()
            copy(work)
            if file:
                path = work / f"packages/sdk/src/{file}.ts"
                source = path.read_text()
                if source.count(old) != 1:
                    return name, f"NOT APPLIED ({source.count(old)} places)", ""
                path.write_text(source.replace(old, new))
            env = {**os.environ, "QGUARD_PORT_OFFSET": str(offset), "NO_COLOR": "1"}
            say = lambda command, where: subprocess.run(command, cwd=work / where, env=env, capture_output=True, text=True)
            built = say(["npx", "tsc", "-p", "tsconfig.build.json", "--noUnusedLocals", "false", "--noUnusedParameters", "false"], "packages/sdk")
            if built.returncode:
                return name, "DID NOT COMPILE", built.stdout.strip()[:300]
            for where in ("packages/sdk", "apps/web"):
                tests = say(["npx", "vitest", "run", "--bail", "1"], where)
                if tests.returncode:
                    failed = re.search(r"FAIL\s+(.*)", tests.stdout + tests.stderr)
                    # Without a named test, something else broke. That proves nothing.
                    return (name, "caught", failed[1]) if failed and " > " in failed[1] else (name, "TESTS DID NOT RUN", (tests.stdout + tests.stderr)[-400:])
            return name, "SURVIVED", ""
    finally:
        ports.put(offset)


wanted = sys.argv[1] if len(sys.argv) > 1 else ""
control = run(("nothing changed", None, "", ""))
if control[1] != "SURVIVED":
    sys.exit(f"The tests fail without any mutation, so the rest would mean nothing: {control}")
print("The tests pass on an unchanged copy.\n", flush=True)
results = []
with ThreadPoolExecutor(WORKERS) as pool:
    for name, verdict, detail in pool.map(run, [m for m in MUTATIONS if wanted in m[0]]):
        results.append(verdict)
        print(f"{verdict:16} {name}{'  <-  ' + detail if detail else ''}", flush=True)
caught = results.count("caught")
print(f"\n{caught}/{len(results)} caught")
sys.exit(caught != len(results))
