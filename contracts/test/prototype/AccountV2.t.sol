// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {BaseV2} from "./BaseV2.t.sol";
import {AlternateValidator, MockERC20} from "../mocks/Mocks.sol";
import {AccountFactoryV2} from "../../prototypes/recovery-v2/AccountFactoryV2.sol";
import {AccountStorageV2} from "../../prototypes/recovery-v2/AccountStorageV2.sol";
import {QGuardAccountV2} from "../../prototypes/recovery-v2/QGuardAccountV2.sol";
import {AccountConfig, Auth, Call, SignedCall} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";

/// @dev The parts of the account that are not about recovery. They work as in the
///      deployed version and are tested again, because this is other bytecode.
contract AccountV2Test is BaseV2 {
    /// @dev Config of the test validator, whose signature is the preimage.
    bytes HASHED = abi.encode(keccak256("secret"));

    function callData(address target, uint256 value, bytes memory data)
        internal
        view
        returns (SignedCall memory c, bytes memory signature)
    {
        c = SignedCall(target, value, data, account.nonce(), account.keyEpoch(), block.timestamp + 1 hours);
        signature = signOwner(
            ownerKey,
            abi.encode(typeOf("SignedCall(address target,uint256 value,bytes data,"), target, value, keccak256(data)),
            Auth(c.nonce, c.keyEpoch, c.deadline)
        );
    }

    function signBatch(Call[] memory calls, Auth memory a) internal view returns (bytes memory) {
        bytes32[] memory hashes = new bytes32[](calls.length);
        for (uint256 i; i < calls.length; ++i) {
            hashes[i] = keccak256(
                abi.encode(
                    keccak256("Call(address target,uint256 value,bytes data)"),
                    calls[i].target,
                    calls[i].value,
                    keccak256(calls[i].data)
                )
            );
        }
        bytes32 kind = keccak256(
            bytes(string.concat("SignedBatch(Call[] calls,", TAIL, "Call(address target,uint256 value,bytes data)"))
        );
        return signOwner(ownerKey, abi.encode(kind, keccak256(abi.encodePacked(hashes))), a);
    }

    function signValidator(string memory head, address validator, bytes32 word, Auth memory a)
        internal
        view
        returns (bytes memory)
    {
        return signOwner(ownerKey, abi.encode(typeOf(head), validator, word), a);
    }

    // ---------------------------------------------------------------- execution

    function test_aSignedCallMovesTokensOnce() public {
        MockERC20 token = new MockERC20(18);
        token.mint(address(account), 5);
        (SignedCall memory c, bytes memory signature) =
            callData(address(token), 0, abi.encodeCall(token.transfer, (recipient, 5)));
        account.executeSigned(c, signature);
        assertEq(token.balanceOf(recipient), 5);
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.InvalidNonce.selector, 1));
        account.executeSigned(c, signature);
    }

    function test_aCallCannotTargetTheAccountItself() public {
        (SignedCall memory c, bytes memory signature) =
            callData(address(account), 0, abi.encodeCall(account.voteFreeze, (true)));
        vm.expectRevert(QGuardAccountV2.SelfCallNotAllowed.selector);
        account.executeSigned(c, signature);
    }

    function test_dataForAnEmptyAddressIsRefused() public {
        (SignedCall memory c, bytes memory signature) = callData(recipient, 0, hex"12345678");
        vm.expectRevert(abi.encodeWithSelector(QGuardAccountV2.TargetHasNoCode.selector, recipient));
        account.executeSigned(c, signature);
    }

    function test_aFailedCallRevertsEverything() public {
        MockERC20 token = new MockERC20(18);
        (SignedCall memory c, bytes memory signature) =
            callData(address(token), 0, abi.encodeCall(token.transfer, (recipient, 1)));
        vm.expectRevert();
        account.executeSigned(c, signature);
        assertEq(account.nonce(), 0);

        // The same in the second half of a batch.
        Call[] memory calls = new Call[](2);
        calls[0] = Call(recipient, 1 ether, "");
        calls[1] = Call(address(token), 0, abi.encodeCall(token.transfer, (recipient, 1)));
        Auth memory a = auth();
        signature = signBatch(calls, a);
        vm.expectRevert();
        account.executeBatchSigned(calls, a, signature);
        assertEq(recipient.balance, 0);
    }

    function test_aBatchRunsInOrderAndIsNeverEmpty() public {
        Call[] memory calls = new Call[](2);
        calls[0] = Call(recipient, 1 ether, "");
        calls[1] = Call(next, 2 ether, "");
        Auth memory a = auth();
        account.executeBatchSigned(calls, a, signBatch(calls, a));
        assertEq(recipient.balance, 1 ether);
        assertEq(next.balance, 2 ether);
        calls = new Call[](0);
        a = auth();
        bytes memory signature = signBatch(calls, a);
        vm.expectRevert(QGuardAccountV2.EmptyBatch.selector);
        account.executeBatchSigned(calls, a, signature);
    }

    /// The target tries to run a second signed call from inside the first.
    function test_aCallCannotEnterTheAccountAgain() public {
        Reenter target = new Reenter();
        (SignedCall memory outer, bytes memory first) = callData(address(target), 0, abi.encodeCall(target.enter, ()));
        SignedCall memory inner = SignedCall(recipient, 1 ether, "", 1, 1, block.timestamp + 1 hours);
        bytes memory second = signOwner(
            ownerKey,
            abi.encode(
                typeOf("SignedCall(address target,uint256 value,bytes data,"), recipient, 1 ether, keccak256("")
            ),
            Auth(1, 1, inner.deadline)
        );
        target.prepare(abi.encodeCall(account.executeSigned, (inner, second)));
        account.executeSigned(outer, first);
        assertFalse(target.succeeded());
        assertEq(recipient.balance, 0);
    }

    function test_oldEpochAndOldDeadlineAreRefused() public {
        (SignedCall memory c,) = callData(recipient, 1, "");
        c.keyEpoch = 2;
        bytes memory signature = signOwner(
            ownerKey,
            abi.encode(
                typeOf("SignedCall(address target,uint256 value,bytes data,"), recipient, uint256(1), keccak256("")
            ),
            Auth(c.nonce, 2, c.deadline)
        );
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.InvalidKeyEpoch.selector, 1));
        account.executeSigned(c, signature);
        (c, signature) = callData(recipient, 1, "");
        vm.warp(c.deadline);
        account.executeSigned(c, signature);
        (c, signature) = callData(recipient, 1, "");
        vm.warp(c.deadline + 1);
        vm.expectRevert(AccountStorageV2.SignatureExpired.selector);
        account.executeSigned(c, signature);
    }

    /// The same key on another account, chain or deployment.
    function test_signaturesBelongToOneAccount() public {
        QGuardAccountV2 first = account;
        (SignedCall memory c, bytes memory signature) = callData(recipient, 1, "");
        AccountConfig memory config = setup(veto, LOSS);
        QGuardAccountV2 second = QGuardAccountV2(payable(factory.createAccount(config, "second")));
        vm.deal(address(second), 1 ether);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        second.executeSigned(c, signature);
        vm.chainId(1);
        vm.expectRevert(AccountStorageV2.InvalidSignature.selector);
        first.executeSigned(c, signature);
    }

    // ----------------------------------------------------------------- the key

    function test_rotationNeedsAProofFromTheNewKeyForThisEpoch() public {
        vm.expectRevert(QGuardAccountV2.InvalidPossessionProof.selector);
        this.rotateExternally(next, ownerKey);
        vm.expectRevert(QGuardAccountV2.SameKey.selector);
        this.rotateExternally(owner, ownerKey);
        this.rotateExternally(next, nextKey);
        assertEq(account.keyEpoch(), 2);
    }

    function rotateExternally(address signer, uint256 proofKey) external {
        rotate(ownerKey, signer, proofKey);
    }

    function installAlternate(address validator) external {
        Auth memory a = auth();
        bytes memory signature =
            signValidator("RotateValidator(address newValidator,bytes newConfig,", validator, keccak256(HASHED), a);
        account.rotateValidator(validator, HASHED, a, signature, "secret");
    }

    function test_anotherValidatorWaitsTwoDaysAndKeepsItsCode() public {
        address validator = address(new AlternateValidator());
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.ValidatorNotAllowed.selector, validator));
        this.installAlternate(validator);
        approveValidator(ownerKey, validator);
        vm.warp(block.timestamp + 2 days - 1);
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.ValidatorNotAllowed.selector, validator));
        this.installAlternate(validator);
        vm.warp(block.timestamp + 1);
        uint256 snapshot = vm.snapshotState();
        this.installAlternate(validator);
        assertEq(account.validator(), validator);
        vm.revertToState(snapshot);
        vm.etch(validator, address(ecdsa).code);
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.ValidatorNotAllowed.selector, validator));
        this.installAlternate(validator);
    }

    function test_approvalNamesTheCodeThatWasReviewed() public {
        address validator = address(new AlternateValidator());
        Auth memory a = auth();
        bytes32 other = keccak256("other code");
        bytes memory signature =
            signValidator("ApproveValidator(address validator,bytes32 codeHash,", validator, other, a);
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.ValidatorNotAllowed.selector, validator));
        account.approveValidator(validator, other, a, signature);
    }

    /// Guardians cannot bring a validator of their own, and one that changed while
    /// the recovery waited is not installed.
    function test_recoveryInstallsOnlyApprovedCode() public {
        address validator = address(new AlternateValidator());
        vm.prank(guardians[0]);
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.ValidatorNotAllowed.selector, validator));
        account.proposeRecovery(validator, HASHED, uint64(block.timestamp + 7 days));
        approveValidator(ownerKey, validator);
        vm.warp(block.timestamp + 2 days);
        vm.prank(guardians[0]);
        bytes32 id = account.proposeRecovery(validator, HASHED, uint64(block.timestamp + 7 days));
        approve(1, id);
        confirm(id);
        vm.warp(block.timestamp + DELAY);
        vm.etch(validator, address(ecdsa).code);
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.ValidatorNotAllowed.selector, validator));
        account.executeRecovery(id);
    }

    // ---------------------------------------------------------------- ERC-1271

    function signMessage(uint256 key, bytes32 hash, uint256 epoch) internal view returns (bytes memory) {
        bytes32 kind = keccak256("AccountMessage(bytes32 hash,uint256 keyEpoch,bytes32 instanceId)");
        return sign(key, keccak256(abi.encode(kind, hash, epoch, INSTANCE)));
    }

    function test_messagesAreValidForOneEpochAndNotWhileFrozen() public {
        bytes32 hash = keccak256("message");
        bytes memory signature = signMessage(ownerKey, hash, 1);
        bytes4 yes = IERC1271.isValidSignature.selector;
        assertEq(account.isValidSignature(hash, signature), yes);
        assertEq(account.isValidSignature(keccak256("other"), signature), bytes4(0xffffffff));
        assertEq(account.isValidSignature(hash, signMessage(nextKey, hash, 1)), bytes4(0xffffffff));
        setFrozen(ownerKey, true);
        assertEq(account.isValidSignature(hash, signature), bytes4(0xffffffff));
        setFrozen(ownerKey, false);
        rotate(ownerKey, next, nextKey);
        rotate(nextKey, owner, ownerKey);
        assertEq(account.isValidSignature(hash, signature), bytes4(0xffffffff), "same key, later epoch");
        assertTrue(account.supportsInterface(type(IERC1271).interfaceId));
        assertTrue(account.supportsInterface(type(IERC165).interfaceId));
        assertFalse(account.supportsInterface(0xffffffff));
    }

    // ---------------------------------------------------------------- creation

    function test_nobodyClaimsTheImplementationOrABareClone() public {
        AccountConfig memory config = setup(veto, LOSS);
        QGuardAccountV2 implementation = QGuardAccountV2(payable(factory.implementation()));
        vm.prank(address(factory));
        vm.expectRevert(AccountStorageV2.AlreadyInitialized.selector);
        implementation.initialize(config);
        vm.expectRevert(AccountStorageV2.AlreadyInitialized.selector);
        account.initialize(config);
        QGuardAccountV2 bare = QGuardAccountV2(payable(Clones.clone(address(implementation))));
        vm.expectRevert(AccountStorageV2.OnlyFactory.selector);
        bare.initialize(config);
        assertEq(bare.isValidSignature(bytes32(0), ""), bytes4(0xffffffff));
    }

    function test_theAddressCommitsToTheWholeConfig() public {
        AccountConfig memory config = setup(veto, LOSS);
        address expected = factory.predictAddress(config, "salt");
        config.vetoKey = recipient;
        assertNotEq(factory.predictAddress(config, "salt"), expected);
        config.vetoKey = veto;
        config.lossRecoveryDelay = 0;
        assertNotEq(factory.predictAddress(config, "salt"), expected);
        config.lossRecoveryDelay = LOSS;
        assertEq(factory.createAccount(config, "salt"), expected);
    }

    function test_theFactoryChecksItsParts() public {
        vm.expectRevert(AccountFactoryV2.EmptyInstanceId.selector);
        new AccountFactoryV2(bytes32(0), address(ecdsa));
        vm.expectRevert(AccountFactoryV2.ValidatorHasNoCode.selector);
        new AccountFactoryV2(INSTANCE, recipient);
        AccountConfig memory config = setup(veto, LOSS);
        config.validator = address(new AlternateValidator());
        vm.expectRevert(abi.encodeWithSelector(AccountStorageV2.ValidatorNotAllowed.selector, config.validator));
        factory.createAccount(config, "x");
        config = setup(veto, LOSS);
        config.validatorConfig = abi.encode(uint256(1) << 160);
        vm.expectRevert(AccountStorageV2.InvalidValidatorConfig.selector);
        factory.createAccount(config, "x");
    }
}

contract Reenter {
    bytes call_;
    bool public succeeded;

    function prepare(bytes calldata data) external {
        call_ = data;
    }

    function enter() external {
        (succeeded,) = msg.sender.call(call_);
    }
}
