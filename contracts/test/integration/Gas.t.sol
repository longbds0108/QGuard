// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Base} from "../Base.t.sol";
import {MockERC20} from "../mocks/Mocks.sol";
import {Auth, SignedCall} from "../../src/interfaces/IQGuardAccount.sol";

/// @dev Gas per call inside the EVM, written to snapshots/. It excludes the
///      21,000 base cost and calldata, for the baseline and the account alike.
contract GasTest is Base {
    function test_gas() public {
        factory.createAccount(config(next), "gas");
        vm.snapshotGasLastCall("QGuard", "create account");

        vm.deal(recipient, 1);
        SignedCall memory c = call_(recipient, 1 ether, "");
        bytes memory signature = signCall(ownerKey, c);
        account.executeSigned(c, signature);
        vm.snapshotGasLastCall("QGuard", "executeSigned: native transfer");

        MockERC20 token = new MockERC20(18);
        token.mint(address(account), 10);
        token.mint(address(this), 10);
        token.mint(recipient, 1);
        token.transfer(recipient, 1);
        vm.snapshotGasLastCall("QGuard", "baseline: ERC-20 transfer from a wallet");
        c = call_(address(token), 0, abi.encodeCall(token.transfer, (recipient, 1)));
        signature = signCall(ownerKey, c);
        account.executeSigned(c, signature);
        vm.snapshotGasLastCall("QGuard", "executeSigned: ERC-20 transfer");

        Auth memory a = auth();
        signature = signFrozen(ownerKey, true, a);
        account.setFrozen(true, a, signature);
        vm.snapshotGasLastCall("QGuard", "freeze by owner");
        ownerFreeze(false);

        bytes memory newConfig = abi.encode(next);
        a = auth();
        signature = signRotate(ownerKey, address(ecdsa), newConfig, a);
        bytes memory possession = signPossession(nextKey, address(ecdsa), newConfig, 2);
        account.rotateValidator(address(ecdsa), newConfig, a, signature, possession);
        vm.snapshotGasLastCall("QGuard", "rotate key");

        vm.prank(guardians[0]);
        bytes32 id = account.proposeRecovery(address(ecdsa), abi.encode(owner), uint64(block.timestamp + 7 days));
        vm.snapshotGasLastCall("QGuard", "recovery: propose");
        vm.prank(guardians[1]);
        account.approveRecovery(id);
        vm.snapshotGasLastCall("QGuard", "recovery: approve and schedule");
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        vm.snapshotGasLastCall("QGuard", "recovery: execute");
    }
}
