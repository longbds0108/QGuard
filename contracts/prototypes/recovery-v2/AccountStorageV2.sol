// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IValidator} from "../../src/interfaces/IValidator.sol";
import {IQGuardAccountV2, Auth, FreezeState} from "./IQGuardAccountV2.sol";

/// @title AccountStorageV2
/// @notice State and authorization shared by the account and its modules.
/// @dev Modules are inherited, not separate contracts, so no external module is
///      ever trusted to call the account.
abstract contract AccountStorageV2 is IQGuardAccountV2, EIP712, ReentrancyGuardTransient {
    error AlreadyInitialized();
    error OnlyFactory();
    error AccountFrozen();
    error SignatureExpired();
    error InvalidNonce(uint256 expected);
    error InvalidKeyEpoch(uint256 expected);
    error InvalidSignature();
    error ValidatorNotAllowed(address validator);
    error InvalidValidatorConfig();

    /// @notice Unique per deployment. Every signed message includes it, so a
    ///         signature from before a testnet reset cannot be replayed on a
    ///         redeployment that reuses the chain ID and address.
    bytes32 public immutable instanceId;
    /// @notice The reviewed ECDSA validator, always allowed.
    address public immutable ecdsaValidator;
    address public immutable factory;

    /// @notice How long an extra validator waits after approval before use.
    uint256 public constant VALIDATOR_APPROVAL_DELAY = 2 days;

    struct ValidatorApproval {
        bytes32 codeHash;
        uint64 usableAt;
        uint64 epoch;
    }

    bool internal _initialized;
    FreezeState public freezeState;
    address public validator;
    bytes public validatorConfig;

    /// @inheritdoc IQGuardAccountV2
    uint256 public nonce;
    /// @inheritdoc IQGuardAccountV2
    uint256 public keyEpoch;

    mapping(address validator => ValidatorApproval) public validatorApprovals;

    /// @notice Seconds without a sign of life before guardians alone may recover. Zero: never.
    uint64 public lossRecoveryDelay;
    /// @notice When the owner key or the veto key last showed that it is not lost.
    ///         Stays zero while `lossRecoveryDelay` is zero, because nothing depends on it.
    uint64 public lastSignOfLife;

    constructor(bytes32 instanceId_, address ecdsaValidator_) EIP712("QGuardAccount", "2") {
        instanceId = instanceId_;
        ecdsaValidator = ecdsaValidator_;
        factory = msg.sender;
        // The implementation itself can never be claimed.
        _initialized = true;
    }

    /// @inheritdoc IQGuardAccountV2
    function frozen() public view returns (bool) {
        return freezeState != FreezeState.None;
    }

    /// @dev Checks and consumes one owner authorization. The nonce moves before
    ///      any external interaction.
    /// @param head Type hash and the fields of one message. Every owner message
    ///        ends with the same four fields, which are added here.
    function _authorize(Auth memory auth, bytes memory head, bytes calldata signature) internal {
        _requireNotExpired(auth.deadline);
        if (auth.nonce != nonce) revert InvalidNonce(nonce);
        if (auth.keyEpoch != keyEpoch) revert InvalidKeyEpoch(keyEpoch);
        bytes32 structHash =
            keccak256(bytes.concat(head, abi.encode(auth.nonce, auth.keyEpoch, auth.deadline, instanceId)));
        if (!_isCurrentKey(_hashTypedDataV4(structHash), signature)) revert InvalidSignature();
        unchecked {
            ++nonce;
        }
        _showLife();
    }

    /// @dev Everything the owner key signs with a nonce counts, not only `signOfLife`.
    ///      An owner who uses the account must not be taken for one who lost the key.
    function _showLife() internal {
        if (lossRecoveryDelay != 0) lastSignOfLife = uint64(block.timestamp);
    }

    function _requireNotExpired(uint256 deadline) internal view {
        if (block.timestamp > deadline) revert SignatureExpired();
    }

    function _isCurrentKey(bytes32 digest, bytes calldata signature) internal view returns (bool) {
        return IValidator(validator).isValidSignature(validatorConfig, digest, signature);
    }

    /// @dev Reverts unless `validator_` is the reviewed one, or was approved in
    ///      this key epoch, has waited out the delay and still has the same code.
    function _requireUsableValidator(address validator_, bytes memory config) internal view {
        if (validator_ != ecdsaValidator) {
            ValidatorApproval memory approval = validatorApprovals[validator_];
            bool usable = approval.usableAt != 0 && block.timestamp >= approval.usableAt && approval.epoch == keyEpoch
                && approval.codeHash == validator_.codehash;
            if (!usable) revert ValidatorNotAllowed(validator_);
        }
        if (!IValidator(validator_).isValidConfig(config)) revert InvalidValidatorConfig();
    }

    /// @dev Installs a key and moves the epoch, which voids every signature,
    ///      recovery proposal and validator approval made before.
    function _setKey(address newValidator, bytes memory newConfig) internal returns (uint256 newEpoch) {
        address oldValidator = validator;
        validator = newValidator;
        validatorConfig = newConfig;
        newEpoch = ++keyEpoch;
        emit ValidatorRotated(oldValidator, newValidator, newEpoch, _configHash(newValidator, newConfig));
    }

    function _configHash(address validator_, bytes memory config) internal pure returns (bytes32) {
        return keccak256(abi.encode(validator_, keccak256(config)));
    }
}
