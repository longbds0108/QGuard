// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {QGuardAccount} from "../../src/QGuardAccount.sol";
import {Auth, Call, FreezeState, SignedCall} from "../../src/interfaces/IQGuardAccount.sol";
import {AccountStorage} from "../../src/modules/AccountStorage.sol";
import {PolicyModule} from "../../src/modules/PolicyModule.sol";
import {RecoveryModule} from "../../src/modules/RecoveryModule.sol";
import {MockERC20} from "../mocks/Mocks.sol";

contract RecoveryTest is Base {
    function test_REC01_onlyGuardians() public {
        uint64 expiry = uint64(block.timestamp + 7 days);
        vm.expectRevert(PolicyModule.NotGuardian.selector);
        account.proposeRecovery(address(ecdsa), abi.encode(next), expiry);
        bytes32 id = propose(next);
        vm.startPrank(owner);
        vm.expectRevert(PolicyModule.NotGuardian.selector);
        account.approveRecovery(id);
        vm.expectRevert(PolicyModule.NotGuardian.selector);
        account.voteCancelRecovery(id);
        vm.expectRevert(PolicyModule.NotGuardian.selector);
        account.voteFreeze(true);
    }

    function test_REC02_duplicateApprovalDoesNotCount() public {
        bytes32 id = propose(next);
        vm.prank(guardians[0]);
        vm.expectRevert(PolicyModule.AlreadyVoted.selector);
        account.approveRecovery(id);
        assertEq(account.recoveryApprovals(id), 1);
        assertEq(account.recoveryProposal(id).executeAfter, 0);
    }

    function test_REC03_belowThreshold() public {
        bytes32 id = propose(next);
        vm.warp(block.timestamp + DELAY + 1);
        vm.expectRevert(RecoveryModule.NotScheduled.selector);
        account.executeRecovery(id);
    }

    function test_REC04_beforeDelay() public {
        bytes32 id = schedule(next);
        uint256 executeAfter = block.timestamp + DELAY;
        vm.warp(executeAfter - 1);
        vm.expectRevert(abi.encodeWithSelector(RecoveryModule.DelayNotElapsed.selector, executeAfter));
        account.executeRecovery(id);
        // A third approval does not restart the clock.
        vm.prank(guardians[2]);
        account.approveRecovery(id);
        assertEq(account.recoveryProposal(id).executeAfter, executeAfter);
    }

    function test_REC05_recoveryInstallsTheNewKey() public {
        bytes32 id = schedule(next);
        // Timestamp decides, however few blocks were produced.
        vm.warp(block.timestamp + DELAY);
        vm.prank(relayer);
        account.executeRecovery(id);
        assertEq(account.keyEpoch(), 2);
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory old = signCall(ownerKey, c);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.executeSigned(c, old);
        account.executeSigned(c, signCall(nextKey, c));
        assertEq(recipient.balance, 1 ether);
    }

    function test_REC06_cancelledOrExpired() public {
        bytes32 id = schedule(next);
        Auth memory a = auth();
        account.cancelRecovery(id, a, signCancel(ownerKey, id, a));
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(RecoveryModule.ProposalInactive.selector);
        account.executeRecovery(id);

        id = schedule(next);
        vm.warp(block.timestamp + 7 days + 1);
        vm.expectRevert(RecoveryModule.ProposalExpired.selector);
        account.executeRecovery(id);

        id = schedule(next);
        vm.prank(guardians[1]);
        account.voteCancelRecovery(id);
        vm.prank(guardians[1]);
        vm.expectRevert(PolicyModule.AlreadyVoted.selector);
        account.voteCancelRecovery(id);
        vm.prank(guardians[2]);
        account.voteCancelRecovery(id);
        vm.expectRevert(RecoveryModule.ProposalInactive.selector);
        account.executeRecovery(id);

        vm.expectRevert(RecoveryModule.UnknownProposal.selector);
        account.executeRecovery("nothing");
    }

    function test_REC07_guardianChangeVoidsProposalsAndVotes() public {
        bytes32 id = schedule(next);
        vm.prank(guardians[0]);
        account.voteFreeze(true);
        address[] memory set = new address[](3);
        set[0] = guardians[0];
        set[1] = guardians[1];
        set[2] = makeAddr("guardian-d");
        Auth memory a = auth();
        account.updateGuardians(set, 2, a, signGuardians(ownerKey, set, 2, a));
        assertEq(account.guardianSetVersion(), 2);
        assertFalse(account.isGuardian(guardians[2]));
        assertEq(account.freezeVotes(true), 0);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(RecoveryModule.ProposalStale.selector);
        account.executeRecovery(id);
        vm.prank(guardians[2]);
        vm.expectRevert(PolicyModule.NotGuardian.selector);
        account.approveRecovery(id);
    }

    function test_REC08_noReplayAndRotationVoidsProposals() public {
        bytes32 first = schedule(next);
        bytes32 second = schedule(recipient);
        assertNotEq(first, second);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(first);
        vm.expectRevert(RecoveryModule.ProposalInactive.selector);
        account.executeRecovery(first);
        vm.expectRevert(RecoveryModule.ProposalStale.selector);
        account.executeRecovery(second);

        bytes32 third = schedule(owner);
        rotateTo(owner, ownerKey, nextKey);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(RecoveryModule.ProposalStale.selector);
        account.executeRecovery(third);
    }

    function test_proposalBounds() public {
        vm.startPrank(guardians[0]);
        uint64 tooSoon = uint64(block.timestamp + DELAY);
        vm.expectRevert(RecoveryModule.InvalidExpiry.selector);
        account.proposeRecovery(address(ecdsa), abi.encode(next), tooSoon);
        uint64 tooFar = uint64(block.timestamp + 60 days + 1);
        vm.expectRevert(RecoveryModule.InvalidExpiry.selector);
        account.proposeRecovery(address(ecdsa), abi.encode(next), tooFar);
        vm.expectRevert(AccountStorage.InvalidValidatorConfig.selector);
        account.proposeRecovery(address(ecdsa), abi.encode(address(0)), tooSoon + 1);
        // Threshold reached too late for the delay to fit before expiry.
        bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(next), tooSoon + 1);
        vm.stopPrank();
        vm.warp(block.timestamp + 1 hours);
        vm.prank(guardians[1]);
        vm.expectRevert(RecoveryModule.InvalidExpiry.selector);
        account.approveRecovery(id);
    }

    // ------------------------------------------------------------------- freeze

    function test_FRZ01_frozenAccountCannotExecute() public {
        ownerFreeze(true);
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory signature = signCall(ownerKey, c);
        vm.expectRevert(AccountStorage.AccountFrozen.selector);
        account.executeSigned(c, signature);
        ownerFreeze(false);
        c = call_(recipient, 1 ether, "");
        account.executeSigned(c, signCall(ownerKey, c));
    }

    function test_FRZ02_noWayAroundAFreeze() public {
        bytes32 hash = keccak256("permit");
        bytes memory message = sign(
            ownerKey,
            address(account),
            keccak256(
                abi.encode(
                    keccak256("AccountMessage(bytes32 hash,uint256 keyEpoch,bytes32 instanceId)"),
                    hash,
                    uint256(1),
                    INSTANCE
                )
            )
        );
        guardianFreeze(true);
        assertEq(uint8(account.freezeState()), uint8(FreezeState.Guardians));
        Auth memory a = auth();
        Call[] memory calls = new Call[](1);
        calls[0] = Call(recipient, 1 ether, "");
        bytes memory signature = signBatch(ownerKey, calls, a);
        vm.expectRevert(AccountStorage.AccountFrozen.selector);
        account.executeBatchSigned(calls, a, signature);
        // No signature-based approvals either.
        assertEq(account.isValidSignature(hash, message), bytes4(0xffffffff));

        bytes memory newConfig = abi.encode(next);
        vm.expectRevert(AccountStorage.AccountFrozen.selector);
        account.rotateValidator(address(ecdsa), newConfig, a, "", "");
        vm.expectRevert(AccountStorage.AccountFrozen.selector);
        account.updateGuardians(guardians, 2, a, "");
        vm.expectRevert(AccountStorage.AccountFrozen.selector);
        account.approveValidator(address(ecdsa), 0, a, "");
        // Funds can still arrive.
        vm.deal(relayer, 1 ether);
        vm.prank(relayer);
        (bool ok,) = address(account).call{value: 1 ether}("");
        assertTrue(ok);
    }

    function test_FRZ03_whoMayUnfreeze() public {
        guardianFreeze(true);
        Auth memory a = auth();
        bytes memory signature = signFrozen(ownerKey, false, a);
        vm.expectRevert(QGuardAccount.OwnerCannotLiftGuardianFreeze.selector);
        account.setFrozen(false, a, signature);
        signature = signFrozen(nextKey, false, a);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.setFrozen(false, a, signature);

        vm.prank(guardians[2]);
        account.voteFreeze(false);
        assertTrue(account.frozen(), "one guardian is not enough");
        vm.prank(guardians[2]);
        vm.expectRevert(PolicyModule.AlreadyVoted.selector);
        account.voteFreeze(false);
        vm.prank(guardians[0]);
        account.voteFreeze(false);
        assertFalse(account.frozen());

        // Votes from an earlier round never carry over.
        vm.prank(guardians[1]);
        account.voteFreeze(true);
        assertFalse(account.frozen());
        vm.expectRevert(PolicyModule.FreezeUnchanged.selector);
        vm.prank(guardians[1]);
        account.voteFreeze(false);
    }

    function test_guardiansCanEscalateAnOwnerFreeze() public {
        ownerFreeze(true);
        guardianFreeze(true);
        assertEq(uint8(account.freezeState()), uint8(FreezeState.Guardians));
        Auth memory a = auth();
        bytes memory signature = signFrozen(ownerKey, true, a);
        vm.expectRevert(QGuardAccount.OwnerCannotLiftGuardianFreeze.selector);
        account.setFrozen(true, a, signature);
    }

    /// Stolen key: guardians freeze, recover, and the new owner reopens.
    function test_stolenKeyScenario() public {
        guardianFreeze(true);
        bytes32 id = schedule(next);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertTrue(account.frozen(), "still frozen after recovery");
        assertEq(uint8(account.freezeState()), uint8(FreezeState.Owner));
        Auth memory a = auth();
        account.setFrozen(false, a, signFrozen(nextKey, false, a));
        SignedCall memory c = call_(recipient, 1 ether, "");
        account.executeSigned(c, signCall(nextKey, c));
        assertEq(recipient.balance, 1 ether);
    }

    /// Colluding guardians can freeze, but a present owner can veto the takeover.
    function test_ownerVetoWorksDuringGuardianFreeze() public {
        guardianFreeze(true);
        bytes32 id = schedule(relayer);
        Auth memory a = auth();
        account.cancelRecovery(id, a, signCancel(ownerKey, id, a));
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(RecoveryModule.ProposalInactive.selector);
        account.executeRecovery(id);
    }

    /// Documented limit: an allowance granted earlier survives a freeze.
    function test_limit_freezeDoesNotRevokeAllowances() public {
        MockERC20 token = new MockERC20(18);
        token.mint(address(account), 10);
        SignedCall memory c = call_(address(token), 0, abi.encodeCall(token.approve, (relayer, 10)));
        account.executeSigned(c, signCall(ownerKey, c));
        ownerFreeze(true);
        vm.prank(relayer);
        token.transferFrom(address(account), relayer, 10);
        assertEq(token.balanceOf(relayer), 10);
    }
}
