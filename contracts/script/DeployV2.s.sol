// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script} from "forge-std/Script.sol";
import {AccountFactoryV2} from "../prototypes/recovery-v2/AccountFactoryV2.sol";

/// @notice Deploys the Recovery V2 PROTOTYPE. Unaudited. One transaction: the factory,
///         which creates the account implementation. The ECDSA validator that is
///         already deployed is used again.
/// @dev Run through scripts/deploy-v2.sh, which checks the network, the validator's
///      code and the approval before it broadcasts.
contract DeployV2 is Script {
    error WrongChain(uint256 chainId);
    error WrongValidator(bytes32 codeHash);

    function run() external {
        if (block.chainid != 19480) revert WrongChain(block.chainid);
        address validator = vm.envAddress("VALIDATOR");
        if (validator.codehash != vm.envBytes32("VALIDATOR_CODE_HASH")) revert WrongValidator(validator.codehash);
        vm.startBroadcast();
        new AccountFactoryV2(vm.envBytes32("INSTANCE_ID"), validator);
        vm.stopBroadcast();
    }
}
