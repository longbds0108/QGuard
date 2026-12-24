// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseV2} from "./BaseV2.t.sol";
import {Auth, Call, FreezeState, SignedCall} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";

/// @dev The authorization matrix of docs/audit/recovery-v2/authorization-matrix.md
///      as a test. Every state-changing function is tried by every kind of caller,
///      with every kind of signature, in every freeze state. Only the listed
///      combinations may work.
contract AuthorizationV2Test is BaseV2 {
    enum Who {
        Stranger,
        Owner,
        VetoKey,
        Guardian,
        FormerGuardian,
        Factory
    }
    enum Signature {
        None,
        Owner,
        OwnerOtherMessage,
        VetoKey,
        Guardian,
        FormerOwner
    }
    enum Action {
        Execute,
        Batch,
        Rotate,
        ApproveValidator,
        SetFrozen,
        SignOfLife,
        ChangePolicy,
        VoteFreeze,
        VoteUnfreeze,
        Propose,
        Approve,
        VoteCancel,
        Confirm,
        Veto,
        ExecuteEarly,
        ExecuteDue,
        Initialize
    }

    uint256[] keys;
    address former = makeAddr("former-guardian");
    bytes32 open;
    bytes32 due;

    /// Three guardians, one former guardian, one former owner key, one open proposal
    /// and one that is due, in the wanted freeze state.
    function arrange(FreezeState wanted) internal {
        address[] memory old = new address[](3);
        (old[0], old[1], old[2]) = (former, guardians[1], guardians[2]);
        changePolicy(veto, ownerKey, old, 2, veto);
        changePolicy(veto, ownerKey, guardians, 2, veto);
        (, uint256 current) = makeAddrAndKey("current");
        rotate(ownerKey, vm.addr(current), current);
        (ownerKey, owner) = (current, vm.addr(current));

        due = agree(next);
        vm.warp(block.timestamp + DELAY);
        open = propose(0, next);
        // Agreements freeze; bring the account to the state under test.
        if (wanted != FreezeState.Guardians) {
            vote(0, false);
            vote(1, false);
        }
        if (wanted == FreezeState.Owner) setFrozen(ownerKey, true);
        assertEq(uint8(state()), uint8(wanted));
    }

    function callerOf(Who who) internal returns (address) {
        if (who == Who.Owner) return owner;
        if (who == Who.VetoKey) return veto;
        if (who == Who.Guardian) return guardians[2];
        if (who == Who.FormerGuardian) return former;
        if (who == Who.Factory) return address(factory);
        return makeAddr("stranger");
    }

    function signatureOf(Signature kind, bytes memory head, Auth memory a) internal returns (bytes memory) {
        if (kind == Signature.None) return "";
        uint256 key = ownerKey;
        if (kind == Signature.VetoKey) (, key) = makeAddrAndKey("veto");
        if (kind == Signature.Guardian) (, key) = makeAddrAndKey("guardian-c");
        if (kind == Signature.FormerOwner) (, key) = makeAddrAndKey("owner");
        if (kind == Signature.OwnerOtherMessage) head = abi.encode(typeOf("SetFrozen(bool frozen,"), uint256(2));
        return signOwner(key, head, a);
    }

    function perform(Action action, Who who, Signature kind) external {
        address caller = callerOf(who);
        Auth memory a = auth();
        bytes memory config = abi.encode(recipient);
        if (action == Action.Execute) {
            SignedCall memory c = SignedCall(recipient, 1, "", a.nonce, a.keyEpoch, a.deadline);
            bytes memory s = signatureOf(
                kind,
                abi.encode(
                    typeOf("SignedCall(address target,uint256 value,bytes data,"), recipient, uint256(1), keccak256("")
                ),
                a
            );
            vm.prank(caller);
            account.executeSigned(c, s);
        } else if (action == Action.Batch) {
            Call[] memory calls = new Call[](1);
            calls[0] = Call(recipient, 1, "");
            bytes32 callHash = keccak256(
                abi.encode(
                    keccak256("Call(address target,uint256 value,bytes data)"), recipient, uint256(1), keccak256("")
                )
            );
            bytes32 batchType = keccak256(
                bytes(string.concat("SignedBatch(Call[] calls,", TAIL, "Call(address target,uint256 value,bytes data)"))
            );
            bytes memory s = signatureOf(kind, abi.encode(batchType, keccak256(abi.encodePacked(callHash))), a);
            vm.prank(caller);
            account.executeBatchSigned(calls, a, s);
        } else if (action == Action.Rotate) {
            bytes memory s = signatureOf(
                kind,
                abi.encode(typeOf("RotateValidator(address newValidator,bytes newConfig,"), ecdsa, keccak256(config)),
                a
            );
            bytes memory proof = sign(
                uint256(keccak256("recipient")),
                keccak256(
                    abi.encode(
                        keccak256(
                            "KeyPossession(address newValidator,bytes newConfig,uint256 newEpoch,bytes32 instanceId)"
                        ),
                        ecdsa,
                        keccak256(config),
                        a.keyEpoch + 1,
                        INSTANCE
                    )
                )
            );
            vm.prank(caller);
            account.rotateValidator(address(ecdsa), config, a, s, proof);
        } else if (action == Action.ApproveValidator) {
            bytes32 hash = address(factory).codehash;
            bytes memory s = signatureOf(
                kind, abi.encode(typeOf("ApproveValidator(address validator,bytes32 codeHash,"), factory, hash), a
            );
            vm.prank(caller);
            account.approveValidator(address(factory), hash, a, s);
        } else if (action == Action.SetFrozen) {
            bool to = !account.frozen();
            bytes memory s = signatureOf(kind, abi.encode(typeOf("SetFrozen(bool frozen,"), to), a);
            vm.prank(caller);
            account.setFrozen(to, a, s);
        } else if (action == Action.SignOfLife) {
            bytes memory s = signatureOf(
                kind,
                abi.encode(keccak256("SignOfLife(uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)")),
                a
            );
            vm.prank(caller);
            account.signOfLife(a, s);
        } else if (action == Action.ChangePolicy) {
            uint256 version = account.guardianSetVersion();
            uint256 key = ownerKey;
            if (kind == Signature.VetoKey) (, key) = makeAddrAndKey("veto");
            if (kind == Signature.Guardian) (, key) = makeAddrAndKey("guardian-c");
            if (kind == Signature.FormerOwner) (, key) = makeAddrAndKey("owner");
            bytes memory s = kind == Signature.OwnerOtherMessage
                ? signatureOf(kind, "", a)
                : kind == Signature.None ? bytes("") : signPolicy(key, thieves(), 2, recipient, a.deadline);
            address[] memory set = thieves();
            vm.prank(caller);
            account.approvePolicyChange(set, 2, recipient, a.deadline, s);
            // One guardian adds one vote. Only the veto key applies the change at once.
            assertEq(account.guardianSetVersion(), who == Who.VetoKey ? version + 1 : version);
        } else if (action == Action.Initialize) {
            vm.prank(caller);
            account.initialize(setup(veto, 0));
        } else {
            vm.prank(caller);
            if (action == Action.VoteFreeze) account.voteFreeze(true);
            if (action == Action.VoteUnfreeze) account.voteFreeze(false);
            if (action == Action.Propose) {
                account.proposeRecovery(address(ecdsa), config, uint64(block.timestamp + 7 days));
            }
            if (action == Action.Approve) account.approveRecovery(open);
            if (action == Action.VoteCancel) account.voteCancelRecovery(open);
            if (action == Action.Confirm) account.confirmRecovery(open);
            if (action == Action.Veto) account.vetoRecovery(open);
            if (action == Action.ExecuteEarly) account.executeRecovery(open);
            if (action == Action.ExecuteDue) account.executeRecovery(due);
        }
    }

    /// The matrix. Anything it does not name must fail.
    function allowed(Action action, Who who, Signature kind, FreezeState freeze) internal pure returns (bool) {
        bool signed = kind == Signature.Owner;
        if (action == Action.Execute || action == Action.Batch) return signed && freeze == FreezeState.None;
        if (action == Action.Rotate || action == Action.ApproveValidator || action == Action.SetFrozen) {
            return signed && freeze != FreezeState.Guardians;
        }
        if (action == Action.SignOfLife) return signed || who == Who.VetoKey;
        if (action == Action.ChangePolicy) return signed && (who == Who.VetoKey || who == Who.Guardian);
        if (action == Action.VoteFreeze) return who == Who.Guardian && freeze != FreezeState.Guardians;
        if (action == Action.VoteUnfreeze) return who == Who.Guardian && freeze != FreezeState.None;
        if (action == Action.Propose || action == Action.Approve || action == Action.VoteCancel) {
            return who == Who.Guardian;
        }
        if (action == Action.Confirm || action == Action.Veto) return who == Who.VetoKey;
        return action == Action.ExecuteDue;
    }

    function check(FreezeState freeze) internal {
        arrange(freeze);
        uint256 worked;
        for (uint256 action; action <= uint256(type(Action).max); ++action) {
            for (uint256 who; who <= uint256(type(Who).max); ++who) {
                for (uint256 kind; kind <= uint256(type(Signature).max); ++kind) {
                    uint256 snapshot = vm.snapshotState();
                    bool ok;
                    try this.perform(Action(action), Who(who), Signature(kind)) {
                        ok = true;
                    } catch {}
                    if (ok != allowed(Action(action), Who(who), Signature(kind), freeze)) {
                        emit log_named_uint("action", action);
                        emit log_named_uint("caller", who);
                        emit log_named_uint("signature", kind);
                        fail(ok ? "worked without permission" : "refused although permitted");
                    }
                    if (ok) ++worked;
                    vm.revertToStateAndDelete(snapshot);
                }
            }
        }
        assertGt(worked, 0);
    }

    function test_matrix_open() public noGasMetering {
        check(FreezeState.None);
    }

    function test_matrix_ownerFreeze() public noGasMetering {
        check(FreezeState.Owner);
    }

    function test_matrix_guardianFreeze() public noGasMetering {
        check(FreezeState.Guardians);
    }

    /// The matrix covers every function that can change something. A new one makes
    /// this fail until it has a row.
    function test_matrixIsComplete() public view {
        string memory json = vm.readFile("out/QGuardAccountV2.sol/QGuardAccountV2.json");
        uint256 changing;
        for (uint256 i;; ++i) {
            string memory entry = string.concat("$.abi[", vm.toString(i), "]");
            if (!vm.keyExistsJson(json, entry)) break;
            if (keccak256(bytes(vm.parseJsonString(json, string.concat(entry, ".type")))) != keccak256("function")) {
                continue;
            }
            string memory kind = vm.parseJsonString(json, string.concat(entry, ".stateMutability"));
            assertNotEq(kind, "payable");
            if (keccak256(bytes(kind)) == keccak256("nonpayable")) ++changing;
        }
        // 17 actions, with freezing and unfreezing in one function and execution tried twice.
        assertEq(changing, uint256(type(Action).max) + 1 - 2);
    }
}
