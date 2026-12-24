// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice One call authorized by the current key.
struct SignedCall {
    address target;
    uint256 value;
    bytes data;
    uint256 nonce;
    uint256 keyEpoch;
    uint256 deadline;
}

struct Call {
    address target;
    uint256 value;
    bytes data;
}

/// @notice Replay protection shared by every other owner operation.
struct Auth {
    uint256 nonce;
    uint256 keyEpoch;
    uint256 deadline;
}

struct AccountConfig {
    /// @dev Must be the reviewed ECDSA validator at creation.
    address validator;
    bytes validatorConfig;
    address[] guardians;
    uint256 guardianThreshold;
    uint256 recoveryDelay;
    /// @dev Third party next to the owner key and the guardians. Required, and different from both.
    address vetoKey;
    /// @dev How long guardians alone have to wait if both keys are lost. Zero turns that way off,
    ///      and then losing two of the three parties locks the account for good.
    uint256 lossRecoveryDelay;
}

enum FreezeState {
    None,
    /// @dev Set by the owner key, who may lift it.
    Owner,
    /// @dev Set by the guardian threshold. The owner key cannot lift it.
    Guardians
}

interface IQGuardAccountV2 {
    event Executed(
        uint256 indexed nonce, uint256 indexed epoch, address indexed target, uint256 value, bytes32 dataHash
    );
    event ValidatorRotated(
        address indexed oldValidator, address indexed newValidator, uint256 indexed newEpoch, bytes32 configHash
    );
    event ValidatorApproved(address indexed validator, bytes32 codeHash, uint256 usableAt, uint256 epoch);
    event GuardiansUpdated(uint256 indexed guardianSetVersion, address[] guardians, uint256 threshold);
    event VetoKeyChanged(address indexed vetoKey);
    event PolicyChangeApproved(bytes32 indexed changeHash, address indexed guardian);
    event RecoveryProposed(bytes32 indexed proposalId, bytes32 configHash, uint256 expiry);
    event RecoveryApproved(bytes32 indexed proposalId, address indexed guardian);
    event RecoveryConfirmed(bytes32 indexed proposalId);
    /// @dev The largest uint256 means that the veto key still has to confirm.
    event RecoveryScheduled(bytes32 indexed proposalId, uint256 executeAfter);
    event SignOfLife(address indexed sender);
    event RecoveryCancelled(bytes32 indexed proposalId);
    event RecoveryExecuted(bytes32 indexed proposalId, uint256 indexed newEpoch);
    event FreezeVoted(address indexed guardian, bool freeze, uint256 votes);
    event FreezeChanged(bool frozen, bytes32 reasonCode);
    event Received(address indexed from, uint256 value);

    function initialize(AccountConfig calldata config) external;

    function executeSigned(SignedCall calldata call_, bytes calldata signature) external returns (bytes memory);

    function nonce() external view returns (uint256);
    function keyEpoch() external view returns (uint256);
    function frozen() external view returns (bool);
}
