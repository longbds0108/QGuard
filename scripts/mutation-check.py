#!/usr/bin/env python3
"""Breaks one security rule at a time in a scratch copy and expects the suite to fail.

Usage: python3 scripts/mutation-check.py [name filter]   (needs forge; no network, no secrets)
"""
import os, pathlib, queue, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor

ROOT = pathlib.Path(__file__).resolve().parent.parent / "contracts"
S, P, R, A, V, F = (
    "src/modules/AccountStorage.sol", "src/modules/PolicyModule.sol", "src/modules/RecoveryModule.sol",
    "src/QGuardAccount.sol", "src/validators/ECDSAValidator.sol", "src/AccountFactory.sol",
)
D = "prototypes/recovery-v2/"
S2, P2, R2, A2, F2 = (D + name for name in ("AccountStorageV2.sol", "PolicyModuleV2.sol", "RecoveryModuleV2.sol", "QGuardAccountV2.sol", "AccountFactoryV2.sol"))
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
    # Recovery V2. Only its own tests may catch these.
    # Signatures, nonces, epochs and validators
    ("v2: signature not checked", S2, "if (!_isCurrentKey(_hashTypedDataV4(structHash), signature)) revert InvalidSignature();", ""),
    ("v2: nonce not checked", S2, "if (auth.nonce != nonce) revert InvalidNonce(nonce);", ""),
    ("v2: nonce not consumed", S2, "++nonce;", ""),
    ("v2: epoch not checked", S2, "if (auth.keyEpoch != keyEpoch) revert InvalidKeyEpoch(keyEpoch);", ""),
    ("v2: deadline not checked", S2, "if (block.timestamp > deadline) revert SignatureExpired();", ""),
    ("v2: epoch does not move", S2, "newEpoch = ++keyEpoch;", "newEpoch = keyEpoch == 0 ? ++keyEpoch : keyEpoch;"),
    ("v2: any validator allowed", S2, "if (!usable) revert ValidatorNotAllowed(validator_);", ""),
    ("v2: approval survives an epoch", S2, "&& approval.epoch == keyEpoch", ""),
    ("v2: approval has no delay", S2, "&& block.timestamp >= approval.usableAt", ""),
    ("v2: approved validator may change its code", S2, "\n                && approval.codeHash == validator_.codehash", ""),
    ("v2: implementation can be claimed", S2, "        _initialized = true;\n    }", "    }"),
    ("v2: instance not signed", S2, "abi.encode(auth.nonce, auth.keyEpoch, auth.deadline, instanceId)", "abi.encode(auth.nonce, auth.keyEpoch, auth.deadline, bytes32(0))"),
    # The account
    ("v2: reinitialize allowed", A2, "if (_initialized) revert AlreadyInitialized();", ""),
    ("v2: anyone can initialize a clone", A2, "if (msg.sender != factory) revert OnlyFactory();", ""),
    ("v2: execute ignores freeze", A2, "        _requireNotFrozen();\n        _authorize(\n            Auth(", "        _authorize(\n            Auth("),
    ("v2: batch ignores freeze", A2, "        _requireNotFrozen();\n        uint256 count", "        uint256 count"),
    ("v2: rotation ignores a guardian freeze", A2, "        _requireNotGuardianFrozen();\n        _authorize(auth, abi.encode(ROTATE", "        _authorize(auth, abi.encode(ROTATE"),
    ("v2: validator approved during a guardian freeze", A2, "        _requireNotGuardianFrozen();\n        _authorize(auth, abi.encode(APPROVE", "        _authorize(auth, abi.encode(APPROVE"),
    ("v2: ERC-1271 ignores freeze", A2, "if (frozen() || !_initialized", "if (!_initialized"),
    ("v2: ERC-1271 signature survives a key change", A2, "ACCOUNT_MESSAGE_TYPEHASH, hash, keyEpoch,", "ACCOUNT_MESSAGE_TYPEHASH, hash, uint256(1),"),
    ("v2: self-call allowed", A2, "if (target == address(this)) revert SelfCallNotAllowed();", ""),
    ("v2: data sent to an empty address", A2, "if (data.length != 0 && target.code.length == 0) revert TargetHasNoCode(target);", ""),
    ("v2: call failure ignored", A2, "if (!success) {", "if (false) {"),
    ("v2: empty batch accepted", A2, "if (count == 0) revert EmptyBatch();", ""),
    ("v2: batch amounts not signed", A2, "keccak256(abi.encode(CALL_TYPEHASH, calls[i].target, calls[i].value,", "keccak256(abi.encode(CALL_TYPEHASH, calls[i].target, uint256(0),"),
    ("v2: no possession proof", A2, "if (!IValidator(newValidator).isValidSignature(newConfig, proof, possession)) revert InvalidPossessionProof();", ""),
    ("v2: possession proof fits any epoch", A2, "keccak256(newConfig), keyEpoch + 1, instanceId", "keccak256(newConfig), uint256(0), instanceId"),
    ("v2: rotation to the same key", A2, "if (_configHash(newValidator, newConfig) == _configHash(validator, validatorConfig)) revert SameKey();", ""),
    ("v2: other code approved than signed", A2, " || validator_.codehash != codeHash", ""),
    ("v2: owner lifts a guardian freeze", A2, "if (freezeState == FreezeState.Guardians) revert OwnerCannotLiftGuardianFreeze();", ""),
    ("v2: freeze direction not signed", A2, "abi.encode(SET_FROZEN_TYPEHASH, frozen_)", "abi.encode(SET_FROZEN_TYPEHASH, true)"),
    ("v2: nested call allowed", A2, "        external\n        nonReentrant\n        returns (bytes memory)", "        external\n        returns (bytes memory)"),
    # Policy changes: always two parties
    ("v2: anyone sends a policy change", A2, "if (!byVetoKey) _requireGuardian();", ""),
    ("v2: policy change without the owner key", A2, "if (!_isCurrentKey(changeHash, ownerSignature)) revert InvalidSignature();", ""),
    ("v2: one guardian applies a policy change", A2, "if (votes < guardianThreshold) return;", ""),
    ("v2: everybody is taken for the veto key", A2, "bool byVetoKey = msg.sender == vetoKey;", "bool byVetoKey = true;"),
    ("v2: the veto key is only a voter", A2, "bool byVetoKey = msg.sender == vetoKey;", "bool byVetoKey = false;"),
    ("v2: policy signature never expires", A2, "        _requireNotExpired(deadline);\n", ""),
    ("v2: guardians not signed", A2, "                    keccak256(abi.encodePacked(newGuardians)),", "                    bytes32(0),"),
    ("v2: threshold not signed", A2, "                    threshold,\n                    newVetoKey,", "                    uint256(0),\n                    newVetoKey,"),
    ("v2: veto key not signed", A2, "                    threshold,\n                    newVetoKey,", "                    threshold,\n                    address(0),"),
    ("v2: policy signature works twice", A2, "                    guardianSetVersion,\n                    keyEpoch,\n                    deadline,", "                    uint256(1),\n                    keyEpoch,\n                    deadline,"),
    ("v2: policy signature survives a key change", A2, "                    guardianSetVersion,\n                    keyEpoch,\n                    deadline,", "                    guardianSetVersion,\n                    uint256(1),\n                    deadline,"),
    ("v2: hostile guardians keep their freeze", A2, "        if (byVetoKey && freezeState == FreezeState.Guardians) _setGuardianFreeze(FreezeState.Owner, REASON_POLICY);\n", ""),
    ("v2: a guardian vote on policy lifts the freeze", A2, "if (byVetoKey && freezeState == FreezeState.Guardians)", "if (freezeState == FreezeState.Guardians)"),
    ("v2: a policy change opens the account", A2, "_setGuardianFreeze(FreezeState.Owner, REASON_POLICY)", "_setGuardianFreeze(FreezeState.None, REASON_POLICY)"),
    ("v2: anyone shows a sign of life", A2, "else _authorize(auth, abi.encode(SIGN_OF_LIFE_TYPEHASH), signature);", "else _showLife();"),
    ("v2: veto key's sign of life is not written", A2, "if (msg.sender == vetoKey) _showLife();\n        else _authorize(", "if (msg.sender != vetoKey) _authorize("),
    ("v2: using the owner key is no sign of life", S2, "            ++nonce;\n        }\n        _showLife();", "            ++nonce;\n        }"),
    ("v2: a sign of life is written without the loss path", S2, "if (lossRecoveryDelay != 0) lastSignOfLife", "lastSignOfLife"),
    ("v2: refusing a recovery is no sign of life", R2, "        _showLife();\n        _close(", "        _close("),
    ("v2: a proposal that was never made is accepted", R2, "        if (proposal.expiry == 0) revert UnknownProposal();\n", ""),
    ("v2: a confirmation postpones", R2, "        proposal.confirmedAt = uint64(block.timestamp);", "        proposal.confirmedAt = uint64(block.timestamp);\n        _showLife();"),
    ("v2: confirmed too late to run", R2, "        if (proposal.approvedAt != 0 && block.timestamp + recoveryDelay >= proposal.expiry) revert InvalidExpiry();\n", ""),
    ("v2: confirmed in the last second", R2, "if (proposal.approvedAt != 0 && block.timestamp + recoveryDelay >= proposal.expiry)", "if (proposal.approvedAt != 0 && block.timestamp + recoveryDelay > proposal.expiry)"),
    ("v2: early confirmation refused near the end", R2, "if (proposal.approvedAt != 0 && block.timestamp + recoveryDelay >= proposal.expiry)", "if (block.timestamp + recoveryDelay >= proposal.expiry)"),
    ("v2: the veto key shows no sign of life", A2, "if (msg.sender == vetoKey) _showLife();\n        else _authorize(", "_authorize("),
    ("v2: a sign of life by the veto key is not recorded", A2, "if (msg.sender == vetoKey) _showLife();\n        else _authorize(", "if (msg.sender != vetoKey) _authorize("),
    # Guardians, threshold, separate parties
    ("v2: anyone is a guardian", P2, "if (!isGuardian(msg.sender)) revert NotGuardian();", ""),
    ("v2: former guardian still counts", P2, "return _isGuardian[guardianSetVersion][who];", "return _isGuardian[guardianSetVersion][who] || (guardianSetVersion > 1 && _isGuardian[guardianSetVersion - 1][who]);"),
    ("v2: anyone is the veto key", P2, "if (msg.sender != vetoKey) revert NotVetoKey();", ""),
    ("v2: guardian counted twice", P2, "if (_voted[ballot][msg.sender]) revert AlreadyVoted();", ""),
    ("v2: two quorums possible", P2, " || threshold * 2 <= count", ""),
    ("v2: exactly half is enough", P2, "threshold * 2 <= count", "threshold * 2 < count"),
    ("v2: threshold needs every guardian", P2, "threshold >= count", "threshold > count"),
    # "count < MIN_GUARDIANS" is missing here on purpose: a majority that is not everybody needs three
    # guardians anyway, so removing that check changes nothing. It stays in the code because it says so.
    ("v2: too many guardians", P2, "count > MAX_GUARDIANS || ", ""),
    ("v2: no veto key needed", P2, "vetoKey_ == address(0) || ", ""),
    ("v2: account may hold the veto key", P2, "vetoKey_ == address(0) || vetoKey_ == address(this)", "vetoKey_ == address(0)"),
    ("v2: account guards itself", P2, " || guardian == address(this)", ""),
    ("v2: guardian may hold the veto key", P2, "if (guardian == vetoKey_) revert PartiesNotSeparate(guardian);", ""),
    ("v2: duplicate guardian accepted", P2, "if (_isGuardian[version][guardian]) revert DuplicateGuardian(guardian);", ""),
    ("v2: veto key may be the owner key", P2, "signer == vetoKey || ", ""),
    ("v2: guardian may be the owner key", P2, " || isGuardian(signer)", ""),
    ("v2: policy not compared with the owner key", P2, "        _requireSeparateOwner(validator, validatorConfig);\n", ""),
    ("v2: rotation to another party's key", A2, "        _requireSeparateOwner(newValidator, newConfig);\n", ""),
    ("v2: recovery to another party's key", R2, "        _requireSeparateOwner(newValidator, newConfig);\n", ""),
    ("v2: veto key change ignored", P2, "            vetoKey = vetoKey_;\n", ""),
    ("v2: policy version does not move", P2, "uint256 version = ++guardianSetVersion;", "uint256 version = guardianSetVersion == 0 ? ++guardianSetVersion : guardianSetVersion;"),
    # Votes to freeze
    ("v2: one guardian can freeze", P2, "if (votes >= guardianThreshold) {", "if (votes >= 1) {"),
    ("v2: owner toggle voids freeze votes", P2, "freeze ? guardianRound : freezeRound", "freezeRound"),
    ("v2: unfreeze votes outlive an owner freeze", P2, "freeze ? guardianRound : freezeRound", "guardianRound"),
    ("v2: freeze votes carry over", P2, "        ++guardianRound;\n        _setFreeze", "        _setFreeze"),
    ("v2: votes never expire", P2, "openedAt != 0 && block.timestamp > openedAt + VOTE_WINDOW", "false"),
    ("v2: expired votes still count", P2, "            if (freeze) ++guardianRound;\n            else ++freezeRound;\n            ballot = _freezeBallot(freeze);", ""),
    ("v2: second support reverts", P2, "if (_expired(ballot) || !_voted[ballot][msg.sender]) _castFreezeVote(true);", "_castFreezeVote(true);"),
    ("v2: supporting a recovery is no vote to freeze", R2, "        _supportFreeze();\n", ""),
    # Recovery
    ("v2: recovery skips delay", R2, "if (block.timestamp < at) revert DelayNotElapsed(at);", ""),
    ("v2: recovery skips the threshold", R2, "if (approvals >= guardianThreshold && proposal.approvedAt == 0) {", "if (proposal.approvedAt == 0) {"),
    ("v2: due before the threshold", R2, "if (approvedAt == 0) return NEVER;", ""),
    ("v2: guardians need no confirmation", R2, "if (proposal.confirmedAt != 0) {\n            uint256", "{\n            uint256"),
    ("v2: delay counts from the confirmation only", R2, "_later(approvedAt, proposal.confirmedAt) + recoveryDelay", "proposal.confirmedAt + recoveryDelay"),
    ("v2: delay counts from the threshold only", R2, "_later(approvedAt, proposal.confirmedAt) + recoveryDelay", "approvedAt + recoveryDelay"),
    ("v2: a sign of life stops nothing", R2, "_later(approvedAt, lastSignOfLife) + lossRecoveryDelay", "approvedAt + lossRecoveryDelay"),
    ("v2: silence counts from before the threshold", R2, "_later(approvedAt, lastSignOfLife) + lossRecoveryDelay", "lastSignOfLife + lossRecoveryDelay"),
    ("v2: a sign of life also delays confirmed recoveries", R2, "if (agreed < at) at = agreed;", "if (at == NEVER) at = agreed;"),
    ("v2: turning the loss path off opens it", R2, "if (lossRecoveryDelay != 0) at =", "at ="),
    ("v2: later approvals restart the clock", R2, "if (approvals >= guardianThreshold && proposal.approvedAt == 0) {", "if (approvals >= guardianThreshold) {"),
    ("v2: confirming again restarts the clock", R2, "if (proposal.confirmedAt != 0) revert AlreadyVoted();", ""),
    ("v2: threshold does not freeze", R2, "if (freezeState != FreezeState.Guardians) _setGuardianFreeze(FreezeState.Guardians, REASON_RECOVERY);", ""),
    ("v2: recovery leaves the guardian freeze", R2, "if (freezeState == FreezeState.Guardians) _setGuardianFreeze(FreezeState.Owner, REASON_RECOVERY);", ""),
    ("v2: recovery opens the account at once", R2, "_setGuardianFreeze(FreezeState.Owner, REASON_RECOVERY)", "_setGuardianFreeze(FreezeState.None, REASON_RECOVERY)"),
    ("v2: one guardian can cancel", R2, ">= guardianThreshold) _close(proposalId, proposal);", ">= 1) _close(proposalId, proposal);"),
    ("v2: stale key epoch accepted", R2, "proposal.keyEpoch != keyEpoch || ", ""),
    ("v2: stale guardian set accepted", R2, " || proposal.guardianSetVersion != guardianSetVersion", ""),
    ("v2: closed proposal accepted", R2, "if (proposal.closed) revert ProposalInactive();", ""),
    ("v2: expired proposal accepted", R2, "if (block.timestamp > proposal.expiry) revert ProposalExpired();", ""),
    ("v2: executed proposal stays open", R2, "        proposal.closed = true;\n        uint256 newEpoch", "        uint256 newEpoch"),
    ("v2: proposal ends before its delay", R2, "expiry <= block.timestamp + recoveryDelay\n                || ", ""),
    ("v2: proposal without an end", R2, "\n                || expiry > block.timestamp + lossRecoveryDelay + MAX_PROPOSAL_LIFETIME", ""),
    ("v2: late approval freezes for nothing", R2, "if (block.timestamp + recoveryDelay >= proposal.expiry) revert InvalidExpiry();", ""),
    ("v2: recovery to an unapproved validator", R2, "    {\n        _requireUsableValidator(newValidator, newConfig);", "    {"),
    ("v2: recovery to code that changed since", R2, "        _requireUsableValidator(newValidator, newConfig);\n\n", "\n"),
    ("v2: recovery delay without limits", R2, "if (delay < MIN_RECOVERY_DELAY || delay > MAX_RECOVERY_DELAY) revert InvalidRecoveryDelay();", ""),
    ("v2: loss delay may be short", R2, "lossDelay < MIN_LOSS_RECOVERY_DELAY || ", ""),
    ("v2: loss delay without an upper limit", R2, " || lossDelay > MAX_LOSS_RECOVERY_DELAY", ""),
    # The factory
    ("v2: address ignores config", F2, "abi.encode(\"QGuardAccount\", instanceId, configHash, userSalt)", "abi.encode(\"QGuardAccount\", instanceId, userSalt)"),
    ("v2: factory without a validator", F2, "if (ecdsaValidator.code.length == 0) revert ValidatorHasNoCode();", ""),
    ("v2: factory without an instance", F2, "if (instanceId_ == bytes32(0)) revert EmptyInstanceId();", ""),
]


WORKERS = 3
spare = queue.Queue()  # One scratch copy per worker. It keeps its build, so only what a mutation touches is compiled again.


def run(mutation):
    name, path, old, new = mutation
    source = (ROOT / path).read_text()
    if source.count(old) < 1:
        return name, "NOT APPLIED"
    work = spare.get()
    try:
        (work / path).write_text(source.replace(old, new, 1))
        only = ["--match-path", "test/prototype/*"] if name.startswith("v2:") else ["--no-match-path", "test/prototype*/*"]
        result = subprocess.run(["forge", "test", "--fail-fast", *only], cwd=work, capture_output=True, text=True)
        output = result.stdout + result.stderr
        if "Compiler run failed" in output or "Error (" in output:
            return name, "DID NOT COMPILE"
        return name, "caught" if result.returncode else "SURVIVED"
    finally:
        (work / path).write_text(source)
        shutil.rmtree(work / "cache/fuzz", ignore_errors=True)
        shutil.rmtree(work / "cache/invariant", ignore_errors=True)
        spare.put(work)


with tempfile.TemporaryDirectory() as folder:
    for i in range(WORKERS):
        work = pathlib.Path(folder) / str(i)
        for item in ("src", "test", "prototypes"):
            shutil.copytree(ROOT / item, work / item)
        shutil.copy(ROOT / "foundry.toml", work)
        os.symlink(ROOT / "lib", work / "lib")
        if i == 0:
            # Every verdict below means something only if the unchanged code passes.
            subprocess.run(["forge", "test"], cwd=work, check=True, stdout=subprocess.DEVNULL)
        else:
            for item in ("out", "cache"):
                shutil.copytree(pathlib.Path(folder) / "0" / item, work / item)
        spare.put(work)
    wanted = sys.argv[1] if len(sys.argv) > 1 else ""
    with ThreadPoolExecutor(WORKERS) as pool:
        results = list(pool.map(run, [m for m in MUTATIONS if wanted in m[0]]))
for name, verdict in results:
    print(f"{verdict:16} {name}")
bad = [r for r in results if r[1] != "caught"]
print(f"\n{len(results) - len(bad)}/{len(results)} caught")
sys.exit(bool(bad))
