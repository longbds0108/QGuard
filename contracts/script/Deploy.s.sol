// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script} from "forge-std/Script.sol";
import {AccountFactory} from "../src/AccountFactory.sol";
import {ECDSAValidator} from "../src/validators/ECDSAValidator.sol";
import {TestToken} from "../src/testnet/TestToken.sol";

/// @notice Deploys QGuard to QMS Testnet or a local chain with the same ID.
/// @dev Run through scripts/deploy.sh, which computes INSTANCE_ID from the
///      genesis hash and writes the manifest.
contract Deploy is Script {
    error WrongChain(uint256 chainId);

    function run() external {
        if (block.chainid != 19480) revert WrongChain(block.chainid);
        bytes32 instanceId = vm.envBytes32("INSTANCE_ID");
        vm.startBroadcast();
        ECDSAValidator validator = new ECDSAValidator();
        new AccountFactory(instanceId, address(validator));
        new TestToken("QGuard Test Token A", "QTA", 18);
        new TestToken("QGuard Test Token B", "QTB", 6);
        vm.stopBroadcast();
    }
}
