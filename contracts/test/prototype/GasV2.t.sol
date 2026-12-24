// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseV2} from "./BaseV2.t.sol";

/// @dev The same operations as test/integration/Gas.t.sol, for comparison.
contract GasV2Test is BaseV2 {
    function test_gas() public {
        address[] memory set = thieves();
        factory.createAccount(setup(veto, LOSS), "gas");
        vm.snapshotGasLastCall("RecoveryV2", "create account");
        vm.deal(recipient, 1);
        send(ownerKey, recipient, 1 ether);
        vm.snapshotGasLastCall("RecoveryV2", "executeSigned: native transfer");
        setFrozen(ownerKey, true);
        vm.snapshotGasLastCall("RecoveryV2", "freeze by owner");
        setFrozen(ownerKey, false);
        rotate(ownerKey, next, nextKey);
        vm.snapshotGasLastCall("RecoveryV2", "rotate key");
        changePolicy(guardians[0], nextKey, guardians, 2, recipient);
        vm.snapshotGasLastCall("RecoveryV2", "policy: first guardian agrees");
        changePolicy(guardians[1], nextKey, guardians, 2, recipient);
        vm.snapshotGasLastCall("RecoveryV2", "policy: last guardian agrees, veto key replaced");
        bytes32 id = propose(0, owner);
        vm.snapshotGasLastCall("RecoveryV2", "recovery: propose");
        approve(1, id);
        vm.snapshotGasLastCall("RecoveryV2", "recovery: approve, schedule and freeze");
        confirm(id);
        vm.snapshotGasLastCall("RecoveryV2", "recovery: confirm by the veto key");
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        vm.snapshotGasLastCall("RecoveryV2", "recovery: execute");
        id = propose(0, next);
        approve(1, id);
        signOfLife(ownerKey);
        vm.snapshotGasLastCall("RecoveryV2", "sign of life by the owner key");
        vm.prank(recipient);
        account.vetoRecovery(id);
        vm.snapshotGasLastCall("RecoveryV2", "recovery: veto by the veto key");
        changePolicy(recipient, ownerKey, set, 2, recipient);
        vm.snapshotGasLastCall("RecoveryV2", "policy: owner and veto key replace the guardians");
    }
}
