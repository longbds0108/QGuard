// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseV2Draft} from "./RecoveryV2Draft.t.sol";
import {AccountConfig, Auth} from "../../prototypes/recovery-v2-draft/IQGuardAccountV2Draft.sol";

/// @dev The same operations as test/integration/Gas.t.sol, for comparison.
contract GasV2DraftTest is BaseV2Draft {
    function test_gas() public {
        factory.createAccount(AccountConfig(address(ecdsa), abi.encode(next), guardians, 2, DELAY, veto), "gas");
        vm.snapshotGasLastCall("RecoveryV2Draft", "create account");
        vm.deal(recipient, 1);
        send(ownerKey, recipient, 1 ether);
        vm.snapshotGasLastCall("RecoveryV2Draft", "executeSigned: native transfer");
        setFrozen(ownerKey, true);
        vm.snapshotGasLastCall("RecoveryV2Draft", "freeze by owner");
        setFrozen(ownerKey, false);
        rotate(ownerKey, next, nextKey);
        vm.snapshotGasLastCall("RecoveryV2Draft", "rotate key");
        schedulePolicy(nextKey, guardians, 2, veto);
        vm.snapshotGasLastCall("RecoveryV2Draft", "schedule new guardians");
        vm.warp(block.timestamp + 2 days);
        account.applyPolicyChange();
        vm.snapshotGasLastCall("RecoveryV2Draft", "apply new guardians");
        bytes32 id = propose(0, owner);
        vm.snapshotGasLastCall("RecoveryV2Draft", "recovery: propose");
        approve(1, id);
        vm.snapshotGasLastCall("RecoveryV2Draft", "recovery: approve, schedule and freeze");
        vm.warp(block.timestamp + DELAY);
        account.executeRecovery(id);
        vm.snapshotGasLastCall("RecoveryV2Draft", "recovery: execute");
        id = propose(0, next);
        approve(1, id);
        vm.prank(veto);
        account.vetoRecovery(id);
        vm.snapshotGasLastCall("RecoveryV2Draft", "recovery: veto by the veto key");
        reset(veto, ownerKey, guardians, 2);
        vm.snapshotGasLastCall("RecoveryV2Draft", "owner and veto key: reset guardians");
    }
}
