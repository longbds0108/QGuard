// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FreezeState} from "../interfaces/IQGuardAccount.sol";
import {AccountStorage} from "./AccountStorage.sol";

/// @title PolicyModule
/// @notice Guardian set and freeze state.
/// @dev A freeze stops this account from executing. It cannot stop a spender
///      that already holds an ERC-20 allowance from this account.
abstract contract PolicyModule is AccountStorage {
    error NotGuardian();
    error InvalidGuardian(address guardian);
    error DuplicateGuardian(address guardian);
    error InvalidThreshold();
    error AlreadyVoted();
    error FreezeUnchanged();

    uint256 public constant MIN_GUARDIANS = 3;
    uint256 public constant MAX_GUARDIANS = 7;
    uint256 public constant MIN_THRESHOLD = 2;

    bytes32 public constant REASON_OWNER = "OWNER";
    bytes32 public constant REASON_GUARDIANS = "GUARDIANS";
    bytes32 public constant REASON_RECOVERY = "RECOVERY";

    address[] internal _guardians;
    uint256 public guardianThreshold;
    /// @notice Moves whenever the set changes, which voids open votes.
    uint256 public guardianSetVersion;
    /// @notice Moves whenever the freeze state changes, which voids open votes.
    uint256 public freezeRound;

    mapping(uint256 version => mapping(address => bool)) internal _isGuardian;
    mapping(bytes32 ballot => uint256) internal _votes;
    mapping(bytes32 ballot => mapping(address guardian => bool)) internal _voted;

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
        return _votes[_freezeBallot(freeze)];
    }

    function hasVotedFreeze(bool freeze, address guardian) external view returns (bool) {
        return _voted[_freezeBallot(freeze)][guardian];
    }

    /// @notice Guardian vote to freeze, or to lift any freeze. Takes effect at
    ///         the threshold, without the owner key.
    function voteFreeze(bool freeze) external onlyGuardian nonReentrant {
        if (freeze ? freezeState == FreezeState.Guardians : freezeState == FreezeState.None) revert FreezeUnchanged();
        uint256 votes = _vote(_freezeBallot(freeze));
        emit FreezeVoted(msg.sender, freeze, votes);
        if (votes >= guardianThreshold) {
            _setFreeze(freeze ? FreezeState.Guardians : FreezeState.None, REASON_GUARDIANS);
        }
    }

    function _freezeBallot(bool freeze) private view returns (bytes32) {
        return keccak256(abi.encode("FREEZE", freeze, freezeRound, guardianSetVersion));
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

    function _setGuardians(address[] memory guardians_, uint256 threshold) internal {
        uint256 count = guardians_.length;
        if (count < MIN_GUARDIANS || count > MAX_GUARDIANS) revert InvalidThreshold();
        if (threshold < MIN_THRESHOLD || threshold > count) revert InvalidThreshold();

        uint256 version = ++guardianSetVersion;
        for (uint256 i; i < count; ++i) {
            address guardian = guardians_[i];
            if (guardian == address(0) || guardian == address(this)) revert InvalidGuardian(guardian);
            if (_isGuardian[version][guardian]) revert DuplicateGuardian(guardian);
            _isGuardian[version][guardian] = true;
        }
        _guardians = guardians_;
        guardianThreshold = threshold;
        emit GuardiansUpdated(version, guardians_, threshold);
    }
}
