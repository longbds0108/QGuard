// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title IValidator
/// @notice Stateless signature check used by a QGuard account.
/// @dev A validator holds no assets, stores no account state and can never call
///      an account. It only answers whether a signature matches a key config.
interface IValidator {
    /// @notice Identifies the scheme, e.g. keccak256("ECDSA_SECP256K1").
    function algorithmId() external view returns (bytes32);

    /// @notice Whether `config` is a well-formed key for this scheme.
    function isValidConfig(bytes calldata config) external view returns (bool);

    /// @notice Whether `signature` over `digest` was made by the key in `config`.
    /// @dev Must return false, not revert, for malformed signatures.
    function isValidSignature(bytes calldata config, bytes32 digest, bytes calldata signature)
        external
        view
        returns (bool);
}
