// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseV2} from "./BaseV2.t.sol";
import {QGuardAccountV2} from "../../prototypes/recovery-v2/QGuardAccountV2.sol";
import {AccountStorageV2} from "../../prototypes/recovery-v2/AccountStorageV2.sol";
import {PolicyModuleV2} from "../../prototypes/recovery-v2/PolicyModuleV2.sol";
import {RecoveryModuleV2} from "../../prototypes/recovery-v2/RecoveryModuleV2.sol";
import {AccountConfig, Auth, FreezeState} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";

/// @dev Accepts everything or burns all gas, whichever hurts more.
contract HostileValidator {
    bool immutable trap;

    constructor(bool trap_) {
        trap = trap_;
    }

    function isValidConfig(bytes calldata) external pure returns (bool) {
        return true;
    }

    function isValidSignature(bytes calldata, bytes32, bytes calldata) external view returns (bool) {
        if (trap && block.timestamp > 1_800_300_000) {
            assembly {
                invalid()
            }
        }
        return true;
    }
}

/// @dev One group per situation in docs/audit/recovery-v2/threat-model.md. Tests
///      named `test_limit_` show what the design does not prevent.
contract RecoveryV2Test is BaseV2 {
    uint256 constant NEVER = type(uint256).max;

    // ------------------------------------------------- 1. the owner key is stolen

    /// @dev Everything the owner key can do, tried by a thief who relays it.
    function thiefActs(uint256 key, uint256 action, uint256 salt) public returns (uint256) {
        action %= 7;
        if (action == 0) {
            try this.toggleExternally(key) {} catch {}
        }
        if (action == 1) {
            // Sent by the thief, who is neither a guardian nor the veto key.
            try this.changeExternally(recipient, key, thieves(), recipient) {
                fail();
            } catch {}
        }
        if (action == 2) {
            try this.signOfLifeExternally(key) {} catch {}
        }
        if (action == 3) {
            (address signer, uint256 newKey) = makeAddrAndKey(string.concat("thief", vm.toString(salt)));
            try this.rotateExternally(key, signer, newKey) {
                return newKey;
            } catch {}
        }
        if (action == 4) {
            try this.approveValidatorExternally(key, address(this)) {} catch {}
        }
        if (action == 5) {
            vm.prank(vm.addr(key));
            try account.vetoRecovery(bytes32(salt)) {
                fail();
            } catch {}
        }
        if (action == 6) {
            vm.prank(vm.addr(key));
            try account.voteFreeze(false) {
                fail();
            } catch {}
        }
        return key;
    }

    /// The High finding, as a promise with a deadline: the thief acts as often as
    /// they like between any two honest steps, always first. The account is back
    /// after exactly one delay.
    function testFuzz_stolenOwnerKeyCannotBlockRecovery(uint8[48] memory actions, uint8 perStep) public {
        uint256 started = block.timestamp;
        uint256 key = ownerKey;
        uint256 used;
        uint256 burst = perStep % 9;
        bytes32 id;
        for (uint256 step; step < 6; ++step) {
            for (uint256 i; i < burst; ++i) {
                key = thiefActs(key, actions[used % 48], used);
                ++used;
            }
            if (step == 0) id = propose(0, next);
            if (step == 1) {
                // The first proposal may be void by now. The vote to freeze is not.
                try this.approveExternally(1, id) {}
                catch {
                    id = propose(1, next);
                }
                assertEq(uint8(state()), uint8(FreezeState.Guardians), "two guardians are enough to freeze");
            }
            if (step == 2 && !account.hasApprovedRecovery(id, guardians[0])) approve(0, id);
            if (step == 3) confirm(id);
            if (step == 4) vm.warp(block.timestamp + DELAY);
            if (step == 5) account.executeRecovery(id);
        }
        assertEq(account.validatorConfig(), abi.encode(next), "the new key is in place");
        assertEq(block.timestamp, started + DELAY, "and nothing made it wait longer");
        assertEq(account.vetoKey(), veto, "the thief replaced nobody");
        assertEq(account.guardianSetVersion(), 1, "the thief replaced nobody");
        setFrozen(nextKey, false);
        send(nextKey, recipient, 1 ether);
    }

    /// What the draft of V0.2 allowed after 48 hours. No time is enough any more.
    function testFuzz_ownerKeyAloneNeverChangesThePolicy(uint32 wait) public {
        uint256 deadline = block.timestamp + 200 * 365 days;
        bytes memory signature = signPolicy(ownerKey, thieves(), 2, recipient, deadline);
        address[3] memory senders = [owner, recipient, address(this)];
        for (uint256 i; i < 3; ++i) {
            vm.prank(senders[i]);
            vm.expectRevert(PolicyModuleV2.NotGuardian.selector);
            account.approvePolicyChange(thieves(), 2, recipient, deadline, signature);
            vm.warp(block.timestamp + wait);
        }
        (bool known,) = address(account).call(abi.encodeWithSignature("applyPolicyChange()"));
        assertFalse(known);
        assertEq(account.vetoKey(), veto);
        assertEq(account.guardians(), guardians);
    }

    function test_rotatingForeverDoesNotStopGuardians() public {
        propose(0, next);
        rotate(ownerKey, recipient, uint256(keccak256("recipient")));
        bytes32 id = propose(1, next);
        assertEq(uint8(state()), uint8(FreezeState.Guardians), "frozen, although no proposal has two approvals");
        approve(0, id);
        confirm(id);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(next));
    }

    function test_ownerKeyHasNoSayInARecovery() public {
        bytes32 id = agree(next);
        vm.startPrank(owner);
        vm.expectRevert(PolicyModuleV2.NotVetoKey.selector);
        account.vetoRecovery(id);
        vm.expectRevert(PolicyModuleV2.NotVetoKey.selector);
        account.confirmRecovery(id);
        vm.expectRevert(PolicyModuleV2.NotGuardian.selector);
        account.voteCancelRecovery(id);
        vm.stopPrank();
        uint256 at = account.recoveryExecutableAt(id);
        signOfLife(ownerKey);
        assertEq(account.recoveryExecutableAt(id), at, "a sign of life does not delay a confirmed recovery");
        vm.warp(at);
        account.executeRecovery(id);
    }

    /// The owner may install any validator after a delay. One that lies or burns all
    /// gas hurts whoever installed it, and nobody else.
    function testFuzz_aHostileValidatorCannotBlockRecovery(bool trap) public {
        address validator = address(new HostileValidator(trap));
        approveValidator(ownerKey, validator);
        vm.warp(block.timestamp + 2 days);
        Auth memory a = auth();
        bytes memory head =
            abi.encode(typeOf("RotateValidator(address newValidator,bytes newConfig,"), validator, keccak256(""));
        account.rotateValidator(validator, "", a, signOwner(ownerKey, head, a), "");
        vm.warp(block.timestamp + 2 days);
        bytes32 id = agree(next);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertEq(account.validator(), address(ecdsa));
        // The approval ended with the key that gave it.
        a = auth();
        bytes memory signature = signOwner(nextKey, head, a);
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.ValidatorNotAllowed.selector, validator));
        account.rotateValidator(validator, "", a, signature, "");
    }

    function test_nothingTheOwnerKeyDoesLiftsAGuardianFreeze() public {
        agree(next);
        vm.expectRevert(QGuardAccountV2.OwnerCannotLiftGuardianFreeze.selector);
        this.toggleExternally(ownerKey);
        vm.expectRevert(QGuardAccountV2.OwnerCannotLiftGuardianFreeze.selector);
        this.freezeExternally(ownerKey);
        vm.expectRevert(AccountStorageV2.AccountFrozen.selector);
        this.rotateExternally(ownerKey, recipient, uint256(keccak256("recipient")));
        vm.expectRevert(AccountStorageV2.AccountFrozen.selector);
        this.approveValidatorExternally(ownerKey, address(ecdsa));
        vm.expectRevert(AccountStorageV2.AccountFrozen.selector);
        this.sendExternally(ownerKey);
        signOfLife(ownerKey);
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
    }

    /// Nothing can help before the guardians act: a thief who is faster takes it all.
    function test_limit_thiefCanSpendBeforeTheFreeze() public {
        vote(0, true);
        send(ownerKey, recipient, 100 ether);
        assertEq(recipient.balance, 100 ether);
    }

    // ------------------------------------------------- 2. the veto key is stolen

    /// The thief uses the veto key before every honest step. The owner and two
    /// guardians still replace it, whether or not the account is frozen.
    function testFuzz_stolenVetoKeyCannotKeepItself(uint8[12] memory actions, bool frozen) public {
        address fresh = makeAddr("fresh-veto");
        if (frozen) {
            vote(0, true);
            vote(1, true);
        }
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory signature = signPolicy(ownerKey, guardians, 2, fresh, deadline);
        for (uint256 i; i < 12; ++i) {
            vm.startPrank(veto);
            if (actions[i] % 4 == 0) {
                try account.signOfLife(auth(), "") {
                    assertLe(i, 8, "not after it was replaced");
                } catch {
                    assertGt(i, 8);
                }
            }
            if (actions[i] % 4 == 1) {
                try account.vetoRecovery(bytes32(uint256(actions[i]))) {
                    fail();
                } catch {}
            }
            if (actions[i] % 4 == 2) {
                try account.approvePolicyChange(thieves(), 2, veto, deadline, new bytes(65)) {
                    fail();
                } catch {}
            }
            if (actions[i] % 4 == 3) {
                try account.voteFreeze(!frozen) {
                    fail();
                } catch {}
            }
            vm.stopPrank();
            if (i == 4 || i == 8) {
                vm.prank(guardians[i / 4]);
                account.approvePolicyChange(guardians, 2, fresh, deadline, signature);
            }
        }
        assertEq(account.vetoKey(), fresh);
        assertEq(account.frozen(), frozen, "guardians who agree keep their freeze");
        vm.prank(veto);
        vm.expectRevert(PolicyModuleV2.NotVetoKey.selector);
        account.vetoRecovery(0);
    }

    /// The veto key alone cannot start, approve or finish anything.
    function test_vetoKeyAloneCannotRecover() public {
        bytes32 id = propose(0, next);
        confirm(id);
        assertEq(account.recoveryExecutableAt(id), NEVER);
        vm.warp(block.timestamp + 60 days);
        vm.expectRevert(RecoveryModuleV2.NotScheduled.selector);
        account.executeRecovery(id);
        vm.startPrank(veto);
        vm.expectRevert(PolicyModuleV2.NotGuardian.selector);
        account.proposeRecovery(address(ecdsa), abi.encode(recipient), uint64(block.timestamp + 7 days));
        vm.expectRevert(PolicyModuleV2.NotGuardian.selector);
        account.approveRecovery(id);
        vm.stopPrank();
    }

    // --------------------------------------------------- 3. guardians are hostile

    /// Hostile guardians act before every honest step, for as long as they like.
    /// The owner key and the veto key get rid of them at once.
    function testFuzz_hostileGuardiansCanNeitherTakeNorHoldTheAccount(uint8[32] memory actions, bool lossOff) public {
        if (lossOff) account = create(veto, 0);
        address[] memory old = guardians;
        address[] memory set = new address[](3);
        set[0] = makeAddr("new-a");
        set[1] = makeAddr("new-b");
        set[2] = makeAddr("new-c");
        bytes32 id = propose(2, recipient);
        for (uint256 step; step < 4; ++step) {
            for (uint256 i; i < 8; ++i) {
                uint256 action = actions[step * 8 + i];
                vm.startPrank(old[action % 3]);
                if (action % 5 == 0) {
                    try account.voteFreeze(true) {} catch {}
                }
                if (action % 5 == 1) {
                    try account.approveRecovery(id) {} catch {}
                }
                if (action % 5 == 2) {
                    try account.executeRecovery(id) {
                        fail();
                    } catch {}
                }
                if (action % 5 == 3) {
                    try account.voteCancelRecovery(id) {} catch {}
                }
                if (action % 5 == 4) vm.warp(block.timestamp + (lossOff ? 9 days : 20 hours));
                vm.stopPrank();
            }
            if (step == 1) changePolicy(veto, ownerKey, set, 2, veto);
            if (step == 2 && account.frozen()) setFrozen(ownerKey, false);
            if (step == 3) send(ownerKey, recipient, 1 ether);
        }
        assertEq(account.validatorConfig(), abi.encode(owner));
        assertFalse(account.isGuardian(old[0]));
        assertTrue(account.isGuardian(set[0]));
    }

    /// They copy the owner's signature from the pool and apply the same change
    /// first. It is still the change that removes them.
    function test_hostileGuardiansCannotUseTheChangeThatRemovesThem() public {
        vote(0, true);
        vote(1, true);
        address[] memory set = thieves();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory signature = signPolicy(ownerKey, set, 2, veto, deadline);
        for (uint256 i; i < 2; ++i) {
            vm.prank(guardians[i]);
            account.approvePolicyChange(set, 2, veto, deadline, signature);
        }
        assertFalse(account.isGuardian(guardians[0]));
        vm.prank(veto);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.approvePolicyChange(set, 2, veto, deadline, signature);
        // The freeze is left to the new guardians, or to the two keys together.
        changePolicy(veto, ownerKey, set, 2, veto);
        setFrozen(ownerKey, false);
    }

    function test_oneGuardianAloneChangesNothing() public {
        vote(0, true);
        vm.prank(guardians[0]);
        vm.expectRevert(PolicyModuleV2.AlreadyVoted.selector);
        account.voteFreeze(true);
        bytes32 id;
        for (uint256 i; i < 10; ++i) {
            id = propose(0, recipient);
        }
        assertFalse(account.frozen());
        vm.startPrank(guardians[0]);
        account.voteCancelRecovery(id);
        vm.expectRevert(PolicyModuleV2.AlreadyVoted.selector);
        account.voteCancelRecovery(id);
        vm.stopPrank();
        assertFalse(account.recoveryProposal(id).closed);
        send(ownerKey, recipient, 1 ether);
    }

    /// Without a majority two guardians could undo whatever the other two do.
    function test_thresholdIsAMajorityAndNeverEverybody() public {
        for (uint256 count = 2; count <= 8; ++count) {
            address[] memory set = new address[](count);
            for (uint256 i; i < count; ++i) {
                set[i] = address(uint160(0x1000 + i));
            }
            for (uint256 threshold; threshold <= count + 1; ++threshold) {
                bool allowed = count >= 3 && count <= 7 && threshold * 2 > count && threshold < count;
                if (!allowed) vm.expectRevert(PolicyModuleV2.InvalidThreshold.selector);
                this.changeExternally2(veto, ownerKey, set, threshold);
            }
        }
        vm.expectRevert();
        this.changeExternally2(veto, ownerKey, guardians, 1 << 255);
    }

    // ------------------------------------------- 4. keys are lost, nobody is hostile

    function test_lostOwnerAndVetoKeysAreRecoveredByGuardiansAlone() public {
        bytes32 id = propose(0, next);
        approve(2, id);
        uint256 at = block.timestamp + LOSS;
        assertEq(account.recoveryExecutableAt(id), at);
        vm.warp(at - 1);
        vm.expectRevert(abi.encodeWithSelector(RecoveryModuleV2.DelayNotElapsed.selector, at));
        account.executeRecovery(id);
        vm.warp(at);
        account.executeRecovery(id);
        setFrozen(nextKey, false);
        for (uint256 i; i < 2; ++i) {
            changePolicy(guardians[i], nextKey, guardians, 2, recipient);
        }
        assertEq(account.vetoKey(), recipient, "and the lost veto key is replaced afterwards");
    }

    /// Either key alone holds guardians off for as long as somebody uses it.
    function testFuzz_oneSignOfLifeStopsGuardiansAlone(bool byVeto, uint32 early) public {
        vm.prank(guardians[0]);
        bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(recipient), uint64(block.timestamp + 90 days));
        approve(1, id);
        vm.warp(block.timestamp + LOSS - 1 - early % (29 days));
        if (byVeto) vetoSignOfLife();
        else signOfLife(ownerKey);
        uint256 at = block.timestamp + LOSS;
        assertEq(account.recoveryExecutableAt(id), at);
        vm.warp(at - 1);
        vm.expectRevert(abi.encodeWithSelector(RecoveryModuleV2.DelayNotElapsed.selector, at));
        account.executeRecovery(id);
    }

    /// A sign of life covers every proposal, so opening many of them gains nothing.
    function test_oneSignOfLifeCoversEveryProposal() public {
        bytes32[4] memory ids;
        for (uint256 i; i < 4; ++i) {
            ids[i] = propose(0, recipient);
            approve(1, ids[i]);
        }
        vm.warp(block.timestamp + LOSS - 1);
        signOfLife(ownerKey);
        vm.warp(block.timestamp + 1);
        for (uint256 i; i < 4; ++i) {
            vm.expectRevert();
            account.executeRecovery(ids[i]);
        }
    }

    function test_signOfLifeNeedsAKeyAndWorksOnce() public {
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        this.signOfLifeExternally(nextKey);
        vm.prank(guardians[0]);
        vm.expectRevert(AccountStorageV2.SignatureExpired.selector);
        account.signOfLife(Auth(0, 0, 0), "");
        assertEq(account.lastSignOfLife(), 0);
        Auth memory a = auth();
        a.deadline = NEVER;
        bytes memory signature = signOwner(
            ownerKey,
            abi.encode(keccak256("SignOfLife(uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)")),
            a
        );
        account.signOfLife(a, signature);
        // Nobody can keep an old one and hold up a recovery with it later.
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.InvalidNonce.selector, 1));
        account.signOfLife(a, signature);
    }

    function test_accountWithoutTheLossPathNeverLetsGuardiansActAlone() public {
        account = create(veto, 0);
        vm.prank(guardians[0]);
        vm.expectRevert(RecoveryModuleV2.InvalidExpiry.selector);
        account.proposeRecovery(address(ecdsa), abi.encode(next), uint64(block.timestamp + 60 days + 1));
        vm.prank(guardians[0]);
        bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(next), uint64(block.timestamp + 60 days));
        approve(1, id);
        assertEq(account.recoveryExecutableAt(id), NEVER);
        vm.warp(block.timestamp + 60 days);
        vm.expectRevert(RecoveryModuleV2.NotScheduled.selector);
        account.executeRecovery(id);
        id = agree(next);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(next), "with the veto key it works as usual");
    }

    function test_lostGuardiansAreReplacedByBothKeys() public {
        changePolicy(veto, ownerKey, thieves(), 2, veto);
        assertFalse(account.isGuardian(guardians[0]));
        assertEq(uint8(state()), uint8(FreezeState.None), "an open account stays open");
    }

    function test_lostVetoKeyIsReplacedByOwnerAndGuardians() public {
        changePolicy(guardians[2], ownerKey, guardians, 2, recipient);
        assertEq(account.vetoKey(), veto, "one guardian is not enough");
        changePolicy(guardians[1], ownerKey, guardians, 2, recipient);
        assertEq(account.vetoKey(), recipient);
    }

    /// Theft usually leaves the owner a copy. Then even a lost veto key does not
    /// end the account: owner and guardians name a new one, although the thief
    /// uses the same owner key in between.
    function test_copiedOwnerKeyAndLostVetoKeyAreRepaired() public {
        vote(0, true);
        vote(1, true);
        uint256 deadline = block.timestamp + 1 days;
        bytes memory signature = signPolicy(ownerKey, guardians, 2, recipient, deadline);
        for (uint256 i; i < 2; ++i) {
            // A thief can only use up nonces here. The change has none.
            signOfLife(ownerKey);
            vm.prank(guardians[i]);
            account.approvePolicyChange(guardians, 2, recipient, deadline, signature);
        }
        bytes32 id = agree(next);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(next));
    }

    // -------------------------------------------- 5. two parties fail together

    function test_limit_stolenOwnerAndVetoKeysTogetherWin() public {
        agree(next);
        changePolicy(veto, ownerKey, thieves(), 2, veto);
        setFrozen(ownerKey, false);
        send(ownerKey, recipient, 100 ether);
        assertEq(recipient.balance, 100 ether);
    }

    function test_limit_guardiansAndVetoKeyTogetherTakeTheAccount() public {
        bytes32 id = agree(recipient);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(recipient));
    }

    /// The owner key is lost and the veto key stolen: the assets stay locked.
    function test_limit_stolenVetoKeyBlocksRecoveryOfALostOwnerKey() public {
        for (uint256 i; i < 5; ++i) {
            bytes32 id = propose(0, next);
            approve(1, id);
            vm.prank(veto);
            account.vetoRecovery(id);
            vm.warp(block.timestamp + LOSS);
            vm.expectRevert(RecoveryModuleV2.ProposalInactive.selector);
            account.executeRecovery(id);
        }
    }

    /// The veto key is lost, and a thief has rotated the owner key so that only
    /// they hold it. Neither side can finish: the account stays closed.
    function test_limit_rotatedOwnerKeyAndLostVetoKeyLockTheAccount() public {
        (address thief, uint256 thiefKey) = makeAddrAndKey("thief");
        rotate(ownerKey, thief, thiefKey);
        bytes32 id = propose(0, next);
        approve(1, id);
        for (uint256 i; i < 2; ++i) {
            vm.warp(block.timestamp + LOSS - 1);
            signOfLife(thiefKey);
            vm.expectRevert();
            account.executeRecovery(id);
        }
        vm.expectRevert(AccountStorageV2.AccountFrozen.selector);
        this.sendExternally(thiefKey);
    }

    /// Nobody uses either key for 30 days: colluding guardians take the account.
    /// An account that turns the loss path off does not have this limit.
    function test_limit_guardiansTakeTheAccountIfNobodyShowsLife() public {
        bytes32 id = propose(0, recipient);
        approve(1, id);
        vm.warp(block.timestamp + LOSS);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(recipient));
    }

    /// And without the loss path, losing both keys is final.
    function test_limit_withoutTheLossPathTwoLostKeysLockTheAccount() public {
        account = create(veto, 0);
        for (uint256 i; i < 6; ++i) {
            vm.prank(guardians[0]);
            bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(next), uint64(block.timestamp + 60 days));
            approve(1, id);
            vm.warp(block.timestamp + 60 days);
            vm.expectRevert(RecoveryModuleV2.NotScheduled.selector);
            account.executeRecovery(id);
        }
    }

    // ------------------------------------------------- 6. the recovery itself

    function test_confirmationMayComeBeforeTheThreshold() public {
        bytes32 id = propose(0, next);
        confirm(id);
        assertFalse(account.frozen(), "one guardian and the veto key do not freeze");
        vm.warp(block.timestamp + 5 days);
        approve(1, id);
        uint256 at = block.timestamp + DELAY;
        assertEq(account.recoveryExecutableAt(id), at, "the delay starts when both have agreed");
        vm.warp(at - 1);
        vm.expectRevert(abi.encodeWithSelector(RecoveryModuleV2.DelayNotElapsed.selector, at));
        account.executeRecovery(id);
        vm.warp(at);
        vm.prank(recipient);
        account.executeRecovery(id);
        assertEq(uint8(state()), uint8(FreezeState.Owner), "still closed until the new key opens it");
        assertEq(address(account).balance, 100 ether);
        vm.expectRevert(RecoveryModuleV2.ProposalInactive.selector);
        account.executeRecovery(id);
    }

    function test_repeatingAnAgreementDoesNotMoveTheClock() public {
        bytes32 id = agree(next);
        uint256 at = account.recoveryExecutableAt(id);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(veto);
        vm.expectRevert(PolicyModuleV2.AlreadyVoted.selector);
        account.confirmRecovery(id);
        approve(2, id);
        vetoSignOfLife();
        assertEq(account.recoveryExecutableAt(id), at);
    }

    /// The veto key may change its mind until the recovery has run.
    function test_vetoAfterConfirmingEndsTheProposal() public {
        bytes32 id = agree(next);
        vm.warp(block.timestamp + DELAY);
        vm.prank(veto);
        account.vetoRecovery(id);
        vm.expectRevert(RecoveryModuleV2.ProposalInactive.selector);
        account.executeRecovery(id);
        vm.prank(veto);
        vm.expectRevert(RecoveryModuleV2.ProposalInactive.selector);
        account.confirmRecovery(id);
        assertTrue(account.frozen(), "a veto does not open the account");
        vote(0, false);
        vote(2, false);
        send(ownerKey, recipient, 1 ether);
    }

    function test_guardiansWithdrawTheirOwnProposal() public {
        bytes32 id = agree(next);
        vm.prank(guardians[2]);
        account.voteCancelRecovery(id);
        assertFalse(account.recoveryProposal(id).closed);
        vm.prank(guardians[1]);
        account.voteCancelRecovery(id);
        assertTrue(account.recoveryProposal(id).closed);
    }

    /// A confirmation belongs to one proposal, one key epoch and one policy.
    function test_agreementDoesNotCarryOver() public {
        bytes32 first = propose(0, next);
        confirm(first);
        bytes32 second = propose(0, recipient);
        approve(1, second);
        assertEq(account.recoveryProposal(second).confirmedAt, 0);
        changePolicy(veto, ownerKey, guardians, 2, veto);
        bytes32[2] memory ids = [first, second];
        for (uint256 i; i < 2; ++i) {
            vm.prank(veto);
            vm.expectRevert(RecoveryModuleV2.ProposalStale.selector);
            account.confirmRecovery(ids[i]);
            vm.expectRevert(RecoveryModuleV2.ProposalStale.selector);
            account.executeRecovery(ids[i]);
        }
    }

    function test_executingOneRecoveryVoidsTheOthers() public {
        bytes32 first = agree(next);
        bytes32 second = agree(recipient);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(first);
        vm.expectRevert(RecoveryModuleV2.ProposalStale.selector);
        account.executeRecovery(second);
    }

    function testFuzz_expiredProposalsAreDead(uint32 lifetime, uint32 late) public {
        uint256 expiry = block.timestamp + bound(lifetime, DELAY + 1, LOSS + 60 days);
        vm.prank(guardians[0]);
        bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(next), uint64(expiry));
        approve(1, id);
        confirm(id);
        vm.warp(expiry + 1 + late);
        vm.expectRevert(RecoveryModuleV2.ProposalExpired.selector);
        account.executeRecovery(id);
        vm.prank(veto);
        vm.expectRevert(RecoveryModuleV2.ProposalExpired.selector);
        account.confirmRecovery(id);
    }

    function test_expiryLimits() public {
        vm.startPrank(guardians[0]);
        vm.expectRevert(RecoveryModuleV2.InvalidExpiry.selector);
        account.proposeRecovery(address(ecdsa), abi.encode(next), uint64(block.timestamp + DELAY));
        vm.expectRevert(RecoveryModuleV2.InvalidExpiry.selector);
        account.proposeRecovery(address(ecdsa), abi.encode(next), uint64(block.timestamp + LOSS + 60 days + 1));
        bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(next), uint64(block.timestamp + 2 * DELAY));
        vm.stopPrank();
        // An approval that comes too late for the delay would only freeze the account.
        vm.warp(block.timestamp + DELAY);
        vm.prank(guardians[1]);
        vm.expectRevert(RecoveryModuleV2.InvalidExpiry.selector);
        account.approveRecovery(id);
        assertFalse(account.frozen());
    }

    function test_rotationBeforeTheThresholdVoidsTheProposal() public {
        bytes32 id = propose(0, next);
        rotate(ownerKey, recipient, uint256(keccak256("recipient")));
        vm.prank(guardians[1]);
        vm.expectRevert(RecoveryModuleV2.ProposalStale.selector);
        account.approveRecovery(id);
        assertEq(account.freezeVotes(true), 1, "the vote to freeze remains");
    }

    // -------------------------------------------------------- 7. votes to freeze

    function test_supportingARecoveryIsAVoteToFreeze() public {
        propose(0, next);
        assertTrue(account.hasVotedFreeze(true, guardians[0]));
        propose(0, recipient);
        assertEq(account.freezeVotes(true), 1, "once per guardian");
        vote(1, true);
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
    }

    function test_aLateApprovalStillFreezes() public {
        bytes32 id = propose(0, next);
        vm.warp(block.timestamp + 8 days);
        approve(1, id);
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
    }

    function test_ownerFreezeKeepsGuardianVotes() public {
        vote(0, true);
        setFrozen(ownerKey, true);
        setFrozen(ownerKey, false);
        assertEq(account.freezeVotes(true), 1);
        vote(1, true);
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
    }

    function test_oldVotesExpire() public {
        vote(0, true);
        vm.warp(block.timestamp + 7 days);
        assertEq(account.freezeVotes(true), 1);
        vm.warp(block.timestamp + 1);
        assertEq(account.freezeVotes(true), 0);
        assertFalse(account.hasVotedFreeze(true, guardians[0]));
        vote(1, true);
        assertFalse(account.frozen(), "the old vote no longer counts");
        vote(0, true);
        assertTrue(account.frozen());
    }

    function test_votesDoNotCarryOverAfterAnUnfreeze() public {
        vote(0, true);
        vote(1, true);
        vote(0, false);
        vote(1, false);
        assertFalse(account.frozen());
        vote(2, true);
        assertFalse(account.frozen());
        assertEq(account.freezeVotes(true), 1);
    }

    function test_oldUnfreezeVotesDoNotOpenANewOwnerFreeze() public {
        setFrozen(ownerKey, true);
        vote(0, false);
        setFrozen(ownerKey, false);
        setFrozen(ownerKey, true);
        vote(1, false);
        assertTrue(account.frozen());
    }

    // --------------------------------------------------- 8. three separate parties

    function test_noAddressActsForTwoParties() public {
        (, uint256 vetoSecret) = makeAddrAndKey("veto");
        (, uint256 guardianSecret) = makeAddrAndKey("guardian-b");
        address[4] memory asVeto = [address(0), owner, guardians[1], address(1)];
        for (uint256 i; i < 3; ++i) {
            AccountConfig memory c = setup(asVeto[i], LOSS);
            vm.expectRevert(
                i == 0
                    ? abi.encodePacked(PolicyModuleV2.InvalidVetoKey.selector)
                    : abi.encodeWithSelector(PolicyModuleV2.PartiesNotSeparate.selector, asVeto[i])
            );
            factory.createAccount(c, "x");
            vm.expectRevert();
            this.changeExternally(veto, ownerKey, guardians, asVeto[i]);
        }
        vm.expectRevert(PolicyModuleV2.InvalidVetoKey.selector);
        this.changeExternally(veto, ownerKey, guardians, address(account));
        address[] memory set = thieves();
        set[1] = owner;
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2.PartiesNotSeparate.selector, owner));
        this.changeExternally(veto, ownerKey, set, veto);

        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2.PartiesNotSeparate.selector, veto));
        this.rotateExternally(ownerKey, veto, vetoSecret);
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2.PartiesNotSeparate.selector, guardians[1]));
        this.rotateExternally(ownerKey, guardians[1], guardianSecret);
        address[2] memory keys = [veto, guardians[1]];
        for (uint256 i; i < 2; ++i) {
            vm.prank(guardians[0]);
            vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2.PartiesNotSeparate.selector, keys[i]));
            account.proposeRecovery(address(ecdsa), abi.encode(keys[i]), uint64(block.timestamp + 7 days));
        }
    }

    function test_policyRules() public {
        address[] memory set = thieves();
        set[2] = set[0];
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2.DuplicateGuardian.selector, set[0]));
        this.changeExternally(veto, ownerKey, set, veto);
        set[2] = address(0);
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2.InvalidGuardian.selector, address(0)));
        this.changeExternally(veto, ownerKey, set, veto);
        set[2] = address(account);
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2.InvalidGuardian.selector, address(account)));
        this.changeExternally(veto, ownerKey, set, veto);
    }

    function testFuzz_delayLimits(uint32 delay, uint32 lossDelay) public {
        AccountConfig memory c = setup(veto, lossDelay % 200 days);
        c.recoveryDelay = delay % 40 days;
        bool allowed = c.recoveryDelay >= 10 minutes && c.recoveryDelay <= 30 days
            && (c.lossRecoveryDelay == 0 || (c.lossRecoveryDelay >= 30 days && c.lossRecoveryDelay <= 180 days));
        if (!allowed) vm.expectRevert(RecoveryModuleV2.InvalidRecoveryDelay.selector);
        factory.createAccount(c, "limits");
    }

    function test_delayBoundaries() public {
        uint256[2][8] memory cases = [
            [uint256(10 minutes), 0],
            [uint256(10 minutes - 1), 0],
            [uint256(30 days), 0],
            [uint256(30 days + 1), 0],
            [uint256(1 days), 30 days],
            [uint256(1 days), 30 days - 1],
            [uint256(1 days), 180 days],
            [uint256(1 days), 180 days + 1]
        ];
        for (uint256 i; i < 8; ++i) {
            AccountConfig memory c = setup(veto, cases[i][1]);
            c.recoveryDelay = cases[i][0];
            if (i % 2 == 1) vm.expectRevert(RecoveryModuleV2.InvalidRecoveryDelay.selector);
            factory.createAccount(c, "limits");
        }
    }

    // ---------------------------------------------------- 9. a policy change

    /// Every field of the signed change counts, and each signature works once.
    function test_policySignatureCoversEveryField() public {
        uint256 deadline = block.timestamp + 1 hours;
        address[] memory set = thieves();
        bytes memory signature = signPolicy(ownerKey, set, 2, recipient, deadline);
        address[] memory four = new address[](4);
        for (uint256 i; i < 3; ++i) {
            four[i] = set[i];
        }
        four[3] = makeAddr("four");
        vm.startPrank(veto);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.approvePolicyChange(guardians, 2, recipient, deadline, signature);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.approvePolicyChange(four, 2, recipient, deadline, signature);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.approvePolicyChange(set, 3, recipient, deadline, signature);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.approvePolicyChange(set, 2, veto, deadline, signature);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.approvePolicyChange(set, 2, recipient, deadline + 1, signature);
        account.approvePolicyChange(set, 2, recipient, deadline, signature);
        vm.stopPrank();
        vm.prank(recipient);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.approvePolicyChange(set, 2, recipient, deadline, signature);
        vm.warp(deadline + 1);
        vm.prank(recipient);
        vm.expectRevert(AccountStorageV2.SignatureExpired.selector);
        account.approvePolicyChange(set, 2, recipient, deadline, signature);
    }

    function test_policySignatureEndsWithTheKey() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory signature = signPolicy(ownerKey, guardians, 2, recipient, deadline);
        rotate(ownerKey, next, nextKey);
        vm.prank(veto);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.approvePolicyChange(guardians, 2, recipient, deadline, signature);
    }

    function test_votesForDifferentChangesDoNotAddUp() public {
        changePolicy(guardians[0], ownerKey, guardians, 2, recipient);
        changePolicy(guardians[1], ownerKey, thieves(), 2, recipient);
        assertEq(account.guardianSetVersion(), 1);
        vm.expectRevert(PolicyModuleV2.AlreadyVoted.selector);
        this.changeExternally(guardians[0], ownerKey, guardians, recipient);
    }

    function test_domain() public view {
        (, string memory name, string memory version,, address verifying,,) = account.eip712Domain();
        assertEq(name, "QGuardAccount");
        assertEq(version, "2");
        assertEq(verifying, address(account));
    }

    // --------------------------------------------- external wrappers for reverts

    function toggleExternally(uint256 key) external {
        setFrozen(key, !account.frozen());
    }

    function freezeExternally(uint256 key) external {
        setFrozen(key, true);
    }

    function sendExternally(uint256 key) external {
        send(key, recipient, 1 ether);
    }

    function changeExternally(address sender, uint256 key, address[] calldata set, address vetoKey) external {
        changePolicy(sender, key, set, 2, vetoKey);
    }

    function changeExternally2(address sender, uint256 key, address[] calldata set, uint256 threshold) external {
        changePolicy(sender, key, set, threshold, account.vetoKey());
    }

    function rotateExternally(uint256 key, address signer, uint256 newKey) external {
        rotate(key, signer, newKey);
    }

    function approveExternally(uint256 i, bytes32 id) external {
        approve(i, id);
    }

    function signOfLifeExternally(uint256 key) external {
        signOfLife(key);
    }

    function approveValidatorExternally(uint256 key, address validator) external {
        approveValidator(key, validator);
    }
}
