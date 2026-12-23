#!/usr/bin/env python3
"""Breaks one security rule at a time in a scratch copy and expects the suite to fail.

Usage: python3 scripts/mutation-check.py [name filter]   (needs forge; no network, no secrets)
"""
import os, pathlib, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor

ROOT = pathlib.Path(__file__).resolve().parent.parent / "contracts"
S, P, R, A, V, F = (
    "src/modules/AccountStorage.sol", "src/modules/PolicyModule.sol", "src/modules/RecoveryModule.sol",
    "src/QGuardAccount.sol", "src/validators/ECDSAValidator.sol", "src/AccountFactory.sol",
)
D = "prototypes/recovery-v2/"
S2, P2, R2, A2 = D + "AccountStorageV2.sol", D + "PolicyModuleV2.sol", D + "RecoveryModuleV2.sol", D + "QGuardAccountV2.sol"
MUTATIONS = [
    ("signature not checked", S, "if (!_isCurrentKey(_hashTypedDataV4(structHash), signature)) revert InvalidSignature();", ""),
    ("nonce not checked", S, "if (auth.nonce != nonce) revert InvalidNonce(nonce);", ""),
    ("nonce not consumed", S, "++nonce;", ""),
    ("epoch not checked", S, "if (auth.keyEpoch != keyEpoch) revert InvalidKeyEpoch(keyEpoch);", ""),
    ("deadline not checked", S, "if (block.timestamp > auth.deadline) revert SignatureExpired();", ""),
    ("epoch does not move", S, "newEpoch = ++keyEpoch;", "newEpoch = keyEpoch == 0 ? ++keyEpoch : keyEpoch;"),
    ("any validator allowed", S, "if (!usable) revert ValidatorNotAllowed(validator_);", ""),
    ("approval survives an epoch", S, "&& approval.epoch == keyEpoch", ""),
    ("approval has no delay", S, "&& block.timestamp >= approval.usableAt", ""),
    ("implementation can be claimed", S, "        _initialized = true;\n    }", "    }"),
    ("reinitialize allowed", A, "if (_initialized) revert AlreadyInitialized();", ""),
    ("execute ignores freeze", A, "    {\n        _requireNotFrozen();\n        _authorize(\n            Auth(", "    {\n        _authorize(\n            Auth("),
    ("batch ignores freeze", A, "        _requireNotFrozen();\n        uint256 count", "        uint256 count"),
    ("rotate ignores guardian freeze", A, "        _requireNotGuardianFrozen();\n        _authorize(\n            auth,\n            keccak256(\n                abi.encode(\n                    ROTATE", "        _authorize(\n            auth,\n            keccak256(\n                abi.encode(\n                    ROTATE"),
    ("ERC-1271 ignores freeze", A, "if (frozen() || !_initialized", "if (!_initialized"),
    ("self-call allowed", A, "if (target == address(this)) revert SelfCallNotAllowed();", ""),
    ("no possession proof", A, "if (!IValidator(newValidator).isValidSignature(newConfig, proof, possession)) revert InvalidPossessionProof();", ""),
    ("owner lifts guardian freeze", A, "if (freezeState == FreezeState.Guardians) revert OwnerCannotLiftGuardianFreeze();", ""),
    ("call failure ignored", A, "if (!success) {", "if (false) {"),
    ("instance not signed", A, "                    call_.deadline,\n                    instanceId", "                    call_.deadline,\n                    bytes32(0)"),
    ("guardian counted twice", P, "if (_voted[ballot][msg.sender]) revert AlreadyVoted();", ""),
    ("anyone is a guardian", P, "if (!isGuardian(msg.sender)) revert NotGuardian();", ""),
    ("one guardian can freeze", P, "if (votes >= guardianThreshold) {", "if (votes >= 1) {"),
    ("freeze votes carry over", P, "        ++freezeRound;\n", ""),
    ("duplicate guardian accepted", P, "if (_isGuardian[version][guardian]) revert DuplicateGuardian(guardian);", ""),
    ("recovery skips delay", R, "if (block.timestamp < proposal.executeAfter) revert DelayNotElapsed(proposal.executeAfter);", ""),
    ("recovery skips threshold", R, "if (proposal.executeAfter == 0) revert NotScheduled();", ""),
    ("stale proposal accepted", R, "if (proposal.keyEpoch != keyEpoch || proposal.guardianSetVersion != guardianSetVersion) revert ProposalStale();", ""),
    ("closed proposal accepted", R, "if (proposal.closed) revert ProposalInactive();", ""),
    ("expired proposal accepted", R, "if (block.timestamp > proposal.expiry) revert ProposalExpired();", ""),
    ("former guardian still counts", P, "return _isGuardian[guardianSetVersion][who];", "return _isGuardian[guardianSetVersion][who] || (guardianSetVersion > 1 && _isGuardian[guardianSetVersion - 1][who]);"),
    ("one guardian can cancel", R, ">= guardianThreshold) _cancel(proposalId);", ">= 1) _cancel(proposalId);"),
    ("batch hides a failed call", A, "            results[i] = _call(auth.nonce, calls[i].target, calls[i].value, calls[i].data);", "            (, results[i]) = calls[i].target.call{value: calls[i].value}(calls[i].data);"),
    ("batch amounts not signed", A, "keccak256(abi.encode(CALL_TYPEHASH, calls[i].target, calls[i].value,", "keccak256(abi.encode(CALL_TYPEHASH, calls[i].target, uint256(0),"),
    ("anyone can initialize a clone", A, "if (msg.sender != factory) revert OnlyFactory();", ""),
    ("any signer accepted", V, "&& recovered == abi.decode(config, (address))", ""),
    ("address ignores config", F, "abi.encode(\"QGuardAccount\", instanceId, configHash, userSalt)", "abi.encode(\"QGuardAccount\", instanceId, userSalt)"),
    ("approved validator may change its code", S, "\n                && approval.codeHash == validator_.codehash", ""),
    ("other code approved than signed", A, " || validator_.codehash != codeHash", ""),
    ("rotation to the same key", A, "if (_configHash(newValidator, newConfig) == _configHash(validator, validatorConfig)) revert SameKey();", ""),
    ("data sent to an empty address", A, "if (data.length != 0 && target.code.length == 0) revert TargetHasNoCode(target);", ""),
    ("empty batch accepted", A, "if (count == 0) revert EmptyBatch();", ""),
    ("possession proof fits any epoch", A, "keccak256(newConfig), keyEpoch + 1, instanceId", "keccak256(newConfig), uint256(0), instanceId"),
    ("cancelled proposal not signed", A, "CANCEL_RECOVERY_TYPEHASH, proposalId,", "CANCEL_RECOVERY_TYPEHASH, bytes32(0),"),
    ("freeze direction not signed", A, "SET_FROZEN_TYPEHASH, frozen_,", "SET_FROZEN_TYPEHASH, true,"),
    ("ERC-1271 signature survives a key change", A, "ACCOUNT_MESSAGE_TYPEHASH, hash, keyEpoch,", "ACCOUNT_MESSAGE_TYPEHASH, hash, uint256(1),"),
    ("validator approved during a guardian freeze", A, "        _requireNotGuardianFrozen();\n        _authorize(\n            auth,\n            keccak256(\n                abi.encode(\n                    APPROVE", "        _authorize(\n            auth,\n            keccak256(\n                abi.encode(\n                    APPROVE"),
    ("guardians changed during a guardian freeze", A, "        _requireNotGuardianFrozen();\n        _authorize(\n            auth,\n            keccak256(\n                abi.encode(\n                    UPDATE", "        _authorize(\n            auth,\n            keccak256(\n                abi.encode(\n                    UPDATE"),
    ("one guardian is enough", P, "threshold < MIN_THRESHOLD || ", ""),
    ("threshold nobody can reach", P, " || threshold > count", ""),
    ("account guards itself", P, " || guardian == address(this)", ""),
    ("too few guardians", P, "count < MIN_GUARDIANS || ", ""),
    ("recovery delay without limits", R, "if (delay < MIN_RECOVERY_DELAY || delay > MAX_RECOVERY_DELAY) revert InvalidRecoveryDelay();", ""),
    ("proposal ends before its delay", R, "expiry <= block.timestamp + recoveryDelay || ", ""),
    ("proposal without an end", R, " || expiry > block.timestamp + MAX_PROPOSAL_LIFETIME", ""),
    ("recovery to an unapproved validator", R, "    {\n        _requireUsableValidator(newValidator, newConfig);", "    {"),
    ("recovery to code that changed since", R, "        _requireUsableValidator(proposal.newValidator, proposal.newConfig);\n", ""),
    ("signer longer than an address", V, "return word != 0 && word <= type(uint160).max;", "return word != 0;"),
    ("nested call allowed", A, "        external\n        nonReentrant\n        returns (bytes memory)", "        external\n        returns (bytes memory)"),
    ("factory without a validator", F, "if (ecdsaValidator.code.length == 0) revert ValidatorHasNoCode();", ""),
    # The recovery prototype. Only its own tests may catch these.
    ("v2: policy change has no delay", P2, "if (block.timestamp < change.usableAt) revert PolicyChangeNotReady(change.usableAt);", ""),
    ("v2: guardian freeze keeps the policy change", P2, "if (state == FreezeState.Guardians) _dropPolicyChange();", ""),
    ("v2: owner toggle voids freeze votes", P2, "freeze ? guardianRound : freezeRound", "freezeRound"),
    ("v2: unfreeze votes outlive an owner freeze", P2, "freeze ? guardianRound : freezeRound", "guardianRound"),
    ("v2: freeze votes carry over", P2, "        ++guardianRound;\n        if (state", "        if (state"),
    ("v2: votes never expire", P2, "openedAt != 0 && block.timestamp > openedAt + VOTE_WINDOW", "false"),
    ("v2: expired votes still count", P2, "            if (freeze) ++guardianRound;\n            else ++freezeRound;\n            ballot = _freezeBallot(freeze);", ""),
    ("v2: guardian may hold the veto key", P2, "if (guardian == vetoKey_) revert InvalidVetoKey();", ""),
    ("v2: account may hold the veto key", P2, "vetoKey_ == address(0) || vetoKey_ == address(this)", "vetoKey_ == address(0)"),
    ("v2: duplicate guardian accepted", P2, "if (guardians_[j] == guardian) revert DuplicateGuardian(guardian);", ""),
    ("v2: veto key change ignored", P2, "            vetoKey = vetoKey_;", ""),
    ("v2: threshold does not freeze", R2, "if (freezeState != FreezeState.Guardians) _setGuardianFreeze(FreezeState.Guardians, REASON_RECOVERY);", ""),
    ("v2: recovery leaves the guardian freeze", R2, "if (freezeState == FreezeState.Guardians) _setGuardianFreeze(FreezeState.Owner, REASON_RECOVERY);", ""),
    ("v2: recovery opens the account at once", R2, "_setGuardianFreeze(FreezeState.Owner, REASON_RECOVERY)", "_setGuardianFreeze(FreezeState.None, REASON_RECOVERY)"),
    ("v2: policy scheduled while frozen", A2, "        address newVetoKey,\n        Auth calldata auth,\n        bytes calldata signature\n    ) external nonReentrant {\n        _requireNotGuardianFrozen();", "        address newVetoKey,\n        Auth calldata auth,\n        bytes calldata signature\n    ) external nonReentrant {"),
    ("v2: veto key not signed", A2, "                    threshold,\n                    newVetoKey,", "                    threshold,\n                    address(0),"),
    ("v2: rotation ignores the recovery freeze", A2, "        _requireNotGuardianFrozen();\n        _authorize(\n            auth,\n            keccak256(\n                abi.encode(\n                    ROTATE", "        _authorize(\n            auth,\n            keccak256(\n                abi.encode(\n                    ROTATE"),
    ("v2: recovery skips delay", R2, "if (block.timestamp < proposal.executeAfter) revert DelayNotElapsed(proposal.executeAfter);", ""),
    ("v2: signature not checked", S2, "if (!_isCurrentKey(_hashTypedDataV4(structHash), signature)) revert InvalidSignature();", ""),
    ("v2: anyone may veto", P2, "if (msg.sender != vetoKey) revert NotVetoKey();", ""),
    ("v2: threshold needs every guardian", P2, "threshold >= count", "threshold > count"),
    ("v2: no veto key needed", P2, "vetoKey_ == address(0) || ", ""),
    ("v2: veto key may be the owner key", P2, "if (validator_ == ecdsaValidator && abi.decode(config, (address)) == vetoKey_) revert InvalidVetoKey();", ""),
    ("v2: policy accepts the owner key as veto key", P2, "        _requireNotVetoKey(validator, validatorConfig, vetoKey_);\n", ""),
    ("v2: rotation to the veto key", A2, "        _requireNotVetoKey(newValidator, newConfig, vetoKey);\n", ""),
    ("v2: recovery to the veto key", R2, "        _requireNotVetoKey(newValidator, newConfig, vetoKey);\n", ""),
    ("v2: policy change survives a key change", P2, " || change.keyEpoch != keyEpoch", ""),
    ("v2: policy change applies twice", P2, "        delete _policyChange;\n        _setPolicy(", "        _setPolicy("),
    ("v2: objection ignored", P2, "if (change.objected) revert PolicyChangeObjection();", ""),
    ("v2: objection ends the change", P2, "_requirePolicyChange().objected = true;", "_requirePolicyChange(); delete _policyChange;"),
    ("v2: vote lands on another change", P2, "if (id != policyChangeId) revert NoPolicyChange();", ""),
    ("v2: votes carry over to another change", P2, '"POLICY", policyChangeId,', '"POLICY", uint256(0),'),
    ("v2: one guardian overrules an objection", P2, "if (votes >= guardianThreshold) _applyPolicy();", "if (votes >= 1) _applyPolicy();"),
    ("v2: supporting a recovery is no vote to freeze", R2, "        _supportFreeze();\n", ""),
    ("v2: second support reverts", P2, "if (_expired(ballot) || !_voted[ballot][msg.sender]) _castFreezeVote(true);", "_castFreezeVote(true);"),
    ("v2: reset guardians not signed", A2, "                    RESET_GUARDIANS_TYPEHASH,\n                    keccak256(abi.encodePacked(newGuardians)),", "                    RESET_GUARDIANS_TYPEHASH,\n                    bytes32(0),"),
    ("v2: reset threshold not signed", A2, "                    RESET_GUARDIANS_TYPEHASH,\n                    keccak256(abi.encodePacked(newGuardians)),\n                    threshold,", "                    RESET_GUARDIANS_TYPEHASH,\n                    keccak256(abi.encodePacked(newGuardians)),\n                    uint256(0),"),
    ("v2: reset without the veto key", A2, "    ) external onlyVetoKey nonReentrant {", "    ) external nonReentrant {"),
    ("v2: reset keeps a waiting change", A2, "        _dropPolicyChange();\n        _setPolicy(newGuardians", "        _setPolicy(newGuardians"),
    ("v2: reset leaves the guardian freeze", A2, "        if (freezeState == FreezeState.Guardians) _setGuardianFreeze(FreezeState.Owner, REASON_RESET);", ""),
    ("v2: reset opens the account at once", A2, "_setGuardianFreeze(FreezeState.Owner, REASON_RESET)", "_setGuardianFreeze(FreezeState.None, REASON_RESET)"),
]


def run(mutation):
    name, path, old, new = mutation
    source = (ROOT / path).read_text()
    if source.count(old) < 1:
        return name, "NOT APPLIED"
    with tempfile.TemporaryDirectory() as folder:
        work = pathlib.Path(folder)
        for item in ("src", "test", "prototypes"):
            shutil.copytree(ROOT / item, work / item)
        shutil.copy(ROOT / "foundry.toml", work)
        os.symlink(ROOT / "lib", work / "lib")
        (work / path).write_text(source.replace(old, new, 1))
        result = subprocess.run(["forge", "test", "--match-path" if name.startswith("v2:") else "--no-match-path", "test/prototype/*"], cwd=work, capture_output=True, text=True)
        output = result.stdout + result.stderr
        if "Compiler run failed" in output or "Error (" in output:
            return name, "DID NOT COMPILE"
        return name, "caught" if result.returncode else "SURVIVED"


with ThreadPoolExecutor(3) as pool:
    wanted = sys.argv[1] if len(sys.argv) > 1 else ""
    results = list(pool.map(run, [m for m in MUTATIONS if wanted in m[0]]))
for name, verdict in results:
    print(f"{verdict:16} {name}")
bad = [r for r in results if r[1] != "caught"]
print(f"\n{len(results) - len(bad)}/{len(results)} caught")
sys.exit(bool(bad))
