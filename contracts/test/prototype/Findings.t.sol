// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {BaseV2Draft} from "../prototype-draft/RecoveryV2Draft.t.sol";
import {BaseV2} from "./BaseV2.t.sol";
import {RecoveryModule} from "../../src/modules/RecoveryModule.sol";
import {Auth} from "../../src/interfaces/IQGuardAccount.sol";
import {
    AccountConfig as DraftConfig,
    Auth as DraftAuth
} from "../../prototypes/recovery-v2-draft/IQGuardAccountV2Draft.sol";
import {AccountStorageV2Draft} from "../../prototypes/recovery-v2-draft/AccountStorageV2Draft.sol";
import {PolicyModuleV2Draft} from "../../prototypes/recovery-v2-draft/PolicyModuleV2Draft.sol";
import {RecoveryModuleV2Draft} from "../../prototypes/recovery-v2-draft/RecoveryModuleV2Draft.sol";
import {PolicyModuleV2} from "../../prototypes/recovery-v2/PolicyModuleV2.sol";
import {QGuardAccount} from "../../src/QGuardAccount.sol";
import {QGuardAccountV2} from "../../prototypes/recovery-v2/QGuardAccountV2.sol";
import {AccountConfig as AccountConfigV2} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";
import {QGuardAccountV2Draft} from "../../prototypes/recovery-v2-draft/QGuardAccountV2Draft.sol";

/// @dev Each finding of docs/audit/recovery-v2/findings.md, shown on the code that
///      has it. These tests pass because the weakness is there.
contract FindingsDeployedTest is Base {
    /// F-1, High. The owner key cancels every recovery, also while frozen.
    function test_F1_deployed_stolenOwnerKeyBlocksRecoveryForever() public {
        guardianFreeze(true);
        for (uint256 i; i < 10; ++i) {
            bytes32 id = propose();
            Auth memory a = auth();
            account.cancelRecovery(id, a, signCancel(id, a));
            vm.warp(block.timestamp + 30 days);
            vm.expectRevert(RecoveryModule.ProposalInactive.selector);
            account.executeRecovery(id);
        }
    }

    function propose() internal returns (bytes32 id) {
        uint64 expiry = uint64(block.timestamp + 40 days);
        vm.prank(guardians[0]);
        id = account.proposeRecovery(address(ecdsa), abi.encode(next), expiry);
        vm.prank(guardians[1]);
        account.approveRecovery(id);
    }

    function signCancel(bytes32 id, Auth memory a) internal view returns (bytes memory) {
        bytes32 kind = keccak256(
            "CancelRecovery(bytes32 proposalId,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
        );
        return
            sign(ownerKey, address(account), keccak256(abi.encode(kind, id, a.nonce, a.keyEpoch, a.deadline, INSTANCE)));
    }

    /// F-2, Medium. The owner key voids votes to freeze and replaces all guardians at once.
    function test_F2_deployed_ownerKeyReplacesGuardiansAtOnce() public {
        vm.prank(guardians[0]);
        account.voteFreeze(true);
        address[] memory set = new address[](3);
        (set[0], set[1], set[2]) = (makeAddr("x"), makeAddr("y"), makeAddr("z"));
        Auth memory a = auth();
        account.updateGuardians(set, 2, a, signGuardians(ownerKey, set, 2, a));
        assertFalse(account.isGuardian(guardians[0]));
        assertEq(account.freezeVotes(true), 0);
    }

    /// F-5, Medium. Four guardians with a threshold of two are two quorums.
    function test_F5_deployed_twoOfFourGuardiansUndoTheOtherTwo() public {
        guardians.push(makeAddr("guardian-d"));
        account = QGuardAccount(payable(factory.createAccount(config(owner), "four")));
        bytes32 id = propose();
        for (uint256 i = 2; i < 4; ++i) {
            vm.prank(guardians[i]);
            account.voteCancelRecovery(id);
        }
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(RecoveryModule.ProposalInactive.selector);
        account.executeRecovery(id);
    }
}

contract FindingsDraftTest is BaseV2Draft {
    /// F-3, High. The owner key signs, waits 48 hours, and holds all three parties.
    function test_F3_draft_ownerKeyAloneTakesOverAfter48Hours() public {
        schedulePolicy(ownerKey, thieves(), 2, recipient);
        vm.warp(block.timestamp + 48 hours);
        account.applyPolicyChange();
        assertEq(account.vetoKey(), recipient);
        assertEq(account.guardians(), thieves());
    }

    /// F-4, High. Guardians alone take the account after the normal delay, which may
    /// be as short as ten minutes, unless the veto key happens to look.
    function test_F4_draft_guardiansAloneTakeOverInTenMinutes() public {
        account = at(
            factory.createAccount(DraftConfig(address(ecdsa), abi.encode(owner), guardians, 2, 10 minutes, veto), "x")
        );
        bytes32 id = propose(0, recipient);
        approve(1, id);
        vm.warp(block.timestamp + 10 minutes);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(recipient));
    }

    function at(address where) internal pure returns (QGuardAccountV2Draft) {
        return QGuardAccountV2Draft(payable(where));
    }

    /// F-5 in the draft: the same two quorums.
    function test_F5_draft_twoOfFourGuardiansUndoTheOtherTwo() public {
        guardians.push(makeAddr("guardian-d"));
        account = at(
            factory.createAccount(DraftConfig(address(ecdsa), abi.encode(owner), guardians, 2, DELAY, veto), "four")
        );
        bytes32 id = propose(0, next);
        approve(1, id);
        for (uint256 i = 2; i < 4; ++i) {
            vm.prank(guardians[i]);
            account.voteCancelRecovery(id);
        }
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(RecoveryModuleV2Draft.ProposalInactive.selector);
        account.executeRecovery(id);
    }

    /// F-6, Medium. A thief with a copy of the owner key stops the rightful owner
    /// from removing hostile guardians or a lost veto key: by using up the nonce, or
    /// by putting another change in the place of the one that guardians vote on.
    function test_F6_draft_copiedOwnerKeyObstructsTheRightfulOwner() public {
        Auth_ memory held = signReset();
        setFrozen(ownerKey, true); // The thief, one block earlier.
        vm.prank(veto);
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2Draft.InvalidNonce.selector, held.a.nonce + 1));
        account.resetGuardians(thieves(), 2, held.a, held.signature);

        schedulePolicy(ownerKey, guardians, 2, recipient);
        uint256 id = account.policyChangeId();
        approvePolicy(0);
        schedulePolicy(ownerKey, guardians, 2, makeAddr("thief-veto"));
        vm.prank(guardians[1]);
        vm.expectRevert(PolicyModuleV2Draft.NoPolicyChange.selector);
        account.approvePolicyChange(id);
    }

    struct Auth_ {
        DraftAuth a;
        bytes signature;
    }

    function signReset() internal returns (Auth_ memory held) {
        held.a = auth();
        address[] memory set = thieves();
        bytes32[] memory words = new bytes32[](3);
        for (uint256 i; i < 3; ++i) {
            words[i] = bytes32(uint256(uint160(set[i])));
        }
        held.signature = signOwner(
            ownerKey,
            abi.encode(
                typeOf("ResetGuardians(address[] guardians,uint256 threshold,"), keccak256(abi.encodePacked(words)), 2
            ),
            held.a
        );
    }

    /// F-7, Low. The owner key may also be a guardian, so one theft gives two parties' votes.
    function test_F7_draft_ownerKeyMayBeAGuardian() public {
        guardians[0] = owner;
        account = at(
            factory.createAccount(DraftConfig(address(ecdsa), abi.encode(owner), guardians, 2, DELAY, veto), "same")
        );
        vm.prank(owner);
        account.voteFreeze(true);
        assertEq(account.freezeVotes(true), 1);
    }
}

/// @dev The fixes that are not already the subject of a test in RecoveryV2.t.sol.
contract FindingsFixedTest is BaseV2 {
    /// F-5: two guardians of four cannot be a quorum, so none can be formed twice.
    function test_F5_fixed_aMinorityUndoesNothing() public {
        guardians.push(makeAddr("guardian-d"));
        AccountConfigV2 memory c = setup(veto, LOSS);
        vm.expectRevert(PolicyModuleV2.InvalidThreshold.selector);
        factory.createAccount(c, "four");
        c.guardianThreshold = 3;
        account = QGuardAccountV2(payable(factory.createAccount(c, "four")));
        bytes32 id = agree(next);
        approve(2, id);
        vm.prank(guardians[3]);
        account.voteCancelRecovery(id);
        vm.prank(guardians[3]);
        account.voteFreeze(false);
        assertTrue(account.frozen());
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(next));
    }

    /// F-6: the thief uses up nonces and signs other changes in between. Neither
    /// touches the change that the rightful owner signed.
    function test_F6_fixed_copiedOwnerKeyCannotObstruct() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory signature = signPolicy(ownerKey, thieves(), 2, veto, deadline);
        setFrozen(ownerKey, true);
        changePolicy(guardians[2], ownerKey, guardians, 2, makeAddr("thief-veto"));
        vm.prank(veto);
        account.approvePolicyChange(thieves(), 2, veto, deadline, signature);
        assertEq(account.guardians(), thieves());
    }
}
