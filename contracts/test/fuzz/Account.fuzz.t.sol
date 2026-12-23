// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {AccountConfig, Auth, SignedCall} from "../../src/interfaces/IQGuardAccount.sol";
import {AccountStorage} from "../../src/modules/AccountStorage.sol";
import {PolicyModule} from "../../src/modules/PolicyModule.sol";
import {RecoveryModule} from "../../src/modules/RecoveryModule.sol";
import {QGuardAccount} from "../../src/QGuardAccount.sol";
import {MockERC20} from "../mocks/Mocks.sol";

contract AccountFuzzTest is Base {
    function testFuzz_onlyTheOwnerKeySigns(uint256 key, uint96 value) public {
        key = boundPrivateKey(key);
        vm.assume(key != ownerKey);
        SignedCall memory c = call_(recipient, value, "");
        bytes memory signature = signCall(key, c);
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.executeSigned(c, signature);
    }

    function testFuzz_randomSignatureBytes(bytes calldata signature) public {
        SignedCall memory c = call_(recipient, 1, "");
        vm.expectRevert(AccountStorage.InvalidSignature.selector);
        account.executeSigned(c, signature);
    }

    function testFuzz_nonceMustMatch(uint256 nonce) public {
        vm.assume(nonce != 0);
        SignedCall memory c = call_(recipient, 1, "");
        c.nonce = nonce;
        bytes memory signature = signCall(ownerKey, c);
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.InvalidNonce.selector, 0));
        account.executeSigned(c, signature);
    }

    function testFuzz_epochMustMatch(uint256 epoch) public {
        vm.assume(epoch != 1);
        SignedCall memory c = call_(recipient, 1, "");
        c.keyEpoch = epoch;
        bytes memory signature = signCall(ownerKey, c);
        vm.expectRevert(abi.encodeWithSelector(AccountStorage.InvalidKeyEpoch.selector, 1));
        account.executeSigned(c, signature);
    }

    function testFuzz_deadlineBoundary(uint256 deadline, uint256 now_) public {
        deadline = bound(deadline, 0, type(uint64).max);
        now_ = bound(now_, 1, type(uint64).max);
        vm.warp(now_);
        SignedCall memory c = call_(recipient, 1, "");
        c.deadline = deadline;
        bytes memory signature = signCall(ownerKey, c);
        if (now_ > deadline) vm.expectRevert(AccountStorage.SignatureExpired.selector);
        account.executeSigned(c, signature);
    }

    function testFuzz_MIG02_amountsAreExact(uint256 amount, uint256 extra, bool six) public {
        amount = bound(amount, 0, type(uint128).max);
        extra = bound(extra, 0, type(uint128).max);
        MockERC20 token = new MockERC20(six ? 6 : 18);
        token.mint(address(account), amount + extra);
        SignedCall memory c = call_(address(token), 0, abi.encodeCall(token.transfer, (recipient, amount)));
        account.executeSigned(c, signCall(ownerKey, c));
        assertEq(token.balanceOf(recipient), amount);
        assertEq(token.balanceOf(address(account)), extra);
    }

    function testFuzz_guardianSetRules(uint8 count, uint8 threshold, uint8 duplicate) public {
        count = uint8(bound(count, 0, 10));
        threshold = uint8(bound(threshold, 0, 10));
        address[] memory set = new address[](count);
        for (uint256 i; i < count; ++i) {
            set[i] = address(uint160(0x1000 + i));
        }
        bool repeated = count > 1 && duplicate % 4 == 0;
        if (repeated) set[count - 1] = set[0];
        bool sized = count >= 3 && count <= 7 && threshold >= 2 && threshold <= count;
        Auth memory a = auth();
        bytes memory signature = signGuardians(ownerKey, set, threshold, a);
        if (!sized) {
            vm.expectRevert(PolicyModule.InvalidThreshold.selector);
        } else if (repeated) {
            vm.expectRevert(abi.encodeWithSelector(PolicyModule.DuplicateGuardian.selector, set[0]));
        }
        account.updateGuardians(set, threshold, a, signature);
    }

    function testFuzz_recoveryDelayBoundary(uint256 delay, uint256 waited) public {
        delay = bound(delay, 10 minutes, 30 days);
        AccountConfig memory c = config(owner);
        c.recoveryDelay = delay;
        account = QGuardAccount(payable(factory.createAccount(c, "fuzz")));
        waited = bound(waited, 0, delay * 2);
        vm.prank(guardians[0]);
        bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(next), uint64(block.timestamp + 60 days));
        vm.prank(guardians[2]);
        account.approveRecovery(id);
        uint256 executeAfter = block.timestamp + delay;
        vm.warp(block.timestamp + waited);
        if (waited < delay) {
            vm.expectRevert(abi.encodeWithSelector(RecoveryModule.DelayNotElapsed.selector, executeAfter));
        }
        account.executeRecovery(id);
        assertEq(account.keyEpoch(), waited < delay ? 1 : 2);
    }

    /// QMS-13: PREVRANDAO is zero on QMS; nothing here may depend on it.
    function testFuzz_QMS13_prevrandaoIsIrrelevant(uint256 random) public {
        vm.prevrandao(bytes32(random));
        address first = factory.predictAddress(config(next), "x");
        vm.prevrandao(bytes32(0));
        assertEq(factory.createAccount(config(next), "x"), first);
    }
}
