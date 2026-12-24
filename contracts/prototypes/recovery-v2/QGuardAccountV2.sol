// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IValidator} from "../../src/interfaces/IValidator.sol";
import {AccountConfig, Auth, Call, FreezeState, SignedCall} from "./IQGuardAccountV2.sol";
import {AccountStorageV2} from "./AccountStorageV2.sol";
import {RecoveryModuleV2} from "./RecoveryModuleV2.sol";

/// @title QGuardAccountV2
/// @notice PROTOTYPE, not deployed, not audited. See docs/recovery-security.md.
///         Contract account whose address stays the same while its key changes.
/// @dev - Any address may relay a signed operation; none can alter it.
///      - There is no owner, admin, upgrade or delegatecall path.
///      - Configuration has its own typed messages. A signed call can never
///        target the account itself, so config cannot hide inside a call.
///      - This is not an ERC-4337 or ERC-7579 account.
contract QGuardAccountV2 is RecoveryModuleV2, IERC1271, IERC165 {
    error EmptyBatch();
    error SelfCallNotAllowed();
    error TargetHasNoCode(address target);
    error CallFailed();
    error InvalidPossessionProof();
    error SameKey();
    error OwnerCannotLiftGuardianFreeze();

    bytes32 private constant SIGNED_CALL_TYPEHASH = keccak256(
        "SignedCall(address target,uint256 value,bytes data,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
    );
    bytes32 private constant CALL_TYPEHASH = keccak256("Call(address target,uint256 value,bytes data)");
    bytes32 private constant SIGNED_BATCH_TYPEHASH = keccak256(
        "SignedBatch(Call[] calls,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)Call(address target,uint256 value,bytes data)"
    );
    bytes32 private constant ROTATE_VALIDATOR_TYPEHASH = keccak256(
        "RotateValidator(address newValidator,bytes newConfig,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
    );
    bytes32 private constant KEY_POSSESSION_TYPEHASH =
        keccak256("KeyPossession(address newValidator,bytes newConfig,uint256 newEpoch,bytes32 instanceId)");
    bytes32 private constant APPROVE_VALIDATOR_TYPEHASH = keccak256(
        "ApproveValidator(address validator,bytes32 codeHash,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
    );
    bytes32 private constant CHANGE_POLICY_TYPEHASH = keccak256(
        "ChangePolicy(address[] guardians,uint256 threshold,address vetoKey,uint256 guardianSetVersion,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)"
    );
    bytes32 private constant SET_FROZEN_TYPEHASH =
        keccak256("SetFrozen(bool frozen,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)");
    bytes32 private constant SIGN_OF_LIFE_TYPEHASH =
        keccak256("SignOfLife(uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId)");
    bytes32 private constant ACCOUNT_MESSAGE_TYPEHASH =
        keccak256("AccountMessage(bytes32 hash,uint256 keyEpoch,bytes32 instanceId)");

    constructor(bytes32 instanceId_, address ecdsaValidator_) AccountStorageV2(instanceId_, ecdsaValidator_) {}

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    /// @notice Called once by the factory, in the transaction that deploys the account.
    function initialize(AccountConfig calldata config) external {
        if (_initialized) revert AlreadyInitialized();
        if (msg.sender != factory) revert OnlyFactory();
        _initialized = true;

        if (config.validator != ecdsaValidator) revert ValidatorNotAllowed(config.validator);
        _requireUsableValidator(config.validator, config.validatorConfig);
        _setRecoveryDelays(config.recoveryDelay, config.lossRecoveryDelay);
        // The key comes first, so that the policy is checked against it.
        _setKey(config.validator, config.validatorConfig);
        _setPolicy(config.guardians, config.guardianThreshold, config.vetoKey);
    }

    // ---------------------------------------------------------------- execution

    function executeSigned(SignedCall calldata call_, bytes calldata signature)
        external
        nonReentrant
        returns (bytes memory)
    {
        _requireNotFrozen();
        _authorize(
            Auth(call_.nonce, call_.keyEpoch, call_.deadline),
            abi.encode(SIGNED_CALL_TYPEHASH, call_.target, call_.value, keccak256(call_.data)),
            signature
        );
        return _call(call_.nonce, call_.target, call_.value, call_.data);
    }

    /// @notice Runs every call or none.
    function executeBatchSigned(Call[] calldata calls, Auth calldata auth, bytes calldata signature)
        external
        nonReentrant
        returns (bytes[] memory results)
    {
        _requireNotFrozen();
        uint256 count = calls.length;
        if (count == 0) revert EmptyBatch();
        bytes32[] memory hashes = new bytes32[](count);
        for (uint256 i; i < count; ++i) {
            hashes[i] = keccak256(abi.encode(CALL_TYPEHASH, calls[i].target, calls[i].value, keccak256(calls[i].data)));
        }
        _authorize(auth, abi.encode(SIGNED_BATCH_TYPEHASH, keccak256(abi.encodePacked(hashes))), signature);
        results = new bytes[](count);
        for (uint256 i; i < count; ++i) {
            results[i] = _call(auth.nonce, calls[i].target, calls[i].value, calls[i].data);
        }
    }

    // ------------------------------------------------------------ configuration

    /// @notice Replaces the key. The address and balances do not move.
    /// @param possession Signature by the new key over `KeyPossession`, so a
    ///        mistyped key cannot lock the account.
    function rotateValidator(
        address newValidator,
        bytes calldata newConfig,
        Auth calldata auth,
        bytes calldata signature,
        bytes calldata possession
    ) external nonReentrant {
        _requireNotGuardianFrozen();
        _authorize(auth, abi.encode(ROTATE_VALIDATOR_TYPEHASH, newValidator, keccak256(newConfig)), signature);
        _requireUsableValidator(newValidator, newConfig);
        _requireSeparateOwner(newValidator, newConfig);
        if (_configHash(newValidator, newConfig) == _configHash(validator, validatorConfig)) revert SameKey();
        bytes32 proof = _hashTypedDataV4(
            keccak256(abi.encode(KEY_POSSESSION_TYPEHASH, newValidator, keccak256(newConfig), keyEpoch + 1, instanceId))
        );
        if (!IValidator(newValidator).isValidSignature(newConfig, proof, possession)) revert InvalidPossessionProof();
        _setKey(newValidator, newConfig);
    }

    /// @notice Allows another validator after a delay, for this key epoch only.
    /// @dev This is how a future post-quantum validator could be adopted without
    ///      moving assets. None exists on QMS Testnet today.
    function approveValidator(address validator_, bytes32 codeHash, Auth calldata auth, bytes calldata signature)
        external
        nonReentrant
    {
        _requireNotGuardianFrozen();
        _authorize(auth, abi.encode(APPROVE_VALIDATOR_TYPEHASH, validator_, codeHash), signature);
        if (validator_.code.length == 0 || validator_.codehash != codeHash) revert ValidatorNotAllowed(validator_);
        uint256 usableAt = block.timestamp + VALIDATOR_APPROVAL_DELAY;
        validatorApprovals[validator_] = ValidatorApproval(codeHash, uint64(usableAt), uint64(keyEpoch));
        emit ValidatorApproved(validator_, codeHash, usableAt, keyEpoch);
    }

    /// @notice New guardians, a new threshold or a new veto key. Always needs two
    ///         of the three parties: the owner key signs, and either the veto key
    ///         sends the change, which applies it at once, or guardians each send
    ///         the same change until the threshold is reached. Works during any freeze.
    /// @dev Owner and veto key get rid of hostile or lost guardians this way, owner
    ///      and guardians of a stolen or lost veto key.
    ///      The signature uses no nonce, so that a thief with a copy of the owner key
    ///      cannot get in its way by using up nonces or by proposing something else.
    ///      Every applied change moves `guardianSetVersion`, so none applies twice.
    function approvePolicyChange(
        address[] calldata newGuardians,
        uint256 threshold,
        address newVetoKey,
        uint256 deadline,
        bytes calldata ownerSignature
    ) external nonReentrant {
        bool byVetoKey = msg.sender == vetoKey;
        if (!byVetoKey) _requireGuardian();
        _requireNotExpired(deadline);
        bytes32 changeHash = _hashTypedDataV4(
            keccak256(
                abi.encode(
                    CHANGE_POLICY_TYPEHASH,
                    keccak256(abi.encodePacked(newGuardians)),
                    threshold,
                    newVetoKey,
                    guardianSetVersion,
                    keyEpoch,
                    deadline,
                    instanceId
                )
            )
        );
        if (!_isCurrentKey(changeHash, ownerSignature)) revert InvalidSignature();
        if (!byVetoKey) {
            uint256 votes = _vote(changeHash);
            emit PolicyChangeApproved(changeHash, msg.sender);
            if (votes < guardianThreshold) return;
        }
        _setPolicy(newGuardians, threshold, newVetoKey);
        // Hostile guardians must not keep the account closed. The owner key may lift
        // the freeze from here. Guardians who agree to a change keep theirs.
        if (byVetoKey && freezeState == FreezeState.Guardians) _setGuardianFreeze(FreezeState.Owner, REASON_POLICY);
    }

    /// @notice Shows that the owner key or the veto key is not lost, for an owner who has
    ///         nothing else to sign. Guardians alone then wait another `lossRecoveryDelay`. It does not stop a
    ///         recovery that the veto key confirmed, and works during any freeze.
    /// @param auth Ignored if the veto key sends this itself, like `signature`.
    function signOfLife(Auth calldata auth, bytes calldata signature) external nonReentrant {
        if (msg.sender == vetoKey) _showLife();
        else _authorize(auth, abi.encode(SIGN_OF_LIFE_TYPEHASH), signature);
        emit SignOfLife(msg.sender);
    }

    /// @notice Owner freeze and unfreeze. Cannot lift a guardian freeze.
    function setFrozen(bool frozen_, Auth calldata auth, bytes calldata signature) external nonReentrant {
        _authorize(auth, abi.encode(SET_FROZEN_TYPEHASH, frozen_), signature);
        if (freezeState == FreezeState.Guardians) revert OwnerCannotLiftGuardianFreeze();
        if (frozen_ == frozen()) revert FreezeUnchanged();
        _setFreeze(frozen_ ? FreezeState.Owner : FreezeState.None, REASON_OWNER);
    }

    // -------------------------------------------------------------------- views

    /// @inheritdoc IERC1271
    /// @dev The key signs `AccountMessage`, not the raw hash, so a signature is
    ///      valid for one account and one key epoch. Refused while frozen.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        if (frozen() || !_initialized || validator == address(0)) return 0xffffffff;
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(ACCOUNT_MESSAGE_TYPEHASH, hash, keyEpoch, instanceId)));
        return _isCurrentKey(digest, signature) ? IERC1271.isValidSignature.selector : bytes4(0xffffffff);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IERC165).interfaceId || interfaceId == type(IERC1271).interfaceId;
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ----------------------------------------------------------------- internal

    function _call(uint256 nonce_, address target, uint256 value, bytes calldata data)
        private
        returns (bytes memory result)
    {
        if (target == address(this)) revert SelfCallNotAllowed();
        // A call with data to an empty address would silently succeed.
        if (data.length != 0 && target.code.length == 0) revert TargetHasNoCode(target);
        emit Executed(nonce_, keyEpoch, target, value, keccak256(data));
        bool success;
        (success, result) = target.call{value: value}(data);
        if (!success) {
            if (result.length == 0) revert CallFailed();
            assembly ("memory-safe") {
                revert(add(result, 32), mload(result))
            }
        }
    }

    function _requireNotFrozen() private view {
        if (frozen()) revert AccountFrozen();
    }

    function _requireNotGuardianFrozen() private view {
        if (freezeState == FreezeState.Guardians) revert AccountFrozen();
    }
}
