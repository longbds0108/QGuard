// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {AccountFactoryV2Draft} from "../../prototypes/recovery-v2-draft/AccountFactoryV2Draft.sol";
import {QGuardAccountV2Draft} from "../../prototypes/recovery-v2-draft/QGuardAccountV2Draft.sol";
import {AccountStorageV2Draft} from "../../prototypes/recovery-v2-draft/AccountStorageV2Draft.sol";
import {PolicyModuleV2Draft} from "../../prototypes/recovery-v2-draft/PolicyModuleV2Draft.sol";
import {RecoveryModuleV2Draft} from "../../prototypes/recovery-v2-draft/RecoveryModuleV2Draft.sol";
import {
    AccountConfig,
    Auth,
    FreezeState,
    SignedCall
} from "../../prototypes/recovery-v2-draft/IQGuardAccountV2Draft.sol";
import {ECDSAValidator} from "../../src/validators/ECDSAValidator.sol";

/// @dev Signs for the prototype. Digests come from the type strings, not from
///      the contract's own constants.
abstract contract BaseV2Draft is Test {
    bytes32 constant INSTANCE = keccak256("prototype");
    uint256 constant DELAY = 24 hours;
    string constant TAIL = "uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)";

    ECDSAValidator ecdsa;
    AccountFactoryV2Draft factory;
    QGuardAccountV2Draft account;
    address owner;
    uint256 ownerKey;
    address next;
    uint256 nextKey;
    address veto = makeAddr("veto");
    address recipient = makeAddr("recipient");
    address[] guardians;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        (owner, ownerKey) = makeAddrAndKey("owner");
        (next, nextKey) = makeAddrAndKey("next");
        guardians = [makeAddr("guardian-a"), makeAddr("guardian-b"), makeAddr("guardian-c")];
        ecdsa = new ECDSAValidator();
        factory = new AccountFactoryV2Draft(INSTANCE, address(ecdsa));
        account = create(veto);
    }

    function create(address vetoKey) internal returns (QGuardAccountV2Draft made) {
        made = QGuardAccountV2Draft(
            payable(factory.createAccount(
                    AccountConfig(address(ecdsa), abi.encode(owner), guardians, 2, DELAY, vetoKey), 0
                ))
        );
        vm.deal(address(made), 100 ether);
    }

    function sign(uint256 key, bytes32 structHash) internal view returns (bytes memory) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("QGuardAccount"),
                keccak256("2"),
                block.chainid,
                address(account)
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked(hex"1901", domain, structHash)));
        return abi.encodePacked(r, s, v);
    }

    function auth() internal view returns (Auth memory) {
        return Auth(account.nonce(), account.keyEpoch(), block.timestamp + 1 hours);
    }

    function typeOf(string memory head) internal pure returns (bytes32) {
        return keccak256(bytes(string.concat(head, TAIL)));
    }

    function send(uint256 key, address to, uint256 value) internal {
        SignedCall memory c = SignedCall(to, value, "", account.nonce(), account.keyEpoch(), block.timestamp + 1 hours);
        bytes memory signature = sign(
            key,
            keccak256(
                abi.encode(
                    typeOf("SignedCall(address target,uint256 value,bytes data,"),
                    to,
                    value,
                    keccak256(""),
                    c.nonce,
                    c.keyEpoch,
                    c.deadline,
                    INSTANCE
                )
            )
        );
        account.executeSigned(c, signature);
    }

    function setFrozen(uint256 key, bool frozen) internal {
        Auth memory a = auth();
        account.setFrozen(
            frozen,
            a,
            sign(
                key,
                keccak256(
                    abi.encode(typeOf("SetFrozen(bool frozen,"), frozen, a.nonce, a.keyEpoch, a.deadline, INSTANCE)
                )
            )
        );
    }

    function rotate(uint256 key, address signer, uint256 newKey) internal {
        Auth memory a = auth();
        bytes memory config = abi.encode(signer);
        account.rotateValidator(
            address(ecdsa),
            config,
            a,
            sign(
                key,
                keccak256(
                    abi.encode(
                        typeOf("RotateValidator(address newValidator,bytes newConfig,"),
                        ecdsa,
                        keccak256(config),
                        a.nonce,
                        a.keyEpoch,
                        a.deadline,
                        INSTANCE
                    )
                )
            ),
            sign(
                newKey,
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
        );
    }

    function schedulePolicy(uint256 key, address[] memory set, uint256 threshold, address vetoKey) internal {
        Auth memory a = auth();
        bytes32[] memory words = new bytes32[](set.length);
        for (uint256 i; i < set.length; ++i) {
            words[i] = bytes32(uint256(uint160(set[i])));
        }
        bytes memory head = abi.encode(
            typeOf("ChangePolicy(address[] guardians,uint256 threshold,address vetoKey,"),
            keccak256(abi.encodePacked(words)),
            threshold,
            vetoKey
        );
        account.schedulePolicyChange(set, threshold, vetoKey, a, signOwner(key, head, a));
    }

    /// @dev Every owner message ends with the same four fields.
    function signOwner(uint256 key, bytes memory head, Auth memory a) internal view returns (bytes memory) {
        return sign(key, keccak256(bytes.concat(head, abi.encode(a.nonce, a.keyEpoch, a.deadline, INSTANCE))));
    }

    /// @dev Signed by the owner key, sent by whoever holds the veto key.
    function reset(address sender, uint256 key, address[] memory set, uint256 threshold) internal {
        Auth memory a = auth();
        bytes32[] memory words = new bytes32[](set.length);
        for (uint256 i; i < set.length; ++i) {
            words[i] = bytes32(uint256(uint160(set[i])));
        }
        bytes memory head = abi.encode(
            typeOf("ResetGuardians(address[] guardians,uint256 threshold,"),
            keccak256(abi.encodePacked(words)),
            threshold
        );
        bytes memory signature = signOwner(key, head, a);
        vm.prank(sender);
        account.resetGuardians(set, threshold, a, signature);
    }

    function objectTo() internal {
        vm.prank(account.vetoKey());
        account.objectToPolicyChange();
    }

    function approvePolicy(uint256 i) internal {
        uint256 id = account.policyChangeId();
        vm.prank(guardians[i]);
        account.approvePolicyChange(id);
    }

    function vote(uint256 i, bool freeze) internal {
        vm.prank(guardians[i]);
        account.voteFreeze(freeze);
    }

    function propose(uint256 i, address signer) internal returns (bytes32) {
        vm.prank(guardians[i]);
        return account.proposeRecovery(address(ecdsa), abi.encode(signer), uint64(block.timestamp + 7 days));
    }

    function approve(uint256 i, bytes32 id) internal {
        vm.prank(guardians[i]);
        account.approveRecovery(id);
    }

    function thieves() internal returns (address[] memory set) {
        set = new address[](3);
        set[0] = makeAddr("thief-1");
        set[1] = makeAddr("thief-2");
        set[2] = makeAddr("thief-3");
    }

    function state() internal view returns (FreezeState) {
        return account.freezeState();
    }
}

/// @dev One group per situation in docs/recovery-security.md.
contract RecoveryV2TestDraft is BaseV2Draft {
    // ------------------------------------------------- 1. the owner key is stolen

    /// @dev Everything the owner key can do, and what a thief can do without it.
    function thiefActs(uint256 key, uint256 action, uint256 salt) public returns (uint256) {
        action %= 7;
        address[] memory set = thieves();
        if (action == 0) {
            try this.toggleExternally(key) {} catch {}
        }
        if (action == 1) {
            try this.scheduleExternally(key, set, makeAddr("thief-veto")) {} catch {}
        }
        if (action == 2) {
            try account.applyPolicyChange() {} catch {}
        }
        if (action == 3) {
            (address signer, uint256 newKey) = makeAddrAndKey(string.concat("thief", vm.toString(salt)));
            try this.rotateExternally(key, signer, newKey) {
                return newKey;
            } catch {}
        }
        if (action == 4) {
            try this.resetExternally(recipient, key, set) {} catch {}
        }
        if (action == 5) {
            try this.approveValidatorExternally(key) {} catch {}
        }
        if (action == 6) {
            try this.scheduleExternally(key, guardians, veto) {} catch {}
        }
        return key;
    }

    /// The High finding, as a promise with a deadline: the thief acts as often as
    /// they like between any two honest steps, always first. Each guardian sends
    /// two transactions, and the account is back after the delay.
    function testFuzz_stolenOwnerKeyCannotBlockRecovery(uint8[40] memory actions, uint8 perStep) public {
        uint256 started = block.timestamp;
        uint256 key = ownerKey;
        uint256 used;
        uint256 burst = perStep % 9;
        bytes32 id;
        for (uint256 step; step < 5; ++step) {
            for (uint256 i; i < burst; ++i) {
                key = thiefActs(key, actions[used % 40], used);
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
            if (step == 3) vm.warp(block.timestamp + DELAY);
            if (step == 4) account.executeRecovery(id);
        }
        assertEq(account.validatorConfig(), abi.encode(next), "the new key is in place");
        assertEq(block.timestamp, started + DELAY, "and nothing made it wait longer");
        assertEq(address(account).balance, 100 ether);
        setFrozen(nextKey, false);
        send(nextKey, recipient, 1 ether);
    }

    /// The same against a thief who rotates before every single guardian step.
    function test_rotatingForeverDoesNotStopGuardians() public {
        propose(0, next);
        rotate(ownerKey, recipient, uint256(keccak256("recipient")));
        bytes32 id = propose(1, next);
        assertEq(uint8(state()), uint8(FreezeState.Guardians), "frozen, although no proposal has two approvals");
        approve(0, id);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(next));
    }

    /// There is no owner veto left, in any state.
    function test_ownerKeyHasNoVeto() public {
        bytes32 id = propose(0, next);
        vm.prank(owner);
        vm.expectRevert(PolicyModuleV2Draft.NotVetoKey.selector);
        account.vetoRecovery(id);
        approve(1, id);
        vm.prank(owner);
        vm.expectRevert(PolicyModuleV2Draft.NotVetoKey.selector);
        account.vetoRecovery(id);
        // The message of the deployed version is unknown here.
        (bool known,) = address(account)
            .call(abi.encodeWithSignature("cancelRecovery(bytes32,(uint256,uint256,uint256),bytes)", id, auth(), ""));
        assertFalse(known);
    }

    function toggleExternally(uint256 key) external {
        setFrozen(key, !account.frozen());
    }

    function scheduleExternally(uint256 key, address[] calldata set, address vetoKey) external {
        schedulePolicy(key, set, 2, vetoKey);
    }

    function rotateExternally(uint256 key, address signer, uint256 newKey) external {
        rotate(key, signer, newKey);
    }

    function resetExternally(address sender, uint256 key, address[] calldata set) external {
        reset(sender, key, set, 2);
    }

    function approveExternally(uint256 i, bytes32 id) external {
        approve(i, id);
    }

    function approveValidatorExternally(uint256 key) external {
        Auth memory a = auth();
        bytes memory head = abi.encode(
            typeOf("ApproveValidator(address validator,bytes32 codeHash,"), address(this), address(this).codehash
        );
        account.approveValidator(address(this), address(this).codehash, a, signOwner(key, head, a));
    }

    /// Nothing can help before the guardians act: a thief who is faster takes it all.
    function test_limit_thiefCanSpendBeforeTheFreeze() public {
        vote(0, true);
        send(ownerKey, recipient, 100 ether);
        assertEq(recipient.balance, 100 ether);
    }

    // ---------------------------------------------- 2. one guardian is compromised

    function test_oneGuardianAloneChangesNothing() public {
        vote(0, true);
        vm.prank(guardians[0]);
        vm.expectRevert(PolicyModuleV2Draft.AlreadyVoted.selector);
        account.voteFreeze(true);
        for (uint256 i; i < 10; ++i) {
            propose(0, recipient);
        }
        assertFalse(account.frozen());
        send(ownerKey, recipient, 1 ether);

        // The owner replaces them after the delay.
        address[] memory set = new address[](3);
        set[0] = makeAddr("replacement");
        set[1] = guardians[1];
        set[2] = guardians[2];
        schedulePolicy(ownerKey, set, 2, veto);
        vm.warp(block.timestamp + 2 days);
        account.applyPolicyChange();
        assertFalse(account.isGuardian(guardians[0]));
        assertTrue(account.isGuardian(set[0]));
    }

    function test_aGuardianCannotHoldTheVetoKey() public {
        vm.expectRevert(PolicyModuleV2Draft.InvalidVetoKey.selector);
        factory.createAccount(
            AccountConfig(address(ecdsa), abi.encode(owner), guardians, 2, DELAY, guardians[1]), "other"
        );
        vm.expectRevert(PolicyModuleV2Draft.InvalidVetoKey.selector);
        this.scheduleExternally(ownerKey, guardians, guardians[2]);
        vm.expectRevert(PolicyModuleV2Draft.InvalidVetoKey.selector);
        this.scheduleExternally(ownerKey, guardians, address(account));
        // Nor can a reset put the veto key among the guardians.
        address[] memory set = thieves();
        set[1] = veto;
        vm.expectRevert(PolicyModuleV2Draft.InvalidVetoKey.selector);
        this.resetExternally(veto, ownerKey, set);
    }

    // -------------------------------------------------- the veto key is independent

    function test_everyAccountHasAVetoKey() public {
        vm.expectRevert(PolicyModuleV2Draft.InvalidVetoKey.selector);
        factory.createAccount(AccountConfig(address(ecdsa), abi.encode(owner), guardians, 2, DELAY, address(0)), "x");
        vm.expectRevert(PolicyModuleV2Draft.InvalidVetoKey.selector);
        this.scheduleExternally(ownerKey, guardians, address(0));
    }

    /// No path may make one key both owner and veto key.
    function test_theOwnerKeyIsNeverTheVetoKey() public {
        vm.expectRevert(PolicyModuleV2Draft.InvalidVetoKey.selector);
        factory.createAccount(AccountConfig(address(ecdsa), abi.encode(owner), guardians, 2, DELAY, owner), "x");
        vm.expectRevert(PolicyModuleV2Draft.InvalidVetoKey.selector);
        this.scheduleExternally(ownerKey, guardians, owner);
        (, uint256 vetoSecret) = makeAddrAndKey("veto");
        vm.expectRevert(PolicyModuleV2Draft.InvalidVetoKey.selector);
        this.rotateExternally(ownerKey, veto, vetoSecret);
        vm.prank(guardians[0]);
        vm.expectRevert(PolicyModuleV2Draft.InvalidVetoKey.selector);
        account.proposeRecovery(address(ecdsa), abi.encode(veto), uint64(block.timestamp + 7 days));
    }

    // -------------------------------------------- the veto key is stolen or lost

    /// A thief with the veto key objects to everything at once, and the owner and
    /// two guardians still replace it.
    function testFuzz_stolenVetoKeyCannotKeepItself(uint8[8] memory actions) public {
        address fresh = makeAddr("fresh-veto");
        for (uint256 i; i < 8; ++i) {
            if (i == 1) schedulePolicy(ownerKey, guardians, 2, fresh);
            if (i == 4) approvePolicy(0);
            if (i == 6) approvePolicy(2);
            if (i >= 6) break;
            vm.startPrank(veto);
            if (actions[i] % 3 == 0) {
                try account.objectToPolicyChange() {} catch {}
            }
            if (actions[i] % 3 == 1) {
                try account.vetoRecovery(bytes32(uint256(actions[i]))) {} catch {}
            }
            if (actions[i] % 3 == 2) {
                try account.resetGuardians(guardians, 2, auth(), new bytes(65)) {} catch {}
            }
            vm.stopPrank();
        }
        assertEq(account.vetoKey(), fresh);
        vm.prank(veto);
        vm.expectRevert(PolicyModuleV2Draft.NotVetoKey.selector);
        account.vetoRecovery(0);
    }

    function test_objectionStopsTheClockButNotTheGuardians() public {
        schedulePolicy(ownerKey, guardians, 2, recipient);
        vm.prank(owner);
        vm.expectRevert(PolicyModuleV2Draft.NotVetoKey.selector);
        account.objectToPolicyChange();
        objectTo();
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert(PolicyModuleV2Draft.PolicyChangeObjection.selector);
        account.applyPolicyChange();
        approvePolicy(0);
        assertEq(account.policyChangeApprovals(), 1);
        assertEq(account.vetoKey(), veto, "one guardian is not enough");
        approvePolicy(1);
        assertEq(account.vetoKey(), recipient);
        vm.prank(recipient);
        vm.expectRevert(PolicyModuleV2Draft.NoPolicyChange.selector);
        account.objectToPolicyChange();
    }

    function test_lostVetoKeyIsReplacedByTheOwnerAlone() public {
        schedulePolicy(ownerKey, guardians, 2, recipient);
        vm.warp(block.timestamp + 2 days);
        account.applyPolicyChange();
        assertEq(account.vetoKey(), recipient);
    }

    /// A thief with the owner key swaps the change after a guardian looked at it.
    function test_guardianVotesBelongToOneChange() public {
        schedulePolicy(ownerKey, guardians, 2, recipient);
        uint256 seen = account.policyChangeId();
        approvePolicy(0);
        schedulePolicy(ownerKey, thieves(), 2, makeAddr("thief-veto"));
        vm.prank(guardians[1]);
        vm.expectRevert(PolicyModuleV2Draft.NoPolicyChange.selector);
        account.approvePolicyChange(seen);
        approvePolicy(1);
        assertTrue(account.isGuardian(guardians[0]), "the first vote does not count for the new change");
        vm.prank(guardians[1]);
        vm.expectRevert(PolicyModuleV2Draft.AlreadyVoted.selector);
        account.approvePolicyChange(seen + 1);
    }

    function test_strangersApproveNoPolicyChange() public {
        schedulePolicy(ownerKey, guardians, 2, recipient);
        vm.expectRevert(PolicyModuleV2Draft.NotGuardian.selector);
        account.approvePolicyChange(1);
    }

    function test_lostOwnerAndVetoKeysAreRecovered() public {
        bytes32 id = propose(0, next);
        approve(2, id);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        setFrozen(nextKey, false);
        schedulePolicy(nextKey, guardians, 2, recipient);
        approvePolicy(0);
        approvePolicy(1);
        assertEq(account.vetoKey(), recipient);
    }

    /// Two days without anybody looking are enough for a thief. That is why the
    /// app has to show a waiting change, and why the veto key can object alone.
    function test_limit_thiefReplacesTheGuardiansIfNobodyLooks() public {
        schedulePolicy(ownerKey, thieves(), 2, recipient);
        vm.warp(block.timestamp + 2 days);
        account.applyPolicyChange();
        assertFalse(account.isGuardian(guardians[0]));
        assertEq(account.vetoKey(), recipient);
    }

    /// Two of the three parties are gone here. No rule can help with that.
    function test_limit_stolenOwnerAndVetoKeysTogetherWin() public {
        bytes32 id = propose(0, next);
        approve(1, id);
        reset(veto, ownerKey, thieves(), 2);
        assertFalse(account.isGuardian(guardians[0]));
        setFrozen(ownerKey, false);
        send(ownerKey, recipient, 100 ether);
        assertEq(recipient.balance, 100 ether);
    }

    /// The owner key is lost and the veto key stolen: the assets stay locked.
    function test_limit_stolenVetoKeyBlocksRecoveryOfALostOwnerKey() public {
        for (uint256 i; i < 5; ++i) {
            bytes32 id = propose(0, next);
            approve(1, id);
            vm.prank(veto);
            account.vetoRecovery(id);
            vm.warp(block.timestamp + DELAY);
            vm.expectRevert(RecoveryModuleV2Draft.ProposalInactive.selector);
            account.executeRecovery(id);
        }
        assertEq(account.validatorConfig(), abi.encode(owner));
    }

    /// The same with hostile guardians and a veto key that is lost or asleep.
    function test_limit_guardiansTakeTheAccountIfNobodyVetoes() public {
        bytes32 id = propose(0, recipient);
        approve(1, id);
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(recipient));
    }

    // ------------------------------------- 3 and 4. guardians collude, owner objects

    function test_vetoKeyStopsColludingGuardians() public {
        bytes32 id = propose(0, recipient);
        approve(1, id);
        approve(2, id);
        // The veto needs no owner nonce, so nobody can get in its way.
        vm.prank(veto);
        account.vetoRecovery(id);
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(RecoveryModuleV2Draft.ProposalInactive.selector);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(owner));
    }

    /// Hostile guardians act before every honest step. The owner key and the veto
    /// key still get rid of them, at once and during the freeze.
    function testFuzz_hostileGuardiansCanNeitherTakeNorHoldTheAccount(uint8[24] memory actions) public {
        address[] memory old = guardians;
        address[] memory set = new address[](3);
        set[0] = makeAddr("new-a");
        set[1] = makeAddr("new-b");
        set[2] = makeAddr("new-c");
        vote(0, true);
        vote(1, true);
        bytes32 id = propose(2, recipient);
        for (uint256 step; step < 4; ++step) {
            for (uint256 i; i < 6; ++i) {
                uint256 action = actions[step * 6 + i];
                vm.startPrank(old[action % 3]);
                if (action % 4 == 0) {
                    try account.voteFreeze(true) {} catch {}
                }
                if (action % 4 == 1) {
                    try account.approveRecovery(id) {} catch {}
                }
                if (action % 4 == 2) {
                    try account.executeRecovery(id) {} catch {}
                }
                if (action % 4 == 3) {
                    try account.voteCancelRecovery(id) {} catch {}
                }
                vm.stopPrank();
            }
            if (step == 0) vm.warp(block.timestamp + DELAY / 2);
            if (step == 1) reset(veto, ownerKey, set, 2);
            if (step == 2) setFrozen(ownerKey, false);
            if (step == 3) send(ownerKey, recipient, 1 ether);
        }
        assertEq(account.validatorConfig(), abi.encode(owner));
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(); // Stale, or cancelled by the guardians themselves.
        account.executeRecovery(id);
        assertFalse(account.isGuardian(old[0]));
        assertTrue(account.isGuardian(set[0]));
    }

    function test_aResetNeedsBothKeys() public {
        vm.expectRevert(PolicyModuleV2Draft.NotVetoKey.selector);
        this.resetExternally(owner, ownerKey, thieves());
        vm.expectRevert(AccountStorageV2Draft.InvalidSignature.selector);
        this.resetExternally(veto, nextKey, thieves());
        // A signature for a scheduled change is not one for a reset.
        Auth memory a = auth();
        bytes memory head =
            abi.encode(typeOf("ChangePolicy(address[] guardians,uint256 threshold,address vetoKey,"), 0, 2, veto);
        bytes memory other = signOwner(ownerKey, head, a);
        vm.prank(veto);
        vm.expectRevert(AccountStorageV2Draft.InvalidSignature.selector);
        account.resetGuardians(guardians, 2, a, other);
    }

    function test_aResetKeepsTheVetoKeyAndDropsWaitingChanges() public {
        schedulePolicy(ownerKey, thieves(), 2, recipient);
        guardians.push(makeAddr("guardian-d"));
        reset(veto, ownerKey, guardians, 3);
        assertEq(account.vetoKey(), veto);
        assertEq(account.guardianThreshold(), 3);
        assertEq(account.policyChange().usableAt, 0);
        assertEq(uint8(state()), uint8(FreezeState.None), "an open account stays open");
    }

    /// Guardians alone keep an account frozen until the other two keys act.
    function test_guardianFreezeDropsAWaitingChange() public {
        schedulePolicy(ownerKey, thieves(), 2, veto);
        vm.warp(block.timestamp + 1 days);
        vote(0, true);
        vote(1, true);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(PolicyModuleV2Draft.NoPolicyChange.selector);
        account.applyPolicyChange();
        assertEq(address(account).balance, 100 ether);
    }

    // --------------------------------------- 5. guardians change during a recovery

    function test_policyChangeWaitsAndIsVisible() public {
        address[] memory set = thieves();
        schedulePolicy(ownerKey, set, 2, recipient);
        uint256 usableAt = block.timestamp + 2 days;
        assertEq(account.policyChange().usableAt, usableAt);
        assertTrue(account.isGuardian(guardians[0]), "still the old set");
        vm.warp(usableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2Draft.PolicyChangeNotReady.selector, usableAt));
        account.applyPolicyChange();
        vm.warp(usableAt);
        account.applyPolicyChange();
        assertTrue(account.isGuardian(set[0]));
        assertFalse(account.isGuardian(guardians[0]));
        assertEq(account.vetoKey(), recipient);
        vm.expectRevert(PolicyModuleV2Draft.NoPolicyChange.selector);
        account.applyPolicyChange();
    }

    function test_recoveryDropsAWaitingPolicyChange() public {
        schedulePolicy(ownerKey, thieves(), 2, recipient);
        bytes32 id = propose(0, next);
        assertGt(account.policyChange().usableAt, 0, "one guardian cannot drop it");
        approve(1, id);
        assertEq(account.policyChange().usableAt, 0);
        vm.warp(block.timestamp + 3 days);
        vm.expectRevert(PolicyModuleV2Draft.NoPolicyChange.selector);
        account.applyPolicyChange();
        account.executeRecovery(id);
        assertEq(account.keyEpoch(), 2);
    }

    function test_policyChangeDiesWithTheKeyThatMadeIt() public {
        schedulePolicy(ownerKey, thieves(), 2, recipient);
        rotate(ownerKey, next, nextKey);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(PolicyModuleV2Draft.NoPolicyChange.selector);
        account.applyPolicyChange();
    }

    function test_anotherChangeReplacesTheWaitingOne() public {
        schedulePolicy(ownerKey, thieves(), 2, recipient);
        objectTo();
        vm.warp(block.timestamp + 1 days);
        guardians.push(makeAddr("guardian-d"));
        schedulePolicy(ownerKey, guardians, 3, veto);
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(
            abi.encodeWithSelector(PolicyModuleV2Draft.PolicyChangeNotReady.selector, block.timestamp + 1 days)
        );
        account.applyPolicyChange();
        vm.warp(block.timestamp + 1 days);
        account.applyPolicyChange();
        assertTrue(account.isGuardian(guardians[0]));
        assertEq(account.guardianThreshold(), 3);
    }

    // ----------------------------------- 6 and 7. rotation and freeze in a recovery

    /// Reaching the threshold freezes, so rotation cannot serve as a hidden veto.
    function test_reachingTheThresholdFreezes() public {
        bytes32 id = propose(0, next);
        assertFalse(account.frozen());
        approve(1, id);
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
        Auth memory a = auth();
        vm.expectRevert(AccountStorageV2Draft.AccountFrozen.selector);
        account.rotateValidator(address(ecdsa), abi.encode(recipient), a, "", "");
        // The owner key cannot lift it either.
        vm.expectRevert(QGuardAccountV2Draft.OwnerCannotLiftGuardianFreeze.selector);
        this.unfreezeExternally();
    }

    function unfreezeExternally() external {
        setFrozen(ownerKey, false);
    }

    /// Before the threshold a rotation still voids the proposal.
    function test_rotationBeforeTheThresholdVoidsTheProposal() public {
        bytes32 id = propose(0, next);
        rotate(ownerKey, recipient, uint256(keccak256(abi.encodePacked("recipient"))));
        vm.prank(guardians[1]);
        vm.expectRevert(RecoveryModuleV2Draft.ProposalStale.selector);
        account.approveRecovery(id);
    }

    function test_guardiansLiftTheFreezeAfterAVeto() public {
        bytes32 id = propose(0, next);
        approve(1, id);
        vm.prank(veto);
        account.vetoRecovery(id);
        assertTrue(account.frozen());
        vote(0, false);
        vote(2, false);
        assertFalse(account.frozen());
        send(ownerKey, recipient, 1 ether);
    }

    // ------------------------------------------------------------------- 8. races

    function test_supportingARecoveryIsAVoteToFreeze() public {
        propose(0, next);
        assertTrue(account.hasVotedFreeze(true, guardians[0]));
        assertEq(account.freezeVotes(true), 1);
        // Once per guardian, however many proposals they open.
        propose(0, recipient);
        assertEq(account.freezeVotes(true), 1);
        assertFalse(account.frozen());
        vote(1, true);
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
    }

    /// An old vote to freeze has expired, but the approval still counts.
    function test_aLateApprovalStillFreezes() public {
        vm.prank(guardians[0]);
        bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(next), uint64(block.timestamp + 30 days));
        vm.warp(block.timestamp + 8 days);
        approve(1, id);
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
    }

    function test_ownerFreezeKeepsGuardianVotes() public {
        vote(0, true);
        setFrozen(ownerKey, true);
        setFrozen(ownerKey, false);
        assertEq(account.freezeVotes(true), 1);
        assertTrue(account.hasVotedFreeze(true, guardians[0]));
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

    /// An owner freeze starts a new round of unfreeze votes, so an old one
    /// cannot open an account its owner has just closed again.
    function test_oldUnfreezeVotesDoNotOpenANewOwnerFreeze() public {
        setFrozen(ownerKey, true);
        vote(0, false);
        setFrozen(ownerKey, false);
        setFrozen(ownerKey, true);
        vote(1, false);
        assertTrue(account.frozen());
    }

    // -------------------------------------------------------- signatures and setup

    function test_signaturesDoNotWorkOnTheCurrentVersion() public view {
        (, string memory name, string memory version,,,,) = account.eip712Domain();
        assertEq(name, "QGuardAccount");
        assertEq(version, "2");
    }

    function test_policyChangesNeedTheOwnerKey() public {
        vm.expectRevert(AccountStorageV2Draft.InvalidSignature.selector);
        this.scheduleWith(nextKey);
    }

    function scheduleWith(uint256 key) external {
        schedulePolicy(key, guardians, 2, veto);
    }

    function test_policyRules() public {
        address[] memory set = thieves();
        set[2] = set[0];
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2Draft.DuplicateGuardian.selector, set[0]));
        this.scheduleSet(set, 2);
        set[2] = address(0);
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2Draft.InvalidGuardian.selector, address(0)));
        this.scheduleSet(set, 2);
        vm.expectRevert(PolicyModuleV2Draft.InvalidThreshold.selector);
        this.scheduleSet(thieves(), 1);
        // All three would mean that one lost guardian blocks every recovery.
        vm.expectRevert(PolicyModuleV2Draft.InvalidThreshold.selector);
        this.scheduleSet(thieves(), 3);
    }

    function scheduleSet(address[] memory set, uint256 threshold) external {
        schedulePolicy(ownerKey, set, threshold, veto);
    }
}
