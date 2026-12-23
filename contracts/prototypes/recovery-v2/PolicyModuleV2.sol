// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FreezeState} from "./IQGuardAccountV2.sol";
import {AccountStorageV2} from "./AccountStorageV2.sol";

/// @title PolicyModuleV2
/// @notice Guardian set, veto key and freeze state.
/// @dev PROTOTYPE, not deployed. Differences from src/modules/PolicyModule.sol:
///      - Guardians and the veto key change only after a delay, and a guardian
///        freeze drops a waiting change.
///      - The owner key cannot void guardian votes to freeze.
///      - Votes to freeze or unfreeze expire.
/// @dev A freeze stops this account from executing. It cannot stop a spender
///      that already holds an ERC-20 allowance from this account.
abstract contract PolicyModuleV2 is AccountStorageV2 {
    error NotGuardian();
    error InvalidGuardian(address guardian);
    error DuplicateGuardian(address guardian);
    error InvalidThreshold();
    error AlreadyVoted();
    error FreezeUnchanged();
    error InvalidVetoKey();
    error NoPolicyChange();
    error PolicyChangeNotReady(uint256 usableAt);

    uint256 public constant MIN_GUARDIANS = 3;
    uint256 public constant MAX_GUARDIANS = 7;
    uint256 public constant MIN_THRESHOLD = 2;

    /// @notice How long guardians have to stop a change they did not expect.
    uint256 public constant POLICY_CHANGE_DELAY = 2 days;
    /// @notice How long votes to freeze or unfreeze count together.
    uint256 public constant VOTE_WINDOW = 7 days;

    struct PolicyChange {
        address[] guardians;
        uint256 threshold;
        address vetoKey;
        uint64 usableAt;
        uint64 keyEpoch;
    }

    bytes32 public constant REASON_OWNER = "OWNER";
    bytes32 public constant REASON_GUARDIANS = "GUARDIANS";
    bytes32 public constant REASON_RECOVERY = "RECOVERY";

    address[] internal _guardians;
    uint256 public guardianThreshold;
    /// @notice Moves whenever the set changes, which voids open votes.
    uint256 public guardianSetVersion;
    /// @notice Moves whenever the freeze state changes, which voids votes to unfreeze.
    uint256 public freezeRound;
    /// @notice Moves only when guardians or a recovery change the freeze state,
    ///         so the owner key cannot void votes to freeze.
    uint256 public guardianRound;
    /// @notice May veto a recovery. Zero means the owner key may.
    address public vetoKey;
    PolicyChange internal _policyChange;

    mapping(uint256 version => mapping(address => bool)) internal _isGuardian;
    mapping(bytes32 ballot => uint256) internal _votes;
    mapping(bytes32 ballot => mapping(address guardian => bool)) internal _voted;
    mapping(bytes32 ballot => uint256) internal _openedAt;

    modifier onlyGuardian() {
        if (!isGuardian(msg.sender)) revert NotGuardian();
        _;
    }

    function guardians() external view returns (address[] memory) {
        return _guardians;
    }

    function isGuardian(address who) public view returns (bool) {
        return _isGuardian[guardianSetVersion][who];
    }

    /// @notice Votes cast so far to freeze or unfreeze in the current round.
    function freezeVotes(bool freeze) external view returns (uint256) {
        bytes32 ballot = _freezeBallot(freeze);
        return _expired(ballot) ? 0 : _votes[ballot];
    }

    function hasVotedFreeze(bool freeze, address guardian) external view returns (bool) {
        bytes32 ballot = _freezeBallot(freeze);
        return !_expired(ballot) && _voted[ballot][guardian];
    }

    function policyChange() external view returns (PolicyChange memory) {
        return _policyChange;
    }

    /// @notice Applies a scheduled change once the delay has passed. Anyone may call.
    /// @dev Needs no freeze check: a guardian freeze drops the change, and none
    ///      can be scheduled until it is lifted.
    function applyPolicyChange() external nonReentrant {
        PolicyChange memory change = _policyChange;
        if (change.usableAt == 0 || change.keyEpoch != keyEpoch) revert NoPolicyChange();
        if (block.timestamp < change.usableAt) revert PolicyChangeNotReady(change.usableAt);
        delete _policyChange;
        _setPolicy(change.guardians, change.threshold, change.vetoKey);
    }

    /// @notice Guardian vote to freeze, or to lift any freeze. Takes effect at
    ///         the threshold, without the owner key.
    function voteFreeze(bool freeze) external onlyGuardian nonReentrant {
        if (freeze ? freezeState == FreezeState.Guardians : freezeState == FreezeState.None) revert FreezeUnchanged();
        bytes32 ballot = _freezeBallot(freeze);
        if (_expired(ballot)) {
            if (freeze) ++guardianRound;
            else ++freezeRound;
            ballot = _freezeBallot(freeze);
        }
        if (_openedAt[ballot] == 0) _openedAt[ballot] = block.timestamp;
        uint256 votes = _vote(ballot);
        emit FreezeVoted(msg.sender, freeze, votes);
        if (votes >= guardianThreshold) {
            _setGuardianFreeze(freeze ? FreezeState.Guardians : FreezeState.None, REASON_GUARDIANS);
        }
    }

    function _freezeBallot(bool freeze) private view returns (bytes32) {
        return keccak256(abi.encode("FREEZE", freeze, freeze ? guardianRound : freezeRound, guardianSetVersion));
    }

    function _expired(bytes32 ballot) private view returns (bool) {
        uint256 openedAt = _openedAt[ballot];
        return openedAt != 0 && block.timestamp > openedAt + VOTE_WINDOW;
    }

    /// @dev Counts the caller once per ballot.
    function _vote(bytes32 ballot) internal returns (uint256) {
        if (_voted[ballot][msg.sender]) revert AlreadyVoted();
        _voted[ballot][msg.sender] = true;
        return ++_votes[ballot];
    }

    function _setFreeze(FreezeState state, bytes32 reasonCode) internal {
        freezeState = state;
        ++freezeRound;
        emit FreezeChanged(state != FreezeState.None, reasonCode);
    }

    /// @dev A freeze change made by guardians or a recovery, never by the owner key.
    function _setGuardianFreeze(FreezeState state, bytes32 reasonCode) internal {
        ++guardianRound;
        if (state == FreezeState.Guardians) _dropPolicyChange();
        _setFreeze(state, reasonCode);
    }

    function _schedulePolicyChange(address[] memory guardians_, uint256 threshold, address vetoKey_) internal {
        _checkPolicy(guardians_, threshold, vetoKey_);
        uint256 usableAt = block.timestamp + POLICY_CHANGE_DELAY;
        _policyChange = PolicyChange(guardians_, threshold, vetoKey_, uint64(usableAt), uint64(keyEpoch));
        emit PolicyChangeScheduled(guardians_, threshold, vetoKey_, usableAt);
    }

    function _dropPolicyChange() internal {
        if (_policyChange.usableAt == 0) return;
        delete _policyChange;
        emit PolicyChangeDropped();
    }

    function _setPolicy(address[] memory guardians_, uint256 threshold, address vetoKey_) internal {
        _checkPolicy(guardians_, threshold, vetoKey_);
        uint256 version = ++guardianSetVersion;
        for (uint256 i; i < guardians_.length; ++i) {
            _isGuardian[version][guardians_[i]] = true;
        }
        _guardians = guardians_;
        guardianThreshold = threshold;
        emit GuardiansUpdated(version, guardians_, threshold);
        if (vetoKey_ != vetoKey) {
            vetoKey = vetoKey_;
            emit VetoKeyChanged(vetoKey_);
        }
    }

    /// @dev At most seven guardians, so comparing every pair is cheap.
    function _checkPolicy(address[] memory guardians_, uint256 threshold, address vetoKey_) private view {
        uint256 count = guardians_.length;
        if (count < MIN_GUARDIANS || count > MAX_GUARDIANS) revert InvalidThreshold();
        if (threshold < MIN_THRESHOLD || threshold > count) revert InvalidThreshold();
        if (vetoKey_ == address(this)) revert InvalidVetoKey();
        for (uint256 i; i < count; ++i) {
            address guardian = guardians_[i];
            if (guardian == address(0) || guardian == address(this)) revert InvalidGuardian(guardian);
            // One guardian must never be able to block a recovery alone.
            if (guardian == vetoKey_) revert InvalidVetoKey();
            for (uint256 j; j < i; ++j) {
                if (guardians_[j] == guardian) revert DuplicateGuardian(guardian);
            }
        }
    }
}
