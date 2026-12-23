// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {AccountFactoryV2} from "../../prototypes/recovery-v2/AccountFactoryV2.sol";
import {QGuardAccountV2} from "../../prototypes/recovery-v2/QGuardAccountV2.sol";
import {AccountStorageV2} from "../../prototypes/recovery-v2/AccountStorageV2.sol";
import {PolicyModuleV2} from "../../prototypes/recovery-v2/PolicyModuleV2.sol";
import {RecoveryModuleV2} from "../../prototypes/recovery-v2/RecoveryModuleV2.sol";
import {AccountConfig, Auth, FreezeState, SignedCall} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";
import {ECDSAValidator} from "../../src/validators/ECDSAValidator.sol";

/// @dev Signs for the prototype. Digests come from the type strings, not from
///      the contract's own constants.
abstract contract BaseV2 is Test {
    bytes32 constant INSTANCE = keccak256("prototype");
    uint256 constant DELAY = 24 hours;
    string constant TAIL = "uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)";

    ECDSAValidator ecdsa;
    AccountFactoryV2 factory;
    QGuardAccountV2 account;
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
        factory = new AccountFactoryV2(INSTANCE, address(ecdsa));
        account = create(veto);
    }

    function create(address vetoKey) internal returns (QGuardAccountV2 made) {
        made = QGuardAccountV2(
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

    function dropPolicy(uint256 key) internal {
        Auth memory a = auth();
        account.dropPolicyChange(
            a, sign(key, keccak256(abi.encode(typeOf("DropPolicyChange("), a.nonce, a.keyEpoch, a.deadline, INSTANCE)))
        );
    }

    function ownerVeto(uint256 key, bytes32 id) internal {
        Auth memory a = auth();
        account.cancelRecovery(
            id,
            a,
            sign(
                key,
                keccak256(
                    abi.encode(
                        typeOf("CancelRecovery(bytes32 proposalId,"), id, a.nonce, a.keyEpoch, a.deadline, INSTANCE
                    )
                )
            )
        );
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
contract RecoveryV2Test is BaseV2 {
    // ------------------------------------------------- 1. the owner key is stolen

    /// The thief may use everything the owner key can do, in any order, between
    /// two guardian votes. The account still ends up frozen.
    function testFuzz_ownerKeyCannotStopAGuardianFreeze(uint8[12] memory actions) public {
        address[] memory set = thieves();
        uint256 key = ownerKey;
        vote(0, true);
        for (uint256 i; i < actions.length; ++i) {
            uint256 action = actions[i] % 5;
            if (action == 0) setFrozen(key, !account.frozen());
            if (action == 1) schedulePolicy(key, set, 2, makeAddr("thief-veto"));
            if (action == 2) dropPolicy(key);
            if (action == 3) {
                (address signer, uint256 newKey) = makeAddrAndKey(vm.toString(i));
                rotate(key, signer, newKey);
                key = newKey;
            }
            if (action == 4) vm.warp(block.timestamp + 6 hours);
        }
        vote(1, true);
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
        assertEq(account.policyChange().usableAt, 0, "the freeze drops the thief's change");
    }

    /// With a separate veto key the account comes back, whatever the thief signs.
    function test_stolenKeyCannotStopRecovery() public {
        vote(0, true);
        vote(1, true);
        bytes32 id = propose(0, next);
        approve(1, id);

        bytes memory junk = new bytes(65);
        Auth memory a = auth();
        vm.expectRevert(QGuardAccountV2.OwnerHasNoVeto.selector);
        account.cancelRecovery(id, a, junk);
        vm.expectRevert(AccountStorageV2.AccountFrozen.selector);
        account.rotateValidator(address(ecdsa), abi.encode(owner), a, junk, junk);
        vm.expectRevert(AccountStorageV2.AccountFrozen.selector);
        account.schedulePolicyChange(guardians, 2, veto, a, junk);
        vm.expectRevert(AccountStorageV2.AccountFrozen.selector);
        account.approveValidator(address(ecdsa), 0, a, junk);
        vm.prank(owner);
        vm.expectRevert(RecoveryModuleV2.NotVetoKey.selector);
        account.vetoRecovery(id);

        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(next));
        assertEq(uint8(state()), uint8(FreezeState.Owner));
        setFrozen(nextKey, false);
        send(nextKey, recipient, 1 ether);
        assertEq(recipient.balance, 1 ether);
    }

    /// Without a veto key it is the old policy: safe from guardians, but a thief
    /// can block forever. Assets stay locked, not lost.
    function test_limit_withoutAVetoKeyTheThiefCanStillBlock() public {
        account = create(address(0));
        vote(0, true);
        vote(1, true);
        for (uint256 i; i < 5; ++i) {
            bytes32 id = propose(0, next);
            approve(1, id);
            ownerVeto(ownerKey, id);
            vm.expectRevert(RecoveryModuleV2.ProposalInactive.selector);
            account.executeRecovery(id);
        }
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
        assertEq(address(account).balance, 100 ether);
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
        vm.expectRevert(PolicyModuleV2.AlreadyVoted.selector);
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
        vm.expectRevert(PolicyModuleV2.InvalidVetoKey.selector);
        factory.createAccount(
            AccountConfig(address(ecdsa), abi.encode(owner), guardians, 2, DELAY, guardians[1]), "other"
        );
        vm.expectRevert(PolicyModuleV2.InvalidVetoKey.selector);
        this.scheduleExternally(guardians[2]);
        vm.expectRevert(PolicyModuleV2.InvalidVetoKey.selector);
        this.scheduleExternally(address(account));
    }

    function scheduleExternally(address vetoKey) external {
        schedulePolicy(ownerKey, guardians, 2, vetoKey);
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
        vm.expectRevert(RecoveryModuleV2.ProposalInactive.selector);
        account.executeRecovery(id);
        assertEq(account.validatorConfig(), abi.encode(owner));
    }

    function test_ownerKeepsTheVetoIfNoOtherKeyIsSet() public {
        account = create(address(0));
        bytes32 id = propose(0, recipient);
        approve(1, id);
        ownerVeto(ownerKey, id);
        vm.expectRevert(RecoveryModuleV2.ProposalInactive.selector);
        account.executeRecovery(id);
        // Nobody can veto through the empty veto key.
        id = propose(0, recipient);
        vm.prank(address(0));
        vm.expectRevert(RecoveryModuleV2.NotVetoKey.selector);
        account.vetoRecovery(id);
    }

    /// Colluding guardians can hold the account frozen, today and here. They
    /// never get the assets.
    function test_limit_colludingGuardiansCanHoldTheAccount() public {
        schedulePolicy(ownerKey, thieves(), 2, veto);
        vm.warp(block.timestamp + 1 days);
        vote(0, true);
        vote(1, true);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(PolicyModuleV2.NoPolicyChange.selector);
        account.applyPolicyChange();
        assertEq(address(account).balance, 100 ether);
    }

    // --------------------------------------- 5. guardians change during a recovery

    function test_policyChangeWaitsAndIsVisible() public {
        address[] memory set = thieves();
        schedulePolicy(ownerKey, set, 2, address(0));
        uint256 usableAt = block.timestamp + 2 days;
        assertEq(account.policyChange().usableAt, usableAt);
        assertTrue(account.isGuardian(guardians[0]), "still the old set");
        vm.warp(usableAt - 1);
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2.PolicyChangeNotReady.selector, usableAt));
        account.applyPolicyChange();
        vm.warp(usableAt);
        account.applyPolicyChange();
        assertTrue(account.isGuardian(set[0]));
        assertFalse(account.isGuardian(guardians[0]));
        assertEq(account.vetoKey(), address(0));
        vm.expectRevert(PolicyModuleV2.NoPolicyChange.selector);
        account.applyPolicyChange();
    }

    function test_recoveryDropsAWaitingPolicyChange() public {
        schedulePolicy(ownerKey, thieves(), 2, address(0));
        bytes32 id = propose(0, next);
        assertGt(account.policyChange().usableAt, 0, "one guardian cannot drop it");
        approve(1, id);
        assertEq(account.policyChange().usableAt, 0);
        vm.warp(block.timestamp + 3 days);
        vm.expectRevert(PolicyModuleV2.NoPolicyChange.selector);
        account.applyPolicyChange();
        account.executeRecovery(id);
        assertEq(account.keyEpoch(), 2);
    }

    function test_policyChangeDiesWithTheKeyThatMadeIt() public {
        schedulePolicy(ownerKey, thieves(), 2, address(0));
        rotate(ownerKey, next, nextKey);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(PolicyModuleV2.NoPolicyChange.selector);
        account.applyPolicyChange();
    }

    function test_ownerCanWithdrawAPolicyChange() public {
        schedulePolicy(ownerKey, thieves(), 2, address(0));
        dropPolicy(ownerKey);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(PolicyModuleV2.NoPolicyChange.selector);
        account.applyPolicyChange();
    }

    // ----------------------------------- 6 and 7. rotation and freeze in a recovery

    /// Reaching the threshold freezes, so rotation cannot serve as a hidden veto.
    function test_reachingTheThresholdFreezes() public {
        bytes32 id = propose(0, next);
        assertFalse(account.frozen());
        approve(1, id);
        assertEq(uint8(state()), uint8(FreezeState.Guardians));
        Auth memory a = auth();
        vm.expectRevert(AccountStorageV2.AccountFrozen.selector);
        account.rotateValidator(address(ecdsa), abi.encode(recipient), a, "", "");
        // The owner key cannot lift it either.
        vm.expectRevert(QGuardAccountV2.OwnerCannotLiftGuardianFreeze.selector);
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
        vm.expectRevert(RecoveryModuleV2.ProposalStale.selector);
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
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        this.scheduleWith(nextKey);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        this.dropWith(nextKey);
    }

    function scheduleWith(uint256 key) external {
        schedulePolicy(key, guardians, 2, veto);
    }

    function dropWith(uint256 key) external {
        dropPolicy(key);
    }

    function test_policyRules() public {
        address[] memory set = thieves();
        set[2] = set[0];
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2.DuplicateGuardian.selector, set[0]));
        this.scheduleSet(set, 2);
        set[2] = address(0);
        vm.expectRevert(abi.encodeWithSelector(PolicyModuleV2.InvalidGuardian.selector, address(0)));
        this.scheduleSet(set, 2);
        vm.expectRevert(PolicyModuleV2.InvalidThreshold.selector);
        this.scheduleSet(thieves(), 1);
        vm.expectRevert(PolicyModuleV2.InvalidThreshold.selector);
        this.scheduleSet(thieves(), 4);
    }

    function scheduleSet(address[] memory set, uint256 threshold) external {
        schedulePolicy(ownerKey, set, threshold, veto);
    }
}
