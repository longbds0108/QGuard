// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {AccountFactory} from "../../src/AccountFactory.sol";
import {QGuardAccount} from "../../src/QGuardAccount.sol";
import {AccountConfig, Auth, Call, SignedCall} from "../../src/interfaces/IQGuardAccount.sol";
import {AccountStorage} from "../../src/modules/AccountStorage.sol";
import {PolicyModule} from "../../src/modules/PolicyModule.sol";
import {RecoveryModule} from "../../src/modules/RecoveryModule.sol";
import {AlternateValidator, MockERC20, Reentrant, Reverter, UnsupportedValidator} from "../mocks/Mocks.sol";

contract AccountTest is Base {
    // ----------------------------------------------------------------- creation

    function test_ACC01_factoryCreatesConfiguredAccount() public view {
        assertEq(account.validator(), address(ecdsa));
        assertEq(account.validatorConfig(), abi.encode(owner));
        assertEq(account.keyEpoch(), 1);
        assertEq(account.nonce(), 0);
        assertEq(account.guardians(), guardians);
        assertEq(account.guardianThreshold(), 2);
        assertEq(account.recoveryDelay(), DELAY);
        assertEq(account.instanceId(), INSTANCE);
        assertFalse(account.frozen());
    }

    function test_ACC01_predictedAddressCommitsToTheWholeConfig() public {
        AccountConfig memory c = config(next);
        address predicted = factory.predictAddress(c, "salt");
        AccountConfig memory other = config(owner);
        assertNotEq(predicted, factory.predictAddress(other, "salt"));
        vm.expectEmit(true, true, true, true, address(factory));
        emit AccountFactory.AccountCreated(predicted, relayer, address(ecdsa), keccak256(abi.encode(c)));
        vm.prank(relayer);
        assertEq(factory.createAccount(c, "salt"), predicted);
        vm.expectRevert();
        factory.createAccount(c, "salt");
    }

    function test_ACC02_cannotReinitialize() public {
        vm.expectRevert(AccountStorage.AlreadyInitialized.selector);
        account.initialize(config(next));
        vm.prank(address(factory));
        vm.expectRevert(AccountStorage.AlreadyInitialized.selector);
        account.initialize(config(next));
        QGuardAccount implementation = QGuardAccount(payable(factory.implementation()));
        vm.prank(address(factory));
        vm.expectRevert(AccountStorage.AlreadyInitialized.selector);
        implementation.initialize(config(next));
    }

    function test_ACC03_factoryAndDeployerHaveNoPower() public {
        SignedCall memory c = call_(recipient, 1 ether, "");
        address[3] memory callers = [address(factory), address(this), relayer];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(AccountStorage.InvalidSignature.selector);
            account.executeSigned(c, new bytes(65));
        }
        assertEq(recipient.balance, 0);
    }

    function test_rejectsBadCreationConfig() public {
        AccountConfig memory c = config(address(0));
        vm.expectRevert(AccountStorage.InvalidValidatorConfig.selector);
        factory.createAccount(c, 0);

        c = config(next);
        c.validator = makeAddr("no-code");
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.ValidatorNotAllowed.selector, c.validator));
        factory.createAccount(c, 0);

        c = config(next);
        c.guardians = new address[](3);
        vm.expectRevert(abi.encodeWithSelector(PolicyModule.InvalidGuardian.selector, address(0)));
        factory.createAccount(c, 0);

        c.guardians[0] = c.guardians[1] = guardians[0];
        c.guardians[2] = guardians[1];
        vm.expectRevert(abi.encodeWithSelector(PolicyModule.DuplicateGuardian.selector, guardians[0]));
        factory.createAccount(c, 0);

        c = config(next);
        c.guardianThreshold = 1;
        vm.expectRevert(PolicyModule.InvalidThreshold.selector);
        factory.createAccount(c, 0);

        c = config(next);
        c.recoveryDelay = 1 minutes;
        vm.expectRevert(RecoveryModule.InvalidRecoveryDelay.selector);
        factory.createAccount(c, 0);

        vm.expectRevert(AccountFactory.EmptyInstanceId.selector);
        new AccountFactory(0, address(ecdsa));
        vm.expectRevert(AccountFactory.ValidatorHasNoCode.selector);
        new AccountFactory(INSTANCE, makeAddr("no-code"));
    }

    // ---------------------------------------------------------------- execution

    function test_AUTH01_executesNativeAndErc20() public {
        SignedCall memory c = call_(recipient, 3 ether, "");
        bytes memory signature = signCall(ownerKey, c);
        vm.prank(relayer);
        account.executeSigned(c, signature);
        assertEq(recipient.balance, 3 ether);
        assertEq(account.nonce(), 1);

        for (uint8 decimals = 6; decimals <= 18; decimals += 12) {
            MockERC20 token = new MockERC20(decimals);
            token.mint(address(account), 5 * 10 ** decimals);
            c = call_(address(token), 0, abi.encodeCall(token.transfer, (recipient, 2 * 10 ** decimals)));
            account.executeSigned(c, signCall(ownerKey, c));
            assertEq(token.balanceOf(recipient), 2 * 10 ** decimals);
        }
    }

    function test_AUTH02_wrongKeyChainAccountOrInstance() public {
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes32 hash = hashCall(c, INSTANCE);

        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.executeSigned(c, signCall(nextKey, c));

        bytes memory wrong = signOn(ownerKey, address(account), block.chainid + 1, hash);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.executeSigned(c, wrong);

        // Same owner, second account: the signature for one is useless on the other.
        QGuardAccount second = QGuardAccount(payable(factory.createAccount(config(owner), "second")));
        vm.deal(address(second), 1 ether);
        bytes memory first = signCall(ownerKey, c);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        second.executeSigned(c, first);
    }

    function test_QMS14_signatureDiesWithItsDeployment() public {
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory old = signCall(ownerKey, c);
        // Same chain ID, same account address, new instance.
        AccountFactory redeployed = new AccountFactory(keccak256("after-reset"), address(ecdsa));
        QGuardAccount fresh = QGuardAccount(payable(redeployed.createAccount(config(owner), 0)));
        address target = address(account);
        vm.etch(target, address(fresh).code);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        QGuardAccount(payable(target)).executeSigned(c, old);
        bytes memory renewed = sign(ownerKey, target, hashCall(c, keccak256("after-reset")));
        QGuardAccount(payable(target)).executeSigned(c, renewed);
        assertEq(recipient.balance, 1 ether);
    }

    function test_AUTH03_replay() public {
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory signature = signCall(ownerKey, c);
        account.executeSigned(c, signature);
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.InvalidNonce.selector, 1));
        account.executeSigned(c, signature);
    }

    function test_AUTH04_deadline() public {
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory signature = signCall(ownerKey, c);
        vm.warp(c.deadline + 1);
        vm.expectRevert(AccountStorage.SignatureExpired.selector);
        account.executeSigned(c, signature);
        vm.warp(c.deadline);
        account.executeSigned(c, signature);
    }

    function test_AUTH05_relayerCannotAlterAnything() public {
        MockERC20 token = new MockERC20(18);
        token.mint(address(account), 10);
        SignedCall memory c = call_(address(token), 0, abi.encodeCall(token.transfer, (recipient, 1)));
        bytes memory signature = signCall(ownerKey, c);

        SignedCall memory changed = c;
        changed.data = abi.encodeCall(token.transfer, (relayer, 1));
        _expectInvalid(changed, signature);
        changed = call_(relayer, 0, c.data);
        _expectInvalid(changed, signature);
        changed = call_(address(token), 1, c.data);
        _expectInvalid(changed, signature);
        changed = call_(address(token), 0, c.data);
        changed.deadline += 1;
        _expectInvalid(changed, signature);
    }

    function _expectInvalid(SignedCall memory c, bytes memory signature) private {
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.executeSigned(c, signature);
    }

    function test_malformedAndMalleableSignatures() public {
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory signature = signCall(ownerKey, c);
        _expectInvalid(c, "");
        _expectInvalid(c, hex"00");
        (bytes32 r, bytes32 s, uint8 v) = _split(signature);
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        _expectInvalid(c, abi.encodePacked(r, bytes32(n - uint256(s)), v == 27 ? uint8(28) : uint8(27)));
        account.executeSigned(c, signature);
    }

    function _split(bytes memory signature) private pure returns (bytes32 r, bytes32 s, uint8 v) {
        assembly ("memory-safe") {
            r := mload(add(signature, 32))
            s := mload(add(signature, 64))
            v := byte(0, mload(add(signature, 96)))
        }
    }

    function test_AUTH08_reentrancyIsBlocked() public {
        Reentrant attacker = new Reentrant();
        SignedCall memory outer = call_(address(attacker), 1 ether, "");
        // Even a genuinely signed follow-up cannot run inside the first call.
        SignedCall memory inner = call_(recipient, 5 ether, "");
        inner.nonce = 1;
        bytes memory innerSignature = signCall(ownerKey, inner);
        attacker.arm(address(account), abi.encodeCall(account.executeSigned, (inner, innerSignature)));
        account.executeSigned(outer, signCall(ownerKey, outer));
        assertTrue(attacker.blocked());
        assertEq(bytes4(attacker.reason()), bytes4(keccak256("ReentrancyGuardReentrantCall()")));
        assertEq(recipient.balance, 0);
        assertEq(address(account).balance, 99 ether);
    }

    function test_failedCallRevertsEverything() public {
        Reverter bad = new Reverter();
        SignedCall memory c = call_(address(bad), 0, abi.encodeCall(bad.fail, ()));
        bytes memory signature = signCall(ownerKey, c);
        vm.expectRevert(abi.encodeWithSelector(Reverter.Nope.selector, 7));
        account.executeSigned(c, signature);
        assertEq(account.nonce(), 0);

        c = call_(address(bad), 1, "");
        signature = signCall(ownerKey, c);
        vm.expectRevert(QGuardAccount.CallFailed.selector);
        account.executeSigned(c, signature);

        c = call_(recipient, 0, hex"a9059cbb");
        signature = signCall(ownerKey, c);
        vm.expectRevert(abi.encodeWithSelector(QGuardAccount.TargetHasNoCode.selector, recipient));
        account.executeSigned(c, signature);
    }

    function test_batchIsAtomicAndRejectsSelfCalls() public {
        MockERC20 token = new MockERC20(6);
        token.mint(address(account), 100);
        Call[] memory calls = new Call[](2);
        calls[0] = Call(recipient, 1 ether, "");
        calls[1] = Call(address(token), 0, abi.encodeCall(token.transfer, (recipient, 40)));
        Auth memory a = auth();
        account.executeBatchSigned(calls, a, signBatch(ownerKey, calls, a));
        assertEq(recipient.balance, 1 ether);
        assertEq(token.balanceOf(recipient), 40);

        calls[1] = Call(address(token), 0, abi.encodeCall(token.transfer, (recipient, 61)));
        a = auth();
        bytes memory signature = signBatch(ownerKey, calls, a);
        vm.expectRevert();
        account.executeBatchSigned(calls, a, signature);
        assertEq(recipient.balance, 1 ether);

        calls[1] = Call(address(account), 0, abi.encodeCall(account.voteFreeze, (true)));
        signature = signBatch(ownerKey, calls, a);
        vm.expectRevert(QGuardAccount.SelfCallNotAllowed.selector);
        account.executeBatchSigned(calls, a, signature);

        calls = new Call[](0);
        signature = signBatch(ownerKey, calls, a);
        vm.expectRevert(QGuardAccount.EmptyBatch.selector);
        account.executeBatchSigned(calls, a, signature);
    }

    function test_selfCallRejected() public {
        SignedCall memory c = call_(address(account), 0, abi.encodeCall(account.voteFreeze, (true)));
        bytes memory signature = signCall(ownerKey, c);
        vm.expectRevert(QGuardAccount.SelfCallNotAllowed.selector);
        account.executeSigned(c, signature);
    }

    // ----------------------------------------------------------------- rotation

    function test_AUTH06_rotationKeepsAddressAndAssets() public {
        MockERC20 token = new MockERC20(18);
        token.mint(address(account), 9);
        rotateTo(next, nextKey, ownerKey);
        assertEq(account.keyEpoch(), 2);
        assertEq(account.validatorConfig(), abi.encode(next));
        assertEq(address(account).balance, 100 ether);
        assertEq(token.balanceOf(address(account)), 9);
        SignedCall memory c = call_(recipient, 1 ether, "");
        account.executeSigned(c, signCall(nextKey, c));
        assertEq(recipient.balance, 1 ether);
    }

    function test_AUTH07_oldKeyFailsOnEveryPath() public {
        // Signed before the rotation, for a nonce that is still ahead.
        SignedCall memory early = call_(recipient, 1 ether, "");
        early.nonce = 1;
        bytes memory earlySignature = signCall(ownerKey, early);
        bytes32 message = keccak256("order");
        bytes memory oldMessage = _signMessage(ownerKey, message, 1);
        assertEq(account.isValidSignature(message, oldMessage), bytes4(0x1626ba7e));

        rotateTo(next, nextKey, ownerKey);

        vm.expectRevert(abi.encodeWithSelector(AccountStorage.InvalidKeyEpoch.selector, 2));
        account.executeSigned(early, earlySignature);

        // Signed after the rotation with correct nonce and epoch.
        Auth memory a = auth();
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory signature = signCall(ownerKey, c);
        _expectInvalid(c, signature);

        Call[] memory calls = new Call[](1);
        calls[0] = Call(recipient, 1 ether, "");
        signature = signBatch(ownerKey, calls, a);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.executeBatchSigned(calls, a, signature);

        bytes memory back = abi.encode(owner);
        signature = signRotate(ownerKey, address(ecdsa), back, a);
        bytes memory possession = signPossession(ownerKey, address(ecdsa), back, 3);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.rotateValidator(address(ecdsa), back, a, signature, possession);

        signature = signGuardians(ownerKey, guardians, 3, a);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.updateGuardians(guardians, 3, a, signature);

        signature = signFrozen(ownerKey, true, a);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.setFrozen(true, a, signature);

        AlternateValidator alternate = new AlternateValidator();
        signature = signApproveValidator(ownerKey, address(alternate), address(alternate).codehash, a);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.approveValidator(address(alternate), address(alternate).codehash, a, signature);

        bytes32 id = propose(recipient);
        signature = signCancel(ownerKey, id, a);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.cancelRecovery(id, a, signature);

        assertEq(account.isValidSignature(message, oldMessage), bytes4(0xffffffff));
        assertEq(account.isValidSignature(message, _signMessage(ownerKey, message, 2)), bytes4(0xffffffff));
        assertEq(account.isValidSignature(message, _signMessage(nextKey, message, 2)), bytes4(0x1626ba7e));
        assertEq(recipient.balance, 0);
    }

    function _signMessage(uint256 key, bytes32 hash, uint256 epoch) private view returns (bytes memory) {
        return sign(
            key,
            address(account),
            keccak256(
                abi.encode(
                    keccak256("AccountMessage(bytes32 hash,uint256 keyEpoch,bytes32 instanceId)"), hash, epoch, INSTANCE
                )
            )
        );
    }

    function test_erc1271IsBoundToTheAccount() public {
        QGuardAccount second = QGuardAccount(payable(factory.createAccount(config(owner), "second")));
        bytes32 hash = keccak256("permit");
        bytes memory signature = _signMessage(ownerKey, hash, 1);
        assertEq(account.isValidSignature(hash, signature), bytes4(0x1626ba7e));
        assertEq(second.isValidSignature(hash, signature), bytes4(0xffffffff));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKey, hash);
        assertEq(account.isValidSignature(hash, abi.encodePacked(r, s, v)), bytes4(0xffffffff));
        QGuardAccount implementation = QGuardAccount(payable(factory.implementation()));
        assertEq(implementation.isValidSignature(hash, signature), bytes4(0xffffffff));
        assertTrue(account.supportsInterface(0x1626ba7e));
        assertFalse(account.supportsInterface(0xffffffff));
    }

    function test_rotationNeedsProofFromTheNewKey() public {
        bytes memory newConfig = abi.encode(next);
        Auth memory a = auth();
        bytes memory signature = signRotate(ownerKey, address(ecdsa), newConfig, a);
        bytes memory wrong = signPossession(ownerKey, address(ecdsa), newConfig, 2);
        vm.expectRevert(QGuardAccount.InvalidPossessionProof.selector);
        account.rotateValidator(address(ecdsa), newConfig, a, signature, wrong);

        newConfig = abi.encode(owner);
        signature = signRotate(ownerKey, address(ecdsa), newConfig, a);
        vm.expectRevert(QGuardAccount.SameKey.selector);
        account.rotateValidator(address(ecdsa), newConfig, a, signature, "");
    }

    // --------------------------------------------------------------- validators

    function test_QMS15_unshippedSchemeCannotBeInstalled() public {
        UnsupportedValidator pq = new UnsupportedValidator();
        Auth memory a = auth();
        bytes memory newConfig = abi.encode(next);
        bytes memory signature = signRotate(ownerKey, address(pq), newConfig, a);
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.ValidatorNotAllowed.selector, address(pq)));
        account.rotateValidator(address(pq), newConfig, a, signature, "");

        // Even after approval and the delay it reverts instead of accepting.
        account.approveValidator(
            address(pq), address(pq).codehash, a, signApproveValidator(ownerKey, address(pq), address(pq).codehash, a)
        );
        vm.warp(block.timestamp + 2 days);
        a = auth();
        signature = signRotate(ownerKey, address(pq), newConfig, a);
        vm.expectRevert(UnsupportedValidator.NotSupported.selector);
        account.rotateValidator(address(pq), newConfig, a, signature, "");
    }

    function test_extraValidatorWaitsAndExpiresWithTheEpoch() public {
        AlternateValidator alternate = new AlternateValidator();
        bytes32 codeHash = address(alternate).codehash;
        Auth memory a = auth();

        bytes memory signature = signApproveValidator(ownerKey, recipient, recipient.codehash, a);
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.ValidatorNotAllowed.selector, recipient));
        account.approveValidator(recipient, recipient.codehash, a, signature);

        account.approveValidator(
            address(alternate), codeHash, a, signApproveValidator(ownerKey, address(alternate), codeHash, a)
        );
        bytes memory newConfig = abi.encode(keccak256("secret"));
        a = auth();
        signature = signRotate(ownerKey, address(alternate), newConfig, a);
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.ValidatorNotAllowed.selector, address(alternate)));
        account.rotateValidator(address(alternate), newConfig, a, signature, "secret");

        uint256 snapshot = vm.snapshotState();
        rotateTo(next, nextKey, ownerKey);
        vm.warp(block.timestamp + 2 days);
        a = auth();
        signature = signRotate(nextKey, address(alternate), newConfig, a);
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.ValidatorNotAllowed.selector, address(alternate)));
        account.rotateValidator(address(alternate), newConfig, a, signature, "secret");

        vm.revertToState(snapshot);
        vm.warp(block.timestamp + 2 days);
        a = auth();
        account.rotateValidator(
            address(alternate), newConfig, a, signRotate(ownerKey, address(alternate), newConfig, a), "secret"
        );
        assertEq(account.validator(), address(alternate));
        SignedCall memory c = call_(recipient, 1 ether, "");
        account.executeSigned(c, "secret");
        assertEq(recipient.balance, 1 ether);
    }
}
