// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseV2} from "./BaseV2.t.sol";
import {IValidator} from "../../src/interfaces/IValidator.sol";
import {QGuardAccountV2} from "../../prototypes/recovery-v2/QGuardAccountV2.sol";
import {AccountStorageV2} from "../../prototypes/recovery-v2/AccountStorageV2.sol";
import {PolicyModuleV2} from "../../prototypes/recovery-v2/PolicyModuleV2.sol";
import {RecoveryModuleV2} from "../../prototypes/recovery-v2/RecoveryModuleV2.sol";
import {AccountConfig, Auth, FreezeState, SignedCall} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";

/// @dev Is guardian, veto key and call target at once in turn, and tries every
///      function of the account while the account is calling it.
contract Reenterer {
    QGuardAccountV2 public account;
    bytes[] calls;
    uint256 public tried;
    uint256 public worked;
    bytes4 public lastError;

    function aim(QGuardAccountV2 account_, bytes[] calldata calls_) external {
        account = account_;
        delete calls;
        for (uint256 i; i < calls_.length; ++i) {
            calls.push(calls_[i]);
        }
    }

    receive() external payable {
        for (uint256 i; i < calls.length; ++i) {
            ++tried;
            (bool ok, bytes memory result) = address(account).call(calls[i]);
            if (ok) ++worked;
            else if (bytes4(result) != bytes4(keccak256("ReentrancyGuardReentrantCall()"))) lastError = bytes4(result);
        }
    }

    function act(bytes calldata data) external {
        (bool ok, bytes memory result) = address(account).call(data);
        if (!ok) {
            assembly {
                revert(add(result, 32), mload(result))
            }
        }
    }
}

/// @dev Accepts any configuration and any signature. A thief who holds the owner
///      key could get such a validator approved after two days.
contract AcceptAll is IValidator {
    function algorithmId() external pure returns (bytes32) {
        return "ACCEPT_ALL";
    }

    function isValidConfig(bytes calldata) external pure returns (bool) {
        return true;
    }

    function isValidSignature(bytes calldata, bytes32, bytes calldata) external pure returns (bool) {
        return true;
    }
}

/// @dev Attacks written for the review of V0.4, by the list of topics in
///      docs/security-review-v0.4.md and not by what the older tests cover.
contract AdversarialV2Test is BaseV2 {
    // ------------------------------------------------- recovery by guardians alone

    /// F-8. Guardians agree, lift the freeze again so that nothing looks wrong,
    /// and wait. The owner uses the account every day and must not count as lost.
    function test_F8_anOwnerWhoUsesTheAccountIsNotLost() public {
        bytes32 id = propose(0, makeAddr("thief"));
        approve(1, id);
        vote(0, false);
        vote(1, false);
        assertEq(uint8(state()), uint8(FreezeState.None));

        for (uint256 day; day < 45; ++day) {
            vm.warp(block.timestamp + 1 days);
            send(ownerKey, recipient, 1);
        }
        uint256 due = account.recoveryExecutableAt(id);
        assertEq(due, block.timestamp + LOSS, "every use of the owner key is a sign of life");
        vm.expectRevert(abi.encodeWithSelector(RecoveryModuleV2.DelayNotElapsed.selector, due));
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(owner));
    }

    /// F-8. The same for each thing the owner key can still do in a guardian freeze or outside of one.
    function test_F8_everyOwnerMessageIsASignOfLife() public {
        vm.warp(block.timestamp + 1 days);
        send(ownerKey, recipient, 1);
        assertEq(account.lastSignOfLife(), block.timestamp, "call");
        vm.warp(block.timestamp + 1 days);
        setFrozen(ownerKey, true);
        assertEq(account.lastSignOfLife(), block.timestamp, "freeze");
        vm.warp(block.timestamp + 1 days);
        approveValidator(ownerKey, address(new AcceptAll()));
        assertEq(account.lastSignOfLife(), block.timestamp, "validator");
        vm.warp(block.timestamp + 1 days);
        rotate(ownerKey, next, nextKey);
        assertEq(account.lastSignOfLife(), block.timestamp, "rotation");
        vm.warp(block.timestamp + 1 days);
        signOfLife(nextKey);
        assertEq(account.lastSignOfLife(), block.timestamp, "sign of life");
    }

    /// F-8. A veto key that refuses one proposal is not lost, so it also postpones the others.
    function test_F8_refusingOneProposalPostponesTheOthers() public {
        bytes32 seen = propose(0, makeAddr("thief-1"));
        approve(1, seen);
        bytes32 missed = propose(0, makeAddr("thief-2"));
        approve(1, missed);
        vm.warp(block.timestamp + LOSS - 1);
        vm.prank(veto);
        account.vetoRecovery(seen);
        vm.warp(block.timestamp + 1);
        vm.expectRevert(abi.encodeWithSelector(RecoveryModuleV2.DelayNotElapsed.selector, block.timestamp - 1 + LOSS));
        account.executeRecovery(missed);
    }

    /// A confirmation agrees with the guardians. It must never make them wait longer.
    function testFuzz_confirmingNeverPostpones(uint32 wait) public {
        bytes32 id = propose(0, next);
        approve(1, id);
        vm.warp(block.timestamp + bound(wait, 0, LOSS + 10 days));
        uint256 before = account.recoveryExecutableAt(id);
        confirm(id);
        assertLe(account.recoveryExecutableAt(id), before);
    }

    /// F-9. A confirmation that can no longer lead to a recovery is refused, and not
    /// recorded with a time at which nothing can happen.
    function test_F9_aConfirmationThatComesTooLateIsRefused() public {
        uint64 expiry = uint64(block.timestamp + 3 days);
        vm.prank(guardians[0]);
        bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(next), expiry);
        approve(1, id);
        uint256 snapshot = vm.snapshotState();

        vm.warp(expiry - DELAY);
        vm.prank(veto);
        vm.expectRevert(RecoveryModuleV2.InvalidExpiry.selector);
        account.confirmRecovery(id);

        vm.revertToState(snapshot);
        vm.warp(expiry - DELAY - 1);
        confirm(id);
        vm.warp(expiry - 1);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(next));
    }

    /// Nobody but the two keys moves the clock.
    function test_aSignOfLifeCannotBeForged() public {
        bytes32 id = propose(0, next);
        approve(1, id);
        uint256 due = account.recoveryExecutableAt(id);
        bytes memory head =
            abi.encode(keccak256("SignOfLife(uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"));
        Auth memory a = auth();
        bytes memory good = signOwner(ownerKey, head, a);

        address[4] memory senders = [guardians[0], address(this), owner, address(account)];
        for (uint256 i; i < senders.length; ++i) {
            vm.startPrank(senders[i]);
            vm.expectRevert();
            account.signOfLife(Auth(0, 0, 0), "");
            vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
            account.signOfLife(a, signOwnerWithoutPrank(nextKey, head, a));
            vm.stopPrank();
        }
        // A signature for another message, with the right nonce and epoch.
        bytes memory freeze = signOwner(ownerKey, abi.encode(typeOf("SetFrozen(bool frozen,"), true), a);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.signOfLife(a, freeze);
        assertEq(account.recoveryExecutableAt(id), due, "the clock did not move");

        account.signOfLife(a, good);
        due = account.recoveryExecutableAt(id);
        vm.warp(block.timestamp + 10 minutes);
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.InvalidNonce.selector, a.nonce + 1));
        account.signOfLife(a, good);
        assertEq(account.recoveryExecutableAt(id), due, "one signature, one sign of life");
    }

    function signOwnerWithoutPrank(uint256 key, bytes memory head, Auth memory a) internal view returns (bytes memory) {
        return signOwner(key, head, a);
    }

    /// With the path turned off, no waiting helps, and nothing is written on each call.
    function test_withoutTheLossPathNoClockRuns() public {
        account = create(veto, 0);
        bytes32 id = propose(0, next);
        approve(1, id);
        signOfLife(ownerKey);
        assertEq(account.lastSignOfLife(), 0);
        assertEq(account.recoveryExecutableAt(id), type(uint256).max);
    }

    /// Exact seconds of the path for lost keys.
    function test_lossPathToTheSecond() public {
        bytes32 id = propose(0, next);
        approve(1, id);
        uint256 due = block.timestamp + LOSS;
        vm.warp(due - 1);
        vm.expectRevert(abi.encodeWithSelector(RecoveryModuleV2.DelayNotElapsed.selector, due));
        account.executeRecovery(id);
        vm.warp(due);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(next));
    }

    // ------------------------------------------------------ competing groups, races

    /// For every guardian count and threshold the contract accepts, two groups
    /// without a common member cannot both reach the threshold.
    function test_noTwoSeparateQuorums() public {
        uint256 accepted;
        for (uint256 count; count <= 9; ++count) {
            address[] memory set = new address[](count);
            for (uint256 i; i < count; ++i) {
                set[i] = makeAddr(string.concat("member-", vm.toString(i)));
            }
            for (uint256 threshold; threshold <= 10; ++threshold) {
                AccountConfig memory config = setup(veto, 0);
                (config.guardians, config.guardianThreshold) = (set, threshold);
                try factory.createAccount(config, bytes32(threshold)) {
                    ++accepted;
                    assertGt(threshold * 2, count, "a majority");
                    assertLt(threshold, count, "never all");
                    // Every way to split the guardians in two.
                    for (uint256 group; group < 1 << count; ++group) {
                        uint256 size;
                        for (uint256 bits = group; bits != 0; bits >>= 1) {
                            size += bits & 1;
                        }
                        assertFalse(size >= threshold && count - size >= threshold);
                    }
                } catch {}
            }
        }
        // 3: 2. 4: 3. 5: 3, 4. 6: 4, 5. 7: 4, 5, 6.
        assertEq(accepted, 9);
    }

    /// The honest and the hostile recovery both reach the guardian threshold. What
    /// the veto key says about one does not help the other, in either order.
    function testFuzz_theVetoKeyDecidesBetweenTwoRecoveries(bool hostileFirst, bool confirmFirst) public {
        address thief = makeAddr("thief");
        bytes32 first = propose(0, hostileFirst ? thief : next);
        bytes32 second = propose(1, hostileFirst ? next : thief);
        (bytes32 bad, bytes32 good) = hostileFirst ? (first, second) : (second, first);
        if (confirmFirst) confirm(good);
        approve(1, first);
        approve(2, second);
        if (!confirmFirst) confirm(good);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert();
        account.executeRecovery(bad);
        account.executeRecovery(good);
        assertEq(account.validatorConfig(), abi.encode(next));
        vm.warp(block.timestamp + LOSS);
        vm.expectRevert(RecoveryModuleV2.ProposalStale.selector);
        account.executeRecovery(bad);
    }

    /// In the block in which a recovery is due, whoever comes first decides. A veto
    /// before execution stops it, one after it finds nothing left.
    function test_raceBetweenVetoAndExecution() public {
        bytes32 id = agree(next);
        vm.warp(block.timestamp + DELAY);
        uint256 snapshot = vm.snapshotState();

        vm.prank(veto);
        account.vetoRecovery(id);
        vm.expectRevert(RecoveryModuleV2.ProposalInactive.selector);
        account.executeRecovery(id);

        vm.revertToState(snapshot);
        account.executeRecovery(id);
        vm.prank(veto);
        vm.expectRevert(RecoveryModuleV2.ProposalInactive.selector);
        account.vetoRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(next));
    }

    /// Someone who copies a creation out of the mempool creates exactly that account.
    function test_creatingAnAccountFirstChangesNothing() public {
        AccountConfig memory config = setup(veto, 0);
        address expected = factory.predictAddress(config, "salt");
        vm.prank(makeAddr("front-runner"));
        assertEq(factory.createAccount(config, "salt"), expected);
        assertEq(QGuardAccountV2(payable(expected)).vetoKey(), veto);
        assertEq(QGuardAccountV2(payable(expected)).validatorConfig(), abi.encode(owner));
        vm.expectRevert();
        factory.createAccount(config, "salt");
    }

    /// A policy change in the mempool can be sent first by nobody who gains from it.
    function test_policyChangeCannotBeHijacked() public {
        address[] memory set = guardians;
        uint256 deadline = block.timestamp + 1 hours;
        address newVeto = makeAddr("new-veto");
        bytes memory signature = signPolicy(ownerKey, set, 2, newVeto, deadline);
        address thief = makeAddr("thief");

        vm.prank(thief);
        vm.expectRevert(PolicyModuleV2.NotGuardian.selector);
        account.approvePolicyChange(set, 2, newVeto, deadline, signature);
        // The stolen veto key sees the change that removes it and swaps itself in.
        vm.prank(veto);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.approvePolicyChange(set, 2, thief, deadline, signature);
        // Sent as it is, it does what the owner wanted.
        vm.prank(veto);
        account.approvePolicyChange(set, 2, newVeto, deadline, signature);
        assertEq(account.vetoKey(), newVeto);
        // And only once.
        vm.prank(newVeto);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        account.approvePolicyChange(set, 2, newVeto, deadline, signature);
    }

    // ------------------------------------------------------------ replay, reentrancy

    /// No signature of the owner key works on a chain with another ID, whichever
    /// function it is for, and none works twice on this one.
    function test_noOwnerSignatureWorksOnAnotherChainOrTwice() public {
        address validator = address(new AcceptAll());
        Auth memory a = auth();
        SignedCall memory c = SignedCall(recipient, 1, "", a.nonce, a.keyEpoch, a.deadline);
        address[] memory set = guardians;
        bytes[] memory calls = new bytes[](6);
        calls[0] = abi.encodeCall(
            account.executeSigned,
            (
                c,
                signOwner(
                    ownerKey,
                    abi.encode(
                        typeOf("SignedCall(address target,uint256 value,bytes data,"), recipient, 1, keccak256("")
                    ),
                    a
                )
            )
        );
        calls[1] = abi.encodeCall(
            account.setFrozen, (true, a, signOwner(ownerKey, abi.encode(typeOf("SetFrozen(bool frozen,"), true), a))
        );
        calls[2] = abi.encodeCall(
            account.approveValidator,
            (
                validator,
                validator.codehash,
                a,
                signOwner(
                    ownerKey,
                    abi.encode(
                        typeOf("ApproveValidator(address validator,bytes32 codeHash,"), validator, validator.codehash
                    ),
                    a
                )
            )
        );
        calls[3] = abi.encodeCall(
            account.signOfLife,
            (
                a,
                signOwner(
                    ownerKey,
                    abi.encode(
                        keccak256("SignOfLife(uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)")
                    ),
                    a
                )
            )
        );
        calls[4] = abi.encodeCall(
            account.approvePolicyChange,
            (set, 2, recipient, a.deadline, signPolicy(ownerKey, set, 2, recipient, a.deadline))
        );
        bytes memory config = abi.encode(next);
        calls[5] = abi.encodeCall(
            account.rotateValidator,
            (
                address(ecdsa),
                config,
                a,
                signOwner(
                    ownerKey,
                    abi.encode(
                        typeOf("RotateValidator(address newValidator,bytes newConfig,"), ecdsa, keccak256(config)
                    ),
                    a
                ),
                sign(
                    nextKey,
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
                )
            )
        );

        uint256 home = block.chainid;
        for (uint256 i; i < calls.length; ++i) {
            uint256 snapshot = vm.snapshotState();
            vm.chainId(home + 1);
            (bool ok, bytes memory result) = attempt(i == 4, calls[i]);
            assertFalse(ok, "another chain");
            assertEq(bytes4(result), AccountStorageV2.InvalidSignature.selector, "refused for the signature");
            vm.chainId(home);
            (ok,) = attempt(i == 4, calls[i]);
            assertTrue(ok, "this chain");
            (ok,) = attempt(i == 4, calls[i]);
            assertFalse(ok, "twice");
            vm.revertToState(snapshot);
        }
    }

    function attempt(bool asVeto, bytes memory data) internal returns (bool, bytes memory) {
        if (asVeto) vm.prank(veto);
        return address(account).call(data);
    }

    /// A called contract that is a guardian, or the veto key, tries to use its rights
    /// while the account is in the middle of a call.
    function test_noFunctionCanBeEnteredFromACall() public {
        for (uint256 role; role < 2; ++role) {
            Reenterer target = new Reenterer();
            AccountConfig memory config = setup(role == 0 ? veto : address(target), LOSS);
            if (role == 0) config.guardians[0] = address(target);
            account = QGuardAccountV2(payable(factory.createAccount(config, bytes32(role + 1))));
            vm.deal(address(account), 1 ether);
            vm.prank(guardians[1]);
            bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(next), uint64(block.timestamp + 40 days));

            Auth memory none = Auth(1, 1, block.timestamp);
            bytes[] memory calls = new bytes[](11);
            calls[0] = abi.encodeCall(account.voteFreeze, (true));
            calls[1] = abi.encodeCall(
                account.proposeRecovery, (address(ecdsa), abi.encode(next), uint64(block.timestamp + 40 days))
            );
            calls[2] = abi.encodeCall(account.approveRecovery, (id));
            calls[3] = abi.encodeCall(account.voteCancelRecovery, (id));
            calls[4] = abi.encodeCall(account.confirmRecovery, (id));
            calls[5] = abi.encodeCall(account.vetoRecovery, (id));
            calls[6] = abi.encodeCall(account.executeRecovery, (id));
            calls[7] = abi.encodeCall(account.signOfLife, (none, ""));
            calls[8] = abi.encodeCall(account.approvePolicyChange, (guardians, 2, veto, block.timestamp, ""));
            calls[9] = abi.encodeCall(account.setFrozen, (true, none, ""));
            calls[10] = abi.encodeCall(account.executeSigned, (SignedCall(recipient, 0, "", 1, 1, block.timestamp), ""));
            target.aim(account, calls);

            send(ownerKey, address(target), 1);
            assertEq(target.tried(), calls.length);
            assertEq(target.worked(), 0);
            // Guards that answer before the lock may only say that the caller has no such part.
            bytes4 other = target.lastError();
            assertTrue(
                other == 0 || other == PolicyModuleV2.NotGuardian.selector
                    || other == PolicyModuleV2.NotVetoKey.selector
            );
            // Outside of the call the same contract may use its part.
            target.act(role == 0 ? calls[0] : calls[4]);
        }
    }

    // ------------------------------------------------------------------ exhaustion

    /// One hostile guardian fills the account with proposals. The honest path costs the same.
    function test_manyProposalsDoNotMakeARecoveryDearer() public {
        uint256 clean = recoveryCost();
        for (uint256 i; i < 300; ++i) {
            propose(2, address(uint160(0xdead0000 + i)));
        }
        uint256 crowded = recoveryCost();
        assertLe(crowded, clean);
    }

    function recoveryCost() internal returns (uint256 used) {
        uint256 snapshot = vm.snapshotState();
        uint256 start = gasleft();
        bytes32 id = agree(next);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        used = start - gasleft();
        vm.revertToState(snapshot);
    }

    /// The thief of the owner key installs a validator with a huge configuration,
    /// so that replacing it has to clear many storage slots. It stays affordable.
    function test_aHugeKeyConfigurationDoesNotStopRecovery() public {
        AcceptAll validator = new AcceptAll();
        approveValidator(ownerKey, address(validator));
        vm.warp(block.timestamp + 2 days);
        bytes memory huge = new bytes(32 * 1000);
        for (uint256 i; i < huge.length; ++i) {
            huge[i] = 0xff;
        }
        Auth memory a = auth();
        bytes memory signature = signOwner(
            ownerKey,
            abi.encode(
                typeOf("RotateValidator(address newValidator,bytes newConfig,"), address(validator), keccak256(huge)
            ),
            a
        );
        uint256 start = gasleft();
        account.rotateValidator(address(validator), huge, a, signature, "");
        uint256 attack = start - gasleft();

        bytes32 id = agree(next);
        vm.warp(block.timestamp + DELAY);
        vm.cool(address(account));
        start = gasleft();
        account.executeRecovery(id);
        uint256 defence = start - gasleft();
        emit log_named_uint("gas of the attack", attack);
        emit log_named_uint("gas of the recovery", defence);
        assertEq(account.validatorConfig(), abi.encode(next));
        assertLt(defence * 3, attack, "clearing costs a fraction of writing");
    }

    // -------------------------------------------------------------- initialization

    function test_wrongOwnerConfigurationsAreRefused() public {
        bytes[4] memory configs =
            [bytes(""), abi.encode(address(0)), abi.encodePacked(owner), abi.encode(owner, uint256(1))];
        for (uint256 i; i < configs.length; ++i) {
            AccountConfig memory config = setup(veto, 0);
            config.validatorConfig = configs[i];
            vm.expectRevert(AccountStorageV2.InvalidValidatorConfig.selector);
            factory.createAccount(config, 0);
        }
        AccountConfig memory dirty = setup(veto, 0);
        dirty.validatorConfig = abi.encode(uint256(uint160(owner)) | 1 << 200);
        vm.expectRevert();
        factory.createAccount(dirty, 0);
        // Not even the factory can set an account up twice.
        AccountConfig memory again = setup(veto, 0);
        vm.prank(address(factory));
        vm.expectRevert(AccountStorageV2.AlreadyInitialized.selector);
        account.initialize(again);
    }

    // ------------------------------------------------- Slither: uninitialized-state

    /// Slither says `_proposals` is never initialized. It is a mapping, written
    /// through a storage pointer in `proposeRecovery`. Shown on the raw storage: the
    /// slots are empty before, hold the proposal afterwards, and an ID that was never
    /// written is refused by every function.
    function test_slither_proposalsAreWrittenAndUnknownOnesRefused() public {
        uint256 nonce = account.recoveryNonce();
        uint64 expiry = uint64(block.timestamp + 40 days);
        bytes32 id = keccak256(
            abi.encode(
                block.chainid,
                address(account),
                INSTANCE,
                keccak256(abi.encode(address(ecdsa), keccak256(abi.encode(next)))),
                account.guardianSetVersion(),
                account.keyEpoch(),
                nonce,
                expiry
            )
        );
        assertEq(account.recoveryProposal(id).expiry, 0);

        vm.record();
        vm.prank(guardians[0]);
        assertEq(account.proposeRecovery(address(ecdsa), abi.encode(next), expiry), id);
        (, bytes32[] memory writes) = vm.accesses(address(account));
        // `recoveryProposal` reads the same slots that `proposeRecovery` wrote.
        vm.record();
        RecoveryModuleV2.RecoveryProposal memory stored = account.recoveryProposal(id);
        (bytes32[] memory reads,) = vm.accesses(address(account));
        uint256 shared;
        for (uint256 i; i < reads.length; ++i) {
            for (uint256 j; j < writes.length; ++j) {
                if (reads[i] == writes[j] && vm.load(address(account), reads[i]) != 0) {
                    ++shared;
                    break;
                }
            }
        }
        assertGe(shared, 6, "validator, config, version, epoch, expiry");
        assertEq(stored.newValidator, address(ecdsa));
        assertEq(stored.newConfig, abi.encode(next));
        assertEq(stored.guardianSetVersion, account.guardianSetVersion());
        assertEq(stored.keyEpoch, account.keyEpoch());
        assertEq(stored.expiry, expiry);

        bytes32 unknown = keccak256("never proposed");
        vm.startPrank(guardians[0]);
        vm.expectRevert(RecoveryModuleV2.UnknownProposal.selector);
        account.approveRecovery(unknown);
        vm.expectRevert(RecoveryModuleV2.UnknownProposal.selector);
        account.voteCancelRecovery(unknown);
        vm.stopPrank();
        vm.startPrank(veto);
        vm.expectRevert(RecoveryModuleV2.UnknownProposal.selector);
        account.confirmRecovery(unknown);
        vm.expectRevert(RecoveryModuleV2.UnknownProposal.selector);
        account.vetoRecovery(unknown);
        vm.stopPrank();
        vm.warp(block.timestamp + 3650 days);
        vm.expectRevert(RecoveryModuleV2.UnknownProposal.selector);
        account.executeRecovery(unknown);
        assertEq(account.recoveryExecutableAt(unknown), type(uint256).max);
    }
}
