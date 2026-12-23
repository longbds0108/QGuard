// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {Base} from "../Base.t.sol";
import {AccountFactory} from "../../src/AccountFactory.sol";
import {QGuardAccount} from "../../src/QGuardAccount.sol";
import {AccountConfig, Auth, SignedCall} from "../../src/interfaces/IQGuardAccount.sol";
import {AccountStorage} from "../../src/modules/AccountStorage.sol";
import {PolicyModule} from "../../src/modules/PolicyModule.sol";
import {TestToken} from "../../src/testnet/TestToken.sol";
import {Swallower} from "../mocks/Mocks.sol";

/// @dev Behaviour that surprises people. `test_limit_` marks what the design does
///      not protect against; docs/threat-model.md explains each one.
contract LimitsTest is Base {
    // ------------------------------------------------------------ a stolen key

    /// One guardian vote is waiting. The thief freezes and unfreezes, which starts
    /// a new round, and the vote is gone.
    function test_limit_keyHolderCanVoidPendingFreezeVotes() public {
        vm.prank(guardians[0]);
        account.voteFreeze(true);
        assertEq(account.freezeVotes(true), 1);
        ownerFreeze(true);
        ownerFreeze(false);
        assertEq(account.freezeVotes(true), 0);
        vm.prank(guardians[1]);
        account.voteFreeze(true);
        assertFalse(account.frozen(), "needs a fresh vote from the first guardian");
        vm.prank(guardians[0]);
        account.voteFreeze(true);
        assertTrue(account.frozen());
    }

    /// Before guardians reach the freeze threshold, the thief can replace them all.
    function test_limit_keyHolderCanReplaceGuardiansBeforeTheyFreeze() public {
        vm.prank(guardians[0]);
        account.voteFreeze(true);
        address[] memory set = new address[](3);
        set[0] = makeAddr("thief-1");
        set[1] = makeAddr("thief-2");
        set[2] = makeAddr("thief-3");
        Auth memory a = auth();
        account.updateGuardians(set, 2, a, signGuardians(ownerKey, set, 2, a));
        vm.prank(guardians[1]);
        vm.expectRevert(PolicyModule.NotGuardian.selector);
        account.voteFreeze(true);
    }

    /// Once they do freeze, that door is shut.
    function test_frozenByGuardiansTheKeyCannotReplaceThem() public {
        guardianFreeze(true);
        Auth memory a = auth();
        bytes memory signature = signGuardians(ownerKey, guardians, 2, a);
        vm.expectRevert(AccountStorage.AccountFrozen.selector);
        account.updateGuardians(guardians, 2, a, signature);
    }

    /// A vote has no expiry inside its round.
    function test_limit_freezeVotesDoNotExpire() public {
        vm.prank(guardians[0]);
        account.voteFreeze(true);
        vm.warp(block.timestamp + 365 days);
        vm.prank(guardians[1]);
        account.voteFreeze(true);
        assertTrue(account.frozen());
    }

    // --------------------------------------------------------------- a relayer

    /// A relayer picks the gas. If the target hides failures of its own calls, the
    /// signed call can count as done although the inner work ran out of gas.
    function test_limit_relayerChoosesTheGas() public {
        Swallower target = new Swallower();
        SignedCall memory c = call_(address(target), 0, abi.encodeCall(target.run, ()));
        bytes memory signature = signCall(ownerKey, c);
        vm.prank(relayer);
        account.executeSigned{gas: 300_000}(c, signature);
        assertEq(account.nonce(), 1, "the signature is used up");
        assertFalse(target.done(), "but the work did not happen");

        c = call_(address(target), 0, abi.encodeCall(target.run, ()));
        account.executeSigned(c, signCall(ownerKey, c));
        assertTrue(target.done());
    }

    // ----------------------------------------------------- creating an account

    /// Anyone can deploy the same bytecode without the factory. Nobody can set it
    /// up, so the app must not accept it as a destination.
    function test_limit_cloneMadeOutsideTheFactoryIsUnusable() public {
        QGuardAccount stray = QGuardAccount(payable(Clones.clone(factory.implementation())));
        assertEq(address(stray).codehash, address(account).codehash);
        assertEq(stray.keyEpoch(), 0);
        vm.expectRevert(AccountStorage.OnlyFactory.selector);
        stray.initialize(config(owner));

        vm.deal(address(stray), 1 ether);
        SignedCall memory c = SignedCall(recipient, 1 ether, "", 0, 0, block.timestamp + 1 hours);
        bytes memory signature = sign(ownerKey, address(stray), hashCall(c, INSTANCE));
        vm.expectRevert();
        stray.executeSigned(c, signature);
        assertEq(stray.isValidSignature(bytes32(0), signature), bytes4(0xffffffff));
        assertEq(address(stray).balance, 1 ether);
    }

    /// Someone copying a pending creation only creates the same account for them.
    function test_copiedCreationChangesNothing() public {
        AccountConfig memory c = config(next);
        address predicted = factory.predictAddress(c, "salt");
        vm.prank(relayer);
        assertEq(factory.createAccount(c, "salt"), predicted);
        assertEq(QGuardAccount(payable(predicted)).validatorConfig(), abi.encode(next));
        vm.expectRevert();
        factory.createAccount(c, "salt");
    }

    function test_factoryRejectsBadSetup() public {
        vm.expectRevert(AccountFactory.EmptyInstanceId.selector);
        new AccountFactory(bytes32(0), address(ecdsa));
        vm.expectRevert(AccountFactory.ValidatorHasNoCode.selector);
        new AccountFactory(INSTANCE, makeAddr("no code"));
    }

    // ------------------------------------------------------------------- views

    function test_viewsMatchWhatTheAppReads() public {
        vm.prank(guardians[0]);
        account.voteFreeze(true);
        assertTrue(account.hasVotedFreeze(true, guardians[0]));
        assertFalse(account.hasVotedFreeze(false, guardians[0]));
        assertFalse(account.hasVotedFreeze(true, guardians[1]));
        bytes32 id = propose(next);
        assertTrue(account.hasApprovedRecovery(id, guardians[0]));
        assertFalse(account.hasApprovedRecovery(id, guardians[1]));
        assertEq(account.domainSeparator(), domain(address(account), block.chainid));
        assertTrue(account.supportsInterface(type(IERC165).interfaceId));
        assertTrue(account.supportsInterface(type(IERC1271).interfaceId));
        assertFalse(account.supportsInterface(0xffffffff));
    }

    // -------------------------------------------------------------- test token

    function test_testTokenMintLimit() public {
        TestToken token = new TestToken("QGuard Test B", "QTB", 6);
        assertEq(token.decimals(), 6);
        token.mint(1000e6);
        assertEq(token.balanceOf(address(this)), 1000e6);
        vm.expectRevert(TestToken.MintTooLarge.selector);
        token.mint(1000e6 + 1);
    }
}
