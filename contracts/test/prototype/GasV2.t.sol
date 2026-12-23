// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseV2} from "./RecoveryV2.t.sol";
import {AccountConfig, Auth} from "../../prototypes/recovery-v2/IQGuardAccountV2.sol";

/// @dev The same operations as test/integration/Gas.t.sol, for comparison.
contract GasV2Test is BaseV2 {
    function test_gas() public {
        factory.createAccount(AccountConfig(address(ecdsa), abi.encode(next), guardians, 2, DELAY, veto), "gas");
        vm.snapshotGasLastCall("RecoveryV2", "create account");
        vm.deal(recipient, 1);
        send(ownerKey, recipient, 1 ether);
        vm.snapshotGasLastCall("RecoveryV2", "executeSigned: native transfer");
        setFrozen(ownerKey, true);
        vm.snapshotGasLastCall("RecoveryV2", "freeze by owner");
        setFrozen(ownerKey, false);
        rotate(ownerKey, next, nextKey);
        vm.snapshotGasLastCall("RecoveryV2", "rotate key");
        schedulePolicy(nextKey, guardians, 2, veto);
        vm.snapshotGasLastCall("RecoveryV2", "schedule new guardians");
        vm.warp(block.timestamp + 2 days);
        account.applyPolicyChange();
        vm.snapshotGasLastCall("RecoveryV2", "apply new guardians");
        bytes32 id = propose(0, owner);
        vm.snapshotGasLastCall("RecoveryV2", "recovery: propose");
        approve(1, id);
        vm.snapshotGasLastCall("RecoveryV2", "recovery: approve, schedule and freeze");
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        vm.snapshotGasLastCall("RecoveryV2", "recovery: execute");
        id = propose(0, next);
        approve(1, id);
        vm.prank(veto);
        account.vetoRecovery(id);
        vm.snapshotGasLastCall("RecoveryV2", "recovery: veto by the veto key");
        reset(veto, ownerKey, guardians, 2);
        vm.snapshotGasLastCall("RecoveryV2", "owner and veto key: reset guardians");
    }
}
