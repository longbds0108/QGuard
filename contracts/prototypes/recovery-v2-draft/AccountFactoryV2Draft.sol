// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {AccountConfig} from "./IQGuardAccountV2Draft.sol";
import {QGuardAccountV2Draft} from "./QGuardAccountV2Draft.sol";

/// @title AccountFactoryV2Draft
/// @notice SUPERSEDED DRAFT of V0.2, kept as the baseline. Never deployed. The current
///      prototype is prototypes/recovery-v2. Deploys QGuard accounts as minimal clones of one fixed implementation.
/// @dev No owner and no settings. Once created, an account has no link back here.
contract AccountFactoryV2Draft {
    event AccountCreated(
        address indexed account, address indexed creator, address indexed validator, bytes32 configHash
    );

    error EmptyInstanceId();
    error ValidatorHasNoCode();

    address public immutable implementation;
    bytes32 public immutable instanceId;

    /// @param instanceId_ Unique per deployment, recorded in the manifest.
    constructor(bytes32 instanceId_, address ecdsaValidator) {
        if (instanceId_ == bytes32(0)) revert EmptyInstanceId();
        if (ecdsaValidator.code.length == 0) revert ValidatorHasNoCode();
        instanceId = instanceId_;
        implementation = address(new QGuardAccountV2Draft(instanceId_, ecdsaValidator));
    }

    /// @notice Deploys and initializes in one transaction.
    function createAccount(AccountConfig calldata config, bytes32 userSalt) external returns (address account) {
        bytes32 configHash = keccak256(abi.encode(config));
        account = Clones.cloneDeterministic(implementation, _salt(configHash, userSalt));
        QGuardAccountV2Draft(payable(account)).initialize(config);
        emit AccountCreated(account, msg.sender, config.validator, configHash);
    }

    /// @notice Address `createAccount` would use. It commits to the whole config,
    ///         so nobody can occupy it with different keys.
    /// @dev Do not send assets here before the account exists.
    function predictAddress(AccountConfig calldata config, bytes32 userSalt) external view returns (address) {
        return Clones.predictDeterministicAddress(implementation, _salt(keccak256(abi.encode(config)), userSalt));
    }

    function _salt(bytes32 configHash, bytes32 userSalt) private view returns (bytes32) {
        return keccak256(abi.encode("QGuardAccount", instanceId, configHash, userSalt));
    }
}
