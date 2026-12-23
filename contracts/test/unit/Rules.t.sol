// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {AccountFactory} from "../../src/AccountFactory.sol";
import {Auth} from "../../src/interfaces/IQGuardAccount.sol";
import {AccountStorage} from "../../src/modules/AccountStorage.sol";
import {PolicyModule} from "../../src/modules/PolicyModule.sol";
import {AlternateValidator} from "../mocks/Mocks.sol";

/// @dev Rules that a mutation test found unguarded: removing them failed no other test.
contract RulesTest is Base {
    AlternateValidator alternate = new AlternateValidator();
    bytes secretConfig = abi.encode(keccak256("secret"));

    function _approve() private {
        bytes32 codeHash = address(alternate).codehash;
        Auth memory a = auth();
        account.approveValidator(
            address(alternate), codeHash, a, signApproveValidator(ownerKey, address(alternate), codeHash, a)
        );
        vm.warp(vm.getBlockTimestamp() + 2 days);
    }

    /// Accepts everything, unlike the validator that was approved.
    function _changeCode() private {
        vm.etch(address(alternate), hex"600160005260206000f3");
    }

    function test_approvalIsForTheSignedCodeOnly() public {
        Auth memory a = auth();
        bytes32 other = keccak256("other code");
        bytes memory signature = signApproveValidator(ownerKey, address(alternate), other, a);
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.ValidatorNotAllowed.selector, address(alternate)));
        account.approveValidator(address(alternate), other, a, signature);
    }

    function test_approvalEndsWhenTheCodeChanges() public {
        _approve();
        uint256 snapshot = vm.snapshotState();
        Auth memory a = auth();
        bytes memory signature = signRotate(ownerKey, address(alternate), secretConfig, a);
        account.rotateValidator(address(alternate), secretConfig, a, signature, "secret");
        assertEq(account.validator(), address(alternate));

        vm.revertToState(snapshot);
        _changeCode();
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.ValidatorNotAllowed.selector, address(alternate)));
        account.rotateValidator(address(alternate), secretConfig, a, signature, "secret");
    }

    function test_recoveryChecksTheValidatorAgainWhenItRuns() public {
        _approve();
        vm.prank(guardians[0]);
        bytes32 id = account.proposeRecovery(address(alternate), secretConfig, uint64(vm.getBlockTimestamp() + 7 days));
        vm.prank(guardians[1]);
        account.approveRecovery(id);
        vm.warp(vm.getBlockTimestamp() + DELAY);

        uint256 snapshot = vm.snapshotState();
        account.executeRecovery(id);
        assertEq(account.validator(), address(alternate));

        vm.revertToState(snapshot);
        _changeCode();
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.ValidatorNotAllowed.selector, address(alternate)));
        account.executeRecovery(id);
    }

    function test_theAccountCannotGuardItself() public {
        address[] memory set = guardians;
        set[2] = address(account);
        Auth memory a = auth();
        bytes memory signature = signGuardians(ownerKey, set, 2, a);
        vm.expectRevert(abi.encodeWithSelector(PolicyModule.InvalidGuardian.selector, address(account)));
        account.updateGuardians(set, 2, a, signature);
    }

    function test_aSignerIsAnAddress() public {
        bytes memory tooLong = abi.encode(uint256(type(uint160).max) + 1);
        assertFalse(ecdsa.isValidConfig(tooLong));
        assertFalse(ecdsa.isValidSignature(tooLong, keccak256("digest"), ""));
        vm.prank(guardians[0]);
        vm.expectRevert(AccountStorage.InvalidValidatorConfig.selector);
        account.proposeRecovery(address(ecdsa), tooLong, uint64(block.timestamp + 7 days));
    }

    function test_aFactoryNeedsAValidatorAndAnInstance() public {
        vm.expectRevert(AccountFactory.ValidatorHasNoCode.selector);
        new AccountFactory(INSTANCE, recipient);
        vm.expectRevert(AccountFactory.EmptyInstanceId.selector);
        new AccountFactory(bytes32(0), address(ecdsa));
    }
}
